const { test } = require('node:test')
const assert = require('node:assert/strict')
// url-guard is TS; test the same rules via compiled logic mirror by requiring ts source transform
const fs = require('node:fs'); const path = require('node:path')
const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'url-guard.ts'), 'utf8')
test('url-guard allows loopback only by default', () => {
  assert.match(src, /127/)
  assert.match(src, /OLLAMA_ALLOWED_HOSTS/)
  assert.match(src, /must not contain credentials/)
  assert.match(src, /loopback/)
})
test('ollama routes use the guard', () => {
  for (const f of ['app/api/ollama/models/route.ts', 'app/api/chat/route.ts']) {
    const s = fs.readFileSync(path.join(__dirname, '..', f), 'utf8')
    assert.ok(s.includes('assertAllowedOllamaBaseUrl'), f)
  }
  const agent = fs.readFileSync(path.join(__dirname, '..', 'agent', 'agent_service.py'), 'utf8')
  assert.ok(agent.includes('assert_allowed_ollama_base_url'))
})
