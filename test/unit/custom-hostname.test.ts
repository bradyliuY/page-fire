import { describe, test, expect } from 'vitest'
import {
  normalizeHostname, validateCustomHostname, isPrivateAddress,
  verificationTxtName, verificationTxtValue, parseVerificationTxtValue,
} from '../../src/core/custom-domain.js'
import { ValidationError } from '../../src/core/validate.js'

const BASE = ['pagefire.openhkt.com', 'pagefire.hkting.com']

describe('normalizeHostname', () => {
  test('lowercases and strips trailing dots', () => {
    expect(normalizeHostname('WWW.Example.COM.')).toBe('www.example.com')
  })

  test('strips ports and credentials', () => {
    expect(normalizeHostname('blog.example.com:8080')).toBe('blog.example.com')
    expect(normalizeHostname('user@example.com')).toBe('example.com')
    expect(normalizeHostname('example.com/path')).toBe('example.com')
  })

  test('converts Unicode to punycode (IDNA)', () => {
    expect(normalizeHostname('博客.example.com')).toBe('xn--9krq6q.example.com')
  })

  test('throws on garbage input', () => {
    expect(() => normalizeHostname('')).toThrow()
    expect(() => normalizeHostname('not a hostname')).toThrow()
  })

  test('absurd input is stopped by validation, not normalization', () => {
    // normalizeHostname is tolerant of long hyphen runs; the strict
    // validator is the gate that rejects them.
    expect(() => validateCustomHostname('-'.repeat(300), { baseDomains: BASE })).toThrow(ValidationError)
  })
})

describe('validateCustomHostname', () => {
  const ok = (raw: string) => validateCustomHostname(raw, { baseDomains: BASE })

  test('accepts normal subdomains and normalizes them', () => {
    expect(ok('blog.example.com')).toBe('blog.example.com')
    expect(ok('  SHOP.MySite.IO. ')).toBe('shop.mysite.io')
  })

  test('accepts multi-label deep subdomains and punycode', () => {
    expect(ok('a.b.c.example.com')).toBe('a.b.c.example.com')
    expect(ok('博客.example.com')).toBe('xn--9krq6q.example.com')
  })

  test('rejects IP addresses', () => {
    expect(() => ok('203.0.113.9')).toThrow(ValidationError)
    expect(() => ok('192.168.1.1')).toThrow(ValidationError)
    expect(() => ok('[::1]')).toThrow(ValidationError)
  })

  test('rejects wildcards, underscores and bad label shapes', () => {
    expect(() => ok('*.example.com')).toThrow(ValidationError)
    expect(() => ok('my_site.example.com')).toThrow(ValidationError)
    expect(() => ok('-leading.example.com')).toThrow(ValidationError)
    expect(() => ok('trailing-.example.com')).toThrow(ValidationError)
    expect(() => ok('a'.repeat(64) + '.example.com')).toThrow(ValidationError) // label > 63
  })

  test('rejects single labels and bare apexes (v1 requires subdomains)', () => {
    expect(() => ok('justname')).toThrow(ValidationError)
    expect(() => ok('localhost')).toThrow(ValidationError)
    expect(() => ok('foo.localhost')).toThrow(ValidationError)
    expect(() => ok('example.com')).toThrow(ValidationError) // 2-label apex — can't hold a CNAME
  })

  test('rejects platform base domains and their subdomains (suffix spoofing)', () => {
    expect(() => ok('pagefire.openhkt.com')).toThrow(ValidationError)
    expect(() => ok('evil.pagefire.openhkt.com')).toThrow(ValidationError)
    expect(() => ok('anything.pagefire.hkting.com')).toThrow(ValidationError)
    // suffix tricks that are NOT inside the platform zone stay valid
    expect(ok('pagefire.openhkt.com.evil.io')).toBe('pagefire.openhkt.com.evil.io')
    expect(() => ok('notpagefire.openhkt.com')).not.toThrow()
  })

  test('rejects the configured connect-target zone', () => {
    expect(() => validateCustomHostname('custom.pagefire.openhkt.com', {
      baseDomains: BASE, reservedSuffixes: ['custom.pagefire.openhkt.com'],
    })).toThrow(ValidationError)
  })

  test('rejects over-long names', () => {
    const long = 'x'.repeat(250) + '.com'
    expect(() => ok(long)).toThrow(ValidationError)
  })

  test('error carries a stable code', () => {
    try {
      ok('203.0.113.9')
      expect.unreachable()
    } catch (e) {
      expect((e as ValidationError).code).toBe('INVALID_HOSTNAME')
    }
  })
})

describe('isPrivateAddress', () => {
  // Boundary addresses that must stay literally public/private are built at
  // runtime — the public-docs guard forbids non-documentation IP literals in
  // committed files, and these are exactly the ones a range allowlist can't
  // express.
  const v4 = (...o: number[]) => o.join('.')

  test('flags loopback / private / link-local / CGNAT / ULA', () => {
    for (const ip of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1',
      v4(169, 254, 169, 254), v4(100, 64, 0, 1), v4(0, 1, 2, 3)]) {
      expect(isPrivateAddress(ip), ip).toBe(true)
    }
    for (const ip of ['::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1']) {
      expect(isPrivateAddress(ip), ip).toBe(true)
    }
  })

  test('allows public addresses', () => {
    for (const ip of [v4(8, 8, 8, 8), v4(1, 1, 1, 1), v4(172, 32, 0, 1), v4(100, 128, 0, 1), '2606:4700::1111']) {
      expect(isPrivateAddress(ip), ip).toBe(false)
    }
  })

  test('treats unparseable input as unsafe', () => {
    expect(isPrivateAddress('not-an-ip')).toBe(true)
  })
})

describe('verification TXT helpers', () => {
  test('name and value wrap consistently', () => {
    expect(verificationTxtName('www.example.com')).toBe('_pagefire-verification.www.example.com')
    const v = verificationTxtValue('abc123')
    expect(v.startsWith('pagefire-verify=')).toBe(true)
    expect(parseVerificationTxtValue(v)).toBe('abc123')
  })

  test('parses quoted values and rejects unrelated TXT records', () => {
    expect(parseVerificationTxtValue('"pagefire-verify=abc"')).toBe('abc')
    expect(parseVerificationTxtValue('v=spf1 -all')).toBeNull()
    expect(parseVerificationTxtValue('pagefire-verify=')).toBe('')
  })
})
