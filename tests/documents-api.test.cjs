const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'); const path = require('node:path')
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')
test('document generate route is guarded and bounded', () => {
  const s = read('app/api/documents/generate/route.ts')
  assert.ok(s.includes('authorizeDocumentRequest'))
  assert.ok(s.includes('withEngineSlot'))
  assert.ok(s.includes('25 * 1024 * 1024'))
})
test('bridge timeout is 60s', () => {
  assert.ok(read('lib/documents/bridge.ts').includes('60000'))
})
test('analyze validates OOXML parts', () => {
  const s = read('app/api/documents/analyze/route.ts')
  assert.ok(s.includes('zipHasOoxmlParts'))
  assert.ok(s.includes('word/document.xml'))
})
test('service quota helper exists', () => {
  assert.ok(read('lib/free-access.ts').includes('consumeServiceQuota'))
  assert.ok(read('app/api/stt/route.ts').includes("consumeServiceQuota('stt'"))
  assert.ok(read('app/api/tts/route.ts').includes("consumeServiceQuota('tts'"))
})
