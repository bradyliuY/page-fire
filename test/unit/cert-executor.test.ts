import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, statSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { spawn } from 'child_process'
import { EventEmitter } from 'node:events'
import {
  installIssuedCert, AcmeCertExecutor, DryRunCertExecutor, CERT_VALIDITY_MS,
} from '../../src/domains/cert-executor.js'

// acme.sh is spawned (never shelled) — the mock stands in for the real binary
// so the post-issue install step is exercised without network or CA quota.
vi.mock('child_process', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    spawn: vi.fn(() => {
      const child = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter; stderr: EventEmitter
      }
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      setTimeout(() => child.emit('close', 0), 0)
      return child
    }),
  }
})

const HOST = 'site.customer.example'

describe('installIssuedCert', () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'pf-acme-install-')) })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  test('copies acme.sh outputs into the published layout, key 0600, source kept', () => {
    const certDir = join(root, 'certs')
    const srcDir = join(certDir, `${HOST}_ecc`)
    mkdirSync(srcDir, { recursive: true })
    writeFileSync(join(srcDir, 'fullchain.cer'), 'CHAIN')
    writeFileSync(join(srcDir, `${HOST}.key`), 'PRIVATE')

    installIssuedCert(certDir, HOST, srcDir)

    const dir = join(certDir, HOST)
    expect(readFileSync(join(dir, 'fullchain.pem'), 'utf8')).toBe('CHAIN')
    expect(readFileSync(join(dir, 'privkey.pem'), 'utf8')).toBe('PRIVATE')
    // Windows chmod only models the read-only bit (0600 lands as 0666) —
    // the exact mode is a Linux/production guarantee.
    if (process.platform !== 'win32') {
      expect(statSync(join(dir, 'privkey.pem')).mode & 0o777).toBe(0o600)
    }
    // acme.sh's own state stays intact for its next renewal run.
    expect(existsSync(join(srcDir, 'fullchain.cer'))).toBe(true)
  })

  test('rejects when acme.sh did not produce the expected outputs', () => {
    const certDir = join(root, 'certs')
    const srcDir = join(certDir, `${HOST}_ecc`)
    mkdirSync(srcDir, { recursive: true })
    expect(() => installIssuedCert(certDir, HOST, srcDir)).toThrow(/fullchain\.cer/)
    expect(existsSync(join(certDir, HOST))).toBe(false)
  })
})

describe('AcmeCertExecutor', () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'pf-acme-exec-')) })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  test('issue installs the published layout and passes webroot/cert-home/server', async () => {
    const certDir = join(root, 'certs')
    const webroot = join(root, 'webroot')
    // Pre-create what acme.sh --issue --cert-home would produce.
    const srcDir = join(certDir, `${HOST}_ecc`)
    mkdirSync(srcDir, { recursive: true })
    writeFileSync(join(srcDir, 'fullchain.cer'), 'CHAIN')
    writeFileSync(join(srcDir, `${HOST}.key`), 'PRIVATE')

    const exec = new AcmeCertExecutor({ certDir, acmeWebroot: webroot, ca: 'letsencrypt_test' })
    const ref = await exec.issue(HOST)

    expect(ref.certificateRef).toBe(join(certDir, HOST, 'fullchain.pem'))
    expect(existsSync(join(certDir, HOST, 'privkey.pem'))).toBe(true)
    const [, args] = vi.mocked(spawn).mock.calls[0]!
    const a = args as string[]
    expect(a[0]).toBe('--issue')
    expect(a[a.indexOf('--webroot') + 1]).toBe(webroot)
    expect(a[a.indexOf('--cert-home') + 1]).toBe(certDir)
    expect(a[a.indexOf('--server') + 1]).toBe('letsencrypt_test')
    // acme.sh has no --non-interactive flag (that's certbot's) — passing it
    // makes the binary exit 1 at argument parsing, before contacting the CA.
    expect(a).not.toContain('--non-interactive')
  })

  test('non-zero acme.sh exit surfaces as a failure (no layout installed)', async () => {
    vi.mocked(spawn).mockImplementationOnce(() => {
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter }
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      setTimeout(() => child.emit('close', 1), 0)
      return child as never
    })

    const certDir = join(root, 'certs')
    const exec = new AcmeCertExecutor({ certDir, acmeWebroot: join(root, 'webroot') })
    await expect(exec.issue(HOST)).rejects.toThrow(/issue failed/)
    expect(existsSync(join(certDir, HOST))).toBe(false)
  })
})

describe('DryRunCertExecutor', () => {
  test('writes the published layout directly (no bridge needed)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pf-dryrun-'))
    try {
      const exec = new DryRunCertExecutor({ certDir: join(root, 'certs'), acmeWebroot: join(root, 'webroot') })
      const ref = await exec.issue(HOST)
      expect(ref.certificateRef).toBe(join(root, 'certs', HOST, 'fullchain.pem'))
      expect(existsSync(join(root, 'certs', HOST, 'privkey.pem'))).toBe(true)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  test('certificate validity is the 90-day constant', () => {
    expect(CERT_VALIDITY_MS).toBe(90 * 24 * 3600 * 1000)
  })
})
