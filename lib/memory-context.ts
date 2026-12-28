export type SavedMemory = { id: string; text: string; createdAt: string; sourceChatId: string }

/** Only retain clear statements from the user, never assistant-generated text. */
export function extractMemory(text: string): string | null {
  const value = text.trim()
  if (value.length > 500 || /[\r\n]/.test(value)) return null
  const explicit = value.match(/^(?:please\s+)?(?:remember|keep in mind)(?:\s+that)?\s+(.+?)[.!]?$/i)
  if (explicit) return explicit[1].trim() || null
  if (/^(?:my name is|call me|i prefer|i like|i live in|i work as)\s+\S/i.test(value) && !/[?]/.test(value)) {
    return value.replace(/[.!]$/, '')
  }
  return null
}

export function memoryContext(memories: readonly SavedMemory[]) {
  return memories
    .filter((item) => !/^Discussed /i.test(item.text))
    .slice(0, 25)
    .map((item) => item.text.replace(/^(?:User identity:|Preferred name:|Preference:|Remember:)\s*/i, '').slice(0, 500))
}

const commonWords = new Set(['about', 'after', 'again', 'also', 'could', 'from', 'have', 'into', 'that', 'their', 'there', 'these', 'this', 'what', 'when', 'where', 'which', 'with', 'would', 'your', 'please'])

export function relevantHistory(query: string, entries: { content: string }[]) {
  const words = [...new Set(query.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [])].filter((word) => !commonWords.has(word))
  if (!words.length) return []
  return entries.map((entry, index) => {
    const tokens = new Set(entry.content.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [])
    return { ...entry, index, score: words.filter((word) => tokens.has(word)).length }
  }).filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 5)
    .map((entry) => entry.content.slice(0, 600))
}
