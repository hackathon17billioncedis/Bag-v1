import { apiUrl } from './client-config'

type Result = { ok: boolean; error?: string; threadId?: string }

async function request(path: string, method: string, body?: object): Promise<Result> {
  try {
    const response = await fetch(apiUrl(path), {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    const payload = await response.json().catch(() => ({})) as Result
    return response.ok ? { ...payload, ok: true } : { ok: false, error: payload.error || 'Request failed.' }
  } catch {
    return { ok: false, error: 'Could not reach the server.' }
  }
}

export function renameThread(_userId: string, id: string, title: string) {
  return request(`/api/conversations/${encodeURIComponent(id)}`, 'PATCH', { title })
}

export function deleteThread(_userId: string, id: string) {
  return request(`/api/conversations/${encodeURIComponent(id)}`, 'DELETE')
}

export function duplicateThread(_userId: string, id: string) {
  return request(`/api/conversations/${encodeURIComponent(id)}`, 'POST')
}

export function createFeedback(_userId: string, threadId: string, messageIndex: number, rating: 1 | -1) {
  return request('/api/feedback', 'POST', { threadId, messageIndex, rating })
}
