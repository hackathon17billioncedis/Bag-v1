const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')

process.env.AUTH_SECRET = 'test-auth-secret-for-otp'
process.env.DATABASE_URL = 'postgres://unused-local-stub'

const rateRows = new Map()
const otpRows = new Map()

async function fakeSql(strings, ...params) {
  const query = strings.join('?').replace(/\s+/g, ' ')
  if (query.includes('CREATE TABLE')) return []
  if (query.includes('SELECT count, window_start FROM bag_otp_rate')) {
    const row = rateRows.get(params[0])
    return row ? [{ count: String(row.count), window_start: row.window_start }] : []
  }
  if (query.includes('INSERT INTO bag_otp_rate')) {
    rateRows.set(params[0], { count: 1, window_start: new Date(params[2]) })
    return []
  }
  if (query.includes('UPDATE bag_otp_rate')) {
    const row = rateRows.get(params[1])
    if (row) row.count += 1
    return []
  }
  if (query.includes('DELETE FROM bag_otp_rate')) {
    rateRows.delete(params[0])
    return []
  }
  if (query.includes('SELECT hashed_otp, expires_at FROM bag_otp')) {
    const row = otpRows.get(params[0])
    return row ? [row] : []
  }
  if (query.includes('UPDATE bag_otp_rate SET last_used_at')) return []
  if (query.includes('DELETE FROM bag_otp WHERE')) {
    otpRows.delete(params[0])
    return []
  }
  if (query.includes('INSERT INTO bag_otp')) return []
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

test('OTP hash is email-bound HMAC, not a bare SHA-256 of the code', () => {
  const a = auth.hashOTP('123456', 'user@example.com')
  const b = auth.hashOTP('123456', 'other@example.com')
  assert.notEqual(a, b)
  assert.notEqual(a, require('node:crypto').createHash('sha256').update('123456').digest('hex'))
  assert.equal(auth.hashOTP('123456', 'USER@EXAMPLE.COM'), a)
})

test('OTP verification is throttled per email and cleared after success', async () => {
  const email = 'brute@example.com'
  const hashed = auth.hashOTP('654321', email)
  otpRows.set(email.toLowerCase(), { hashed_otp: hashed, expires_at: new Date(Date.now() + 600000) })

  for (let i = 1; i <= 5; i += 1) {
    const gate = await auth.checkOtpVerifyRateLimit(email)
    assert.equal(gate.allowed, true)
    assert.equal(await auth.validateOTP(email, `00000${i}`), false)
  }
  const blocked = await auth.checkOtpVerifyRateLimit(email)
  assert.equal(blocked.allowed, false)
  assert.ok(blocked.retryAfterSeconds > 0)

  await auth.clearOtpVerifyRateLimit(email)
  assert.equal((await auth.checkOtpVerifyRateLimit(email)).allowed, true)
  assert.equal(await auth.validateOTP(email, '654321'), true)
  assert.equal(await auth.validateOTP(email, '654321'), false)
})

test('rate limiter resets its window without a global table sweep', async () => {
  const key = 'pw-login:window@example.com:1.2.3.4'
  rateRows.delete(key)
  for (let i = 0; i < 10; i += 1) {
    assert.equal(await auth.checkPasswordRateLimit('window@example.com', '1.2.3.4'), true)
  }
  assert.equal(await auth.checkPasswordRateLimit('window@example.com', '1.2.3.4'), false)
})
