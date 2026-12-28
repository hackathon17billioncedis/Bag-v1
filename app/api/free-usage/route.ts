import { NextResponse } from 'next/server'
import { getSessionUserFromRequest } from '@/lib/auth'
import {
  clientIpFromRequest,
  getGuestFreeUsage,
  getUserFreeUsage,
  verifyFreeToken,
} from '@/lib/free-access'

/**
 * GET /api/free-usage — the caller's own free-tier usage.
 * Signed-in users see their daily bucket (chat + agent free models);
 * guests present their preview token and see the hourly IP bucket.
 */
export async function GET(request: Request) {
  const sessionUser = await getSessionUserFromRequest(request)
  if (sessionUser?.id) {
    const usage = await getUserFreeUsage(sessionUser.id)
    return NextResponse.json(usage)
  }

  const authHeader = request.headers.get('authorization') ?? ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
  const record = token ? await verifyFreeToken(token) : null
  if (!record || record.scope !== 'guest') {
    return NextResponse.json(
      { error: 'Sign in or start a guest preview to see your free-tier usage.' },
      { status: 401 },
    )
  }

  const usage = await getGuestFreeUsage(clientIpFromRequest(request))
  return NextResponse.json({ ...usage, expiresAt: record.expiresAt })
}
