import { NextResponse } from 'next/server'
import {
  clientIpFromRequest,
  consumeGuestQuota,
  consumeUserQuota,
  freeModelsEnabled,
  tokenAllowsModel,
  verifyFreeToken,
} from '@/lib/free-access'
import { normalizeModelId } from '@/lib/models'

/** Some upstream providers reject echoed assistant fields (e.g. `refusal`)
 * on follow-up requests; strip fields the chat-completions API doesn't accept back. */
function sanitizeMessage(message: Record<string, unknown>): Record<string, unknown> {
  const { refusal: _refusal, logprobs: _logprobs, reasoning_details: _rd, ...rest } = message
  return rest
}

function sanitizeMessages(messages: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return messages.map(sanitizeMessage)
}

function sanitizeCompletionJson(text: string): string {
  try {
    const parsed = JSON.parse(text) as {
      choices?: Array<{ message?: Record<string, unknown> }>
    }
    if (Array.isArray(parsed.choices)) {
      for (const choice of parsed.choices) {
        if (choice.message) choice.message = sanitizeMessage(choice.message)
      }
    }
    return JSON.stringify(parsed)
  } catch {
    return text
  }
}

/**
 * Free-model proxy for the local agent service (and any token holder).
 * The real OpenRouter key never leaves the server; callers present a
 * Bag-v2 app/guest token obtained at sign-in (or guest preview).
 * Non-streaming OpenAI-compatible pass-through so tool calls survive.
 */
export async function POST(request: Request) {
  const declaredLength = Number(request.headers.get('content-length') || 0)
  if (declaredLength > 2 * 1024 * 1024) {
    return NextResponse.json({ error: 'Request body too large.' }, { status: 413 })
  }
  if (!freeModelsEnabled()) {
    return NextResponse.json({ error: 'Free models are currently unavailable.' }, { status: 403 })
  }

  const authHeader = request.headers.get('authorization') ?? ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
  if (!token) {
    return NextResponse.json({ error: 'A Bag-v2 access token is required.' }, { status: 401 })
  }

  const record = await verifyFreeToken(token)
  if (!record) {
    return NextResponse.json({ error: 'Invalid or expired access token.' }, { status: 401 })
  }

  let body: {
    model?: string
    messages?: Array<{ role: string; content: string }>
    tools?: unknown
    tool_choice?: unknown
    temperature?: number
    max_tokens?: number
  }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }

  const model = normalizeModelId((body.model ?? '').trim())
  if (Array.isArray(body.messages) && body.messages.length > 200) {
    return NextResponse.json({ error: 'Too many messages (max 200).' }, { status: 413 })
  }
  if (!model || !Array.isArray(body.messages) || body.messages.length === 0) {
    return NextResponse.json({ error: 'model and messages are required.' }, { status: 400 })
  }
  if (!tokenAllowsModel(record, model)) {
    return NextResponse.json(
      {
        error:
          record.scope === 'guest'
            ? 'Guest preview is limited to Llama 3.1 8B. Sign in for more models.'
            : 'This model is not included in free access. Bring your own API key for it.',
      },
      { status: 403 },
    )
  }

  const withinQuota =
    record.scope === 'guest'
      ? await consumeGuestQuota(clientIpFromRequest(request))
      : await consumeUserQuota(record.userId)
  if (!withinQuota) {
    return NextResponse.json(
      { error: 'Free-model quota reached. Try again later, sign in, or add your own API key.' },
      { status: 429 },
    )
  }

  const apiKey = process.env.OPENROUTER_API_KEY?.trim()
  if (!apiKey) {
    return NextResponse.json({ error: 'OPENROUTER_API_KEY is not configured on the server.' }, { status: 500 })
  }

  const siteUrl = process.env.SITE_URL ?? process.env.APP_URL ?? 'http://localhost:3000'
  const appName = process.env.APP_NAME ?? 'Bag-v2'

  const upstream = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': siteUrl,
      'X-Title': appName,
    },
    body: JSON.stringify({
      model,
      messages: sanitizeMessages(body.messages as Array<Record<string, unknown>>),
      ...(body.tools ? { tools: body.tools } : {}),
      ...(body.tool_choice ? { tool_choice: body.tool_choice } : {}),
      temperature: typeof body.temperature === 'number' ? body.temperature : 0.2,
      ...(typeof body.max_tokens === 'number' ? { max_tokens: body.max_tokens } : {}),
      stream: false,
    }),
  })

  const text = sanitizeCompletionJson(await upstream.text())
  return new NextResponse(text, {
    status: upstream.status,
    headers: { 'Content-Type': upstream.headers.get('content-type') ?? 'application/json' },
  })
}
