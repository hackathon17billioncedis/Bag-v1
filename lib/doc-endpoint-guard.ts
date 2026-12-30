import { NextResponse } from 'next/server'
import { getSessionUserFromRequest } from '@/lib/auth'
import {
  clientIpFromRequest,
  consumeGuestQuota,
  consumeUserQuota,
  verifyFreeToken,
} from '@/lib/free-access'

/**
 * Shared guard for the document generation/analysis endpoints.
 *
 * Every request must be attributable to a caller so the expensive Node
 * document engine cannot be used as an anonymous CPU/DoS firehose:
 *  - signed-in session cookie  -> per-user daily free bucket
 *  - Bearer Bag-v2 app token   -> per-user daily free bucket
 *  - Bearer Bag-v2 guest token -> per-IP hourly guest bucket
 *  - anything else             -> per-IP hourly guest bucket (bounded)
 */

export type DocumentCaller = {
  kind: 'user' | 'guest'
  userId?: string
}

export type GuardResult =
  | { ok: true; caller: DocumentCaller }
  | { ok: false; response: NextResponse }

export async function authorizeDocumentRequest(request: Request): Promise<GuardResult> {
  const sessionUser = await getSessionUserFromRequest(request)
  if (sessionUser) {
    const allowed = await consumeUserQuota(sessionUser.id)
    if (!allowed) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: 'Daily document quota reached. Try again later or use your own API key in Chat.' },
          { status: 429 },
        ),
      }
    }
    return { ok: true, caller: { kind: 'user', userId: sessionUser.id } }
  }

  const authHeader = request.headers.get('authorization') ?? ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
  if (token) {
    const record = await verifyFreeToken(token)
    if (record) {
      const allowed =
        record.scope === 'guest'
          ? await consumeGuestQuota(clientIpFromRequest(request))
          : await consumeUserQuota(record.userId)
      if (!allowed) {
        return {
          ok: false,
          response: NextResponse.json({ error: 'Document quota reached. Try again later.' }, { status: 429 }),
        }
      }
      return {
        ok: true,
        caller: record.scope === 'guest' ? { kind: 'guest' } : { kind: 'user', userId: record.userId },
      }
    }
  }

  // No valid session or guest/app token: reject (Phase 6 acceptance).
  return {
    ok: false,
    response: NextResponse.json(
      { error: 'Sign in (or start a guest preview) to use document tools.', retryAfterSeconds: 0 },
      { status: 401 },
    ),
  }
}

/**
 * In-process concurrency limiter for the spawned document engine.
 * Prevents many parallel 180s subprocesses from exhausting CPU/RAM.
 */
const MAX_CONCURRENT_ENGINE_RUNS = 3
let activeEngineRuns = 0
const waiters: Array<() => void> = []

export async function withEngineSlot<T>(fn: () => Promise<T>, max = MAX_CONCURRENT_ENGINE_RUNS): Promise<T> {
  if (activeEngineRuns >= max) {
    if (waiters.length >= 20) {
      throw new Error('Document engine is busy. Please try again shortly.')
    }
    await new Promise<void>((resolve) => waiters.push(resolve))
  }
  activeEngineRuns += 1
  try {
    return await fn()
  } finally {
    activeEngineRuns -= 1
    waiters.shift()?.()
  }
}
