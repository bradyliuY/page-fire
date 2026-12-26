import { describe, test, expect, vi } from 'vitest'

// A transient resolver failure (timeout / dropped packet) must not surface
// as a check failure — defaultDnsAdapter retries once before giving up.
// This file mocks dns/promises so the retry path is deterministic; the
// real-resolver mapping tests live in dns-verify.test.ts.

const resolverState = vi.hoisted(() => ({ calls: 0, failFirst: false }))

vi.mock('dns/promises', () => ({
  Resolver: class {
    cancel() { /* no-op */ }
    resolveCname(_name: string) {
      resolverState.calls++
      if (resolverState.failFirst && resolverState.calls === 1) {
        const e = new Error('query ETIMEOUT') as Error & { code: string }
        e.code = 'ETIMEOUT'
        return Promise.reject(e)
      }
      return Promise.resolve(['target.example'])
    }
    resolveTxt() { return Promise.resolve([]) }
    resolve4() { return Promise.resolve([]) }
    resolve6() { return Promise.resolve([]) }
  },
}))

import { defaultDnsAdapter } from '../../src/domains/dns.js'

describe('defaultDnsAdapter transient-failure retry', () => {
  test('a single resolver timeout is retried, not surfaced as failure', async () => {
    resolverState.calls = 0
    resolverState.failFirst = true
    const dns = defaultDnsAdapter()
    const result = await dns.resolveCname('site.customer.example')
    expect(resolverState.calls).toBe(2)
    expect(result).toEqual(['target.example'])
  })

  test('with a healthy resolver it resolves in one call', async () => {
    resolverState.calls = 0
    resolverState.failFirst = false
    const dns = defaultDnsAdapter()
    const result = await dns.resolveCname('site.customer.example')
    expect(resolverState.calls).toBe(1)
    expect(result).toEqual(['target.example'])
  })
})
