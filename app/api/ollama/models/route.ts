import { NextResponse } from 'next/server'
import { getSessionUserFromRequest } from '@/lib/auth'
import { getUserSettings } from '@/lib/persistence'
import { assertAllowedOllamaBaseUrl } from '@/lib/url-guard'

type OllamaTagModel = {
  name?: string
  capabilities?: unknown
  details?: { context_length?: number } | null
}

type OllamaModelDetail = {
  name: string
  capabilities: string[]
  contextLength: number | null
  /** True when Ollama reports tool-calling support — eligible for Agent mode. */
  agentCapable: boolean
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

async function showCapabilities(baseUrl: string, name: string): Promise<string[]> {
  try {
    const response = await fetch(`${baseUrl}/api/show`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
      signal: AbortSignal.timeout(2500),
    })
    if (!response.ok) return []
    const payload = (await response.json()) as { capabilities?: unknown }
    return stringList(payload.capabilities)
  } catch {
    return []
  }
}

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
  let safeBaseUrl: string
  try { safeBaseUrl = assertAllowedOllamaBaseUrl(baseUrl) } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Invalid Ollama base URL.' }, { status: 400 })
  }

  try {
    const response = await fetch(`${safeBaseUrl}/api/tags`, {
      signal: AbortSignal.timeout(4000),
      cache: 'no-store',
    })
    if (!response.ok) {
      return NextResponse.json(
        { error: `Ollama returned ${response.status} at ${baseUrl}.` },
        { status: 502 },
      )
    }
    const payload = (await response.json()) as { models?: OllamaTagModel[] }
    const tagged = (payload.models ?? []).filter(
      (model): model is OllamaTagModel & { name: string } =>
        typeof model?.name === 'string' && model.name.length > 0,
    )

    const details: OllamaModelDetail[] = await Promise.all(
      tagged.map(async (model) => {
        let capabilities = stringList(model.capabilities)
        if (capabilities.length === 0) {
          capabilities = await showCapabilities(safeBaseUrl, model.name)
        }
        return {
          name: model.name,
          capabilities,
          contextLength:
            typeof model.details?.context_length === 'number' ? model.details.context_length : null,
          agentCapable: capabilities.includes('tools'),
        }
      }),
    )

    return NextResponse.json({
      baseUrl,
      models: details.map((detail) => detail.name),
      details,
    })
  } catch {
    return NextResponse.json(
      { error: `Could not reach Ollama at ${baseUrl}. Is \`ollama serve\` running?` },
      { status: 502 },
    )
  }
}
