import { NextResponse } from 'next/server'
import { getSessionUserFromRequest } from '@/lib/auth'
import { issueAgentKeyHandle } from '@/lib/local-key-handles'

/** Mint a short-lived, single-use handle for a saved BYOK provider key. */
export async function POST(request: Request) {
  const user = await getSessionUserFromRequest(request)
  if (!user?.id) {
    return NextResponse.json({ error: 'Sign in to use saved API keys.' }, { status: 401 })
  }
  let body: { provider?: string }
  try {
    body = (await request.json()) as { provider?: string }
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const provider = String(body.provider ?? '').trim().toLowerCase()
  const issued = await issueAgentKeyHandle(user.id, provider)
  if (!issued) {
    return NextResponse.json({ error: `No saved API key for ${provider || 'this provider'}.` }, { status: 400 })
  }
  return NextResponse.json({ ...issued, provider })
}
