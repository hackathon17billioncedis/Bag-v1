const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')

const filename = path.resolve(__dirname, '../lib/memory-context.ts')
const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const loaded = new Module(filename, module)
loaded.filename = filename
loaded._compile(compiled, filename)
const { extractMemory, memoryContext, relevantHistory } = loaded.exports

test('extracts clear user details without truncating them to a title', () => {
  assert.equal(extractMemory('Remember that I prefer examples in TypeScript.'), 'I prefer examples in TypeScript')
  assert.equal(extractMemory('Call me Baby'), 'Call me Baby')
  assert.equal(extractMemory('What should I remember about this?'), null)
  assert.equal(extractMemory('Explain how databases work'), null)
})

test('ignores legacy automatic summaries when preparing context', () => {
  const items = ['Discussed something', 'I prefer TypeScript'].map(text => ({ id: text, text, createdAt: '', sourceChatId: '' }))
  assert.deepEqual(memoryContext(items), ['I prefer TypeScript'])
})

test('ranks relevant past messages and omits unrelated messages', () => {
  assert.deepEqual(relevantHistory('TypeScript project settings', [
    { content: 'A recipe for rice' },
    { content: 'TypeScript project setup' },
    { content: 'Project notes' },
  ]), ['TypeScript project setup', 'Project notes'])
})
