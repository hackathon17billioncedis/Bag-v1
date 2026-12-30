import crypto from 'crypto'

/** Envelope prefix for AES-256-GCM sealed settings values. */
const SEAL_PREFIX = 'enc:v1:'

function encryptionKey(): Buffer {
  const secret =
    process.env.AUTH_SECRET?.trim() ||
    process.env.SETTINGS_ENCRYPTION_KEY?.trim() ||
    ''
  if (!secret) {
    throw new Error('AUTH_SECRET is required to encrypt saved API keys.')
  }
  return crypto.createHash('sha256').update(`bag-v2:secret-box:v1:${secret}`).digest()
}

export function isSecretSettingKey(key: string): boolean {
  return /^apiKey/i.test(key)
}

export function isSealedSecret(value: string): boolean {
  return typeof value === 'string' && value.startsWith(SEAL_PREFIX)
}

/** Encrypt a plaintext secret for storage. Already-sealed and empty values pass through. */
export function sealSecret(value: string): string {
  if (!value || isSealedSecret(value)) return value
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv)
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${SEAL_PREFIX}${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`
}

/** Decrypt a sealed secret. Legacy plaintext values are returned unchanged. */
export function openSecret(value: string): string {
  if (!value || !isSealedSecret(value)) return value
  const parts = value.slice(SEAL_PREFIX.length).split(':')
  if (parts.length !== 3) return ''
  try {
    const [ivPart, tagPart, dataPart] = parts
    const iv = Buffer.from(ivPart, 'base64url')
    const tag = Buffer.from(tagPart, 'base64url')
    const data = Buffer.from(dataPart, 'base64url')
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
  } catch {
    return ''
  }
}

export function maskSecret(value: string): string {
  if (!value) return ''
  const tail = value.slice(-4)
  return `••••••••${tail}`
}

/** Strip secret values from settings sent to the browser, exposing only status flags. */
export function publicSettings(settings: Record<string, string>): Record<string, string> {
  const safe: Record<string, string> = {}
  for (const [key, value] of Object.entries(settings)) {
    if (!isSecretSettingKey(key)) {
      safe[key] = value
      continue
    }
    const plain = openSecret(value)
    const flagName = `has${key.charAt(0).toUpperCase()}${key.slice(1)}`
    safe[flagName] = plain ? 'true' : 'false'
    if (plain) safe[`${key}Masked`] = maskSecret(plain)
  }
  return safe
}
