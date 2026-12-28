import { neon } from '@neondatabase/serverless'
import { DEFAULT_MODEL } from '@/lib/models'
import { relevantHistory } from '@/lib/memory-context'

export type ChatRole = 'user' | 'assistant'

export type ChatEntry = {
  role: ChatRole
  content: string
  model: string
  timestamp: string
  userEmail?: string
}

export type ConversationThread = {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  messageCount: number
  lastMessageAt: string | null
  lastMessagePreview: string | null
  lastModel: string | null
  kind: 'chat' | 'agent'
  workspace: string
}

export type AgentRun = {
  prompt: string
  reply: string
  log: Array<{ tool: string; args: Record<string, unknown> }>
  status: string
  workspace: string
}

export type MemoryItem = {
  id: string
  text: string
  createdAt: string
  sourceChatId: string
}

type QueryFn = <TResult = Record<string, unknown>[]>(
  strings: TemplateStringsArray,
  ...params: unknown[]
) => Promise<TResult>

function isPlaceholderStorageValue(value: string | undefined) {
  if (!value) {
    return true
  }

  const normalized = value.trim().toLowerCase()
  return (
    normalized.length === 0 ||
    normalized.includes('your-database') ||
    normalized.includes('your-neon') ||
    normalized.includes('placeholder') ||
    normalized.includes('replace-me')
  )
}

let cachedSql: QueryFn | null = null

async function getSql(): Promise<QueryFn | null> {
  if (cachedSql) {
    return cachedSql
  }

  const url = process.env.DATABASE_URL
  if (!url || isPlaceholderStorageValue(url)) {
    return null
  }

  try {
    cachedSql = neon(url) as unknown as QueryFn
    return cachedSql
  } catch {
    return null
  }
}

export function normalizeTitle(input: string) {
  const cleaned = input
    .replace(/\s+/g, ' ')
    .replace(/[“”]/g, '"')
    .trim()

  if (!cleaned) {
    return 'New chat'
  }

  const words = cleaned.split(' ').slice(0, 6)
  const title = words.join(' ')
  return title.length > 42 ? `${title.slice(0, 39)}...` : title
}

type ThreadRow = {
  id: string
  user_id: string
  title: string
  created_at: Date
  updated_at: Date
  message_count: number
  last_message_at: Date | null
  last_message_preview: string | null
  last_model: string | null
  kind?: 'chat' | 'agent'
  workspace?: string | null
}

function threadFromRow(row: ThreadRow): ConversationThread {
  return {
    id: row.id,
    title: row.title,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    messageCount: Number(row.message_count ?? 0),
    lastMessageAt: row.last_message_at ? row.last_message_at.toISOString() : null,
    lastMessagePreview: row.last_message_preview,
    lastModel: row.last_model,
    kind: row.kind === 'agent' ? 'agent' : 'chat',
    workspace: row.workspace ?? '',
  }
}

async function ensureUser(sql: QueryFn, userId: string) {
  await sql`
    INSERT INTO bag_users (user_id)
    VALUES (${userId})
    ON CONFLICT (user_id) DO NOTHING
  `
}

async function setActiveThread(sql: QueryFn, userId: string, chatId: string) {
  await sql`
    INSERT INTO bag_user_meta (user_id, active_thread_id)
    VALUES (${userId}, ${chatId})
    ON CONFLICT (user_id)
    DO UPDATE SET active_thread_id = EXCLUDED.active_thread_id
  `
}

export async function listConversations(userId: string, search = '') {
  try {
    await ensureExtendedTables()
    const sql = await getSql()
    if (!sql) {
      return { storageAvailable: false, threads: [] as ConversationThread[], activeChatId: '' }
    }

    const [threadRows, metaRows] = await Promise.all([
      sql<ThreadRow[]>`
        SELECT id, user_id, title, created_at, updated_at, message_count,
               last_message_at, last_message_preview, last_model, kind, workspace
        FROM bag_threads
        WHERE user_id = ${userId} AND deleted_at IS NULL
          AND (${search} = '' OR strpos(lower(title), lower(${search})) > 0 OR EXISTS (
            SELECT 1 FROM bag_messages m
            WHERE m.thread_id = bag_threads.id AND m.user_id = ${userId}
              AND strpos(lower(m.content), lower(${search})) > 0
          ))
        ORDER BY updated_at DESC
      `,
      sql<{ active_thread_id: string | null }[]>`
        SELECT m.active_thread_id
        FROM bag_user_meta m JOIN bag_threads t ON t.id = m.active_thread_id AND t.user_id = m.user_id
        WHERE m.user_id = ${userId} AND t.deleted_at IS NULL
      `,
    ])

    const threads = threadRows.map(threadFromRow)
    const activeChatId = metaRows[0]?.active_thread_id ?? ''

    return { storageAvailable: true, threads, activeChatId }
  } catch {
    return { storageAvailable: false, threads: [] as ConversationThread[], activeChatId: '' }
  }
}

export async function createConversationThread(
  userId: string,
  chatId: string,
  title: string,
  model: string = DEFAULT_MODEL,
  kind: 'chat' | 'agent' = 'chat',
  workspace = '',
) {
  try {
    if (!await ensureExtendedTables()) return { storageAvailable: false }
    const sql = await getSql()
    if (!sql) {
      return { storageAvailable: false }
    }

    const now = new Date()
    const thread: ConversationThread = {
      id: chatId,
      title,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      messageCount: 0,
      lastMessageAt: null,
      lastMessagePreview: null,
      lastModel: model,
      kind,
      workspace,
    }

    await sql`
      INSERT INTO bag_threads (
        id, user_id, title, created_at, updated_at,
        message_count, last_message_at, last_message_preview, last_model, kind, workspace
      )
      VALUES (
        ${chatId}, ${userId}, ${title}, ${now}, ${now},
        0, NULL, NULL, ${model}, ${kind}, ${workspace}
      )
      ON CONFLICT (id) DO NOTHING
    `
    await ensureUser(sql, userId)
    await setActiveThread(sql, userId, chatId)

    const saved = await sql<ThreadRow[]>`
      SELECT id, user_id, title, created_at, updated_at,
             message_count, last_message_at, last_message_preview, last_model, kind, workspace
      FROM bag_threads
      WHERE id = ${chatId}
    `

    const createdThread: ConversationThread = {
      ...thread,
      ...(saved[0] ? threadFromRow(saved[0]) : null),
    }
    return { storageAvailable: true, thread: createdThread }
  } catch {
    return { storageAvailable: false }
  }
}

export async function appendConversationEntry(userId: string, chatId: string, entry: ChatEntry) {
  try {
    const sql = await getSql()
    if (!sql) {
      return { storageAvailable: false }
    }

    const timestamp = entry.timestamp || new Date().toISOString()

    await sql`
      INSERT INTO bag_messages (
        thread_id, user_id, role, content, model, message_time, user_email
      )
      VALUES (
        ${chatId}, ${userId}, ${entry.role}, ${entry.content}, ${entry.model},
        ${timestamp}::timestamptz, ${entry.userEmail ?? null}
      )
    `
    await ensureUser(sql, userId)

    const firstUserMessage = await sql<{ content: string }[]>`
      SELECT content
      FROM bag_messages
      WHERE thread_id = ${chatId} AND user_id = ${userId} AND role = 'user'
      ORDER BY id ASC
      LIMIT 1
    `
    const firstText = firstUserMessage[0]?.content ?? ''

    const threadRaw = await sql<ThreadRow[]>`
      SELECT id, user_id, title, created_at, updated_at,
             message_count, last_message_at, last_message_preview, last_model
      FROM bag_threads
      WHERE id = ${chatId}
    `
    const existingThread = threadRaw[0] ? threadFromRow(threadRaw[0]) : threadFromRow({
      id: chatId,
      user_id: userId,
      title: 'New chat',
      created_at: new Date(),
      updated_at: new Date(),
      message_count: 0,
      last_message_at: null,
      last_message_preview: null,
      last_model: entry.model,
    })

    const updatedThread: ConversationThread = {
      ...existingThread,
      title:
        existingThread.title === 'New chat' && entry.role === 'user'
          ? normalizeTitle(entry.content)
          : existingThread.title || normalizeTitle(firstText || entry.content),
      updatedAt: timestamp,
      messageCount: existingThread.messageCount + 1,
      lastMessageAt: timestamp,
      lastMessagePreview: entry.content.slice(0, 120),
      lastModel: entry.model,
    }

    await sql`
      UPDATE bag_threads
      SET title = ${updatedThread.title},
          updated_at = ${timestamp}::timestamptz,
          message_count = ${updatedThread.messageCount},
          last_message_at = ${timestamp}::timestamptz,
          last_message_preview = ${updatedThread.lastMessagePreview},
          last_model = ${updatedThread.lastModel}
      WHERE id = ${chatId}
    `
    await ensureUser(sql, userId)
    await setActiveThread(sql, userId, chatId)

    return { storageAvailable: true }
  } catch {
    return { storageAvailable: false }
  }
}

export async function appendImagePrompt(userId: string, prompt: string, model: string, userEmail?: string) {
  try {
    const sql = await getSql()
    if (!sql) {
      return { storageAvailable: false }
    }

    const now = new Date().toISOString()
    await ensureUser(sql, userId)
    await sql`
      INSERT INTO bag_images (user_id, prompt, model, user_email, created_at)
      VALUES (${userId}, ${prompt}, ${model}, ${userEmail ?? null}, ${now}::timestamptz)
    `

    return { storageAvailable: true, prompt, model, userEmail: userEmail ?? '', timestamp: now }
  } catch {
    return { storageAvailable: false }
  }
}

function parseEntries(rows: Array<{ role: string; content: string; model: string; message_time: Date; user_email: string | null }>): ChatEntry[] {
  return rows.map((row) => ({
    role: row.role === 'assistant' ? 'assistant' : 'user',
    content: row.content,
    model: typeof row.model === 'string' && row.model ? row.model : DEFAULT_MODEL,
    timestamp: row.message_time.toISOString(),
    userEmail: row.user_email ?? undefined,
  }))
}

export async function getConversationHistory(userId: string, chatId?: string) {
  try {
    const sql = await getSql()
    if (!sql) {
      return { storageAvailable: false, entries: [] as ChatEntry[] }
    }

    let activeChatId = chatId?.trim() || ''
    if (!activeChatId) {
      const meta = await sql<{ active_thread_id: string | null }[]>`
        SELECT active_thread_id
        FROM bag_user_meta
        WHERE user_id = ${userId}
      `
      activeChatId = meta[0]?.active_thread_id ?? ''
    }

    if (!activeChatId) {
      return { storageAvailable: true, entries: [] as ChatEntry[] }
    }

    const rows = await sql<Array<{
      role: string
      content: string
      model: string
      message_time: Date
      user_email: string | null
    }>>`
      SELECT role, content, model, message_time, user_email
      FROM bag_messages
      WHERE thread_id = ${activeChatId} AND user_id = ${userId}
      ORDER BY id ASC
    `

    return { storageAvailable: true, entries: parseEntries(rows) }
  } catch {
    return { storageAvailable: false, entries: [] as ChatEntry[] }
  }
}

export async function getUserMemory(userId: string) {
  try {
    const sql = await getSql()
    if (!sql) {
      return { storageAvailable: false, items: [] as MemoryItem[] }
    }

    const rows = await sql<{ items: unknown }[]>`
      SELECT items
      FROM bag_memory
      WHERE user_id = ${userId}
    `
    const raw = rows[0]?.items

    if (!Array.isArray(raw)) {
      return { storageAvailable: true, items: [] as MemoryItem[] }
    }

    const items = (raw as unknown[])
      .map((entry): MemoryItem | null => {
        if (!entry || typeof entry !== 'object') {
          return null
        }

        const parsed = entry as Partial<MemoryItem>
        if (typeof parsed.id !== 'string' || typeof parsed.text !== 'string') {
          return null
        }

        return {
          id: parsed.id,
          text: parsed.text,
          createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date().toISOString(),
          sourceChatId: typeof parsed.sourceChatId === 'string' ? parsed.sourceChatId : '',
        }
      })
      .filter((entry): entry is MemoryItem => Boolean(entry))
      .reverse()

    return { storageAvailable: true, items }
  } catch {
    return { storageAvailable: false, items: [] as MemoryItem[] }
  }
}

export async function getRelevantChatHistory(userId: string, chatId: string, query: string) {
  try {
    const sql = await getSql()
    if (!sql) return []
    await ensureExtendedTables()
    const rows = await sql<{ content: string }[]>`
      SELECT m.content FROM bag_messages m
      JOIN bag_threads t ON t.id = m.thread_id AND t.user_id = m.user_id
      WHERE m.user_id = ${userId} AND m.thread_id <> ${chatId}
        AND m.role = 'user' AND t.deleted_at IS NULL
      ORDER BY m.id DESC LIMIT 200
    `
    return relevantHistory(query, rows)
  } catch {
    return []
  }
}

export async function getAgentRuns(userId: string, chatId: string): Promise<AgentRun[] | null> {
  try {
    if (!await ensureExtendedTables()) return null
    const sql = await getSql()
    if (!sql) return null
    const threads = await sql<{ id: string }[]>`
      SELECT id FROM bag_threads WHERE id = ${chatId} AND user_id = ${userId}
        AND kind = 'agent' AND deleted_at IS NULL
    `
    if (!threads.length) return null
    const rows = await sql<{ run: AgentRun }[]>`
      SELECT run FROM bag_agent_runs WHERE thread_id = ${chatId} AND user_id = ${userId} ORDER BY id
    `
    return rows.map((row) => row.run)
  } catch {
    return null
  }
}

export async function saveAgentRun(userId: string, chatId: string, run: AgentRun, model: string) {
  try {
    const existing = await getAgentRuns(userId, chatId)
    const sql = await getSql()
    if (!sql || !existing) return false
    await sql`
      INSERT INTO bag_agent_runs (thread_id, user_id, run)
      VALUES (${chatId}, ${userId}, ${JSON.stringify(run)}::jsonb)
    `
    const timestamp = new Date().toISOString()
    const user = await appendConversationEntry(userId, chatId, { role: 'user', content: run.prompt, model, timestamp })
    const assistant = await appendConversationEntry(userId, chatId, { role: 'assistant', content: run.reply, model, timestamp })
    await sql`UPDATE bag_threads SET workspace = ${run.workspace} WHERE id = ${chatId} AND user_id = ${userId}`
    return user.storageAvailable && assistant.storageAvailable
  } catch {
    return false
  }
}

export async function appendMemoryNote(userId: string, note: MemoryItem) {
  try {
    const sql = await getSql()
    if (!sql) {
      return { storageAvailable: false }
    }

    const rows = await sql<{ items: unknown }[]>`
      SELECT items
      FROM bag_memory
      WHERE user_id = ${userId}
    `
    const raw = rows[0]?.items
    const existing = Array.isArray(raw) ? (raw as unknown[]) : []

    const deduped = existing.filter((entry) => {
      if (!entry || typeof entry !== 'object') {
        return true
      }

      const parsed = entry as Partial<MemoryItem>
      return parsed.text?.trim().toLowerCase() !== note.text.trim().toLowerCase()
    })

    const next = [...deduped, note].slice(-25)

    await sql`
      INSERT INTO bag_memory (user_id, items, updated_at)
      VALUES (${userId}, ${JSON.stringify(next)}::jsonb, now())
      ON CONFLICT (user_id)
      DO UPDATE SET items = EXCLUDED.items, updated_at = now()
    `

    return { storageAvailable: true }
  } catch {
    return { storageAvailable: false }
  }
}

export type AdminOverview = {
  storageAvailable: boolean
  stats: {
    chatCount: number
    imageCount: number
    userCount: number
    modelCounts: Record<string, number>
  }
  users: Array<{
    userId: string
    messageCount: number
    lastActivityAt: string | null
    lastModel: string | null
    lastEmail: string | null
  }>
}

type OverviewCountsRow = {
  chat_count: string
  image_count: string
  model_counts: Record<string, number> | null
}

export async function getAdminOverview(): Promise<AdminOverview> {
  try {
    const sql = await getSql()
    if (!sql) {
      return {
        storageAvailable: false,
        stats: { chatCount: 0, imageCount: 0, userCount: 0, modelCounts: {} },
        users: [],
      }
    }

    const [counts, userRows] = await Promise.all([
      sql<OverviewCountsRow[]>`
        SELECT
          (SELECT COUNT(*)::int FROM bag_messages)::text AS chat_count,
          (SELECT COUNT(*)::int FROM bag_images)::text AS image_count,
          COALESCE((
            SELECT jsonb_object_agg(model, total)::jsonb
            FROM (
              SELECT model, COUNT(*)::int AS total
              FROM (
                SELECT model FROM bag_messages
                UNION ALL
                SELECT model FROM bag_images
              ) all_models
              GROUP BY model
            ) agg
          ), '{}'::jsonb) AS model_counts
      `,
      sql<{ user_id: string }[]>`
        SELECT DISTINCT user_id
        FROM (
          SELECT user_id FROM bag_users
        ) u
        ORDER BY user_id ASC
      `,
    ])

    const chatCount = Number(counts[0]?.chat_count ?? 0)
    const imageCount = Number(counts[0]?.image_count ?? 0)
    const modelCountsRaw = counts[0]?.model_counts ?? {}

    const modelCounts: Record<string, number> = {}
    for (const [modelName, count] of Object.entries(modelCountsRaw)) {
      modelCounts[modelName] = Number(count)
    }

    const userIds = userRows.map((row) => row.user_id)

    const users = await Promise.all(
      userIds.map(async (currentUserId) => {
        const [agg] = await sql<Array<{
          count: string
          last_time: Date | null
          last_model: string | null
          last_email: string | null
        }>>`
          SELECT
            COUNT(*)::int::text AS count,
            MAX(message_time) AS last_time,
            (SELECT m2.model
             FROM bag_messages m2
             WHERE m2.user_id = ${currentUserId}
             ORDER BY m2.message_time DESC, m2.id DESC
             LIMIT 1) AS last_model,
            (SELECT m2.user_email
             FROM bag_messages m2
             WHERE m2.user_id = ${currentUserId}
               AND m2.user_email IS NOT NULL
             ORDER BY m2.message_time DESC, m2.id DESC
             LIMIT 1) AS last_email
          FROM bag_messages m
          WHERE m.user_id = ${currentUserId}
        `
        const messageCount = Number(agg?.count ?? 0)
        const lastActivityAt = agg?.last_time ? agg.last_time.toISOString() : null
        return {
          userId: currentUserId,
          messageCount,
          lastActivityAt,
          lastModel: agg?.last_model ?? null,
          lastEmail: agg?.last_email ?? null,
        }
      }),
    )

    users.sort((left, right) => {
      const leftTime = left.lastActivityAt ? Date.parse(left.lastActivityAt) : 0
      const rightTime = right.lastActivityAt ? Date.parse(right.lastActivityAt) : 0
      return rightTime - leftTime
    })

    return {
      storageAvailable: true,
      stats: {
        chatCount,
        imageCount,
        userCount: userIds.length,
        modelCounts,
      },
      users,
    }
  } catch {
    return {
      storageAvailable: false,
      stats: { chatCount: 0, imageCount: 0, userCount: 0, modelCounts: {} },
      users: [],
    }
  }
}

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
   Schema bootstrapping (idempotent)
   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

let _cachedSql: QueryFn | null = null

async function _getSql(): Promise<QueryFn | null> {
  if (_cachedSql) return _cachedSql
  const url = process.env.DATABASE_URL
  if (!url) return null
  try {
    _cachedSql = neon(url) as unknown as QueryFn
    return _cachedSql
  } catch {
    return null
  }
}

let schemaReady: Promise<boolean> | null = null

export function ensureExtendedTables(): Promise<boolean> {
  if (!schemaReady) {
    schemaReady = initializeExtendedTables().then((ready) => {
      if (!ready) schemaReady = null
      return ready
    })
  }
  return schemaReady
}

async function initializeExtendedTables(): Promise<boolean> {
  const sql = await _getSql()
  if (!sql) return false

  try {
    await sql`
      ALTER TABLE bag_threads ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ
    `
    await sql`ALTER TABLE bag_threads ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'chat'`
    await sql`ALTER TABLE bag_threads ADD COLUMN IF NOT EXISTS workspace TEXT NOT NULL DEFAULT ''`
    await sql`
      CREATE TABLE IF NOT EXISTS bag_agent_runs (
        id BIGSERIAL PRIMARY KEY,
        thread_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        run JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_bag_agent_runs_thread ON bag_agent_runs(user_id, thread_id, id)`
    await sql`
      ALTER TABLE bag_users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT false
    `
    await sql`
      CREATE TABLE IF NOT EXISTS bag_feedback (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        thread_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        message_index INTEGER NOT NULL,
        rating SMALLINT NOT NULL CHECK (rating IN (-1, 1)),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `
    await sql`
      CREATE TABLE IF NOT EXISTS bag_user_settings (
        user_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, key)
      )
    `
    await sql`
      CREATE INDEX IF NOT EXISTS idx_bag_feedback_thread ON bag_feedback(thread_id)
    `
    await sql`
      CREATE INDEX IF NOT EXISTS idx_bag_feedback_user ON bag_feedback(user_id)
    `
    return true
  } catch {
    return false
  }
}

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
   Feedback
   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

export type FeedbackEntry = {
  id: string
  threadId: string
  userId: string
  messageIndex: number
  rating: 1 | -1
  createdAt: string
}

export async function createFeedback(
  userId: string,
  threadId: string,
  messageIndex: number,
  rating: 1 | -1,
): Promise<{ ok: boolean; error?: string }> {
  await ensureExtendedTables()
  const sql = await _getSql()
  if (!sql) {
    return { ok: false, error: 'Storage unavailable.' }
  }

  try {
    await sql`
      INSERT INTO bag_feedback (thread_id, user_id, message_index, rating)
      VALUES (${threadId}, ${userId}, ${messageIndex}, ${rating})
    `
    return { ok: true }
  } catch {
    return { ok: false, error: 'Failed to save feedback.' }
  }
}

export async function getFeedback(
  userId: string,
  threadId?: string,
): Promise<{ entries: FeedbackEntry[]; error?: string }> {
  await ensureExtendedTables()
  const sql = await _getSql()
  if (!sql) {
    return { entries: [], error: 'Storage unavailable.' }
  }

  try {
    let entries
    if (threadId) {
      const rows = await sql<FeedbackEntryRow[]>`
        SELECT id, thread_id AS threadId, user_id AS userId, message_index AS messageIndex, rating, created_at AS createdAt
        FROM bag_feedback
        WHERE user_id = ${userId} AND thread_id = ${threadId}
        ORDER BY created_at DESC
      `
      entries = rows.map((r) => ({
        id: r.id,
        threadId: r.threadId,
        userId: r.userId,
        messageIndex: r.messageIndex,
        rating: r.rating as 1 | -1,
        createdAt: r.createdAt.toISOString(),
      }))
    } else {
      const rows = await sql<FeedbackEntryRow[]>`
        SELECT id, thread_id AS threadId, user_id AS userId, message_index AS messageIndex, rating, created_at AS createdAt
        FROM bag_feedback
        WHERE user_id = ${userId}
        ORDER BY created_at DESC
      `
      entries = rows.map((r) => ({
        id: r.id,
        threadId: r.threadId,
        userId: r.userId,
        messageIndex: r.messageIndex,
        rating: r.rating as 1 | -1,
        createdAt: r.createdAt.toISOString(),
      }))
    }
    return { entries }
  } catch {
    return { entries: [], error: 'Failed to load feedback.' }
  }
}

type FeedbackEntryRow = {
  id: string
  threadId: string
  userId: string
  messageIndex: number
  rating: 1 | -1
  createdAt: Date
}

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
   User settings (key/value store)
   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

export type UserSettings = Record<string, string>

export async function getUserSettings(userId: string): Promise<{
  settings: UserSettings
  error?: string
}> {
  await ensureExtendedTables()
  const sql = await _getSql()
  if (!sql) {
    return { settings: {}, error: 'Storage unavailable.' }
  }

  try {
    const rows = await sql<{ key: string; value: string }[]>`
      SELECT key, value
      FROM bag_user_settings
      WHERE user_id = ${userId}
    `
    const settings: UserSettings = {}
    for (const row of rows) {
      settings[row.key] = row.value
    }
    return { settings }
  } catch {
    return { settings: {}, error: 'Failed to load settings.' }
  }
}

export async function updateUserSetting(
  userId: string,
  key: string,
  value: string,
): Promise<{ ok: boolean; error?: string }> {
  await ensureExtendedTables()
  const sql = await _getSql()
  if (!sql) {
    return { ok: false, error: 'Storage unavailable.' }
  }

  try {
    await sql`
      INSERT INTO bag_user_settings (user_id, key, value, updated_at)
      VALUES (${userId}, ${key}, ${value}, now())
      ON CONFLICT (user_id, key)
      DO UPDATE SET value = EXCLUDED.value, updated_at = now()
    `
    return { ok: true }
  } catch {
    return { ok: false, error: 'Failed to save setting.' }
  }
}

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
   Thread rename / duplicate / soft-delete
   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

export async function renameThread(
  userId: string,
  threadId: string,
  newTitle: string,
): Promise<{ ok: boolean; error?: string }> {
  await ensureExtendedTables()
  const sql = await _getSql()
  if (!sql) {
    return { ok: false, error: 'Storage unavailable.' }
  }

  try {
    const title = normalizeTitle(newTitle)
    await sql`
      UPDATE bag_threads
      SET title = ${title}, updated_at = now()
      WHERE id = ${threadId} AND user_id = ${userId} AND deleted_at IS NULL
    `
    return { ok: true }
  } catch {
    return { ok: false, error: 'Failed to rename thread.' }
  }
}

export async function duplicateThread(
  userId: string,
  threadId: string,
): Promise<{ ok: boolean; threadId?: string; error?: string }> {
  await ensureExtendedTables()
  const sql = await _getSql()
  if (!sql) {
    return { ok: false, error: 'Storage unavailable.' }
  }

  try {
    const source = await sql<ThreadRow[]>`
      SELECT id, user_id, title, created_at, updated_at, message_count,
             last_message_at, last_message_preview, last_model, kind, workspace
      FROM bag_threads
      WHERE id = ${threadId} AND user_id = ${userId} AND deleted_at IS NULL
    `
    if (!source[0]) {
      return { ok: false, error: 'Thread not found.' }
    }

    const newChatId = crypto.randomUUID()
    const newTitle = `Copy of ${source[0].title}`
    const now = new Date()

    await sql`
      INSERT INTO bag_threads (
        id, user_id, title, created_at, updated_at,
        message_count, last_message_at, last_message_preview, last_model, kind, workspace
      )
      VALUES (
        ${newChatId}, ${userId}, ${newTitle}, ${now}, ${now},
        0, NULL, NULL, ${source[0].last_model ?? DEFAULT_MODEL}, ${source[0].kind ?? 'chat'}, ${source[0].workspace ?? ''}
      )
    `
    await ensureUser(sql, userId)
    await setActiveThread(sql, userId, newChatId)

    if (source[0].kind === 'agent') {
      await sql`
        INSERT INTO bag_agent_runs (thread_id, user_id, run, created_at)
        SELECT ${newChatId}, user_id, run, created_at FROM bag_agent_runs
        WHERE thread_id = ${threadId} AND user_id = ${userId} ORDER BY id
      `
    }

    const messages = await sql<Array<{
      role: string; content: string; model: string; message_time: Date; user_email: string | null
    }>>`
      SELECT role, content, model, message_time, user_email
      FROM bag_messages
      WHERE thread_id = ${threadId} AND user_id = ${userId}
      ORDER BY id ASC
    `

    for (const m of messages) {
      await sql`
        INSERT INTO bag_messages (
          thread_id, user_id, role, content, model, message_time, user_email
        )
        VALUES (
          ${newChatId}, ${userId}, ${m.role}, ${m.content}, ${m.model},
          ${m.message_time.toISOString()}::timestamptz, ${m.user_email ?? null}
        )
      `
    }

    await sql`
      UPDATE bag_threads
      SET message_count = ${messages.length},
          updated_at = ${now.toISOString()}::timestamptz
      WHERE id = ${newChatId}
    `

    return { ok: true, threadId: newChatId }
  } catch {
    return { ok: false, error: 'Failed to duplicate thread.' }
  }
}

export async function deleteThread(
  userId: string,
  threadId: string,
): Promise<{ ok: boolean; error?: string }> {
  await ensureExtendedTables()
  const sql = await _getSql()
  if (!sql) {
    return { ok: false, error: 'Storage unavailable.' }
  }

  try {
    await sql`
      UPDATE bag_threads
      SET deleted_at = now(), updated_at = now()
      WHERE id = ${threadId} AND user_id = ${userId}
    `
    return { ok: true }
  } catch {
    return { ok: false, error: 'Failed to delete thread.' }
  }
}

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
   Memory edit / delete
   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

export async function updateMemoryItem(
  userId: string,
  memoryId: string,
  newText: string,
): Promise<{ ok: boolean; error?: string }> {
  await ensureExtendedTables()
  const sql = await _getSql()
  if (!sql) {
    return { ok: false, error: 'Storage unavailable.' }
  }

  try {
    const rows = await sql<{ items: unknown }[]>`
      SELECT items
      FROM bag_memory
      WHERE user_id = ${userId}
    `
    const raw = rows[0]?.items
    const existing = Array.isArray(raw) ? (raw as unknown[]) : []

    const found = existing.some(
      (entry) => entry && typeof entry === 'object' && (entry as Partial<MemoryItem>).id === memoryId,
    )
    if (!found) {
      return { ok: false, error: 'Memory item not found.' }
    }

    const next = existing.map((entry) => {
      if (entry && typeof entry === 'object' && (entry as Partial<MemoryItem>).id === memoryId) {
        return { ...(entry as Record<string, unknown>), text: newText }
      }
      return entry
    })

    await sql`
      UPDATE bag_memory
      SET items = ${JSON.stringify(next)}::jsonb, updated_at = now()
      WHERE user_id = ${userId}
    `

    return { ok: true }
  } catch {
    return { ok: false, error: 'Failed to update memory item.' }
  }
}

export async function deleteMemoryItem(
  userId: string,
  memoryId: string,
): Promise<{ ok: boolean; error?: string }> {
  await ensureExtendedTables()
  const sql = await _getSql()
  if (!sql) {
    return { ok: false, error: 'Storage unavailable.' }
  }

  try {
    const rows = await sql<{ items: unknown }[]>`
      SELECT items
      FROM bag_memory
      WHERE user_id = ${userId}
    `
    const raw = rows[0]?.items
    const existing = Array.isArray(raw) ? (raw as unknown[]) : []

    const found = existing.some(
      (entry) => entry && typeof entry === 'object' && (entry as Partial<MemoryItem>).id === memoryId,
    )
    if (!found) {
      return { ok: false, error: 'Memory item not found.' }
    }

    const next = existing.filter(
      (entry) =>
        !(entry && typeof entry === 'object' && (entry as Partial<MemoryItem>).id === memoryId),
    )

    await sql`
      UPDATE bag_memory
      SET items = ${JSON.stringify(next)}::jsonb, updated_at = now()
      WHERE user_id = ${userId}
    `

    return { ok: true }
  } catch {
    return { ok: false, error: 'Failed to delete memory item.' }
  }
}

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
   Export helpers
   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

export type ExportMessage = {
  role: 'user' | 'assistant'
  content: string
  model?: string
  timestamp?: string
}

export async function getExportHistory(
  userId: string,
  chatId: string,
): Promise<{ messages: ExportMessage[]; error?: string }> {
  const result = await getConversationHistory(userId, chatId)
  if (!result.storageAvailable) {
    return { messages: [], error: 'Storage unavailable.' }
  }

  const messages: ExportMessage[] = result.entries.map((entry) => ({
    role: entry.role as 'user' | 'assistant',
    content: entry.content,
    model: entry.model,
    timestamp: entry.timestamp,
  }))

  return { messages }
}
