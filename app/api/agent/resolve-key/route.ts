import crypto from 'crypto'
import { NextResponse } from 'next/server'
import { consumeAgentKeyHandle } from '@/lib/local-key-handles'

/**
 * Redeem a single-use BYOK handle for the local Agent service.
 * When BAGV2_AGENT_TOKEN is configured, callers must present X-Bagv2-Token.
 */
export async function POST(request: Request) {
  const expected = process.env.BAGV2_AGENT_TOKEN?.trim() || ''
  if (expected) {
    const provided =
      request.headers.get('x-bagv2-token') ||
      (request.headers.get('authorization')?.startsWith('Bearer ')
        ? request.headers.get('authorization')!.slice(7).trim()
        : '')
    const a = Buffer.from(provided)
    const b = Buffer.from(expected)
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return NextResponse.json({ error: 'Invalid local agent token.' }, { status: 401 })
    }
  }
  let body: { handle?: string }
  try {
    body = (await request.json()) as { handle?: string }
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const apiKey = consumeAgentKeyHandle(String(body.handle ?? ''))
  if (!apiKey) {
    return NextResponse.json({ error: 'Unknown, expired or already used key handle.' }, { status: 404 })
  }
  return NextResponse.json({ apiKey }, { headers: { 'Cache-Control': 'no-store' } })
}
