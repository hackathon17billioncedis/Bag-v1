import { NextResponse } from 'next/server'
import { getSessionUserFromRequest } from '@/lib/auth'
import { freeModelsEnabled, freeUserModels, issueUserToken } from '@/lib/free-access'

export async function POST(request: Request) {
  const user = await getSessionUserFromRequest(request)
  if (!user) {
    return NextResponse.json({ error: 'Sign in to get your free-model token.' }, { status: 401 })
  }
  if (!freeModelsEnabled()) {
    return NextResponse.json({ error: 'Free models are currently unavailable.' }, { status: 403 })
  }

  let rotate = false
  try {
    const body = (await request.json().catch(() => ({}))) as { rotate?: boolean }
    rotate = body.rotate === true
  } catch {
    rotate = false
  }

  try {
    const issued = await issueUserToken({ id: user.id, email: user.email }, rotate)
    if (!issued) {
      return NextResponse.json({ error: 'Could not issue a token right now.' }, { status: 500 })
    }
    return NextResponse.json(
      {
        // Plaintext is returned only when a token is created/rotated; it is
        // stored hashed server-side and cannot be recovered afterwards.
        token: issued.created ? issued.token : undefined,
        created: issued.created,
        prefix: issued.prefix,
        scope: 'user',
        models: freeUserModels(),
      },
      { status: issued.created ? 201 : 200 },
    )
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Could not issue a token.' },
      { status: 500 },
    )
  }
}
