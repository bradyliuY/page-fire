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

/** Run one resolver query with a hard timeout (cancel frees the socket). */
async function queryWith<T>(r: Resolver, fn: (r: Resolver) => Promise<T>): Promise<T> {
  const timer = setTimeout(() => { try { r.cancel() } catch { /* already done */ } }, DNS_TIMEOUT_MS)
  try {
    return await fn(r)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Best-effort live answer from the zone's authoritative nameservers.
 * Recursive resolvers cache negative answers (NXDOMAIN / empty) for minutes,
 * so a record added seconds ago still reads as "absent" there — the classic
 * "I added the CNAME but the check says missing" instability. Authoritative
 * servers have no cache and answer with what actually exists now. Walks up
 * from the hostname to the nearest zone with NS records, resolves the NS
 * hostnames to addresses, and queries one directly. Any failure along the
 * way returns null — the caller keeps its recursive answer; this path must
 * never turn a soft "not found" into a hard error.
 */
async function authoritativeLookup<T>(name: string, fn: (r: Resolver) => Promise<T>): Promise<T | null> {
  try {
    const labels = name.split('.')
    const zones: string[] = []
    for (let i = 1; i < labels.length - 1 && zones.length < 5; i++) {
      zones.push(labels.slice(i).join('.'))
    }
    for (const zone of zones) {
      let nsNames: string[]
      try {
        nsNames = await queryWith(new Resolver(), r => r.resolveNs(zone))
      } catch { continue }
      if (!nsNames.length) continue
      const ips = (await Promise.all(
        nsNames.slice(0, 4).map(n =>
          queryWith(new Resolver(), r => r.resolve4(n)).catch(() => [] as string[])),
      )).flat()
      if (!ips.length) continue
      const r = new Resolver()
      r.setServers(ips)
      return await queryWith(r, fn)
    }
  } catch { /* authoritative path is best-effort only */ }
  return null
}

/** Real resolver: OS defaults, bounded timeout, results capped to keep responses sane. */
export function defaultDnsAdapter(): DnsAdapter {
  const lookup = async <T>(name: string, fn: (r: Resolver) => Promise<T>, cap: number): Promise<T> => {
    // One transient timeout / dropped packet must not surface as a check
    // failure — retry once with a fresh resolver before giving up.
    let lastErr: unknown
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = new Resolver()
      try {
        const res = (await queryWith(r, fn)) as unknown[]
        if (res.length) return res.slice(0, cap) as T
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code
        // ENOTFOUND / ENODATA mean "no such record" — normally an expected
        // empty answer, not an outage. Real resolver failures (ETIMEOUT,
        // ESERVFAIL) retry once instead.
        if (code !== 'ENOTFOUND' && code !== 'ENODATA') {
          lastErr = e
          continue
        }
      }
      // Empty (or negative-cached) from the recursive side: ask the zone's
      // authoritative nameservers before concluding "absent" — they serve
      // live data, so a record added seconds ago is visible immediately.
      const auth = await authoritativeLookup(name, fn)
      if (auth && (auth as unknown[]).length) return (auth as unknown[]).slice(0, cap) as T
      return [] as T
    }
    throw lastErr
  }
  return {
    resolveTxt: name => lookup(name, r => r.resolveTxt(name), 16),
    resolveCname: name => lookup(name, r => r.resolveCname(name), 8),
    resolve4: name => lookup(name, r => r.resolve4(name), 8),
    resolve6: name => lookup(name, r => r.resolve6(name), 8),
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
 * Check ingress: the hostname must reach the platform ingress target. The
 * standard setup is a direct (or multi-hop) CNAME chain ending at the target.
 * CNAME flattening / DNS proxies that hide the CNAME behind A records are
 * accepted too — when the resolved addresses match the target's own, the
 * traffic lands identically, so demanding a literal CNAME would only produce
 * false negatives. Anything else fails with an honest, actionable code:
 * MISSING (nothing resolvable), MISMATCH (resolves elsewhere),
 * PRIVATE_TARGET (resolves into private space).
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
  if (chain.length) {
    const target = chain[chain.length - 1].toLowerCase().replace(/\.$/, '')
    if (target !== expectedTarget.toLowerCase()) {
      return { ok: false, code: 'DNS_CNAME_MISMATCH' }
    }
    // The chain may legitimately hop through intermediate aliases; only the
    // final target must be the platform. Check resolved addresses for private
    // targets so a poisoned/misrouted chain is reported instead of probed.
    const host = await resolvedAddresses(dns, hostname)
    if (host.length && host.every(isPrivateAddress)) {
      return { ok: false, code: 'DNS_PRIVATE_TARGET' }
    }
    return { ok: true, chain }
  }
  // No CNAME visible — flattening / DNS proxy. Accept A/AAAA records that
  // land on the ingress target's own addresses (same destination, same
  // traffic); reject honestly otherwise.
  const [host, target] = await Promise.all([
    resolvedAddresses(dns, hostname),
    resolvedAddresses(dns, expectedTarget),
  ])
  if (host.length && host.every(isPrivateAddress)) {
    return { ok: false, code: 'DNS_PRIVATE_TARGET' }
  }
  if (!host.length) return { ok: false, code: 'DNS_CNAME_MISSING' }
  if (target.some(ip => host.includes(ip))) {
    // Address equivalence: no literal chain to report, but ingress works.
    return { ok: true, chain: [] }
  }
  return { ok: false, code: 'DNS_CNAME_MISMATCH' }
}

async function resolvedAddresses(dns: DnsAdapter, name: string): Promise<string[]> {
  const [v4, v6] = await Promise.all([
    dns.resolve4(name).catch(() => [] as string[]),
    dns.resolve6(name).catch(() => [] as string[]),
  ])
  return [...v4, ...v6].map(ip => ip.toLowerCase())
}
