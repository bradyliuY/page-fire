import { describe, test, expect } from 'vitest'
import {
  defaultDnsAdapter, verifyTxtOwnership, checkCnameIngress,
  hashVerificationSecret, generateVerificationSecret, type DnsAdapter,
} from '../../src/domains/dns.js'

const HOST = 'site.customer.example'
const TARGET = 'connect.platform.example'

function fakeDns(records: {
  txt?: Record<string, string[][]>
  cname?: Record<string, string[]>
  a?: Record<string, string[]>
  aaaa?: Record<string, string[]>
  throwCname?: boolean
}): DnsAdapter {
  return {
    resolveTxt: async name => records.txt?.[name] ?? [],
    resolveCname: async name => {
      if (records.throwCname) throw Object.assign(new Error('boom'), { code: 'ESERVFAIL' })
      return records.cname?.[name] ?? []
    },
    resolve4: async name => records.a?.[name] ?? [],
    resolve6: async name => records.aaaa?.[name] ?? [],
  }
}

describe('verifyTxtOwnership', () => {
  test('accepts the exact wrapped secret', async () => {
    const secret = generateVerificationSecret()
    const name = '_pagefire-verification.' + HOST
    const dns = fakeDns({ txt: { [name]: [['pagefire-verify=' + secret]] } })
    const r = await verifyTxtOwnership(dns, HOST, hashVerificationSecret(secret), Date.now() + 3600_000)
    expect(r).toEqual({ ok: true })
  })

  test('accepts split TXT chunks (255-byte record splitting)', async () => {
    const secret = generateVerificationSecret()
    const full = 'pagefire-verify=' + secret
    const mid = full.length / 2
    const name = '_pagefire-verification.' + HOST
    const dns = fakeDns({ txt: { [name]: [[full.slice(0, mid), full.slice(mid)]] } })
    const r = await verifyTxtOwnership(dns, HOST, hashVerificationSecret(secret), null)
    expect(r).toEqual({ ok: true })
  })

  test('rejects a wrong value', async () => {
    const name = '_pagefire-verification.' + HOST
    const dns = fakeDns({ txt: { [name]: [['pagefire-verify=wrong']] } })
    const r = await verifyTxtOwnership(dns, HOST, hashVerificationSecret('right'), null)
    expect(r).toEqual({ ok: false, code: 'TXT_MISMATCH' })
  })

  test('reports missing record', async () => {
    const r = await verifyTxtOwnership(fakeDns({}), HOST, hashVerificationSecret('x'), null)
    expect(r).toEqual({ ok: false, code: 'TXT_NOT_FOUND' })
  })

  test('rejects an expired verification window before even resolving', async () => {
    const secret = generateVerificationSecret()
    const name = '_pagefire-verification.' + HOST
    const dns = fakeDns({ txt: { [name]: [['pagefire-verify=' + secret]] } })
    const r = await verifyTxtOwnership(dns, HOST, hashVerificationSecret(secret), Date.now() - 1)
    expect(r).toEqual({ ok: false, code: 'VERIFICATION_EXPIRED' })
  })

  test('rejects when the stored hash is absent (rotated away / unbinding)', async () => {
    const secret = generateVerificationSecret()
    const name = '_pagefire-verification.' + HOST
    const dns = fakeDns({ txt: { [name]: [['pagefire-verify=' + secret]] } })
    const r = await verifyTxtOwnership(dns, HOST, null, null)
    expect(r.ok).toBe(false)
  })
})

describe('checkCnameIngress', () => {
  test('accepts a direct CNAME to the platform target', async () => {
    const dns = fakeDns({
      cname: { [HOST]: [TARGET] },
      a: { [HOST]: ['203.0.113.10'] },
    })
    const r = await checkCnameIngress(dns, HOST, TARGET)
    expect(r).toEqual({ ok: true, chain: [TARGET] })
  })

  test('accepts a chained CNAME whose final hop is the platform', async () => {
    const dns = fakeDns({
      cname: { [HOST]: ['edge.cdn.example', TARGET] },
      a: { [HOST]: ['203.0.113.10'] },
    })
    const r = await checkCnameIngress(dns, HOST, TARGET)
    expect(r.ok).toBe(true)
  })

  test('accepts flattening: A records landing on the target\'s own addresses', async () => {
    const dns = fakeDns({
      a: { [HOST]: ['203.0.113.10', '203.0.113.11'], [TARGET]: ['203.0.113.10'] },
    })
    const r = await checkCnameIngress(dns, HOST, TARGET)
    expect(r).toEqual({ ok: true, chain: [] })
  })

  test('accepts flattening over IPv6 (AAAA equivalence)', async () => {
    const dns = fakeDns({
      aaaa: { [HOST]: ['2001:db8::10'], [TARGET]: ['2001:db8::10'] },
    })
    const r = await checkCnameIngress(dns, HOST, TARGET)
    expect(r.ok).toBe(true)
  })

  test('reports flattened records pointing elsewhere as mismatch', async () => {
    const dns = fakeDns({
      a: { [HOST]: ['203.0.113.44'], [TARGET]: ['203.0.113.10'] },
    })
    const r = await checkCnameIngress(dns, HOST, TARGET)
    expect(r).toEqual({ ok: false, code: 'DNS_CNAME_MISMATCH' })
  })

  test('reports flattened private-only addresses as private target', async () => {
    const dns = fakeDns({
      a: { [HOST]: ['10.0.0.99'], [TARGET]: ['203.0.113.10'] },
    })
    const r = await checkCnameIngress(dns, HOST, TARGET)
    expect(r).toEqual({ ok: false, code: 'DNS_PRIVATE_TARGET' })
  })

  test('reports MISSING only when nothing at all resolves', async () => {
    const r = await checkCnameIngress(fakeDns({}), HOST, TARGET)
    expect(r).toEqual({ ok: false, code: 'DNS_CNAME_MISSING' })
  })

  test('reports a mismatched CNAME target', async () => {
    const dns = fakeDns({
      cname: { [HOST]: ['other.example'] },
      a: { [HOST]: ['203.0.113.44'] },
    })
    const r = await checkCnameIngress(dns, HOST, TARGET)
    expect(r).toEqual({ ok: false, code: 'DNS_CNAME_MISMATCH' })
  })

  test('reports a chain resolving only to private addresses', async () => {
    const dns = fakeDns({
      cname: { [HOST]: [TARGET] },
      a: { [HOST]: ['10.0.0.99'] },
    })
    const r = await checkCnameIngress(dns, HOST, TARGET)
    expect(r).toEqual({ ok: false, code: 'DNS_PRIVATE_TARGET' })
  })

  test('maps resolver failures to DNS_ERROR (proxy / broken DNS shows as unsupported, not ok)', async () => {
    const r = await checkCnameIngress(fakeDns({ throwCname: true }), HOST, TARGET)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('DNS_ERROR')
  })
})

describe('defaultDnsAdapter', () => {
  test('maps NXDOMAIN-ish codes to empty results', async () => {
    const dns = defaultDnsAdapter()
    // A name guaranteed not to exist under a reserved special-use TLD.
    const records = await dns.resolveTxt('_pagefire-verification.nonexistent.invalid')
    expect(records).toEqual([])
    const cnames = await dns.resolveCname('nonexistent.invalid')
    expect(cnames).toEqual([])
  }, 15_000)

  test('hashVerificationSecret is deterministic and not the raw value', () => {
    const h1 = hashVerificationSecret('abc')
    expect(h1).toBe(hashVerificationSecret('abc'))
    expect(h1).not.toContain('abc')
    expect(h1).toMatch(/^[0-9a-f]{64}$/)
  })
})
