const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')

process.env.AUTH_SECRET = 'test-auth-secret-for-session'
process.env.DATABASE_URL = 'postgres://unused-local-stub'
process.env.SITE_URL = 'https://bag-v.netlify.app'

const revoked = new Set()
const versions = new Map()

async function fakeSql(strings, ...params) {
  const q = strings.join('?').replace(/\s+/g, ' ')
  if (q.includes('CREATE TABLE')) return []
  if (q.includes('SELECT jti FROM bag_session_revoked')) {
    return revoked.has(params[0]) ? [{ jti: params[0] }] : []
  }
  if (q.includes('INSERT INTO bag_session_revoked')) {
    revoked.add(params[0])
    return []
  }
  if (q.includes('SELECT version FROM bag_session_version')) {
    return versions.has(params[0]) ? [{ version: versions.get(params[0]) }] : []
  }
  if (q.includes('INSERT INTO bag_session_version')) {
    versions.set(params[0], versions.get(params[0]) ? versions.get(params[0]) + 1 : 2)
    return []
  }
  if (q.includes('SELECT hashed_otp')) return []
  if (q.includes('SELECT count, window_start')) return []
  return []
}

const filename = path.resolve(__dirname, '../lib/auth.ts')
const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText
const loaded = new Module(filename, module)
loaded.filename = filename
loaded.paths = Module._nodeModulePaths(path.dirname(filename))
loaded.require = (id) =>
  id === '@neondatabase/serverless' ? { neon: () => fakeSql } : Module.prototype.require.call(loaded, id)
loaded._compile(compiled, filename)
const auth = loaded.exports

function fakeResponse() {
  const entries = []
  return {
    entries,
    cookies: { set: (name, value, options) => entries.push({ name, value, options }) },
    get cookie() { return entries.find((c) => c.name === auth.AUTH_COOKIE_NAME) },
  }
}

function requestWithCookie(token) {
  return { headers: { get: (name) => (name === 'cookie' ? `${auth.AUTH_COOKIE_NAME}=${token}` : null) } }
}

test('session cookie is 30 days, HttpOnly, SameSite=Lax and Secure on HTTPS', () => {
  assert.equal(auth.SESSION_MAX_AGE_SECONDS, 30 * 24 * 60 * 60)
  const res = fakeResponse()
  auth.setSessionCookie(res, 'test-token')
  assert.equal(auth.clearSessionCookie(res), undefined)
  assert.equal(res.cookie.options.maxAge, 30 * 24 * 60 * 60)
  assert.equal(res.cookie.options.httpOnly, true)
  assert.equal(res.cookie.options.sameSite, 'lax')
  assert.equal(res.cookie.options.secure, true)
  assert.equal(res.entries[1].options.maxAge, 0)
})

test('logout revokes a single JWT session server-side', async () => {
  const user = { id: 'user_abc', email: 'abc@example.com', name: 'Abc', picture: null }
  const token = await auth.createSessionToken(user)
  assert.ok((await auth.getSessionUserFromRequest(requestWithCookie(token)))?.id === user.id)
  await auth.revokeSessionToken(token)
  assert.equal(await auth.getSessionUserFromRequest(requestWithCookie(token)), null)
})

test('revokeAllUserSessions invalidates previously issued tokens', async () => {
  const user = { id: 'user_def', email: 'def@example.com', name: 'Def', picture: null }
  const oldToken = await auth.createSessionToken(user)
  assert.ok((await auth.getSessionUserFromRequest(requestWithCookie(oldToken)))?.id === user.id)
  await auth.revokeAllUserSessions(user.id)
  assert.equal(await auth.getSessionUserFromRequest(requestWithCookie(oldToken)), null)
  const freshToken = await auth.createSessionToken(user)
  assert.ok((await auth.getSessionUserFromRequest(requestWithCookie(freshToken)))?.id === user.id)
})
