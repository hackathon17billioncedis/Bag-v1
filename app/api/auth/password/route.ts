import { NextResponse } from 'next/server'
import {
  AUTH_COOKIE_NAME,
  checkPasswordRateLimit,
  createSessionToken,
  deriveUserId,
  getSessionUserFromRequest,
  hasUserPassword,
  setUserPassword,
  verifyUserPassword,
} from '@/lib/auth'

type PasswordRequest = {
  action?: 'sign-in' | 'sign-up' | 'set'
  email?: string
  password?: string
}

const MIN_PASSWORD_LENGTH = 8
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function clientIp(request: Request): string | null {
  const forwarded = request.headers.get('x-forwarded-for')
  if (forwarded) {
    return forwarded.split(',')[0]?.trim() || null
  }
  return request.headers.get('x-real-ip')
}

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
  if (!EMAIL_RE.test(email)) {
    return NextResponse.json({ error: 'Please enter a valid email address.' }, { status: 400 })
  }

  const user = {
    id: deriveUserId(email),
    email,
    name: email.split('@')[0] || email,
    picture: null,
  }

  try {
    if (action === 'sign-up') {
      if (password.length < MIN_PASSWORD_LENGTH) {
        return NextResponse.json(
          { error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` },
          { status: 400 },
        )
      }
      const allowed = await checkPasswordRateLimit(email, clientIp(request), 'pw-signup')
      if (!allowed) {
        return NextResponse.json(
          { error: 'Too many sign-up attempts. Try again later or use an email code.' },
          { status: 429 },
        )
      }
      if (await hasUserPassword(email)) {
        return NextResponse.json(
          { error: 'An account with this email already has a password. Sign in instead.' },
          { status: 409 },
        )
      }
      await setUserPassword(email, password)
      const token = await createSessionToken(user)
      const response = NextResponse.json({ user, created: true })
      setSessionCookie(response, token)
      return response
    }

    const allowed = await checkPasswordRateLimit(email, clientIp(request), 'pw-login')
    if (!allowed) {
      return NextResponse.json(
        { error: 'Too many sign-in attempts. Try again later or use an email code.' },
        { status: 429 },
      )
    }

    const valid = await verifyUserPassword(email, password)
    if (!valid) {
      return NextResponse.json({ error: 'Invalid email or password.' }, { status: 401 })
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
