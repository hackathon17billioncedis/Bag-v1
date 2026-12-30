const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')

process.env.AUTH_SECRET = 'test-secret-for-secret-box-unit-tests'
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bag-keys-'))
process.env.AGENT_KEYS_SQLITE_PATH = path.join(tmpDir, 'agent-keys.sqlite')
delete process.env.DATABASE_URL

function loadTs(relPath, overrides = {}) {
  const filename = path.resolve(__dirname, '..', relPath)
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  loaded.require = (id) => (id in overrides ? overrides[id] : Module.prototype.require.call(loaded, id))
  loaded._compile(compiled, filename)
  return loaded.exports
}

const box = loadTs('lib/secret-box.ts')

test('seals and opens secrets, passes through legacy plaintext', () => {
  const sealed = box.sealSecret('sk-openrouter-secret-1234')
  assert.ok(sealed.startsWith('enc:v1:'))
  assert.notEqual(sealed, 'sk-openrouter-secret-1234')
  assert.equal(box.openSecret(sealed), 'sk-openrouter-secret-1234')
  assert.equal(box.openSecret('sk-legacy-plaintext'), 'sk-legacy-plaintext')
  assert.equal(box.sealSecret(sealed), sealed)
  assert.equal(box.openSecret(sealed.slice(0, -3) + 'AAA'), '')
  assert.equal(box.sealSecret(''), '')
})

test('publicSettings strips keys and exposes flags and masked tails', () => {
  const safe = box.publicSettings({
    defaultModel: 'meta-llama/llama-3.1-8b-instruct',
    apiKeyOpenRouter: box.sealSecret('sk-openrouter-9876'),
    apiKeyOpenAI: '',
    ollamaBaseUrl: 'http://127.0.0.1:11434',
  })
  assert.equal(safe.defaultModel, 'meta-llama/llama-3.1-8b-instruct')
  assert.equal(safe.apiKeyOpenRouter, undefined)
  assert.equal(safe.hasApiKeyOpenRouter, 'true')
  assert.equal(safe.apiKeyOpenRouterMasked, '••••••••9876')
  assert.equal(safe.hasApiKeyOpenAI, 'false')
})

test('agent key handles are short-lived and single-use', async () => {
  const handles = loadTs('lib/local-key-handles.ts', {
    '@/lib/persistence': {
      getUserSettings: async () => ({ settings: { apiKeyOpenRouter: box.sealSecret('sk-handle-key-4321') } }),
    },
    '@/lib/secret-box': box,
  })
  const issued = await handles.issueAgentKeyHandle('user-1', 'openrouter')
  assert.ok(issued.handle.startsWith('bagkey_'))
  assert.equal(handles.consumeAgentKeyHandle(issued.handle), 'sk-handle-key-4321')
  assert.equal(handles.consumeAgentKeyHandle(issued.handle), null)
  assert.equal(await handles.issueAgentKeyHandle('user-1', 'nvidia'), null)
  assert.equal(handles.consumeAgentKeyHandle('sk-handle-key-4321'), null)
})
