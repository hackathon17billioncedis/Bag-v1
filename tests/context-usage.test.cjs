const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')

const filename = path.resolve(__dirname, '../lib/context-usage.ts')
const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const loaded = new Module(filename, module)
loaded.filename = filename
loaded._compile(compiled, filename)
const {
  computeContextUsage,
  contextWindowForModel,
  estimateTokens,
  formatTokenCount,
} = loaded.exports

test('estimates tokens from ASCII and non-ASCII text', () => {
  assert.equal(estimateTokens(''), 0)
  assert.equal(estimateTokens('hello world!'), 3)
  assert.ok(estimateTokens('héllo wörld') >= 3)
})

test('resolves context windows per model with sane fallbacks', () => {
  assert.equal(contextWindowForModel('meta-llama/llama-3.1-8b-instruct'), 131072)
  assert.equal(contextWindowForModel('nvidia/nemotron-3-super-120b-a12b'), 1048576)
  assert.equal(contextWindowForModel('ollama:llama3.2'), 8192)
  assert.equal(contextWindowForModel('some/unknown-model'), 128000)
})

test('formats token counts compactly', () => {
  assert.equal(formatTokenCount(512), '512')
  assert.equal(formatTokenCount(8400), '8.4k')
  assert.equal(formatTokenCount(128000), '128k')
  assert.equal(formatTokenCount(1048576), '1M')
  assert.equal(formatTokenCount(1200000), '1.2M')
})

test('computes estimated context usage with breakdown', () => {
  const usage = computeContextUsage({
    modelId: 'meta-llama/llama-3.1-8b-instruct',
    systemPrompt: 'a'.repeat(400),
    memory: ['I prefer TypeScript'],
    messages: [{ content: 'b'.repeat(400) }, { content: 'c'.repeat(400) }],
    attachments: [{ content: 'd'.repeat(400) }],
  })
  assert.equal(usage.source, 'estimated')
  assert.equal(usage.window, 131072)
  assert.equal(usage.breakdown.system, 100)
  assert.ok(usage.breakdown.memory > 0)
  assert.equal(usage.breakdown.conversation, 208)
  assert.ok(usage.breakdown.attachments > 100)
  assert.ok(usage.used > 0 && usage.used < usage.window)
  assert.ok(usage.percent > 0 && usage.percent < 1)
})

test('prefers measured provider usage and clamps percent at 100', () => {
  const usage = computeContextUsage({
    modelId: 'ollama:llama3.2',
    systemPrompt: 'x',
    messages: [{ content: 'y' }],
    measured: { promptTokens: 9000, completionTokens: 500 },
  })
  assert.equal(usage.source, 'measured')
  assert.equal(usage.used, 9500)
  assert.equal(usage.window, 8192)
  assert.equal(usage.percent, 100)
  assert.equal(usage.remaining, 0)
})
