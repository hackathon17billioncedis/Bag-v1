import crypto from 'crypto'
import { neon } from '@neondatabase/serverless'
import { MODEL_OPTIONS, normalizeModelId } from '@/lib/models'

/**
 * Bag-v2-issued access tokens for the free-model proxy.
 *
 * The real OpenRouter key stays server-side (env). Signed-in users get a
 * long-lived token (auto-created on sign-in, stored hashed here); guests
 * get a short-lived token scoped to a single model. Both go through
 * /api/free-chat, which enforces the per-scope model allowlist and quota.
 */

export const GUEST_MODEL = 'meta-llama/llama-3.1-8b-instruct'

export type FreeTokenScope = 'user' | 'guest'

export type FreeTokenRecord = {
  id: string
  scope: FreeTokenScope
  userId: string
  email: string
  prefix: string
  expiresAt: string | null
  createdAt: string
  lastUsedAt: string | null
  revokedAt: string | null
}

export function freeModelsEnabled(): boolean {
  return process.env.FREE_MODELS_ENABLED !== 'false'
}

export function guestEnabled(): boolean {
  return process.env.GUEST_ENABLED !== 'false'
}

function intEnv(name: string, fallback: number): number {
  const raw = Number.parseInt(process.env[name] ?? '', 10)
  return Number.isFinite(raw) && raw > 0 ? raw : fallback
}

export function userDailyLimit(): number {
  return intEnv('FREE_USER_DAILY_LIMIT', 100)
}

export function guestHourlyLimit(): number {
  return intEnv('GUEST_HOURLY_LIMIT', 20)
}

const GUEST_ISSUE_DAILY_LIMIT = 5
const GUEST_TTL_MS = 24 * 60 * 60 * 1000

export function isFreeModel(modelId: string): boolean {
  const normalized = normalizeModelId(modelId)
  return MODEL_OPTIONS.some(
    (option) =>
      normalizeModelId(option.id) === normalized &&
      (option.id.includes(':free') || option.id === 'openrouter/free' || option.id === GUEST_MODEL),
  )
}

export function freeUserModels(): string[] {
  return MODEL_OPTIONS.filter(
    (option) => option.id.includes(':free') || option.id === 'openrouter/free' || option.id === GUEST_MODEL,
  ).map((option) => option.id)
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex')
}

function generateToken(scope: FreeTokenScope): string {
  return `bag_${scope === 'guest' ? 'guest' : 'live'}_${crypto.randomBytes(24).toString('hex')}`
}

function tokenPrefix(token: string): string {
  return token.slice(0, 16)
}

type QueryFn = <TResult = Record<string, unknown>[]>(
  strings: TemplateStringsArray,
  ...params: unknown[]
) => Promise<TResult>

let cachedSql: QueryFn | null = null

function getSql(): QueryFn | null {
  if (cachedSql) return cachedSql
  const url = process.env.DATABASE_URL
  if (!url) return null
  try {
    cachedSql = neon(url) as unknown as QueryFn
    return cachedSql
  } catch {
    return null
  }
}

let freeSchemaReady = false
let freeSchemaRetryAfter = 0

export async function ensureFreeTables(): Promise<boolean> {
  if (freeSchemaReady) return true
  if (Date.now() < freeSchemaRetryAfter) return false
  const sql = getSql()
  if (!sql) return false
  try {
    await sql`
      CREATE TABLE IF NOT EXISTS bag_app_tokens (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        prefix TEXT NOT NULL,
        scope TEXT NOT NULL,
        user_id TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        ip TEXT NOT NULL DEFAULT '',
        expires_at TIMESTAMPTZ,
        revoked_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_used_at TIMESTAMPTZ
      )
    `
    await sql`
      CREATE TABLE IF NOT EXISTS bag_free_usage (
        bucket TEXT PRIMARY KEY,
        count INTEGER NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `
    freeSchemaReady = true
    return true
  } catch {
    freeSchemaRetryAfter = Date.now() + 30000
    return false
  }
}

/** Increment a usage bucket; returns false when `limit` is exceeded.
 * Fails closed when DATABASE_URL is configured but the DB is unreachable;
 * fails open only when no database is configured at all (local dev). */
async function consumeBucket(bucket: string, limit: number): Promise<boolean> {
  const dbConfigured = Boolean(process.env.DATABASE_URL?.trim())
  if (!(await ensureFreeTables())) return !dbConfigured
  const sql = getSql()
  if (!sql) return !dbConfigured
  const rows = await sql<{ count: number }[]>`
    INSERT INTO bag_free_usage (bucket, count, updated_at)
    VALUES (${bucket}, 1, now())
    ON CONFLICT (bucket)
    DO UPDATE SET count = bag_free_usage.count + 1, updated_at = now()
    RETURNING count
  `
  return Number(rows[0]?.count ?? 0) <= limit
}

function dayBucket(): string {
  return new Date().toISOString().slice(0, 10)
}

function hourBucket(): string {
  return new Date().toISOString().slice(0, 13)
}

export async function consumeUserQuota(userId: string): Promise<boolean> {
  return consumeBucket(`u:${userId}:${dayBucket()}`, userDailyLimit())
}

export async function consumeGuestQuota(ip: string | null): Promise<boolean> {
  return consumeBucket(`g:${ip ?? 'anon'}:${hourBucket()}`, guestHourlyLimit())
}

/** Meter server-key endpoints (STT/TTS): separate per-caller daily buckets. */
export async function consumeServiceQuota(scope: string, callerKey: string, limit = 20): Promise<boolean> {
  return consumeBucket(`svc:${scope}:${callerKey}:${dayBucket()}`, limit)
}

export type IssueTokenResult = {
  token: string
  prefix: string
  created: boolean
  expiresAt: string | null
}

/** Get-or-create (or rotate) the long-lived token for a signed-in user. */
export async function issueUserToken(
  user: { id: string; email: string },
  rotate = false,
): Promise<IssueTokenResult | null> {
  if (!(await ensureFreeTables())) return null
  const sql = getSql()
  if (!sql) return null

  if (!rotate) {
    const existing = await sql<{ prefix: string }[]>`
      SELECT prefix FROM bag_app_tokens
      WHERE scope = 'user' AND user_id = ${user.id} AND revoked_at IS NULL
      LIMIT 1
    `
    if (existing[0]) {
      return { token: '', prefix: existing[0].prefix, created: false, expiresAt: null }
    }
  }

  await sql`
    UPDATE bag_app_tokens SET revoked_at = now()
    WHERE scope = 'user' AND user_id = ${user.id} AND revoked_at IS NULL
  `
  const token = generateToken('user')
  await sql`
    INSERT INTO bag_app_tokens (id, token_hash, prefix, scope, user_id, email)
    VALUES (${crypto.randomUUID()}, ${hashToken(token)}, ${tokenPrefix(token)}, 'user', ${user.id}, ${user.email})
  `
  return { token, prefix: tokenPrefix(token), created: true, expiresAt: null }
}

/** Issue a short-lived guest token scoped to GUEST_MODEL, capped per IP per day. */
export async function issueGuestToken(ip: string | null): Promise<IssueTokenResult | null> {
  if (!(await ensureFreeTables())) return null
  const sql = getSql()
  if (!sql) return null

  const allowed = await consumeBucket(`gi:${ip ?? 'anon'}:${dayBucket()}`, GUEST_ISSUE_DAILY_LIMIT)
  if (!allowed) return null

  const token = generateToken('guest')
  const expiresAt = new Date(Date.now() + GUEST_TTL_MS)
  await sql`
    INSERT INTO bag_app_tokens (id, token_hash, prefix, scope, user_id, email, ip, expires_at)
    VALUES (
      ${crypto.randomUUID()}, ${hashToken(token)}, ${tokenPrefix(token)}, 'guest', '', '', ${ip ?? ''},
      ${expiresAt.toISOString()}
    )
  `
  return { token, prefix: tokenPrefix(token), created: true, expiresAt: expiresAt.toISOString() }
}

export async function verifyFreeToken(token: string): Promise<FreeTokenRecord | null> {
  if (!token || !(await ensureFreeTables())) return null
  const sql = getSql()
  if (!sql) return null
  const rows = await sql<Array<Record<string, unknown>>>`
    SELECT id, scope, user_id, email, prefix, expires_at, created_at, last_used_at, revoked_at
    FROM bag_app_tokens
    WHERE token_hash = ${hashToken(token)}
    LIMIT 1
  `
  const row = rows[0]
  if (!row || row.revoked_at) return null
  if (row.expires_at && new Date(String(row.expires_at)) < new Date()) return null
  await sql`
    UPDATE bag_app_tokens SET last_used_at = now() WHERE id = ${String(row.id)}
  `.catch(() => undefined)
  return {
    id: String(row.id),
    scope: row.scope === 'guest' ? 'guest' : 'user',
    userId: String(row.user_id ?? ''),
    email: String(row.email ?? ''),
    prefix: String(row.prefix ?? ''),
    expiresAt: row.expires_at ? String(row.expires_at) : null,
    createdAt: String(row.created_at ?? ''),
    lastUsedAt: row.last_used_at ? String(row.last_used_at) : null,
    revokedAt: null,
  }
}

export function tokenAllowsModel(record: FreeTokenRecord, modelId: string): boolean {
  const normalized = normalizeModelId(modelId)
  if (record.scope === 'guest') {
    return normalized === normalizeModelId(GUEST_MODEL)
  }
  return isFreeModel(normalized)
}

export async function revokeFreeToken(id: string): Promise<boolean> {
  if (!(await ensureFreeTables())) return false
  const sql = getSql()
  if (!sql) return false
  await sql`
    UPDATE bag_app_tokens SET revoked_at = now()
    WHERE id = ${id} AND revoked_at IS NULL
  `
  return true
}

export type AdminFreeToken = FreeTokenRecord & { usageToday: number }

export async function listFreeTokens(limit = 100): Promise<AdminFreeToken[]> {
  if (!(await ensureFreeTables())) return []
  const sql = getSql()
  if (!sql) return []
  const rows = await sql<Array<Record<string, unknown>>>`
    SELECT id, scope, user_id, email, prefix, expires_at, created_at, last_used_at, revoked_at
    FROM bag_app_tokens
    ORDER BY created_at DESC
    LIMIT ${limit}
  `
  const today = dayBucket()
  const usageRows = await sql<{ bucket: string; count: number }[]>`
    SELECT bucket, count FROM bag_free_usage WHERE bucket LIKE ${`%:${today}`}
  `
  const usage = new Map(usageRows.map((r) => [r.bucket, Number(r.count)]))
  return rows.map((row) => ({
    id: String(row.id),
    scope: row.scope === 'guest' ? 'guest' : 'user',
    userId: String(row.user_id ?? ''),
    email: String(row.email ?? ''),
    prefix: String(row.prefix ?? ''),
    expiresAt: row.expires_at ? String(row.expires_at) : null,
    createdAt: String(row.created_at ?? ''),
    lastUsedAt: row.last_used_at ? String(row.last_used_at) : null,
    revokedAt: row.revoked_at ? String(row.revoked_at) : null,
    usageToday: row.scope === 'user' ? usage.get(`u:${String(row.user_id ?? '')}:${today}`) ?? 0 : 0,
  }))
}

export { clientIpFromRequest } from '@/lib/client-ip'

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
   Usage visibility — lets each user see their own free-tier consumption.
   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

export type FreeUsageSummary = {
  scope: 'user' | 'guest'
  enabled: boolean
  period: 'day' | 'hour'
  limit: number
  used: number
  remaining: number
  resetsAt: string
  models: string[]
  storageAvailable: boolean
}

function nextUtcBoundary(hourly: boolean): string {
  const now = new Date()
  const next = hourly
    ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours() + 1))
    : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1))
  return next.toISOString()
}

async function readUsageBucket(bucket: string): Promise<number | null> {
  if (!(await ensureFreeTables())) return null
  const sql = getSql()
  if (!sql) return null
  try {
    const rows = await sql<{ count: number }[]>`
      SELECT count FROM bag_free_usage WHERE bucket = ${bucket}
    `
    return Number(rows[0]?.count ?? 0)
  } catch {
    return null
  }
}

/** Free-tier usage for a signed-in user (daily bucket shared by chat + agent). */
export async function getUserFreeUsage(userId: string): Promise<FreeUsageSummary> {
  const limit = userDailyLimit()
  const used = await readUsageBucket(`u:${userId}:${dayBucket()}`)
  return {
    scope: 'user',
    enabled: freeModelsEnabled(),
    period: 'day',
    limit,
    used: used ?? 0,
    remaining: Math.max(0, limit - (used ?? 0)),
    resetsAt: nextUtcBoundary(false),
    models: freeUserModels(),
    storageAvailable: used !== null,
  }
}

/** Free-tier usage for a guest preview (hourly bucket per IP). */
export async function getGuestFreeUsage(ip: string | null): Promise<FreeUsageSummary> {
  const limit = guestHourlyLimit()
  const used = await readUsageBucket(`g:${ip ?? 'anon'}:${hourBucket()}`)
  return {
    scope: 'guest',
    enabled: freeModelsEnabled() && guestEnabled(),
    period: 'hour',
    limit,
    used: used ?? 0,
    remaining: Math.max(0, limit - (used ?? 0)),
    resetsAt: nextUtcBoundary(true),
    models: [GUEST_MODEL],
    storageAvailable: used !== null,
  }
}
