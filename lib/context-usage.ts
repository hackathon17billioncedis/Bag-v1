/**
 * Context-window usage helpers (client-safe, no dependencies).
 *
 * Token counts are estimated from text length (~4 ASCII chars per token, ~1
 * token per non-ASCII char) plus small per-message overhead, unless a provider
 * reported real usage (prompt + completion tokens) for the latest call.
 */

export const DEFAULT_CONTEXT_WINDOW = 128000
export const OLLAMA_CONTEXT_WINDOW = 8192

const MODEL_CONTEXT_WINDOWS: Record<string, number> = {
  'openrouter/free': 131072,
  'recursive/flint-v1.1:free': 131072,
  'liquid/lfm-3-1.7b:free': 32768,
  'meta-llama/llama-3.1-8b-instruct': 131072,
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free': 131072,
  'nvidia/nemotron-3.5-lightning:free': 131072,
  'nvidia/nemotron-3.5-super-vl:free': 131072,
  'mistralai/mistral-nemo': 131072,
  'mistralai/mistral-small-24b-instruct-2501': 32768,
  'mistralai/mistral-small-3.2-24b-instruct': 131072,
  'qwen/qwen3-235b-a22b-2507': 131072,
  'nvidia/nemotron-3-super-120b-a12b': 1048576,
  'deepseek-ai/deepseek-v3.2': 131072,
  'minimaxai/minimax-m2.7': 204800,
  'z-ai/glm-5.1': 202752,
  'moonshotai/kimi-k2.5': 102400,
  'meta/llama-4-maverick': 1048576,
  'google/gemma-4-31b-it': 131072,
}

export function contextWindowForModel(modelId: string): number {
  if (!modelId) return DEFAULT_CONTEXT_WINDOW
  if (modelId.startsWith('ollama:')) return OLLAMA_CONTEXT_WINDOW
  return MODEL_CONTEXT_WINDOWS[modelId] ?? DEFAULT_CONTEXT_WINDOW
}

export function estimateTokens(text: string): number {
  if (!text) return 0
  let ascii = 0
  let other = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) < 128) ascii += 1
    else other += 1
  }
  return Math.ceil(ascii / 4 + other)
}

export function estimateMessagesTokens(messages: ReadonlyArray<{ content: string }>): number {
  let total = 0
  for (const message of messages) {
    total += estimateTokens(message.content ?? '') + 4
  }
  return total
}

export function formatTokenCount(tokens: number): string {
  const value = Math.max(0, Math.round(tokens))
  if (value >= 1_000_000) {
    const millions = value / 1_000_000
    return `${millions >= 10 ? Math.round(millions) : Math.round(millions * 10) / 10}M`
  }
  if (value >= 1000) {
    const thousands = value / 1000
    const rounded = thousands >= 100 ? Math.round(thousands) : Math.round(thousands * 10) / 10
    return `${rounded}k`
  }
  return String(value)
}

export type ContextUsageBreakdown = {
  system: number
  memory: number
  conversation: number
  attachments: number
}

export type ContextUsage = {
  used: number
  window: number
  percent: number
  remaining: number
  source: 'measured' | 'estimated'
  breakdown: ContextUsageBreakdown
}

export type MeasuredUsage = {
  promptTokens?: number
  completionTokens?: number
}

export type ContextUsageInput = {
  modelId: string
  systemPrompt: string
  memory?: string[]
  messages: ReadonlyArray<{ content: string }>
  attachments?: ReadonlyArray<{ content: string }>
  measured?: MeasuredUsage | null
}

export function computeContextUsage(input: ContextUsageInput): ContextUsage {
  const window = Math.max(1, contextWindowForModel(input.modelId))

  const system = estimateTokens(input.systemPrompt)
  const memoryItems = input.memory ?? []
  const memory = memoryItems.length > 0 ? estimateTokens(JSON.stringify(memoryItems)) : 0
  const conversation = estimateMessagesTokens(input.messages)
  const attachments = (input.attachments ?? []).reduce(
    (sum, file) => sum + estimateTokens(file.content ?? '') + 8,
    0,
  )

  let used = system + memory + conversation + attachments
  let source: ContextUsage['source'] = 'estimated'

  const promptTokens = Math.max(0, Math.round(input.measured?.promptTokens ?? 0))
  const completionTokens = Math.max(0, Math.round(input.measured?.completionTokens ?? 0))
  if (promptTokens > 0) {
    used = promptTokens + completionTokens
    source = 'measured'
  }

  const percent = Math.min(100, Math.round((used / window) * 1000) / 10)
  return {
    used,
    window,
    percent,
    remaining: Math.max(0, window - used),
    source,
    breakdown: { system, memory, conversation, attachments },
  }
}

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
   Compaction — when context approaches the window limit, older messages
   are summarized and replaced by a compact summary (like Claude Code /
   Codex auto-compaction).
   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

export const COMPACT_THRESHOLD_RATIO = 0.8
export const KEEP_RECENT_RATIO = 0.35

export type CompactionInfo = {
  summary: string
  compactedCount: number
  before: number
  after: number
}

export function needsCompaction(usage: Pick<ContextUsage, 'used' | 'window'>): boolean {
  return usage.used >= usage.window * COMPACT_THRESHOLD_RATIO
}

/**
 * Split a conversation into an older prefix to summarize and a recent tail to
 * keep verbatim. Always keeps at least the last 2 messages and leaves at least
 * 1 message in the older prefix, otherwise returns `older: []`.
 */
export function splitForCompaction<T extends { content: string }>(
  messages: readonly T[],
  windowTokens: number,
  systemTokens: number,
): { older: T[]; recent: T[]; before: number } {
  const before = systemTokens + estimateMessagesTokens(messages)
  if (messages.length <= 4) {
    return { older: [], recent: [...messages], before }
  }

  const budget = Math.max(400, Math.floor(windowTokens * KEEP_RECENT_RATIO) - systemTokens)
  let tokens = 0
  let cut = messages.length
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const cost = estimateTokens(messages[i].content ?? '') + 4
    if (i < messages.length - 1 && tokens + cost > budget) {
      break
    }
    tokens += cost
    cut = i
  }

  cut = Math.min(cut, messages.length - 2)
  if (cut <= 0) {
    return { older: [], recent: [...messages], before }
  }
  return {
    older: messages.slice(0, cut),
    recent: messages.slice(cut),
    before,
  }
}

export function encodeCompaction(info: CompactionInfo): string {
  const json = JSON.stringify(info)
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(json, 'utf8').toString('base64url')
  }
  const bytes = new TextEncoder().encode(json)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function decodeCompaction(value: string): CompactionInfo | null {
  try {
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
    let json: string
    if (typeof Buffer !== 'undefined') {
      json = Buffer.from(padded, 'base64').toString('utf8')
    } else {
      const binary = atob(padded)
      const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
      json = new TextDecoder().decode(bytes)
    }
    const parsed = JSON.parse(json) as Partial<CompactionInfo>
    if (typeof parsed.summary !== 'string' || typeof parsed.compactedCount !== 'number') {
      return null
    }
    return {
      summary: parsed.summary,
      compactedCount: parsed.compactedCount,
      before: Number(parsed.before) || 0,
      after: Number(parsed.after) || 0,
    }
  } catch {
    return null
  }
}

/** Deterministic fallback summary when the model cannot produce one. */
export function extractiveSummary(messages: ReadonlyArray<{ role?: string; content: string }>): string {
  const lines = messages
    .filter((message) => message.content?.trim())
    .slice(-24)
    .map((message) => {
      const role = message.role === 'assistant' ? 'Assistant' : 'User'
      return `${role}: ${message.content.trim().replace(/\s+/g, ' ').slice(0, 300)}`
    })
  return lines.join('\n').slice(-6000)
}
