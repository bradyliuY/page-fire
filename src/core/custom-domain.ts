// Custom-domain hostname normalization + validation.
//
// Hostnames are stored and routed in normalized ASCII form (lowercase,
// punycode via WHATWG URL IDNA, trailing dot stripped). Validation is strict
// by design: bind requests come from users, but the value ends up in nginx
// config, ACME commands and file paths — anything that can't be a plain
// DNS subdomain label chain is rejected here, once, for every consumer.

import { ValidationError } from './validate.js'

export const MAX_HOSTNAME_LENGTH = 253
export const MAX_LABEL_LENGTH = 63
/**
 * Minimum labels: v1 requires a subdomain (CNAME ingress), so the apex itself
 * (2 labels, e.g. example.com) is rejected at bind time — an apex cannot hold
 * a plain CNAME and would burn a quota slot on a binding that can never
 * activate. Registrable-domain heuristics (PSL cases like foo.co.uk being its
 * own apex) are out of scope: the CNAME check remains the real gate.
 */
export const MIN_LABELS = 3

/** Verification TXT record name (prefixed under the bound hostname). */
export const VERIFICATION_TXT_PREFIX = '_pagefire-verification'
/** Value prefix so stray TXT records can't collide with a verification value. */
export const VERIFICATION_VALUE_PREFIX = 'pagefire-verify='

/**
 * Normalize a user-supplied hostname to the canonical stored form.
 *
 * Uses WHATWG URL IDNA (via `new URL('http://' + host)`) so Unicode input
 * becomes punycode ASCII, matching what browsers send on the wire and what
 * nginx/ACME expect. Throws (does not throw ValidationError) when the input
 * isn't even close to a hostname — callers validate further.
 */
export function normalizeHostname(raw: string): string {
  let host = raw.trim().toLowerCase()
  // Strip an explicit port and any credentials someone pasted from a URL.
  if (host.includes('/')) {
    const u = new URL('http://' + host)
    host = u.hostname
  }
  if (host.endsWith('.')) host = host.slice(0, -1)
  // IDNA: ASCII stays as-is, Unicode → punycode. URL parsing also rejects
  // control chars, spaces and other impossibilities by throwing.
  const u = new URL(`http://${host}`)
  return u.hostname
}

/** Label validity: [a-z0-9] with inner hyphens, no leading/trailing hyphen. */
function isValidLabel(label: string): boolean {
  if (!label.length || label.length > MAX_LABEL_LENGTH) return false
  if (label.startsWith('-') || label.endsWith('-')) return false
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label)
}

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/

export function isIPv4(host: string): boolean {
  const m = IPV4_RE.exec(host)
  if (!m) return false
  return m.slice(1).every(o => parseInt(o, 10) <= 255)
}

/**
 * True for addresses a server-side probe must never contact:
 * loopback, private ranges, link-local (incl. cloud metadata endpoints
 * at the top of the 169.254/16 link-local range),
 * carrier NAT, this-network, IPv6 loopback/ULA/link-local and v4-mapped forms.
 * Used to flag DNS results that point the platform's checks at private
 * infrastructure instead of the public ingress.
 */
export function isPrivateAddress(ip: string): boolean {
  const v = ip.toLowerCase()
  if (v.includes(':')) {
    const bare = v.replace(/^\[|\]$/g, '')
    if (bare === '::' || bare === '::1') return true
    if (bare.startsWith('fe8') || bare.startsWith('fe9') || bare.startsWith('fea') || bare.startsWith('feb')) return true // fe80::/10 link-local
    if (bare.startsWith('fc') || bare.startsWith('fd')) return true // fc00::/7 ULA
    // v4-mapped ::ffff:a.b.c.d — recurse on the embedded v4
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(bare)
    if (mapped) return isPrivateAddress(mapped[1])
    return false
  }
  if (!isIPv4(v)) return true // unparseable → treat as unsafe
  const [a, b] = v.split('.').map(s => parseInt(s, 10))
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true // link-local + EC2/IMDS metadata
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true // carrier-grade NAT
  return false
}

export type HostnameCheckContext = {
  /** Platform base domains (normalized). A custom hostname may never live inside them. */
  baseDomains: readonly string[]
  /** Extra forbidden suffixes, e.g. the platform's own connect target zone. */
  reservedSuffixes?: readonly string[]
}

/**
 * Full bind-time validation. Throws ValidationError with a stable code.
 * The returned value is the normalized hostname to store.
 */
export function validateCustomHostname(
  raw: string,
  ctx: HostnameCheckContext,
): string {
  let host: string
  try {
    host = normalizeHostname(raw)
  } catch {
    throw new ValidationError('INVALID_HOSTNAME', '域名格式无效')
  }

  if (!host || host.length > MAX_HOSTNAME_LENGTH) {
    throw new ValidationError('INVALID_HOSTNAME', `域名长度须在 1–${MAX_HOSTNAME_LENGTH} 字符之间`)
  }
  const labels = host.split('.')
  if (labels.length < MIN_LABELS) {
    throw new ValidationError('INVALID_HOSTNAME', '须为带后缀的完整域名（暂不支持仅根域名）')
  }
  if (!labels.every(isValidLabel)) {
    throw new ValidationError('INVALID_HOSTNAME', '域名只能包含 a-z 0-9 和内部连字符（不允许下划线、通配符等）')
  }
  if (isIPv4(host) || host.includes(':')) {
    throw new ValidationError('INVALID_HOSTNAME', '不能绑定 IP 地址')
  }
  if (host === 'localhost' || host.endsWith('.localhost')) {
    throw new ValidationError('INVALID_HOSTNAME', '不能绑定 localhost')
  }
  const forbidden = [...ctx.baseDomains, ...(ctx.reservedSuffixes ?? [])]
  for (const d of forbidden) {
    if (!d) continue
    if (host === d || host.endsWith('.' + d)) {
      throw new ValidationError('HOSTNAME_IN_PLATFORM_ZONE', `"${host}" 属于平台自身域名区域，请使用平台分配的子域名`)
    }
  }
  return host
}

/** TXT record name users must create at their DNS provider. */
export function verificationTxtName(hostname: string): string {
  return `${VERIFICATION_TXT_PREFIX}.${hostname}`
}

/** TXT record value users must create, wrapping the raw verification secret. */
export function verificationTxtValue(secret: string): string {
  return VERIFICATION_VALUE_PREFIX + secret
}

/** Extract the wrapped secret from a TXT record string, if present. */
export function parseVerificationTxtValue(value: string): string | null {
  const v = value.trim().replace(/^"|"$/g, '')
  return v.startsWith(VERIFICATION_VALUE_PREFIX)
    ? v.slice(VERIFICATION_VALUE_PREFIX.length)
    : null
}
