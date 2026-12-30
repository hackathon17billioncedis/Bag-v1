import { NextResponse } from 'next/server'
import nodemailer from 'nodemailer'
import { generateOTP, hashOTP, storeOTP, checkOtpRateLimit, checkOtpResendCooldown } from '@/lib/auth'
import { clientIpFromRequest } from '@/lib/client-ip'

type SendOTPRequest = {
  email?: string
}

function getSmtpConfig() {
  const host = process.env.SMTP_HOST?.trim()
  const port = Number(process.env.SMTP_PORT ?? 587)
  const user = process.env.SMTP_USER?.trim()
  const pass = process.env.SMTP_PASSWORD?.trim()
  const from = process.env.SMTP_FROM?.trim() || user || process.env.EMAIL_FROM?.trim()

  if (!host || !user || !pass || !from) {
    throw new Error('SMTP_HOST, SMTP_USER, SMTP_PASSWORD, and SMTP_FROM (or EMAIL_FROM) are required.')
  }

  return {
    host,
    port,
    secure: process.env.SMTP_SECURE?.trim().toLowerCase().startsWith('true') || port === 465,
    auth: {
      user,
      pass: pass.replace(/\s+/g, ''),
    },
    from,
  }
}

async function sendViaResend(to: string, otp: string): Promise<boolean> {
  const key = process.env.RESEND_API_KEY?.trim()
  if (!key) return false
  const configuredFrom = process.env.SMTP_FROM?.trim() || process.env.EMAIL_FROM?.trim() || ''
  // Resend only allows its onboarding sender until your own domain is verified.
  const from = configuredFrom && !/@gmail\.com\s*>?$/.test(configuredFrom)
    ? configuredFrom
    : 'Bag-v2 <onboarding@resend.dev>'
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to, subject: 'Your Bag-v2 login code', text: `Your Bag-v2 login code is ${otp}. It expires in 10 minutes.` }),
  })
  return res.ok
}

async function sendWithRetry(to: string, otp: string): Promise<void> {
  if (await sendViaResend(to, otp)) return
  const smtp = getSmtpConfig()
  let lastError: unknown = null
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const transporter = nodemailer.createTransport({
        host: smtp.host,
        port: smtp.port,
        secure: smtp.secure,
        auth: smtp.auth,
        connectionTimeout: 15000,
        greetingTimeout: 15000,
        socketTimeout: 20000,
      })
      await transporter.sendMail({
        from: smtp.from,
        to,
        subject: 'Your Bag-v2 login code',
        text: `Your Bag-v2 login code is ${otp}. It expires in 10 minutes.`,
        html: `<p>Your Bag-v2 login code is <strong>${otp}</strong>. It expires in 10 minutes.</p>`,
      })
      return
    } catch (error) {
      lastError = error
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Failed to send OTP.')
}

export async function POST(request: Request) {
  let body: SendOTPRequest

  try {
    body = (await request.json()) as SendOTPRequest
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }

  const email = body.email?.trim() ?? ''

  if (!email) {
    return NextResponse.json({ error: 'Email is required.' }, { status: 400 })
  }

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
  if (!emailRegex.test(email)) {
    return NextResponse.json({ error: 'Invalid email format.' }, { status: 400 })
  }

  // Rate limit per email + IP (forwarded headers only honored behind a trusted proxy)
  const ip = clientIpFromRequest(request)

  const rateLimit = await checkOtpRateLimit(email, ip)
  if (!rateLimit.allowed) {
    return NextResponse.json(
      {
        error: 'Too many OTP requests. Please try again later.',
        retryAfterSeconds: rateLimit.resetAt ? Math.ceil((rateLimit.resetAt.getTime() - Date.now()) / 1000) : 60,
      },
      { status: 429 },
    )
  }

  // Resend cooldown
  const cooldown = await checkOtpResendCooldown(email)
  if (!cooldown.allowed) {
    return NextResponse.json(
      {
        error: 'Please wait before requesting another code.',
        retryAfterSeconds: cooldown.retryAfterSeconds,
      },
      { status: 429 },
    )
  }

  try {
    const otp = generateOTP()
    const hashedOtp = hashOTP(otp, email)

    await sendWithRetry(email, otp)

    await storeOTP(email, hashedOtp)

    return NextResponse.json({
      message: 'OTP sent successfully.',
      remaining: rateLimit.remaining,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to send OTP.'
    const isAuthError =
      /535|Username and Password not accepted|Invalid login|EAUTH/i.test(message) ||
      (error && typeof error === 'object' && 'code' in error && String((error as { code?: string }).code) === 'EAUTH')

    return NextResponse.json(
      {
        error: isAuthError
          ? 'SMTP authentication failed. If you are using Gmail, turn on 2-Step Verification and use a Google App Password, not your regular password.'
          : message,
      },
      { status: isAuthError ? 502 : 500 },
    )
  }
}
