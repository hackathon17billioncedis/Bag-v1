import crypto from 'crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getUserSettings } from '@/lib/persistence'
import { openSecret, sealSecret } from '@/lib/secret-box'

/**
 * Short-lived, single-use handles for BYOK provider keys.
 *
 * The browser never receives a saved API key: it asks POST /api/agent/key for
 * a handle, passes that handle to the local Agent service, and the Agent
 * service redeems it once through POST /api/agent/resolve-key. Handles expire
 * in 5 minutes and the encrypted key is stored only in a local SQLite file.
 */

const HANDLE_TTL_MS = 5 * 60 * 1000
const HANDLE_PREFIX = 'bagkey_'

type SqliteStatement = {
  all: (...params: unknown[]) => unknown[]
  get: (...params: unknown[]) => unknown
  run: (...params: unknown[]) => { changes: number | bigint }
}

type SqliteDatabase = {
  exec: (sql: string) => void
  prepare: (sql: string) => SqliteStatement
}

type GlobalWithHandleDb = typeof globalThis & {
  __bagKeyHandleDb?: SqliteDatabase | null
}

const globalStore = globalThis as GlobalWithHandleDb

function handleDb(): SqliteDatabase | null {
  if (globalStore.__bagKeyHandleDb !== undefined) return globalStore.__bagKeyHandleDb
  try {
    const getBuiltin = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule
    const sqlite = getBuiltin?.('node:sqlite') as
      | { DatabaseSync: new (path: string) => SqliteDatabase }
      | undefined
    if (!sqlite?.DatabaseSync) {
      globalStore.__bagKeyHandleDb = null
      return null
    }
    const filePath =
      process.env.AGENT_KEYS_SQLITE_PATH?.trim() ||
      path.join(process.cwd(), 'data', 'agent-keys.sqlite')
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    const db = new sqlite.DatabaseSync(filePath)
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS key_handles (
        handle TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        sealed_key TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `)
    globalStore.__bagKeyHandleDb = db
    return db
  } catch {
    globalStore.__bagKeyHandleDb = null
    return null
  }
}

export function isKeyHandle(value: string): boolean {
  return typeof value === 'string' && value.startsWith(HANDLE_PREFIX)
}

const PROVIDER_SETTING_KEYS: Record<string, string> = {
  openrouter: 'apiKeyOpenRouter',
  nvidia: 'apiKeyNvidia',
  openai: 'apiKeyOpenAI',
}

export function settingKeyForProvider(provider: string): string | null {
  return PROVIDER_SETTING_KEYS[provider] ?? null
}

export async function issueAgentKeyHandle(
  userId: string,
  provider: string,
): Promise<{ handle: string; expiresAt: string } | null> {
  const settingKey = settingKeyForProvider(provider)
  if (!settingKey) return null
  const db = handleDb()
  if (!db) return null
  const { settings } = await getUserSettings(userId)
  const plain = settings[settingKey]?.trim() || ''
  if (!plain) return null
  try {
    const handle = HANDLE_PREFIX + crypto.randomBytes(24).toString('base64url')
    const expiresAt = Date.now() + HANDLE_TTL_MS
    db.prepare('DELETE FROM key_handles WHERE expires_at < ?').run(Date.now())
    db.prepare('INSERT INTO key_handles (handle, user_id, sealed_key, expires_at) VALUES (?, ?, ?, ?)')
      .run(handle, userId, sealSecret(plain), expiresAt)
    return { handle, expiresAt: new Date(expiresAt).toISOString() }
  } catch {
    return null
  }
}

export function consumeAgentKeyHandle(handle: string): string | null {
  if (!isKeyHandle(handle)) return null
  const db = handleDb()
  if (!db) return null
  const row = db.prepare('SELECT user_id, sealed_key, expires_at FROM key_handles WHERE handle = ?')
    .get(handle) as { user_id: string; sealed_key: string; expires_at: number } | undefined
  db.prepare('DELETE FROM key_handles WHERE handle = ?').run(handle)
  if (!row || Number(row.expires_at) < Date.now()) return null
  return openSecret(String(row.sealed_key)) || null
}
