import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { openDb } from '../../src/db/migrate.js'
import type Database from 'better-sqlite3'

// The API layer resolves DNS through defaultDnsAdapter — stub it so checks are
// deterministic and never touch the network. Everything else stays real.
const dnsState = vi.hoisted(() => ({
  txt: {} as Record<string, string[][]>,
  cname: {} as Record<string, string[]>,
  a: {} as Record<string, string[]>,
}))
vi.mock('../../src/domains/dns.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/domains/dns.js')>()
  return {
    ...actual,
    defaultDnsAdapter: () => ({
      resolveTxt: async (n: string) => dnsState.txt[n] ?? [],
      resolveCname: async (n: string) => dnsState.cname[n] ?? [],
      resolve4: async (n: string) => dnsState.a[n] ?? [],
      resolve6: async (_n: string) => [],
    }),
  }
})

import { handleApiRequest } from '../../src/http/api.js'
import { config } from '../../src/config.js'
import { createToken, createUser, createDeployment, getCustomDomainByHostname, getCustomDomainById, hasOpenCertTask, listCertTasksForDomain, createSession } from '../../src/db/repo.js'
import { generateTokenSecret, hashToken } from '../../src/auth.js'
import { encryptToken } from '../../src/core/token-enc.js'
import { checkBinding } from '../../src/domains/service.js'
import { defaultDnsAdapter } from '../../src/domains/dns.js'

const PLATFORM = 'pagefire.platform.example'
const HOSTNAME = 'site.customer.example'

let root: string
let db: Database.Database
let cfg: typeof config
let userA: string
let userB: string
let depA: string
let depB: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pf-api-'))
  db = openDb(join(root, 'test.db'))
  cfg = {
    ...config,
    baseDomain: PLATFORM, baseDomains: [PLATFORM],
    customDomainsEnabled: true,
    customDomainTarget: 'connect.platform.example',
  } as typeof config

  const mkUser = (name: string) => {
    const token = createToken(db, {
      slug: 'k-' + name, space_id: name + '12345', token_hash: hashToken(generateTokenSecret()),
      label: name, status: 'active', quota_deployments: 10, quota_bytes: 1024 * 1024,
    })
    const user = createUser(db, { username: name, password_hash: 'x', token_id: token.id, invite_code: null })
    db.prepare('UPDATE tokens SET user_id = ? WHERE id = ?').run(user.id, token.id)
    db.prepare('UPDATE tokens SET token_enc = ? WHERE id = ?').run(encryptToken('pf_dummy', cfg.tokenEncKey), token.id)
    const dep = createDeployment(db, {
      token_id: token.id, did: name + 'site', domain: name + 'site-' + name + '12345.' + PLATFORM,
      size_bytes: 10, file_count: 1,
    })
    return { userId: user.id, depId: dep.id }
  }
  const a = mkUser('alice')
  const b = mkUser('bob')
  userA = a.userId
  depA = a.depId
  userB = b.userId
  depB = b.depId
  dnsState.txt = {}
  dnsState.cname = {}
  dnsState.a = {}
})

afterEach(() => {
  db.close()
  rmSync(root, { recursive: true, force: true })
})

function mockReq(method: string, url: string, headers: Record<string, string> = {}, body: unknown = undefined) {
  const payload = body === undefined ? '' : JSON.stringify(body)
  return {
    headers, url, method,
    socket: { remoteAddress: '127.0.0.1' },
    on(ev: string, cb: (a?: unknown) => void) {
      if (ev === 'data') setImmediate(() => { if (payload) cb(Buffer.from(payload)) })
      if (ev === 'end') setImmediate(() => cb())
      return this
    },
  }
}

function mockRes() {
  const res: any = {
    headers: {} as Record<string, unknown>,
    statusCode: 0,
    body: '',
    setHeader(k: string, v: unknown) { this.headers[k] = v },
    writeHead(code: number, hdrs?: Record<string, unknown>) {
      this.statusCode = code
      if (hdrs) Object.assign(this.headers, hdrs)
    },
    end(b?: Buffer | string) {
      if (b) this.body += typeof b === 'string' ? b : b.toString('utf8')
    },
  }
  return res
}

async function api(method: string, url: string, userId?: string, body?: unknown, host = PLATFORM) {
  const headers: Record<string, string> = { host }
  if (userId) headers.cookie = 'pf_session=' + createSession(db, userId)
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = mockRes()
  const handled = await handleApiRequest(mockReq(method, url, headers, body) as any, res, db, cfg)
  return { handled, status: res.statusCode, json: res.body ? JSON.parse(res.body) : null, res }
}

async function createBinding(userId: string, hostname = HOSTNAME) {
  return api('POST', '/api/domains', userId, { did: didForUser(userId), hostname })
}

function didForUser(userId: string): string {
  const row = db.prepare('SELECT did FROM deployments WHERE id = ?').get(userId === userA ? depA : depB) as { did: string } | undefined
  return row?.did ?? ''
}

describe('POST /api/domains (bind)', () => {
  test('creates a binding and returns verification records exactly once', async () => {
    const r = await api('POST', '/api/domains', userA, { did: didForUser(userA), hostname: HOSTNAME })
    expect(r.status).toBe(200)
    expect(r.json.hostname).toBe(HOSTNAME)
    expect(r.json.dns.txt_record).toBe('_pagefire-verification.' + HOSTNAME)
    expect(r.json.dns.txt_value).toMatch(/^pagefire-verify=[0-9a-f]{64}$/)
    expect(r.json.dns.cname_target).toBe('connect.platform.example')
    // Stored value is a hash — the raw secret never lands in the DB.
    const row = getCustomDomainByHostname(db, HOSTNAME)!
    expect(row.verification_token_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(r.json)).not.toContain(row.verification_token_hash)
  })

  test('hostname is globally unique — a second user binding the same name conflicts', async () => {
    await api('POST', '/api/domains', userA, { did: didForUser(userA), hostname: HOSTNAME })
    const r = await api('POST', '/api/domains', userB, { did: didForUser(userB), hostname: HOSTNAME })
    expect(r.status).toBe(409)
    expect(r.json.code).toBe('HOSTNAME_TAKEN')
  })

  test('rejects another user\'s did', async () => {
    const r = await api('POST', '/api/domains', userB, { did: didForUser(userA), hostname: 'x.example.org' })
    expect(r.status).toBe(404)
    expect(r.json.code).toBe('DEPLOYMENT_NOT_FOUND')
  })

  test('rejects invalid hostnames with stable codes', async () => {
    const bad = ['203.0.113.9', '*.example.com', PLATFORM, 'sub.' + PLATFORM, 'localhost', 'onelabel']
    for (const h of bad) {
      const r = await api('POST', '/api/domains', userA, { did: didForUser(userA), hostname: h })
      expect(r.status, h).toBe(400)
      expect(r.json.code, h).toMatch(/INVALID_HOSTNAME|HOSTNAME_IN_PLATFORM_ZONE/)
    }
  })

  test('feature flag off → 403', async () => {
    const r = await api('POST', '/api/domains', userA, { did: didForUser(userA), hostname: 'x.example.org' }, PLATFORM)
    expect(r.status).toBe(200)
    const off = { ...cfg, customDomainsEnabled: false }
    const res2 = mockRes()
    const handled = await handleApiRequest(
      mockReq('POST', '/api/domains', { host: PLATFORM, cookie: 'pf_session=' + createSession(db, userA), 'content-type': 'application/json' }, { did: didForUser(userA), hostname: 'y.example.org' }) as any,
      res2, db, off as typeof config,
    )
    expect(handled).toBe(true)
    expect(res2.statusCode).toBe(403)
  })

  test('quota caps bindings per user', async () => {
    const did = didForUser(userA)
    for (let i = 0; i < 10; i++) {
      const r = await api('POST', '/api/domains', userA, { did, hostname: `q${i}.example.org` })
      expect(r.status).toBe(200)
    }
    const over = await api('POST', '/api/domains', userA, { did, hostname: 'over.example.org' })
    expect(over.status).toBe(400)
    expect(over.json.code).toBe('QUOTA_EXCEEDED')
  })
})

describe('cross-user isolation', () => {
  test('listing is per-user', async () => {
    await createBinding(userA)
    const aList = await api('GET', '/api/domains', userA)
    const bList = await api('GET', '/api/domains', userB)
    expect(aList.json.domains.length).toBe(1)
    expect(bList.json.domains.length).toBe(0)
    // site_url lets the console link the bound hostname back to its source
    // site (deployments carry the full platform domain).
    expect(aList.json.domains[0].site_url).toBe('https://alicesite-alice12345.' + PLATFORM)
    // Pending bindings always surface the exact records to add — the "what
    // do I add" answer must never require re-opening a modal.
    const rec = aList.json.domains[0].dns_records
    expect(rec.cname_record).toBe(HOSTNAME)
    expect(rec.cname_value).toBe('connect.platform.example')
    expect(rec.txt_record).toBe('_pagefire-verification.' + HOSTNAME)
    expect(rec.txt_value).toMatch(/^pagefire-verify=/)
    // Per-record detection states feed the console's step checklist.
    expect(aList.json.domains[0].dns_status).toBe('pending')
    expect(aList.json.domains[0].txt_status).toBe('pending')
  })

  test('verified bindings no longer expose the plaintext verification value', async () => {
    const created = await createBinding(userA)
    const id = created.json.id
    // Prove ownership through the real check path (module-mocked DNS adapter).
    dnsState.cname[HOSTNAME] = ['connect.platform.example']
    dnsState.a[HOSTNAME] = ['203.0.113.7']
    dnsState.txt[created.json.dns.txt_record] = [[created.json.dns.txt_value]]
    await checkBinding(db, cfg, id, userA, defaultDnsAdapter())
    const list = await api('GET', '/api/domains', userA)
    expect(list.json.domains[0].status).toBe('verified')
    expect(list.json.domains[0].dns_records).toBeNull()
    expect(list.json.domains[0].txt_status).toBe('ok')
    expect(list.json.domains[0].dns_status).toBe('ok')
  })

  test('another user cannot check, rotate, retry, or unbind a binding', async () => {
    const created = await createBinding(userA)
    const id = created.json.id
    for (const [method, path] of [
      ['POST', `/api/domains/${id}/check`],
      ['POST', `/api/domains/${id}/rotate`],
      ['POST', `/api/domains/${id}/retry`],
      ['DELETE', `/api/domains/${id}`],
    ] as const) {
      const r = await api(method, path, userB)
      expect(r.status, path).toBe(404)
    }
    // and it still exists for the owner
    const aList = await api('GET', '/api/domains', userA)
    expect(aList.json.domains.length).toBe(1)
  })

  test('transient DNS failure does not flip a passed check back to ✗ (sticky)', async () => {
    const created = await createBinding(userA)
    const id = created.json.id
    dnsState.cname[HOSTNAME] = ['connect.platform.example']
    dnsState.a[HOSTNAME] = ['203.0.113.7']
    dnsState.txt[created.json.dns.txt_record] = [[created.json.dns.txt_value]]
    await checkBinding(db, cfg, id, userA, defaultDnsAdapter())

    // Simulate a resolver blip / record flicker on the next re-check: the
    // records disappear. A passed check must stay passed — the console must
    // not show the user a ✓ that oscillates to ✗.
    delete dnsState.cname[HOSTNAME]
    delete dnsState.txt[created.json.dns.txt_record]
    await checkBinding(db, cfg, id, userA, defaultDnsAdapter())

    const list = await api('GET', '/api/domains', userA)
    expect(list.json.domains[0].dns_status).toBe('ok')
    expect(list.json.domains[0].txt_status).toBe('ok')
  })

  test('unauthenticated requests are rejected', async () => {
    const r = await api('GET', '/api/domains')
    expect(r.status).toBe(401)
  })
})

describe('check endpoint (TXT + CNAME + issuance)', () => {
  async function bindAndCheck() {
    const created = await createBinding(userA)
    const id = created.json.id
    const txtName = '_pagefire-verification.' + HOSTNAME
    dnsState.cname[HOSTNAME] = ['connect.platform.example']
    dnsState.a[HOSTNAME] = ['203.0.113.7']
    return { id, txtName }
  }

  test('green path: verifies ownership, marks verified, queues issuance', async () => {
    const { id, txtName } = await bindAndCheck()
    const binding = getCustomDomainByHostname(db, HOSTNAME)!
    dnsState.txt[txtName] = [['pagefire-verify=', '']] // placeholder, replaced below
    // Compute the real secret? The raw secret was returned once at creation.
    // Rotate to obtain a fresh one and use it.
    const rot = await api('POST', `/api/domains/${id}/rotate`, userA)
    const secret = rot.json.txt_value.replace('pagefire-verify=', '')
    dnsState.txt[txtName] = [['pagefire-verify=' + secret]]

    const r = await api('POST', `/api/domains/${id}/check`, userA)
    expect(r.status).toBe(200)
    expect(r.json.txtOk).toBe(true)
    expect(r.json.dnsOk).toBe(true)
    expect(r.json.issuanceQueued).toBe(true)
    expect(r.json.status).toBe('verified')
    expect(getCustomDomainById(db, id)!.cert_status).toBe('queued')
    expect(hasOpenCertTask(db, id, 'issue')).toBe(true)
  })

  test('re-check on an active domain: TXT not re-demanded, issuance NOT re-queued, no false VERIFICATION_EXPIRED', async () => {
    const { id } = await bindAndCheck()
    // Drive to active + deployed as the worker would (verification expired
    // long ago — ownership is a one-time gate and must not matter here).
    db.prepare(`UPDATE custom_domains SET status='active', verified_at = ?,
      cert_status='deployed', cert_expires_at = ?, verification_expires_at = ? WHERE id = ?`)
      .run(Date.now() - 72 * 3600_000, Date.now() + 80 * 24 * 3600 * 1000, Date.now() - 24 * 3600_000, id)
    // No valid TXT in dnsState — re-check must not even look for it.
    const r = await api('POST', `/api/domains/${id}/check`, userA)
    expect(r.status).toBe(200)
    expect(r.json.txtOk).toBe(true)
    expect(r.json.dnsOk).toBe(true)
    expect(r.json.issuanceQueued).toBe(false)
    expect(r.json.status).toBe('active')
    const after = getCustomDomainById(db, id)!
    expect(after.cert_status).toBe('deployed') // no fresh issue task flipped it back
    expect(after.last_error_code).toBeNull()   // no spurious VERIFICATION_EXPIRED
    expect(hasOpenCertTask(db, id)).toBe(false)
  })

  test('wrong TXT is reported honestly; no issuance enqueued', async () => {
    const { id, txtName } = await bindAndCheck()
    dnsState.txt[txtName] = [['pagefire-verify=wrong']]
    const r = await api('POST', `/api/domains/${id}/check`, userA)
    expect(r.json.txtOk).toBe(false)
    expect(r.json.txtCode).toBe('TXT_MISMATCH')
    expect(r.json.issuanceQueued).toBe(false)
    expect(getCustomDomainById(db, id)!.status).toBe('pending')
  })

  test('CNAME mismatch blocks issuance even with TXT verified', async () => {
    const { id, txtName } = await bindAndCheck()
    const rot = await api('POST', `/api/domains/${id}/rotate`, userA)
    const secret = rot.json.txt_value.replace('pagefire-verify=', '')
    dnsState.txt[txtName] = [['pagefire-verify=' + secret]]
    dnsState.cname[HOSTNAME] = ['elsewhere.example']
    const r = await api('POST', `/api/domains/${id}/check`, userA)
    expect(r.json.txtOk).toBe(true)
    expect(r.json.dnsOk).toBe(false)
    expect(r.json.dnsCode).toBe('DNS_CNAME_MISMATCH')
    expect(r.json.issuanceQueued).toBe(false)
    expect(getCustomDomainById(db, id)!.dns_error_code).toBe('DNS_CNAME_MISMATCH')
  })

  test('rate limit: 10 checks per binding per hour', async () => {
    const { id } = await bindAndCheck()
    let last
    for (let i = 0; i < 11; i++) last = await api('POST', `/api/domains/${id}/check`, userA)
    expect(last!.status).toBe(429)
    expect(last!.json.code).toBe('RATE_LIMITED')
  })
})

describe('unbind + deployment deletion', () => {
  test('DELETE binding stops routing immediately and queues cleanup', async () => {
    const created = await createBinding(userA)
    const id = created.json.id
    const r = await api('DELETE', `/api/domains/${id}`, userA)
    expect(r.status).toBe(200)
    const row = getCustomDomainById(db, id)!
    expect(row.status).toBe('unbinding')
    expect(row.verification_token_hash).toBeNull()
    expect(hasOpenCertTask(db, id, 'cleanup')).toBe(true)
    // worker will delete the row after cleanup; routing only serves 'active'
  })

  test('deleting the deployment invalidates its bindings; same-did redeploy inherits nothing', async () => {
    const created = await createBinding(userA)
    const id = created.json.id
    const did = didForUser(userA)
    const r = await api('DELETE', '/api/deployments/' + encodeURIComponent(did), userA)
    expect(r.status).toBe(200)
    const row = getCustomDomainById(db, id)!
    expect(row.status).toBe('unbinding')
    expect(hasOpenCertTask(db, id, 'cleanup')).toBe(true)

    // Recreate a deployment with the same did — the old binding must NOT
    // resurrect or attach to it.
    const dep2 = createDeployment(db, {
      token_id: (db.prepare('SELECT id FROM tokens WHERE user_id = ?').get(userA) as { id: string }).id,
      did, domain: did + '-redeploy.' + PLATFORM, size_bytes: 10, file_count: 1,
    })
    expect(getCustomDomainById(db, id)!.deployment_id).not.toBe(dep2.id)

    // Hostname stays taken while the unbinding row exists.
    const again = await api('POST', '/api/domains', userA, { did, hostname: HOSTNAME })
    expect(again.status).toBe(409)
    expect(again.json.code).toBe('HOSTNAME_TAKEN')
  })
})

describe('site state visibility', () => {
  test('expired deployment surfaces in the binding list', async () => {
    await createBinding(userA)
    db.prepare('UPDATE deployments SET pinned = 0, expires_at = ? WHERE id = ?').run(Date.now() - 1000, depA)
    const list = await api('GET', '/api/domains', userA)
    expect(list.json.domains[0].site_state).toBe('expired')
  })

  test('disabled key surfaces in the binding list', async () => {
    await createBinding(userA)
    db.prepare("UPDATE tokens SET status = 'disabled'").run()
    const list = await api('GET', '/api/domains', userA)
    expect(list.json.domains[0].site_state).toBe('key_disabled')
  })
})

describe('API host isolation', () => {
  test('custom hosts (and unknown hosts) cannot reach the account API', async () => {
    for (const host of [HOSTNAME, 'attacker.example', 'sub.' + HOSTNAME]) {
      const r = await api('GET', '/api/domains', userA, undefined, host)
      expect(r.status, host).toBe(404)
      expect(r.handled, host).toBe(true)
    }
    // login is equally isolated
    const r = await api('POST', '/api/login', undefined, { username: 'alice', password: 'x' }, HOSTNAME)
    expect(r.status).toBe(404)
  })
})
