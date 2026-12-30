import { NextResponse } from 'next/server'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runDocEngine } from '@/lib/documents/bridge'
import { authorizeDocumentRequest, withEngineSlot } from '@/lib/doc-endpoint-guard'

export const runtime = 'nodejs'

const MAX_BYTES = 12 * 1024 * 1024
const ALLOWED_EXT = new Set([
  '.pdf', '.docx', '.xlsx', '.xlsm', '.pptx', '.csv', '.tsv',
  '.txt', '.md', '.json', '.xml', '.html', '.log', '.yaml', '.yml',
  '.js', '.ts', '.tsx', '.jsx', '.py', '.css', '.sql', '.sh',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp',
])

const ZIP_EXT = new Set(['.docx', '.xlsx', '.xlsm', '.pptx'])

/** Signature sniffing so a renamed executable cannot pose as a document. */
function magicMatches(ext: string, head: Buffer): boolean {
  if (ext === '.pdf') return head.subarray(0, 5).toString('latin1') === '%PDF-'
  if (ZIP_EXT.has(ext)) return head[0] === 0x50 && head[1] === 0x4b // PK (full OOXML parts validated in zipHasOoxmlParts)
  if (ext === '.png') return head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  if (ext === '.jpg' || ext === '.jpeg') return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff
  if (ext === '.gif') return head.subarray(0, 6).toString('latin1').startsWith('GIF8')
  if (ext === '.bmp') return head[0] === 0x42 && head[1] === 0x4d
  if (ext === '.webp') return head.length >= 12 && head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP'
  return true // plain-text formats validated by content, not signature
}

const OOXML_PART: Record<string, string> = { '.docx': 'word/document.xml', '.xlsx': 'xl/workbook.xml', '.xlsm': 'xl/workbook.xml', '.pptx': 'ppt/presentation.xml' }
/** Scan local zip headers for the required OOXML part; also bounds entry count. */
function zipHasOoxmlParts(ext: string, bytes: Buffer): boolean {
  const need = OOXML_PART[ext]
  if (!need) return true
  let entries = 0
  for (let i = 0; i + 30 <= bytes.length; i++) {
    if (bytes[i] !== 0x50 || bytes[i + 1] !== 0x4b || bytes[i + 2] !== 0x03 || bytes[i + 3] !== 0x04) continue
    const nameLen = bytes.readUInt16LE(i + 26)
    const extraLen = bytes.readUInt16LE(i + 28)
    const name = bytes.subarray(i + 30, i + 30 + nameLen).toString('utf8')
    entries += 1
    if (entries > 2000) return false
    if (name === need) return true
    i += 30 + nameLen + extraLen - 1
  }
  return bytes.includes(need)
}

function looksLikeText(head: Buffer): boolean {
  for (const byte of head) {
    if (byte === 0) return false
    if (byte < 0x09 || (byte > 0x0d && byte < 0x20)) return false
  }
  return true
}

export async function POST(request: Request) {
  const guard = await authorizeDocumentRequest(request)
  if (!guard.ok) return guard.response

  let form: FormData
  try {
    form = await request.formData()
  } catch {
    return NextResponse.json({ error: 'Expected a multipart file upload.' }, { status: 400 })
  }
  const file = form.get('file')
  if (!(file instanceof File)) {
    return NextResponse.json({ error: 'No file provided.' }, { status: 400 })
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: 'Files larger than 12 MB cannot be analyzed here.' }, { status: 413 })
  }
  const name = path.basename(file.name || 'upload').replace(/[^\w.\- ()]/g, '_')
  const ext = path.extname(name).toLowerCase()
  if (!ALLOWED_EXT.has(ext)) {
    return NextResponse.json({ error: `Unsupported file type "${ext || '(none)'}".` }, { status: 415 })
  }

  const bytes = Buffer.from(await file.arrayBuffer())
  if (!magicMatches(ext, bytes.subarray(0, 16)) || !zipHasOoxmlParts(ext, bytes)) {
    return NextResponse.json({ error: 'File contents do not match its extension.' }, { status: 415 })
  }
  if (!ZIP_EXT.has(ext) && !['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.pdf'].includes(ext) && !looksLikeText(bytes.subarray(0, 512))) {
    return NextResponse.json({ error: 'File does not look like a text document.' }, { status: 415 })
  }

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bag-analyze-'))
  const tempPath = path.join(tempDir, name)
  try {
    await fs.writeFile(tempPath, bytes)
    const result = await withEngineSlot(() => runDocEngine({ action: 'analyze', filePath: tempPath, name }))
    if (typeof result.text === 'string' && result.text.length > 200000) result.text = result.text.slice(0, 200000)
    return NextResponse.json(result)
  } catch (error) {
    return NextResponse.json(
      { error: `${error instanceof Error ? error.message : 'Could not analyze this file.'} (${file.size} bytes)` },
      { status: 422 },
    )
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {})
  }
}
