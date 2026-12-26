import { describe, test, expect, vi } from 'vitest'

// defaultDnsAdapter must be stable against the two classic sources of false
// "record not found" answers: a transient resolver timeout (retried once on
// the same resolver) and a recursive resolver's stale negative cache (an
// empty answer is re-checked against the zone's authoritative nameservers,
// which serve live data). This file mocks dns/promises so both paths are
// deterministic; the result-mapping tests live in dns-verify.test.ts.

const resolverState = vi.hoisted(() => ({
  calls: 0,               // recursive resolveCname calls
  failFirst: false,       // first recursive call times out
  recursiveEmpty: false,  // recursive resolver answers empty (negative cache)
  authoritativeRecords: null as string[] | null, // what the auth NS knows
  authoritativeQueries: 0,
  nsLookups: 0,
}))

const AUTH_IP = '192.0.2.53'

vi.mock('dns/promises', () => ({
  Resolver: class {
    private auth = false
    cancel() { /* no-op */ }
    setServers(ips: string[]) {
      this.auth = ips.includes(AUTH_IP)
    }
    resolveNs(zone: string) {
      resolverState.nsLookups++
      if (zone === 'customer.example') return Promise.resolve(['ns1.customer.example'])
      const e = new Error('no NS') as Error & { code: string }
      e.code = 'ENODATA'
      return Promise.reject(e)
    }
    resolve4(name: string) {
      if (name === 'ns1.customer.example') return Promise.resolve([AUTH_IP])
      if (this.auth) {
        // Authoritative servers answer live data: either the record or a
        // definitive negative answer (ENODATA, no cache involved).
        resolverState.authoritativeQueries++
        if (resolverState.authoritativeRecords) return Promise.resolve(resolverState.authoritativeRecords)
        const e = new Error('no data') as Error & { code: string }
        e.code = 'ENODATA'
        return Promise.reject(e)
      }
      resolverState.calls++
      if (resolverState.failFirst && resolverState.calls === 1) {
        const e = new Error('query ETIMEOUT') as Error & { code: string }
        e.code = 'ETIMEOUT'
        return Promise.reject(e)
      }
      if (resolverState.recursiveEmpty) return Promise.resolve([])
      return Promise.resolve(['target.example'])
    }
    resolveCname(_name: string) {
      if (this.auth) {
        resolverState.authoritativeQueries++
        if (resolverState.authoritativeRecords) return Promise.resolve(resolverState.authoritativeRecords)
        const e = new Error('no data') as Error & { code: string }
        e.code = 'ENODATA'
        return Promise.reject(e)
      }
      resolverState.calls++
      if (resolverState.failFirst && resolverState.calls === 1) {
        const e = new Error('query ETIMEOUT') as Error & { code: string }
        e.code = 'ETIMEOUT'
        return Promise.reject(e)
      }
      if (resolverState.recursiveEmpty) return Promise.resolve([])
      return Promise.resolve(['target.example'])
    }
    resolveTxt() { return Promise.resolve([]) }
    resolve6() { return Promise.resolve([]) }
  },
}))

import { defaultDnsAdapter } from '../../src/domains/dns.js'

describe('defaultDnsAdapter transient-failure retry', () => {
  test('a single resolver timeout is retried, not surfaced as failure', async () => {
    resolverState.calls = 0
    resolverState.failFirst = true
    resolverState.recursiveEmpty = false
    const dns = defaultDnsAdapter()
    const result = await dns.resolveCname('site.customer.example')
    expect(resolverState.calls).toBe(2)
    expect(result).toEqual(['target.example'])
    expect(resolverState.authoritativeQueries).toBe(0)
  })

  test('with a healthy resolver it resolves in one call', async () => {
    resolverState.calls = 0
    resolverState.failFirst = false
    resolverState.recursiveEmpty = false
    const dns = defaultDnsAdapter()
    const result = await dns.resolveCname('site.customer.example')
    expect(resolverState.calls).toBe(1)
    expect(result).toEqual(['target.example'])
    expect(resolverState.authoritativeQueries).toBe(0)
  })
})

describe('defaultDnsAdapter negative-cache fallback', () => {
  test('a negatively-cached record is found via the authoritative nameservers', async () => {
    // Recursive resolver says "empty" (stale negative cache); the zone's
    // authoritative NS serves the live record. The adapter must prefer the
    // live answer over the cached empty one.
    resolverState.calls = 0
    resolverState.failFirst = false
    resolverState.recursiveEmpty = true
    resolverState.authoritativeRecords = ['live.target.example']
    resolverState.authoritativeQueries = 0
    resolverState.nsLookups = 0
    const dns = defaultDnsAdapter()
    const result = await dns.resolveCname('site.customer.example')
    expect(result).toEqual(['live.target.example'])
    expect(resolverState.authoritativeQueries).toBe(1)
    expect(resolverState.nsLookups).toBeGreaterThan(0)
  })

  test('a truly absent record stays empty (authoritative confirms, no retry storm)', async () => {
    // Authoritative also has nothing → one recursive query, one authoritative
    // check, empty result — no same-resolver retry loop for "expected empty".
    resolverState.calls = 0
    resolverState.failFirst = false
    resolverState.recursiveEmpty = true
    resolverState.authoritativeRecords = null
    resolverState.authoritativeQueries = 0
    const dns = defaultDnsAdapter()
    const result = await dns.resolveCname('site.customer.example')
    expect(result).toEqual([])
    expect(resolverState.calls).toBe(1)
    expect(resolverState.authoritativeQueries).toBe(1)
  })

  test('when the authoritative path cannot be established, the empty answer stands', async () => {
    // Zone has no resolvable NS (e.g. .invalid) — must not throw, must not
    // turn "not found" into a DNS_ERROR.
    resolverState.calls = 0
    resolverState.failFirst = false
    resolverState.recursiveEmpty = true
    resolverState.authoritativeRecords = null
    resolverState.authoritativeQueries = 0
    resolverState.nsLookups = 0
    const dns = defaultDnsAdapter()
    const result = await dns.resolveCname('site.unresolvable.invalid')
    expect(result).toEqual([])
  })
})
