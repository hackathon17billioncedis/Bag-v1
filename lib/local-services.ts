/**
 * Single source of truth for local service URLs (web UI, Next server, agent).
 * Overrides: NEXT_PUBLIC_AGENT_SERVICE_URL (browser), BAGV2_PROXY_URL /
 * OLLAMA_BASE_URL (server/agent), NEXT_PUBLIC_WEB_SERVICE_URL (browser).
 */
export const DEFAULT_AGENT_SERVICE_URL = 'http://127.0.0.1:8100'
export const DEFAULT_WEB_SERVICE_URL = 'http://127.0.0.1:3002'
export const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434'

function stripSlash(url: string): string { return url.replace(/\/+$/, '') }

export function agentServiceUrl(path = ''): string {
  const base = stripSlash(process.env.NEXT_PUBLIC_AGENT_SERVICE_URL || DEFAULT_AGENT_SERVICE_URL)
  return path ? `${base}${path.startsWith('/') ? path : '/' + path}` : base
}

export function webServiceUrl(path = ''): string {
  const base = stripSlash(process.env.NEXT_PUBLIC_WEB_SERVICE_URL || process.env.BAGV2_PROXY_URL || DEFAULT_WEB_SERVICE_URL)
  return path ? `${base}${path.startsWith('/') ? path : '/' + path}` : base
}

export function ollamaBaseUrl(): string {
  return stripSlash(process.env.OLLAMA_BASE_URL || DEFAULT_OLLAMA_BASE_URL)
}
