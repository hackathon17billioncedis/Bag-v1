import { spawn } from 'node:child_process'
import path from 'node:path'

export type DocEngineResult = {
  ok: boolean
  error?: string
  format?: string
  name?: string
  size?: number
  text?: string
  pages?: number
  slides?: number
  sheets?: number
  sections?: number
}

/** Run the shared CommonJS document engine in a clean Node process.
    Avoids Next.js bundler quirks with pdf.js/pdf-parse and keeps the
    Next.js routes and local Python agent on the exact same implementation. */
export function runDocEngine(payload: Record<string, unknown>, timeoutMs = 60000): Promise<DocEngineResult> {
  return new Promise((resolve, reject) => {
    const script = path.join(process.cwd(), 'agent', 'doc_engine.cjs')
    const child = spawn(process.execPath, [script], {
      cwd: process.cwd(),
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('Document processing timed out.'))
    }, timeoutMs)
    child.stdout.on('data', (chunk) => { stdout += String(chunk) })
    child.stderr.on('data', (chunk) => { stderr += String(chunk) })
    child.on('error', (error) => { clearTimeout(timer); reject(error) })
    child.on('close', () => {
      clearTimeout(timer)
      try {
        const parsed = JSON.parse(stdout.trim() || '{}') as DocEngineResult
        if (!parsed.ok) {
          reject(new Error(parsed.error || stderr.slice(-400) || 'Document processing failed.'))
        } else {
          resolve(parsed)
        }
      } catch {
        reject(new Error(stderr.slice(-400) || 'Document engine returned an invalid response.'))
      }
    })
    child.stdin.end(JSON.stringify(payload))
  })
}
