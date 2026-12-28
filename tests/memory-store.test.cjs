const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bag-memory-'))
process.env.MEMORY_SQLITE_PATH = path.join(tmpDir, 'memories.sqlite')
delete process.env.DATABASE_URL

const filename = path.resolve(__dirname, '../lib/memory-store.ts')
const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText
const loaded = new Module(filename, module)
loaded.filename = filename
loaded.paths = Module._nodeModulePaths(path.dirname(filename))
loaded._compile(compiled, filename)
const { getUserMemory, appendMemoryNote, updateMemoryItem, deleteMemoryItem } = loaded.exports

function note(id, text, createdAt = new Date().toISOString()) {
  return { id, text, createdAt, sourceChatId: 'chat-1' }
}

test('stores memories in sqlite, newest first, isolated per user', async () => {
  assert.equal(fs.existsSync(process.env.MEMORY_SQLITE_PATH), false)
  await appendMemoryNote('user-a', note('a1', 'I prefer TypeScript', '2026-01-01T00:00:00.000Z'))
  await appendMemoryNote('user-a', note('a2', 'Call me Baby', '2026-01-02T00:00:00.000Z'))
  await appendMemoryNote('user-b', note('b1', 'I live in Accra', '2026-01-03T00:00:00.000Z'))

  assert.equal(fs.existsSync(process.env.MEMORY_SQLITE_PATH), true)
  const a = await getUserMemory('user-a')
  assert.equal(a.storageAvailable, true)
  assert.deepEqual(a.items.map((item) => item.text), ['Call me Baby', 'I prefer TypeScript'])

  const b = await getUserMemory('user-b')
  assert.deepEqual(b.items.map((item) => item.text), ['I live in Accra'])
})

test('deduplicates by text (case-insensitive) and keeps at most 25 notes', async () => {
  await appendMemoryNote('user-c', note('c1', 'I like tea', '2026-01-01T00:00:00.000Z'))
  await appendMemoryNote('user-c', note('c2', '  i like TEA ', '2026-01-02T00:00:00.000Z'))
  let items = (await getUserMemory('user-c')).items
  assert.deepEqual(items.map((item) => item.id), ['c2'])

  for (let i = 0; i < 30; i += 1) {
    await appendMemoryNote('user-c', note(`m${i}`, `Note ${i}`, new Date(Date.UTC(2026, 1, 1, 0, i)).toISOString()))
  }
  items = (await getUserMemory('user-c')).items
  assert.equal(items.length, 25)
  assert.equal(items[0].text, 'Note 29')
  assert.equal(items.at(-1).text, 'Note 5')
})

test('edits and deletes only the owning user’s memories', async () => {
  await appendMemoryNote('user-d', note('d1', 'Old text'))
  assert.equal((await updateMemoryItem('user-e', 'd1', 'Hacked')).ok, false)
  assert.equal((await updateMemoryItem('user-d', 'd1', 'New text')).ok, true)
  assert.deepEqual((await getUserMemory('user-d')).items.map((item) => item.text), ['New text'])

  assert.equal((await deleteMemoryItem('user-e', 'd1')).ok, false)
  assert.equal((await deleteMemoryItem('user-d', 'd1')).ok, true)
  assert.deepEqual((await getUserMemory('user-d')).items, [])
  assert.equal((await deleteMemoryItem('user-d', 'd1')).ok, false)
})
