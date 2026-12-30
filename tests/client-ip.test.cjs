const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')

function loadTs(file, overrides = {}) {
  const filename = path.resolve(file)
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText
  const m = new Module(filename, module)
  m.filename = filename
  m.paths = Module._nodeModulePaths(path.dirname(filename))
  m.require = (id) => (id in overrides ? overrides[id] : Module.prototype.require.call(m, id))
  m._compile(compiled, filename)
  return m.exports
}

function req(headers) {
  return { headers: { get: (name) => headers[name.toLowerCase()] ?? null } }
}

test('ignores forwarded headers when TRUST_PROXY_HEADERS is unset', () => {
  delete process.env.TRUST_PROXY_HEADERS
  const { clientIpFromRequest } = loadTs('lib/client-ip.ts')
  assert.equal(clientIpFromRequest(req({ 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '5.6.7.8' })), null)
})

test('honors valid forwarded IP when trusted proxy mode is on', () => {
  process.env.TRUST_PROXY_HEADERS = 'true'
  const { clientIpFromRequest } = loadTs('lib/client-ip.ts')
  assert.equal(clientIpFromRequest(req({ 'x-forwarded-for': '1.2.3.4, 9.9.9.9' })), '1.2.3.4')
  assert.equal(clientIpFromRequest(req({ 'x-real-ip': '2001:db8::1' })), '2001:db8::1')
})

test('rejects malformed forwarded values', () => {
  process.env.TRUST_PROXY_HEADERS = 'true'
  const { clientIpFromRequest } = loadTs('lib/client-ip.ts')
  assert.equal(clientIpFromRequest(req({ 'x-forwarded-for': 'not-an-ip' })), null)
  assert.equal(clientIpFromRequest(req({ 'x-forwarded-for': '999.1.1.1' })), null)
  assert.equal(clientIpFromRequest(req({})), null)
})

test('re-export from free-access still works', () => {
  process.env.TRUST_PROXY_HEADERS = 'true'
  const models = loadTs('lib/models.ts')
  const clientIp = loadTs('lib/client-ip.ts')
  const fakeNeon = { neon: () => async () => [] }
  const free = loadTs('lib/free-access.ts', {
    '@neondatabase/serverless': fakeNeon,
    '@/lib/models': models,
    '@/lib/client-ip': clientIp,
  })
  assert.equal(typeof free.clientIpFromRequest, 'function')
  assert.equal(free.clientIpFromRequest(req({ 'x-forwarded-for': '8.8.8.8' })), '8.8.8.8')
  delete process.env.TRUST_PROXY_HEADERS
})
