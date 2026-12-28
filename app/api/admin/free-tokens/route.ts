import { NextResponse } from 'next/server'
import { getSessionUserFromRequest } from '@/lib/auth'
import { listFreeTokens, revokeFreeToken } from '@/lib/free-access'

async function requireAdmin(request: Request) {
  const rawAdminEmails = process.env.ADMIN_EMAIL ?? ''
  const user = await getSessionUserFromRequest(request)
  const email = user?.email ?? ''

  if (!rawAdminEmails) {
    return { error: NextResponse.json({ error: 'ADMIN_EMAIL is not configured.' }, { status: 500 }) }
  }
  const adminEmails = rawAdminEmails.split(',').map((e) => e.toLowerCase().trim())
  const isAllowlisted = adminEmails.includes(email.toLowerCase().trim())

  let isDbAdmin = false
  if (!isAllowlisted && process.env.DATABASE_URL) {
    try {
      const { neon } = await import('@neondatabase/serverless')
      const sql = neon(process.env.DATABASE_URL)
      const rows = await sql`SELECT is_admin FROM bag_users WHERE user_id = ${user?.id ?? ''}`
      const row = rows[0] as { is_admin?: boolean | string } | undefined
      isDbAdmin = row?.is_admin === true || row?.is_admin === 'true'
    } catch {
      // Ignore DB check failures
    }
  }

  if (!user || (!isAllowlisted && !isDbAdmin)) {
    return { error: NextResponse.json({ error: 'Unauthorized.' }, { status: 401 }) }
  }
  return { user }
}

export async function GET(request: Request) {
  const gate = await requireAdmin(request)
  if (gate.error) return gate.error
  const tokens = await listFreeTokens(100)
  return NextResponse.json({ tokens })
}

export async function POST(request: Request) {
  const gate = await requireAdmin(request)
  if (gate.error) return gate.error

  let body: { id?: string; action?: string }
  try {
    body = (await request.json()) as { id?: string; action?: string }
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  if (body.action !== 'revoke' || !body.id?.trim()) {
    return NextResponse.json({ error: 'action "revoke" and an id are required.' }, { status: 400 })
  }
  await revokeFreeToken(body.id.trim())
  return NextResponse.json({ ok: true })
}
