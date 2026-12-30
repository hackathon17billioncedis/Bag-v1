import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runDocEngine } from '@/lib/documents/bridge'
import { authorizeDocumentRequest, withEngineSlot } from '@/lib/doc-endpoint-guard'

export const runtime = 'nodejs'

const MIME: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}

type GenerateBody = {
  format?: string
  title?: string
  subtitle?: string
  author?: string
  content?: string
  spec?: Record<string, unknown>
  sections?: unknown[]
  slides?: unknown[]
  sheets?: unknown[]
  theme?: Record<string, unknown>
}

function normalizeFilename(value: string): string {
  return (value || 'Bag-v2 Document')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'Bag-v2 Document'
}

export async function POST(request: Request) {
  const guard = await authorizeDocumentRequest(request)
  if (!guard.ok) return guard.response
  const declaredLength = Number(request.headers.get('content-length') || 0)
  if (declaredLength > 2 * 1024 * 1024) {
    return Response.json({ error: 'Document request too large.' }, { status: 413 })
  }
  let body: GenerateBody
  try {
    body = (await request.json()) as GenerateBody
  } catch {
    return Response.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const format = String(body.format || '').toLowerCase().replace(/^\./, '')
  if (!MIME[format]) {
    return Response.json({ error: 'Choose pdf, docx, pptx or xlsx.' }, { status: 400 })
  }
  const title = normalizeFilename(String(body.title || '').trim() || String(body.content || '').split('\n')[0].slice(0, 80))
  const spec: Record<string, unknown> = {
    format,
    title,
    subtitle: body.subtitle,
    author: body.author,
    theme: body.theme,
    ...(body.spec || {}),
    ...(body.sections ? { sections: body.sections } : {}),
    ...(body.slides ? { slides: body.slides } : {}),
    ...(body.sheets ? { sheets: body.sheets } : {}),
    ...(!body.spec && !body.sections && !body.slides && !body.sheets
      ? { content: String(body.content || title).slice(0, 120000) }
      : {}),
  }

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bag-doc-'))
  const tempPath = path.join(tempDir, `output.${format}`)
  try {
    const meta = await withEngineSlot(() => runDocEngine({ action: 'generate', spec, outputPath: tempPath }))
    if ((await fs.stat(tempPath)).size > 25 * 1024 * 1024) {
      return Response.json({ error: 'Generated document exceeds 25 MB.' }, { status: 413 })
    }
    const bytes = await fs.readFile(tempPath)
    const filename = `${title}.${format}`
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': MIME[format],
        'Content-Length': String(bytes.length),
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'X-Bag-Document': JSON.stringify({ filename, ...meta }),
        'Cache-Control': 'no-store',
      },
    })
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'Document generation failed.' }, { status: 500 })
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {})
  }
}
