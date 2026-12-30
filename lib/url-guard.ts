/**
 * SSRF guard for user-controlled Ollama base URLs.
 * Default: loopback only. LAN hosts opt-in via OLLAMA_ALLOWED_HOSTS (comma list).
 */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase()
  return h === 'localhost' || h === '::1' || h === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)
}

export function assertAllowedOllamaBaseUrl(raw: string): string {
  let url: URL
  try { url = new URL(raw) } catch { throw new Error('Invalid Ollama base URL.') }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Ollama base URL must be http(s).')
  if (url.username || url.password) throw new Error('Ollama base URL must not contain credentials.')
  const host = url.hostname.toLowerCase()
  const extra = (process.env.OLLAMA_ALLOWED_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
  if (!isLoopbackHost(host) && !extra.includes(host)) {
    throw new Error('Ollama base URL must be a loopback address (127.0.0.1 / localhost).')
  }
  url.hash = ''
  url.search = ''
  return url.toString().replace(/\/+$/, '')
}

export function isAllowedOllamaBaseUrl(raw: string): boolean {
  try { assertAllowedOllamaBaseUrl(raw); return true } catch { return false }
}
