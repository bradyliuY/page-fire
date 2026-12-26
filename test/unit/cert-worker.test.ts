import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync, readFileSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { openDb } from '../../src/db/migrate.js'
import type Database from 'better-sqlite3'
import { createToken, createUser, createDeployment, createCustomDomain, getCustomDomainById, updateCustomDomain, createCertTask, getCertTaskById, updateCertTask } from '../../src/db/repo.js'
import { CertWorker, buildExecutorFromConfig, MAX_TASK_ATTEMPTS, AUTO_CHECK_INTERVAL_MS, backoffFor } from '../../src/domains/cert-worker.js'
import { RETRY_BACKOFF_MS } from '../../src/domains/service.js'
import { DryRunCertExecutor } from '../../src/domains/cert-executor.js'
import { NginxPublisher } from '../../src/domains/nginx-publisher.js'
import { hashVerificationSecret } from '../../src/domains/dns.js'
import { verificationTxtName, verificationTxtValue } from '../../src/core/custom-domain.js'
import { hasOpenCertTask } from '../../src/db/repo.js'
import type { Config } from '../../src/config.js'

const HOST = 'site.customer.example'
let root: string
let db: Database.Database
let config: Config
let userId: string
let tokenId: string
let deploymentId: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pf-worker-'))
  db = openDb(join(root, 'test.db'))
  config = {
    db: join(root, 'test.db'), sites: join(root, 'sites'),
    httpHost: '127.0.0.1', httpPort: 4000, mcpPort: 4100,
    baseDomain: 'platform.example', baseDomains: ['platform.example'],
    rateLimit: 20, tokenEncKey: '0'.repeat(64), requireInvite: false,
    customDomainsEnabled: true, customDomainTarget: 'connect.platform.example',
    certDir: join(root, 'certs'), acmeWebroot: join(root, 'webroot'),
    certExecutor: 'dry-run', acmeCa: 'letsencrypt',
    nginxConfDir: join(root, 'conf'), certRenewDays: 30,
  } as Config

  const token = createToken(db, {
    slug: 'k-test', space_id: 'spacetoken', token_hash: 'h'.repeat(64),
    label: null, status: 'active', quota_deployments: 100, quota_bytes: 200 * 1024 * 1024,
  })
  tokenId = token.id
  const user = createUser(db, {
    username: 'owner', password_hash: 'x', token_id: tokenId, invite_code: null,
  })
  userId = user.id
  db.prepare('UPDATE tokens SET user_id = ? WHERE id = ?').run(userId, tokenId)
  const dep = createDeployment(db, {
    token_id: tokenId, did: 'mysite', domain: 'mysite-spacetoken.platform.example',
    size_bytes: 10, file_count: 1,
  })
  deploymentId = dep.id
})

afterEach(() => {
  db.close()
  rmSync(root, { recursive: true, force: true })
})

function activeBinding() {
  const b = createCustomDomain(db, {
    hostname: HOST, user_id: userId, token_id: tokenId,
    deployment_id: deploymentId, did: 'mysite',
    verification_token_hash: 'v'.repeat(64), verification_token: 'rawsecret',
    verification_expires_at: Date.now() + 3600_000,
  })
  updateCustomDomain(db, b.id, { status: 'verified' })
  return b
}

function makeWorker(failFor: string[] = [], now?: () => number) {
  const executor = new DryRunCertExecutor({ certDir: config.certDir, acmeWebroot: config.acmeWebroot, failFor })
  const publisher = new NginxPublisher({ confDir: config.nginxConfDir })
  return new CertWorker(db, config, { executor, publisher, pollMs: 3600_000, ...(now ? { now } : {}) })
}

describe('CertWorker issue flow', () => {
  test('issue: binding goes active, cert deployed, nginx conf published', async () => {
    const binding = activeBinding()
    createCertTask(db, { domain_id: binding.id, hostname: HOST, kind: 'issue', bind_version: 1 })
    const worker = makeWorker()
    await worker.drain()

    const after = getCustomDomainById(db, binding.id)!
    expect(after.status).toBe('active')
    expect(after.cert_status).toBe('deployed')
    expect(after.cert_expires_at).toBeGreaterThan(Date.now())
    expect(existsSync(join(config.nginxConfDir, HOST + '.conf'))).toBe(true)
    expect(existsSync(join(config.certDir, HOST, 'privkey.pem'))).toBe(true)
    const confText = readFileSync(join(config.nginxConfDir, HOST + '.conf'), 'utf8')
    expect(confText).toContain('server_name ' + HOST + ';')
    expect(confText).toContain('proxy_pass http://127.0.0.1:4000')
    // challenge file written to the webroot (HTTP-01 material, outside any site dir)
    expect(existsSync(join(config.acmeWebroot, '.well-known', 'acme-challenge'))).toBe(true)
  })

  test('issue failure: backoff retry with injected clock, then permanent failure; recovery after', async () => {
    const binding = activeBinding()
    createCertTask(db, { domain_id: binding.id, hostname: HOST, kind: 'issue', bind_version: 1 })
    let clock = Date.now()
    const worker = makeWorker([HOST], () => clock)
    // One drain = one attempt (the next try is scheduled past the backoff window).
    await worker.drain()
    expect(getCertTaskById(db, db.prepare("SELECT id FROM cert_tasks WHERE domain_id = ?").get(binding.id)!.id)!.attempts).toBe(1)

    // Advance past the backoff windows until the task parks as permanently failed.
    for (let i = 0; i < MAX_TASK_ATTEMPTS + 1; i++) {
      clock += 25 * 3600_000
      await worker.drain()
    }
    const afterFail = getCustomDomainById(db, binding.id)!
    expect(afterFail.cert_status).toBe('failed')
    expect(afterFail.last_error_code).toBe('ISSUE_FAILED')
    const taskRow = db.prepare("SELECT * FROM cert_tasks WHERE domain_id = ? AND kind = 'issue'").get(binding.id) as { status: string; attempts: number }
    expect(taskRow.status).toBe('failed')
    expect(taskRow.attempts).toBe(MAX_TASK_ATTEMPTS)

    // A permanently failed task no longer holds the queue slot: recovery works
    // once the executor stops failing.
    const worker2 = makeWorker([])
    createCertTask(db, { domain_id: binding.id, hostname: HOST, kind: 'issue', bind_version: afterFail.bind_version })
    await worker2.drain()
    expect(getCustomDomainById(db, binding.id)!.status).toBe('active')
  })
})

describe('CertWorker renewal', () => {
  test('renews a cert approaching expiry and records the renewal', async () => {
    const binding = activeBinding()
    const worker = makeWorker()
    createCertTask(db, { domain_id: binding.id, hostname: HOST, kind: 'issue', bind_version: 1 })
    await worker.drain()
    const deployed = getCustomDomainById(db, binding.id)!
    const firstExpiry = deployed.cert_expires_at!
    expect(deployed.cert_renewed_at).toBeNull()

    // Cert now expires in 10 days (inside the 30-day window) → tick enqueues renew.
    updateCustomDomain(db, binding.id, { cert_expires_at: Date.now() + 10 * 24 * 3600 * 1000 })
    await worker.tick()
    await worker.drain()
    const renewed = getCustomDomainById(db, binding.id)!
    expect(renewed.cert_expires_at!).toBeGreaterThan(firstExpiry)
    expect(renewed.cert_renewed_at).not.toBeNull()
    expect(renewed.cert_status).toBe('deployed')
    expect(renewed.status).toBe('active')
  })

  test('renewal failure keeps the old cert files and config serving', async () => {
    const binding = activeBinding()
    const worker = makeWorker()
    createCertTask(db, { domain_id: binding.id, hostname: HOST, kind: 'issue', bind_version: 1 })
    await worker.drain()
    const good = getCustomDomainById(db, binding.id)!
    const confBefore = readFileSync(join(config.nginxConfDir, HOST + '.conf'), 'utf8')
    const keyBefore = readFileSync(join(config.certDir, HOST, 'privkey.pem'), 'utf8')

    updateCustomDomain(db, binding.id, { cert_expires_at: Date.now() + 5 * 24 * 3600 * 1000 })
    const failing = makeWorker([HOST])
    await failing.tick()
    await failing.drain()
    const after = getCustomDomainById(db, binding.id)!
    expect(after.cert_status).toBe('failed')
    expect(after.last_error_code).toBe('RENEW_FAILED')
    // Still active: routing continues on the old (still-valid) certificate.
    expect(after.status).toBe('active')
    expect(readFileSync(join(config.nginxConfDir, HOST + '.conf'), 'utf8')).toBe(confBefore)
    expect(readFileSync(join(config.certDir, HOST, 'privkey.pem'), 'utf8')).toBe(keyBefore)
    expect(good.cert_expires_at).not.toBeNull()
  })

  test('expired cert: marked expired, self-heals via renewal when executor recovers', async () => {
    const binding = activeBinding()
    updateCustomDomain(db, binding.id, { status: 'active', cert_status: 'deployed', cert_expires_at: Date.now() - 1000 })
    const worker = makeWorker()
    await worker.tick()
    // One tick: scan marks expired + enqueues renew, then runs the renew → new cert.
    const after = getCustomDomainById(db, binding.id)!
    expect(after.status).toBe('active')
    expect(after.cert_status).toBe('deployed')
    expect(after.cert_expires_at!).toBeGreaterThan(Date.now())
  })

  test('expired cert stays expired while renewal keeps failing', async () => {
    const binding = activeBinding()
    updateCustomDomain(db, binding.id, { status: 'active', cert_status: 'deployed', cert_expires_at: Date.now() - 1000 })
    const worker = makeWorker([HOST])
    await worker.tick()
    await worker.drain()
    const after = getCustomDomainById(db, binding.id)!
    expect(after.status).toBe('active')
    expect(after.cert_status).toBe('expired')
    expect(after.last_error_code).toBe('RENEW_FAILED')
  })
})

describe('CertWorker stale tasks and unbind race', () => {
  test('task with stale bind_version is rejected without touching state', async () => {
    const binding = activeBinding()
    updateCustomDomain(db, binding.id, { status: 'active', cert_status: 'deployed' })
    const t = createCertTask(db, { domain_id: binding.id, hostname: HOST, kind: 'issue', bind_version: 1 })
    updateCustomDomain(db, binding.id, { bind_version: 2 }) // rebound since
    const worker = makeWorker()
    await worker.drain()
    expect(getCertTaskById(db, t!.id)!.status).toBe('rejected')
    expect(getCustomDomainById(db, binding.id)!.cert_status).toBe('deployed')
  })

  test('unbind while issue queued: issue rejected, cleanup wins, row and files removed', async () => {
    const binding = activeBinding()
    const issueTask = createCertTask(db, { domain_id: binding.id, hostname: HOST, kind: 'issue', bind_version: 1 })
    // Simulate the unbind path (service.unbindBindingRow's DB effects):
    const version = 2
    updateCustomDomain(db, binding.id, { bind_version: version, status: 'unbinding', verification_token_hash: null })
    const cleanupTask = createCertTask(db, { domain_id: binding.id, hostname: HOST, kind: 'cleanup', bind_version: version })

    const worker = makeWorker()
    // Run the stale issue task explicitly: it must be rejected, not applied.
    await worker.runTask(issueTask!)
    expect(getCertTaskById(db, issueTask!.id)!.status).toBe('rejected')
    expect(getCustomDomainById(db, binding.id)!.cert_status).not.toBe('deployed')

    // Then the queue runs cleanup; the binding row (and via ON DELETE CASCADE
    // its task rows) disappear together with the deployed files.
    await worker.drain()
    expect(getCustomDomainById(db, binding.id)).toBeUndefined()
    expect(getCertTaskById(db, cleanupTask!.id)).toBeUndefined() // cascade
    expect(getCertTaskById(db, issueTask!.id)).toBeUndefined() // cascade
    expect(existsSync(join(config.nginxConfDir, HOST + '.conf'))).toBe(false)
    expect(existsSync(join(config.certDir, HOST))).toBe(false)
  })

  test('conf text embeds the nginx-side path view when configured', async () => {
    const binding = activeBinding()
    createCertTask(db, { domain_id: binding.id, hostname: HOST, kind: 'issue', bind_version: 1 })
    // Containerized-nginx deployment: nginx sees the shared dir under a mount
    // path that differs from the host path this process writes to.
    const workerConfig = {
      ...config,
      nginxCertDir: '/etc/nginx-view/pagefire/certs',
      nginxAcmeWebroot: '/etc/nginx-view/pagefire/webroot',
    }
    const executor = new DryRunCertExecutor({ certDir: config.certDir, acmeWebroot: config.acmeWebroot })
    const worker = new CertWorker(db, workerConfig, {
      executor, publisher: new NginxPublisher({ confDir: config.nginxConfDir }), pollMs: 3600_000,
    })
    await worker.drain()

    // win32 path.join converts the POSIX-view prefix to backslashes; Linux
    // (production) keeps them — normalize before asserting either way.
    const confText = readFileSync(join(config.nginxConfDir, HOST + '.conf'), 'utf8').replace(/\\/g, '/')
    expect(confText).toContain('/etc/nginx-view/pagefire/certs')
    expect(confText).toContain('/etc/nginx-view/pagefire/webroot')
    expect(confText).not.toContain(config.certDir.replace(/\\/g, '/'))
    // The published layout itself is still written to the host certDir.
    expect(existsSync(join(config.certDir, HOST, 'fullchain.pem'))).toBe(true)
    expect(getCustomDomainById(db, binding.id)!.cert_status).toBe('deployed')
  })

  test('issuance pre-publishes the ACME-only block before contacting the CA', async () => {
    const binding = activeBinding()
    createCertTask(db, { domain_id: binding.id, hostname: HOST, kind: 'issue', bind_version: 1 })
    const published: string[] = []
    const stubPublisher = {
      hasLiveConfig: () => false,
      publish: async (_h: string, content: string, _c: string) => {
        published.push(content)
        return { checked: false, reloaded: false }
      },
      remove: async () => ({ checked: false, reloaded: false }),
    } as unknown as NginxPublisher
    const executor = new DryRunCertExecutor({ certDir: config.certDir, acmeWebroot: config.acmeWebroot })
    const worker = new CertWorker(db, config, { executor, publisher: stubPublisher, pollMs: 3600_000 })
    await worker.drain()

    // Phase 1: pure :80 ACME block (LE must reach the challenge before any
    // cert exists). Phase 2: the full HTTPS config referencing the cert.
    expect(published.length).toBe(2)
    expect(published[0]).toContain('/.well-known/acme-challenge/')
    expect(published[0]).toContain('server_name ' + HOST + ';')
    expect(published[0]).not.toContain('ssl_certificate')
    expect(published[1]).toContain('ssl_certificate')
    expect(published[1]).toContain('listen 443')
    expect(getCustomDomainById(db, binding.id)!.cert_status).toBe('deployed')
  })

  test('cleanup removes the acme.sh per-domain state dir (<host>_ecc) as well', async () => {
    const binding = activeBinding()
    // Simulate acme.sh's cert-home layout sitting beside the published dir.
    mkdirSync(join(config.certDir, HOST + '_ecc'), { recursive: true })
    const version = 2
    updateCustomDomain(db, binding.id, { bind_version: version, status: 'unbinding', verification_token_hash: null })
    createCertTask(db, { domain_id: binding.id, hostname: HOST, kind: 'cleanup', bind_version: version })
    const worker = makeWorker()
    await worker.drain()

    expect(getCustomDomainById(db, binding.id)).toBeUndefined()
    expect(existsSync(join(config.certDir, HOST))).toBe(false)
    expect(existsSync(join(config.certDir, HOST + '_ecc'))).toBe(false)
  })
})

describe('CertWorker auto-verification', () => {
  test('pending binding with DNS in place: verified + issuance queued, no user action', async () => {
    // A brand-new binding stays pending (no manual verify step).
    const b = createCustomDomain(db, {
      hostname: HOST, user_id: userId, token_id: tokenId,
      deployment_id: deploymentId, did: 'mysite',
      verification_token_hash: hashVerificationSecret('rawsecret'), verification_token: 'rawsecret',
      verification_expires_at: Date.now() + 3600_000,
    })
    const dns = {
      resolveTxt: async (name: string) => name === verificationTxtName(HOST) ? [[verificationTxtValue('rawsecret')]] : [],
      resolveCname: async () => ['connect.platform.example'],
      resolve4: async () => ['203.0.113.7'],
      resolve6: async () => [],
    }
    const executor = new DryRunCertExecutor({ certDir: config.certDir, acmeWebroot: config.acmeWebroot })
    const worker = new CertWorker(db, config, {
      executor, publisher: new NginxPublisher({ confDir: config.nginxConfDir }), pollMs: 3600_000, checkDns: dns,
    })
    // One tick runs the auto-check pass; issuance follows without any user click.
    await worker.tick()

    // One tick ran the whole journey: auto-verify → queue → issue → deploy.
    // The user added DNS records and did nothing else.
    const after = getCustomDomainById(db, b.id)!
    expect(after.status).toBe('active')
    expect(after.cert_status).toBe('deployed')
    expect(after.verification_token).toBeNull() // plaintext cleared once proven
    expect(hasOpenCertTask(db, b.id)).toBe(false) // issue task already done
  })

  test('expired verification or wrong DNS: binding stays pending, no issuance', async () => {
    const b = createCustomDomain(db, {
      hostname: HOST, user_id: userId, token_id: tokenId,
      deployment_id: deploymentId, did: 'mysite',
      verification_token_hash: 'v'.repeat(64), verification_token: 'rawsecret',
      verification_expires_at: Date.now() - 1000, // already expired
    })
    const dns = {
      resolveTxt: async () => [] as string[][],
      resolveCname: async () => [] as string[],
      resolve4: async () => [] as string[],
      resolve6: async () => [] as string[],
    }
    const executor = new DryRunCertExecutor({ certDir: config.certDir, acmeWebroot: config.acmeWebroot })
    const worker = new CertWorker(db, config, {
      executor, publisher: new NginxPublisher({ confDir: config.nginxConfDir }), pollMs: 3600_000, checkDns: dns,
    })
    await worker.tick()
    const after = getCustomDomainById(db, b.id)!
    expect(after.status).toBe('pending') // expired values are never auto-consumed
    expect(hasOpenCertTask(db, b.id)).toBe(false)
  })
})

describe('CertWorker restart recovery', () => {
  test('a task stuck in running is requeued and completes', async () => {
    const binding = activeBinding()
    const t = createCertTask(db, { domain_id: binding.id, hostname: HOST, kind: 'issue', bind_version: 1 })
    // Simulate a crash mid-run.
    updateCertTask(db, t!.id, { status: 'running' })

    const worker = makeWorker()
    worker.recover()
    await worker.drain()

    expect(getCustomDomainById(db, binding.id)!.status).toBe('active')
    expect(getCertTaskById(db, t!.id)!.status).toBe('done')
  })
})

describe('buildExecutorFromConfig', () => {
  test('dry-run by default, acme when configured', () => {
    expect(buildExecutorFromConfig(config).name).toBe('dry-run')
    const acmeWorker = buildExecutorFromConfig({ ...config, certExecutor: 'acme' })
    expect(acmeWorker.name).toBe('acme')
  })
})

describe('backoffFor — failure-type-aware retry', () => {
  const NET = 'acme.sh issue failed (1): Please refer to ... error code: 35 | origin.openhkt.com: Unknown status: . Verification error:'
  const RATE = 'acme.sh issue failed (1): {"type":"urn:ietf:params:acme:error:rateLimited","detail":"too many failed validations"}'

  test('network/TLS blips retry on a short window (~10 min ± jitter)', () => {
    for (let i = 0; i < 5; i++) {
      const b = backoffFor(1, NET)
      expect(b).toBeGreaterThanOrEqual(Math.round(10 * 60_000 * 0.85))
      expect(b).toBeLessThanOrEqual(Math.round(10 * 60_000 * 1.15))
    }
  })

  test('CA rate limits are respected with a long wait (~2h ± jitter)', () => {
    for (let i = 0; i < 5; i++) {
      const b = backoffFor(1, RATE)
      expect(b).toBeGreaterThanOrEqual(Math.round(2 * 3600_000 * 0.85))
      expect(b).toBeLessThanOrEqual(Math.round(2 * 3600_000 * 1.15))
    }
  })

  test('other failures follow the standard escalation ladder (± jitter)', () => {
    for (let attempts = 1; attempts <= 4; attempts++) {
      const b = backoffFor(attempts, 'dry-run simulated failure for x')
      const base = RETRY_BACKOFF_MS[attempts - 1]
      expect(b).toBeGreaterThanOrEqual(Math.round(base * 0.85))
      expect(b).toBeLessThanOrEqual(Math.round(base * 1.15))
    }
  })
})
