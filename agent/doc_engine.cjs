#!/usr/bin/env node
/* CLI bridge used by agent/agent_service.py to generate/analyze office documents
   using the shared Node document engine. Reads one JSON request from stdin. */
/* eslint-disable @typescript-eslint/no-require-imports */
const engine = require('../lib/documents/engine.cjs')

let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => { input += chunk })
process.stdin.on('end', async () => {
  try {
    const req = JSON.parse(input || '{}')
    let result
    if (req.action === 'generate') {
      result = await engine.generateDocument(req.spec, req.outputPath)
    } else if (req.action === 'analyze') {
      result = await engine.analyzeFile(req.filePath, req.name)
    } else {
      throw new Error('Unknown document action')
    }
    process.stdout.write(JSON.stringify({ ok: true, ...result }))
  } catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, error: String(error && error.message || error) }))
  }
})
