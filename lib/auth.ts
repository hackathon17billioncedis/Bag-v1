import { jwtVerify, SignJWT } from 'jose'
import crypto from 'crypto'
import { neon } from '@neondatabase/serverless'

export type SessionUser = {
  id: string
  email: string
  name: string
  picture: string | null
}

export const AUTH_COOKIE_NAME = 'bag-v1-session'
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60
const SESSION_ISSUER = 'bag-v1'
const SESSION_AUDIENCE = 'bag-v1-web'

type CookieResponse = {
  cookies: {
    set: (
      name: string,
      value: string,
      options: {
        httpOnly: boolean
        sameSite: 'lax'
        secure: boolean
        path: string
        maxAge: number
      },
    ) => unknown
  }
}

function secureCookie(): boolean {
  const configured = process.env.SITE_URL || process.env.APP_URL || ''
  if (configured) return /^https:\/\//i.test(configured)
  return process.env.NODE_ENV === 'production'
}

export function setSessionCookie(response: CookieResponse, token: string): void {
  response.cookies.set(AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookie(),
    path: '/',
    maxAge: SESSION_MAX_AGE_SECONDS,
  })
}

export function clearSessionCookie(response: CookieResponse): void {
  response.cookies.set(AUTH_COOKIE_NAME, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookie(),
    path: '/',
    maxAge: 0,
  })
}

function getAuthSecret() {
  const secret = process.env.AUTH_SECRET
  if (!secret) {
    throw new Error('AUTH_SECRET is not configured.')
  }

  return secret
}

function parseCookieHeader(cookieHeader: string | null) {
  if (!cookieHeader) {
    return new Map<string, string>()
  }

  return new Map(
    cookieHeader
      .split(';')
      .map((pair) => pair.trim())
      .filter(Boolean)
      .map((pair) => {
        const separatorIndex = pair.indexOf('=')
        if (separatorIndex === -1) {
          return [pair, '']
        }

        const key = pair.slice(0, separatorIndex).trim()
        const value = pair.slice(separatorIndex + 1).trim()
        return [key, decodeURIComponent(value)]
      }),
  )
}

export function getSessionCookieValue(cookieHeader: string | null) {
  return parseCookieHeader(cookieHeader).get(AUTH_COOKIE_NAME) ?? ''
}

export async function createSessionToken(user: SessionUser) {
  const version = await getSessionVersion(user.id)
  return new SignJWT({
    email: user.email,
    name: user.name,
    picture: user.picture,
    jti: crypto.randomUUID(),
    ver: version,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(SESSION_ISSUER)
    .setAudience(SESSION_AUDIENCE)
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_MAX_AGE_SECONDS}s`)
    .sign(new TextEncoder().encode(getAuthSecret()))
}

async function ensureSessionTables(): Promise<boolean> {
  const sql = await getSql()
  if (!sql) return false
  try {
    await sql`
      CREATE TABLE IF NOT EXISTS bag_session_revoked (
        jti TEXT PRIMARY KEY,
        revoked_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `
    await sql`
      CREATE TABLE IF NOT EXISTS bag_session_version (
        user_id TEXT PRIMARY KEY,
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `
    return true
  } catch {
    return false
  }
}

export async function getSessionVersion(userId: string): Promise<number> {
  const sql = await getSql()
  if (!sql) return 1
  try {
    await ensureSessionTables()
    const rows = await sql<{ version: string | number }[]>`
      SELECT version FROM bag_session_version WHERE user_id = ${userId}
    `
    return Number(rows[0]?.version ?? 1)
  } catch {
    return 1
  }
}

async function verifyJwt(token: string) {
  return jwtVerify(token, new TextEncoder().encode(getAuthSecret()), {
    issuer: SESSION_ISSUER,
    audience: SESSION_AUDIENCE,
  })
}

export async function revokeSessionToken(token: string): Promise<void> {
  const sql = await getSql()
  if (!sql || !token) return
  try {
    const { payload } = await verifyJwt(token)
    if (!payload.jti) return
    await ensureSessionTables()
    await sql`
      INSERT INTO bag_session_revoked (jti) VALUES (${String(payload.jti)})
      ON CONFLICT (jti) DO NOTHING
    `
  } catch {
    // Invalid or expired token: nothing to revoke.
  }
}

export async function revokeAllUserSessions(userId: string): Promise<void> {
  const sql = await getSql()
  if (!sql) return
  try {
    await ensureSessionTables()
    await sql`
      INSERT INTO bag_session_version (user_id, version, updated_at)
      VALUES (${userId}, 2, now())
      ON CONFLICT (user_id)
      DO UPDATE SET version = bag_session_version.version + 1, updated_at = now()
    `
  } catch {
    // Ignore revocation errors; logout still clears the browser cookie.
  }
}

/** Deterministic user id per email so history survives every sign-in method. */
export function deriveUserId(email: string): string {
  const digest = crypto.createHash('sha256').update(email.trim().toLowerCase()).digest('hex')
  return `user_${digest.slice(0, 16)}`
}

const PASSWORD_SCHEME = 'scrypt'

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex')
  const derived = crypto.scryptSync(password, salt, 64).toString('hex')
  return `${PASSWORD_SCHEME}$${salt}$${derived}`
}

export function verifyPasswordHash(password: string, stored: string): boolean {
  const parts = stored.split('$')
  if (parts.length !== 3 || parts[0] !== PASSWORD_SCHEME) {
    return false
  }
  const [, salt, hash] = parts
  if (!salt || !hash) {
    return false
  }
  try {
    const expected = Buffer.from(hash, 'hex')
    const actual = crypto.scryptSync(password, salt, 64)
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual)
  } catch {
    return false
  }
}

export async function ensurePasswordTable(): Promise<boolean> {
  const sql = await getSql()
  if (!sql) {
    return false
  }
  try {
    await sql`
      CREATE TABLE IF NOT EXISTS bag_user_password (
        email TEXT PRIMARY KEY,
        password_hash TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `
    return true
  } catch {
    return false
  }
}

export async function setUserPassword(email: string, password: string): Promise<boolean> {
  const sql = await getSql()
  if (!sql) {
    throw new Error('Database is not configured.')
  }
  await ensurePasswordTable()
  const passwordHash = hashPassword(password)
  const normalized = email.trim().toLowerCase()
  await sql`
    INSERT INTO bag_user_password (email, password_hash, updated_at)
    VALUES (${normalized}, ${passwordHash}, now())
    ON CONFLICT (email)
    DO UPDATE SET password_hash = EXCLUDED.password_hash, updated_at = now()
  `
  return true
}

export async function verifyUserPassword(email: string, password: string): Promise<boolean> {
  const sql = await getSql()
  if (!sql) {
    throw new Error('Database is not configured.')
  }
  await ensurePasswordTable()
  const normalized = email.trim().toLowerCase()
  const rows = await sql<{ password_hash: string }[]>`
    SELECT password_hash FROM bag_user_password WHERE email = ${normalized}
  `
  const stored = rows[0]?.password_hash
  if (!stored) {
    return false
  }
  return verifyPasswordHash(password, stored)
}

export async function hasUserPassword(email: string): Promise<boolean> {
  const sql = await getSql()
  if (!sql) {
    throw new Error('Database is not configured.')
  }
  await ensurePasswordTable()
  const normalized = email.trim().toLowerCase()
  const rows = await sql<{ email: string }[]>`
    SELECT email FROM bag_user_password WHERE email = ${normalized}
  `
  return rows.length > 0
}

/**
 * Per-email/IP attempt limiter for password endpoints, sharing the OTP
 * rate table. Increments on every call; returns false once the hourly
 * cap is exceeded. Fails open when no database is configured.
 */
export async function consumeRateLimitKey(key: string, max: number, windowMs: number): Promise<{
  allowed: boolean
  remaining: number
  resetAt: Date
  retryAfterSeconds: number
}> {
  const fallback = {
    allowed: true,
    remaining: max,
    resetAt: new Date(Date.now() + windowMs),
    retryAfterSeconds: 0,
  }
  await ensureAuthTables()
  const sql = await getSql()
  if (!sql) return fallback

  const now = new Date()
  const windowStart = new Date(now.getTime() - windowMs)
  const rows = await sql<{ count: string; window_start: Date }[]>`
    SELECT count, window_start FROM bag_otp_rate WHERE key = ${key}
  `
  const record = rows[0]
  const inWindow = record && record.window_start >= windowStart

  if (!inWindow) {
    await sql`
      DELETE FROM bag_otp_rate WHERE key = ${key} AND window_start < ${windowStart.toISOString()}
    `
    await sql`
      INSERT INTO bag_otp_rate (key, count, window_start, updated_at)
      VALUES (${key}, 1, ${now.toISOString()}, ${now.toISOString()})
      ON CONFLICT (key)
      DO UPDATE SET count = 1, window_start = ${now.toISOString()}, updated_at = ${now.toISOString()}
    `
    if (Math.random() < 0.01) {
      const stale = new Date(now.getTime() - 24 * 60 * 60000).toISOString()
      await sql`DELETE FROM bag_otp_rate WHERE window_start < ${stale}`.catch(() => undefined)
    }
    return { allowed: true, remaining: max - 1, resetAt: new Date(now.getTime() + windowMs), retryAfterSeconds: 0 }
  }

  const count = Number(record.count ?? 0)
  if (count >= max) {
    const resetAt = new Date(record.window_start.getTime() + windowMs)
    return {
      allowed: false,
      remaining: 0,
      resetAt,
      retryAfterSeconds: Math.max(1, Math.ceil((resetAt.getTime() - now.getTime()) / 1000)),
    }
  }

  await sql`
    UPDATE bag_otp_rate SET count = count + 1, updated_at = ${now.toISOString()} WHERE key = ${key}
  `
  return {
    allowed: true,
    remaining: max - count - 1,
    resetAt: new Date(record.window_start.getTime() + windowMs),
    retryAfterSeconds: 0,
  }
}

export async function checkPasswordRateLimit(
  email: string,
  ip: string | null,
  prefix = 'pw-login',
): Promise<boolean> {
  const key = `${prefix}:${email.trim().toLowerCase()}:${ip ?? 'anon'}`
  const max = prefix === 'pw-signup' ? 5 : 10
  const result = await consumeRateLimitKey(key, max, 60 * 60000)
  return result.allowed
}

export function generateOTP(): string {
  return crypto.randomInt(100000, 999999).toString()
}

export function hashOTP(otp: string, email = ''): string {
  const secret = process.env.AUTH_SECRET?.trim() || process.env.SETTINGS_ENCRYPTION_KEY?.trim() || 'bag-v2-local-otp-key'
  return crypto
    .createHmac('sha256', crypto.createHash('sha256').update(`bag-v2:otp:${secret}`).digest())
    .update(`${email.trim().toLowerCase()}:${otp}`)
    .digest('hex')
}

type QueryFn = <TResult = Record<string, unknown>[]>(
  strings: TemplateStringsArray,
  ...params: unknown[]
) => Promise<TResult>

let cachedSql: QueryFn | null = null

async function getSql(): Promise<QueryFn | null> {
  if (cachedSql) {
    return cachedSql
  }

  const url = process.env.DATABASE_URL
  if (!url) {
    return null
  }

  try {
    cachedSql = neon(url) as unknown as QueryFn
    return cachedSql
  } catch {
    return null
  }
}

/**
 * Ensure OTP and rate-limit tables exist. Idempotent — safe to call on every
 * cold start of a serverless function.
 */
let authSchemaReady: Promise<boolean> | null = null

export function ensureAuthTables(): Promise<boolean> {
  if (!authSchemaReady) {
    authSchemaReady = initializeAuthTables().then((ready) => { if (!ready) authSchemaReady = null; return ready })
  }
  return authSchemaReady
}

async function initializeAuthTables(): Promise<boolean> {
  const sql = await getSql()
  if (!sql) {
    return false
  }

  try {
    await sql`
      CREATE TABLE IF NOT EXISTS bag_otp (
        email TEXT PRIMARY KEY,
        hashed_otp TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `
    await sql`
      CREATE TABLE IF NOT EXISTS bag_otp_rate (
        key TEXT PRIMARY KEY,
        count INTEGER NOT NULL DEFAULT 0,
        window_start TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `
    return true
  } catch {
    return false
  }
}

const OTP_TTL_MINUTES = 10
const OTP_RESEND_COOLDOWN_SECONDS = 60
const OTP_RATE_LIMIT_WINDOW_MINUTES = 60
const OTP_RATE_LIMIT_MAX = 5

function rateLimitKey(email: string, ip: string | null) {
  return `otp:${email}:${ip ?? 'anon'}`
}

export async function storeOTP(email: string, hashedOtp: string): Promise<void> {
  await ensureAuthTables()
  const sql = await getSql()
  if (!sql) {
    return
  }

  const expirationTime = new Date()
  expirationTime.setMinutes(expirationTime.getMinutes() + OTP_TTL_MINUTES)

  await sql`
    INSERT INTO bag_otp (email, hashed_otp, expires_at)
    VALUES (${email.toLowerCase()}, ${hashedOtp}, ${expirationTime.toISOString()})
    ON CONFLICT (email)
    DO UPDATE SET hashed_otp = EXCLUDED.hashed_otp, expires_at = EXCLUDED.expires_at, created_at = now()
  `

  // Cleanup expired OTPs
  await sql`
    DELETE FROM bag_otp WHERE expires_at < now()
  `
}

export async function validateOTP(email: string, otp: string): Promise<boolean> {
  await ensureAuthTables()
  const sql = await getSql()
  if (!sql) {
    return false
  }

  const rows = await sql<{ hashed_otp: string; expires_at: Date }[]>`
    SELECT hashed_otp, expires_at
    FROM bag_otp
    WHERE email = ${email.toLowerCase()}
  `

  const record = rows[0]
  if (!record) {
    return false
  }

  if (record.expires_at < new Date()) {
    await sql`DELETE FROM bag_otp WHERE email = ${email.toLowerCase()}`
    return false
  }

  const isValid = record.hashed_otp === hashOTP(otp, email)

  if (isValid) {
    await sql`DELETE FROM bag_otp WHERE email = ${email.toLowerCase()}`
    await clearOtpVerifyRateLimit(email)
  }

  return isValid
}

const OTP_VERIFY_MAX_ATTEMPTS = 5

export async function checkOtpVerifyRateLimit(email: string): Promise<{
  allowed: boolean
  remaining: number
  retryAfterSeconds: number
}> {
  // Keyed by email only so rotating IPs cannot brute-force one account's code.
  const key = `otp-verify:${email.trim().toLowerCase()}`
  const result = await consumeRateLimitKey(key, OTP_VERIFY_MAX_ATTEMPTS, OTP_TTL_MINUTES * 60000)
  return {
    allowed: result.allowed,
    remaining: result.remaining,
    retryAfterSeconds: result.retryAfterSeconds,
  }
}

export async function clearOtpVerifyRateLimit(email: string): Promise<void> {
  const sql = await getSql()
  if (!sql) return
  const key = `otp-verify:${email.trim().toLowerCase()}`
  await sql`DELETE FROM bag_otp_rate WHERE key = ${key}`.catch(() => undefined)
}

/**
 * Check and increment the per-email/IP rate limiter for OTP sends.
 * Returns { allowed, remaining, resetAt }.
 */
export async function checkOtpRateLimit(email: string, ip: string | null): Promise<{
  allowed: boolean
  remaining: number
  resetAt: Date
}> {
  const result = await consumeRateLimitKey(
    rateLimitKey(email, ip),
    OTP_RATE_LIMIT_MAX,
    OTP_RATE_LIMIT_WINDOW_MINUTES * 60000,
  )
  return { allowed: result.allowed, remaining: result.remaining, resetAt: result.resetAt }
}

/**
 * Check if an email can resend an OTP (cooldown enforcement).
 */
export async function checkOtpResendCooldown(email: string): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  await ensureAuthTables()
  const sql = await getSql()
  if (!sql) {
    return { allowed: true, retryAfterSeconds: 0 }
  }

  const rows = await sql<{ created_at: Date }[]>`
    SELECT created_at
    FROM bag_otp
    WHERE email = ${email.toLowerCase()}
    ORDER BY created_at DESC
    LIMIT 1
  `

  const record = rows[0]
  if (!record) {
    return { allowed: true, retryAfterSeconds: 0 }
  }

  const elapsed = Date.now() - record.created_at.getTime()
  const cooldownMs = OTP_RESEND_COOLDOWN_SECONDS * 1000

  if (elapsed < cooldownMs) {
    return { allowed: false, retryAfterSeconds: Math.ceil((cooldownMs - elapsed) / 1000) }
  }

  return { allowed: true, retryAfterSeconds: 0 }
}

export async function getSessionUserFromRequest(request: Request) {
  const token = getSessionCookieValue(request.headers.get('cookie'))
  if (!token) {
    return null
  }

  try {
    const { payload } = await verifyJwt(token)

    const id = typeof payload.sub === 'string' ? payload.sub : ''
    const email = typeof payload.email === 'string' ? payload.email : ''
    const name = typeof payload.name === 'string' ? payload.name : email
    const picture = typeof payload.picture === 'string' ? payload.picture : null

    if (!id || !email) {
      return null
    }

    const sql = await getSql()
    if (sql) {
      await ensureSessionTables()
      if (payload.jti) {
        const revoked = await sql<{ jti: string }[]>`
          SELECT jti FROM bag_session_revoked WHERE jti = ${String(payload.jti)} LIMIT 1
        `
        if (revoked.length > 0) return null
      }
      const versionRows = await sql<{ version: string | number }[]>`
        SELECT version FROM bag_session_version WHERE user_id = ${id}
      `
      const currentVersion = Number(versionRows[0]?.version ?? 1)
      if (payload.ver !== undefined && Number(payload.ver) !== currentVersion) return null
    }

    return { id, email, name, picture }
  } catch {
    return null
  }
}
