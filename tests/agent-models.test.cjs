const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const filename = path.resolve(__dirname, '../lib/models.ts')
const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const loaded = new Module(filename, module)
loaded.filename = filename
loaded._compile(compiled, filename)
const { MODEL_OPTIONS, getAgentModelOptions, agentModelProvider } = loaded.exports

test('Agent only offers curated tool-capable coding models', () => {
  const agents = getAgentModelOptions(MODEL_OPTIONS)
  assert.ok(agents.length > 0)
  assert.ok(agents.every(model => agentModelProvider(model.id)))
  assert.equal(agentModelProvider('openrouter/free'), undefined)
  assert.equal(agentModelProvider('ollama:unknown'), undefined)
  assert.equal(agentModelProvider('meta-llama/llama-3.1-8b-instruct'), 'bagfree')
})

test('Agent routes curated models to the matching provider', () => {
  assert.equal(agentModelProvider('qwen/qwen3-235b-a22b-2507'), 'openrouter')
  assert.equal(agentModelProvider('minimaxai/minimax-m2.7'), 'nvidia')
})
