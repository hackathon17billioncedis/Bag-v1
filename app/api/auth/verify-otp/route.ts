import { NextResponse } from 'next/server'
import { checkOtpVerifyRateLimit, createSessionToken, deriveUserId, setSessionCookie, validateOTP } from '@/lib/auth'

type VerifyOTPRequest = {
  email?: string
  otp?: string
}

export async function POST(request: Request) {
  let body: VerifyOTPRequest

  try {
    body = (await request.json()) as VerifyOTPRequest
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }

  const email = body.email?.trim() ?? ''
  const otp = body.otp?.trim() ?? ''

  if (!email || !otp) {
    return NextResponse.json({ error: 'Email and OTP are required.' }, { status: 400 })
  }

  const rate = await checkOtpVerifyRateLimit(email)
  if (!rate.allowed) {
    return NextResponse.json(
      { error: 'Too many incorrect codes. Request a new code and try again.', retryAfterSeconds: rate.retryAfterSeconds },
      { status: 429, headers: { 'Retry-After': String(rate.retryAfterSeconds), 'Cache-Control': 'no-store' } },
    )
  }
  const isValid = await validateOTP(email, otp)
  if (!isValid) {
    return NextResponse.json(
      { error: 'Invalid or expired OTP.', remainingAttempts: rate.remaining },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  try {
    if (!process.env.AUTH_SECRET?.trim()) {
      return NextResponse.json(
        {
          error:
            'AUTH_SECRET is missing. Set AUTH_SECRET in your Vercel environment variables, then redeploy.',
        },
        { status: 500 },
      )
    }

    const name = email.split('@')[0] || email
    const user = {
      id: deriveUserId(email),
      email,
      name,
      picture: null,
    }

    const token = await createSessionToken(user)
    const response = NextResponse.json(
      { user },
      { headers: { 'Cache-Control': 'no-store' } },
    )
    setSessionCookie(response, token)

    return response
  } catch (error) {
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : 'OTP verification failed.',
      },
      { status: 500 },
    )
  }
}
