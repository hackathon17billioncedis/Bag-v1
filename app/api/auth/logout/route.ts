import { NextResponse } from 'next/server'
import { clearSessionCookie, getSessionCookieValue, revokeSessionToken } from '@/lib/auth'

export async function POST(request: Request) {
  const token = getSessionCookieValue(request.headers.get('cookie'))
  await revokeSessionToken(token)
  const response = NextResponse.json(
    { ok: true },
    { headers: { 'Cache-Control': 'no-store' } },
  )
  clearSessionCookie(response)
  return response
}
