import fs from 'node:fs'
import path from 'node:path'
import { neon } from '@neondatabase/serverless'

/**
 * Saved memories ("what Bag-v2 remembers about you") live in a local SQLite
 * database — the desktop app's own store — while accounts, threads, messages,
 * settings, tokens and everything else stay in Neon.
 *
 * Uses Node's built-in `node:sqlite` (no native dependency). The database file
 * defaults to `<cwd>/data/memories.sqlite` and can be moved with
 * MEMORY_SQLITE_PATH. Existing memories from the old Neon `bag_memory` table
 * are imported lazily the first time a user's memories are read.
 */

export type MemoryItem = {
  id: string
  text: string
  createdAt: string
  sourceChatId: string
}

type MemoryRow = {
  id: string
  text: string
  created_at: string
  source_chat_id: string
}

type SqliteStatement = {
  all: (...params: unknown[]) => unknown[]
  get: (...params: unknown[]) => unknown
  run: (...params: unknown[]) => { changes: number | bigint }
}

type SqliteDatabase = {
  exec: (sql: string) => void
  prepare: (sql: string) => SqliteStatement
}

const MAX_MEMORIES_PER_USER = 25

type GlobalWithMemoryDb = typeof globalThis & {
  __bagMemoryDb?: SqliteDatabase | null
  __bagMemoryDbPath?: string
  __bagMemoryMigrations?: Set<string>
}

const globalStore = globalThis as GlobalWithMemoryDb

function memoryDbPath(): string {
  return process.env.MEMORY_SQLITE_PATH?.trim() || path.join(process.cwd(), 'data', 'memories.sqlite')
}

function openDatabase(filePath: string): SqliteDatabase | null {
  try {
    const getBuiltin = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule
    const sqlite = getBuiltin?.('node:sqlite') as
      | { DatabaseSync: new (path: string) => SqliteDatabase }
      | undefined
    if (!sqlite?.DatabaseSync) {
      return null
    }
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    const db = new sqlite.DatabaseSync(filePath)
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL,
        source_chat_id TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_memories_user ON memories(user_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS memory_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `)
    return db
  } catch {
    return null
  }
}

function getDb(): SqliteDatabase | null {
  const wanted = memoryDbPath()
  if (globalStore.__bagMemoryDb && globalStore.__bagMemoryDbPath === wanted) {
    return globalStore.__bagMemoryDb
  }
  const db = openDatabase(wanted)
  globalStore.__bagMemoryDb = db
  globalStore.__bagMemoryDbPath = wanted
  return db
}

function migrationSet(): Set<string> {
  if (!globalStore.__bagMemoryMigrations) {
    globalStore.__bagMemoryMigrations = new Set()
  }
  return globalStore.__bagMemoryMigrations
}

/** Best-effort one-time import of the legacy Neon `bag_memory` JSON rows. */
async function migrateLegacyMemories(db: SqliteDatabase, userId: string) {
  const metaKey = `migrated:${userId}`
  try {
    const done = db.prepare('SELECT value FROM memory_meta WHERE key = ?').get(metaKey)
    if (done) return
  } catch {
    return
  }

  const attemptKey = `${memoryDbPath()}::${userId}`
  const attempted = migrationSet()
  if (attempted.has(attemptKey)) return
  attempted.add(attemptKey)

  const url = process.env.DATABASE_URL
  if (url) {
    try {
      const sql = neon(url) as unknown as <T>(
        strings: TemplateStringsArray,
        ...params: unknown[]
      ) => Promise<T>
      const rows = await sql<Array<{ items: unknown }>>`
        SELECT items FROM bag_memory WHERE user_id = ${userId}
      `
      const raw = rows[0]?.items
      if (Array.isArray(raw)) {
        const insert = db.prepare(
          `INSERT OR IGNORE INTO memories (id, user_id, text, created_at, source_chat_id)
           VALUES (?, ?, ?, ?, ?)`,
        )
        for (const entry of raw) {
          if (!entry || typeof entry !== 'object') continue
          const parsed = entry as Partial<MemoryItem>
          if (typeof parsed.id !== 'string' || typeof parsed.text !== 'string') continue
          insert.run(
            parsed.id,
            userId,
            parsed.text,
            typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date().toISOString(),
            typeof parsed.sourceChatId === 'string' ? parsed.sourceChatId : '',
          )
        }
      }
    } catch {
      // Keep going with whatever is already in SQLite; retry on next process start.
      attempted.delete(attemptKey)
      return
    }
  }

  try {
    db.prepare(
      `INSERT INTO memory_meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(metaKey, new Date().toISOString())
  } catch {
    // Ignore — migration will simply be re-checked later.
  }
}

export async function getUserMemory(
  userId: string,
): Promise<{ storageAvailable: boolean; items: MemoryItem[] }> {
  const db = getDb()
  if (!db) {
    return { storageAvailable: false, items: [] }
  }

  try {
    await migrateLegacyMemories(db, userId)
    const rows = db
      .prepare(
        `SELECT id, text, created_at, source_chat_id
         FROM memories
         WHERE user_id = ?
         ORDER BY created_at DESC, rowid DESC`,
      )
      .all(userId) as MemoryRow[]
    return {
      storageAvailable: true,
      items: rows.map((row) => ({
        id: row.id,
        text: row.text,
        createdAt: row.created_at,
        sourceChatId: row.source_chat_id ?? '',
      })),
    }
  } catch {
    return { storageAvailable: false, items: [] }
  }
}

export async function appendMemoryNote(
  userId: string,
  note: MemoryItem,
): Promise<{ storageAvailable: boolean }> {
  const db = getDb()
  if (!db) {
    return { storageAvailable: false }
  }

  try {
    await migrateLegacyMemories(db, userId)
    const normalized = note.text.trim().toLowerCase()

    const existing = db
      .prepare('SELECT id, text FROM memories WHERE user_id = ?')
      .all(userId) as Array<{ id: string; text: string }>
    const remove = db.prepare('DELETE FROM memories WHERE id = ? AND user_id = ?')
    for (const row of existing) {
      if (row.text.trim().toLowerCase() === normalized) {
        remove.run(row.id, userId)
      }
    }

    db.prepare(
      `INSERT OR REPLACE INTO memories (id, user_id, text, created_at, source_chat_id)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(
      note.id,
      userId,
      note.text,
      note.createdAt || new Date().toISOString(),
      note.sourceChatId ?? '',
    )

    const overflow = db
      .prepare(
        `SELECT id FROM memories WHERE user_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT -1 OFFSET ?`,
      )
      .all(userId, MAX_MEMORIES_PER_USER) as Array<{ id: string }>
    for (const row of overflow) {
      remove.run(row.id, userId)
    }

    return { storageAvailable: true }
  } catch {
    return { storageAvailable: false }
  }
}

export async function updateMemoryItem(
  userId: string,
  memoryId: string,
  newText: string,
): Promise<{ ok: boolean; error?: string }> {
  const db = getDb()
  if (!db) {
    return { ok: false, error: 'Memory storage unavailable.' }
  }

  try {
    const result = db
      .prepare('UPDATE memories SET text = ? WHERE id = ? AND user_id = ?')
      .run(newText, memoryId, userId)
    if (Number(result.changes) === 0) {
      return { ok: false, error: 'Memory item not found.' }
    }
    return { ok: true }
  } catch {
    return { ok: false, error: 'Failed to update memory item.' }
  }
}

export async function deleteMemoryItem(
  userId: string,
  memoryId: string,
): Promise<{ ok: boolean; error?: string }> {
  const db = getDb()
  if (!db) {
    return { ok: false, error: 'Memory storage unavailable.' }
  }

  try {
    const result = db
      .prepare('DELETE FROM memories WHERE id = ? AND user_id = ?')
      .run(memoryId, userId)
    if (Number(result.changes) === 0) {
      return { ok: false, error: 'Memory item not found.' }
    }
    return { ok: true }
  } catch {
    return { ok: false, error: 'Failed to delete memory item.' }
  }
}
