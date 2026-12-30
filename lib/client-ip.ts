/**
 * Client IP resolution for rate limiting and guest quotas.
 *
 * Forwarded headers are only honored when TRUST_PROXY_HEADERS=true (i.e. the
 * deployment sits behind a trusted proxy such as Vercel's edge). On direct or
 * desktop/localhost deployments, headers are caller-controlled and must be
 * ignored so a spoofed X-Forwarded-For cannot reset quotas.
 */

const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/
const IPV6 = /^[0-9a-f:]+$/i

function looksLikeIp(value: string): boolean {
  if (IPV4.test(value)) {
    return value.split('.').every((part) => Number(part) <= 255)
  }
  if (value.includes(':')) return IPV6.test(value) && value.length <= 45
  return false
}

export function clientIpFromRequest(request: Request): string | null {
  if (process.env.TRUST_PROXY_HEADERS?.trim().toLowerCase() !== 'true') {
    return null
  }
  const forwarded = request.headers.get('x-forwarded-for')
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim() || ''
    if (looksLikeIp(first)) return first
  }
  const real = request.headers.get('x-real-ip')?.trim() || ''
  return looksLikeIp(real) ? real : null
}
