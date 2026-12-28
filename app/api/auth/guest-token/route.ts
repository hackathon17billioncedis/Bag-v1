import { NextResponse } from 'next/server'
import { GUEST_MODEL, clientIpFromRequest, guestEnabled, issueGuestToken } from '@/lib/free-access'

export async function POST(request: Request) {
  if (!guestEnabled()) {
    return NextResponse.json({ error: 'Guest preview is currently unavailable. Sign in to continue.' }, { status: 403 })
  }
  try {
    const issued = await issueGuestToken(clientIpFromRequest(request))
    if (!issued) {
      return NextResponse.json(
        { error: 'Guest preview limit reached for this network. Sign in to continue.' },
        { status: 429 },
      )
    }
    return NextResponse.json(
      {
        token: issued.token,
        prefix: issued.prefix,
        scope: 'guest',
        expiresAt: issued.expiresAt,
        models: [GUEST_MODEL],
      },
      { status: 201 },
    )
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Could not start a guest preview.' },
      { status: 500 },
    )
  }
}
