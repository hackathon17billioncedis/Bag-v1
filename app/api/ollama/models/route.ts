import { NextResponse } from 'next/server'
import { getSessionUserFromRequest } from '@/lib/auth'
import { getUserSettings } from '@/lib/persistence'

export async function GET(request: Request) {
  const sessionUser = await getSessionUserFromRequest(request)
  if (!sessionUser?.id) {
    return NextResponse.json({ error: 'Sign in first.' }, { status: 401 })
  }

  const url = new URL(request.url)
  const settings = (await getUserSettings(sessionUser.id)).settings
  const baseUrl = (
    url.searchParams.get('baseUrl')?.trim() ||
    settings.ollamaBaseUrl?.trim() ||
    'http://127.0.0.1:11434'
  ).replace(/\/+$/, '')

  try {
    const response = await fetch(`${baseUrl}/api/tags`, {
      signal: AbortSignal.timeout(4000),
      cache: 'no-store',
    })
    if (!response.ok) {
      return NextResponse.json(
        { error: `Ollama returned ${response.status} at ${baseUrl}.` },
        { status: 502 },
      )
    }
    const payload = (await response.json()) as { models?: Array<{ name?: string }> }
    const models = (payload.models ?? [])
      .map((model) => model.name)
      .filter((name): name is string => Boolean(name))
    return NextResponse.json({ baseUrl, models })
  } catch {
    return NextResponse.json(
      { error: `Could not reach Ollama at ${baseUrl}. Is \`ollama serve\` running?` },
      { status: 502 },
    )
  }
}
