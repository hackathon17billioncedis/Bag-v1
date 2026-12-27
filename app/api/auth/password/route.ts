import { NextResponse } from 'next/server'
import {
  AUTH_COOKIE_NAME,
  createSessionToken,
  deriveUserId,
  getSessionUserFromRequest,
  setUserPassword,
  verifyUserPassword,
} from '@/lib/auth'

type PasswordRequest = {
  action?: 'sign-in' | 'set'
  email?: string
  password?: string
}

const MIN_PASSWORD_LENGTH = 8

function setSessionCookie(response: NextResponse, token: string) {
  response.cookies.set(AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 60 * 24 * 365 * 10,
  })
}

export async function POST(request: Request) {
  let body: PasswordRequest
  try {
    body = (await request.json()) as PasswordRequest
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }

  if (!process.env.AUTH_SECRET?.trim()) {
    return NextResponse.json(
      { error: 'AUTH_SECRET is missing. Set AUTH_SECRET in your environment variables.' },
      { status: 500 },
    )
  }

  const action = body.action ?? 'sign-in'
  const password = body.password ?? ''

  if (action === 'set') {
    const sessionUser = await getSessionUserFromRequest(request)
    if (!sessionUser) {
      return NextResponse.json({ error: 'Sign in first to set a password.' }, { status: 401 })
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      return NextResponse.json(
        { error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` },
        { status: 400 },
      )
    }
    try {
      await setUserPassword(sessionUser.email, password)
      return NextResponse.json({ ok: true, email: sessionUser.email })
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : 'Could not save password.' },
        { status: 500 },
      )
    }
  }

  const email = (body.email ?? '').trim().toLowerCase()
  if (!email || !password) {
    return NextResponse.json({ error: 'Email and password are required.' }, { status: 400 })
  }

  try {
    const valid = await verifyUserPassword(email, password)
    if (!valid) {
      return NextResponse.json({ error: 'Invalid email or password.' }, { status: 401 })
    }

    const user = {
      id: deriveUserId(email),
      email,
      name: email.split('@')[0] || email,
      picture: null,
    }
    const token = await createSessionToken(user)
    const response = NextResponse.json({ user })
    setSessionCookie(response, token)
    return response
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Password sign-in failed.' },
      { status: 500 },
    )
  }
}
