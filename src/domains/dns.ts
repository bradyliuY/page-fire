// DNS checks for custom-domain bindings: TXT ownership verification and
// CNAME ingress detection. All resolver access goes through DnsAdapter so
// tests (and the dry-run environment) can inject records without real DNS.

import { Resolver } from 'dns/promises'
import { createHash, randomBytes, timingSafeEqual } from 'crypto'
import {
  verificationTxtName, parseVerificationTxtValue, isPrivateAddress,
} from '../core/custom-domain.js'

export interface DnsAdapter {
  resolveTxt(name: string): Promise<string[][]>
  resolveCname(name: string): Promise<string[]>
  resolve4(name: string): Promise<string[]>
  resolve6(name: string): Promise<string[]>
}

const DNS_TIMEOUT_MS = 5000

/** Real resolver: OS defaults, bounded timeout, results capped to keep responses sane. */
export function defaultDnsAdapter(): DnsAdapter {
  const lookup = async <T>(fn: (r: Resolver) => Promise<T>, cap: number): Promise<T> => {
    // One transient timeout / dropped packet must not surface as a check
    // failure — retry once with a fresh resolver before giving up.
    let lastErr: unknown
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = new Resolver()
      const timer = setTimeout(() => { try { r.cancel() } catch { /* already done */ } }, DNS_TIMEOUT_MS)
      try {
        const res = await fn(r)
        return (res as unknown[]).slice(0, cap) as T
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code
        // ENOTFOUND / ENODATA mean "no such record" — an expected empty answer,
        // not an outage. Real resolver failures (ETIMEOUT, ESERVFAIL) retry once.
        if (code === 'ENOTFOUND' || code === 'ENODATA') return [] as T
        lastErr = e
      } finally {
        clearTimeout(timer)
      }
    }
    throw lastErr
  }
  return {
    resolveTxt: name => lookup(r => r.resolveTxt(name), 16),
    resolveCname: name => lookup(r => r.resolveCname(name), 8),
    resolve4: name => lookup(r => r.resolve4(name), 8),
    resolve6: name => lookup(r => r.resolve6(name), 8),
  }
}

/** Hash a verification secret for storage / comparison (never store the raw value again). */
export function hashVerificationSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex')
}

/** High-entropy verification secret bound to one binding attempt. */
export function generateVerificationSecret(): string {
  return randomBytes(32).toString('hex')
}

function secretMatches(storedHash: string | null, candidate: string): boolean {
  if (!storedHash) return false
  const a = Buffer.from(storedHash, 'hex')
  const b = Buffer.from(hashVerificationSecret(candidate), 'hex')
  return a.length === b.length && timingSafeEqual(a, b)
}

export type TxtVerificationResult =
  | { ok: true }
  | { ok: false; code: 'TXT_NOT_FOUND' | 'TXT_MISMATCH' | 'VERIFICATION_EXPIRED' }

/**
 * Verify TXT ownership: `_pagefire-verification.<hostname>` must contain
 * `pagefire-verify=<secret>` whose SHA-256 equals the stored hash.
 */
export async function verifyTxtOwnership(
  dns: DnsAdapter,
  hostname: string,
  storedHash: string | null,
  expiresAt: number | null,
  now = Date.now(),
): Promise<TxtVerificationResult> {
  if (expiresAt != null && expiresAt <= now) return { ok: false, code: 'VERIFICATION_EXPIRED' }
  let records: string[][]
  try {
    records = await dns.resolveTxt(verificationTxtName(hostname))
  } catch {
    return { ok: false, code: 'TXT_NOT_FOUND' }
  }
  // TXT records are strings split into 255-byte chunks; each inner array is one record.
  for (const chunks of records) {
    const joined = chunks.join('')
    const candidate = parseVerificationTxtValue(joined)
    if (candidate && secretMatches(storedHash, candidate)) return { ok: true }
  }
  return { ok: false, code: records.length ? 'TXT_MISMATCH' : 'TXT_NOT_FOUND' }
}

export type CnameCheckResult =
  | { ok: true; chain: string[] }
  | { ok: false; code: 'DNS_CNAME_MISSING' | 'DNS_CNAME_MISMATCH' | 'DNS_PRIVATE_TARGET' | 'DNS_ERROR'; detail?: string }

/**
 * Check the business CNAME chain: v1 requires the hostname to be a CNAME
 * whose (simplified) chain reaches the platform ingress target. DNS proxies
 * that hide CNAMEs surface as DNS_CNAME_MISSING — reported honestly as "not
 * verified", never guessed into "connected".
 */
export async function checkCnameIngress(
  dns: DnsAdapter,
  hostname: string,
  expectedTarget: string,
): Promise<CnameCheckResult> {
  let chain: string[]
  try {
    chain = await dns.resolveCname(hostname)
  } catch (e) {
    return { ok: false, code: 'DNS_ERROR', detail: (e as NodeJS.ErrnoException).code ?? (e as Error).message }
  }
  if (!chain.length) {
    // No CNAME visible. Distinguish "nothing at all" from "A record only"
    // (DNS proxy / flattening) purely for diagnostics — both are unsupported.
    return { ok: false, code: 'DNS_CNAME_MISSING' }
  }
  const target = chain[chain.length - 1].toLowerCase().replace(/\.$/, '')
  if (target !== expectedTarget.toLowerCase()) {
    return { ok: false, code: 'DNS_CNAME_MISMATCH' }
  }
  // The chain may legitimately hop through intermediate aliases; only the
  // final target must be the platform. Check resolved addresses for private
  // targets so a poisoned/misrouted chain is reported instead of probed.
  try {
    const [v4, v6] = await Promise.all([
      dns.resolve4(hostname).catch(() => [] as string[]),
      dns.resolve6(hostname).catch(() => [] as string[]),
    ])
    const all = [...v4, ...v6]
    if (all.length && all.every(isPrivateAddress)) {
      return { ok: false, code: 'DNS_PRIVATE_TARGET' }
    }
  } catch { /* address resolution is advisory here */ }
  return { ok: true, chain }
}
