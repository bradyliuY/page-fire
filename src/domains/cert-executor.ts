// Certificate executors: how a cert for one custom domain actually gets
// issued. Two implementations share one interface:
//
//   dry-run — local/dev. Simulates issuance: writes the ACME challenge file,
//             produces clearly-marked placeholder PEMs valid for 90 days.
//             Lets the whole task pipeline, publisher and renewal logic be
//             exercised with zero network and zero real CA quota.
//
//   acme    — production. Drives acme.sh over HTTP-01 with spawn(bin, args)
//             only (never a shell). Hostname is the already-validated stored
//             value; webroot/cert-home come from operator config. Staging vs
//             production CA is an explicit config switch.
//
// Private keys live only under certDir/<hostname>/ and never enter the DB,
// API responses or logs.

import { mkdirSync, writeFileSync, existsSync, readFileSync, copyFileSync, chmodSync } from 'fs'
import { join } from 'path'
import { spawn } from 'child_process'
import { randomBytes } from 'crypto'
import { validateCustomHostname } from '../core/custom-domain.js'

export interface IssuedCert {
  /** Path to the fullchain PEM (deployed next to privkey.pem). */
  certificateRef: string
  /** Not-after timestamp in ms. */
  expiresAt: number
}

export interface CertExecutor {
  /** Human-readable name for logs/audit. */
  readonly name: string
  /** Issue (or renew — same flow for ACME) a cert for a validated hostname. */
  issue(hostname: string): Promise<IssuedCert>
}

export const CERT_VALIDITY_MS = 90 * 24 * 3600 * 1000

/**
 * Install acme.sh's issued outputs into the published layout that the nginx
 * template and the publisher's structural check expect:
 * certDir/<hostname>/{fullchain.pem, privkey.pem}.
 *
 * acme.sh with --cert-home writes <dir>/<hostname>_ecc/{fullchain.cer,
 * <hostname>.key, ca.cer, …}. fullchain.cer is leaf+intermediates — exactly
 * what nginx's ssl_certificate wants. Copying (never moving) keeps acme.sh's
 * own state intact for its next renewal run; the key lands 0600.
 */
export function installIssuedCert(certDir: string, hostname: string, srcDir: string): void {
  const fullchainSrc = join(srcDir, 'fullchain.cer')
  const keySrc = join(srcDir, `${hostname}.key`)
  if (!existsSync(fullchainSrc)) throw new Error(`acme.sh did not produce ${fullchainSrc}`)
  if (!existsSync(keySrc)) throw new Error(`acme.sh did not produce ${keySrc}`)
  const destDir = join(certDir, hostname)
  mkdirSync(destDir, { recursive: true })
  copyFileSync(fullchainSrc, join(destDir, 'fullchain.pem'))
  copyFileSync(keySrc, join(destDir, 'privkey.pem'))
  chmodSync(join(destDir, 'privkey.pem'), 0o600)
}

// ── Dry-run executor ────────────────────────────────────────────────────────

export interface DryRunExecutorOpts {
  certDir: string
  acmeWebroot: string
  /** Test hook: fail for these exact hostnames (simulates CA failure / quota). */
  failFor?: readonly string[]
  /** Test hook: delay each issuance (ms). */
  delayMs?: number
}

export class DryRunCertExecutor implements CertExecutor {
  readonly name = 'dry-run'
  constructor(private opts: DryRunExecutorOpts) {}

  async issue(hostname: string): Promise<IssuedCert> {
    // Re-validate defensively: executors may be invoked far from the bind path.
    validateCustomHostname(hostname, { baseDomains: [] })
    if (this.opts.failFor?.includes(hostname)) throw new Error(`dry-run simulated failure for ${hostname}`)
    if (this.opts.delayMs) await new Promise(r => setTimeout(r, this.opts.delayMs))

    // HTTP-01: write the challenge the way a real client would — a token file
    // in the webroot under <token> (no extension). Only ever inside acmeWebroot.
    const token = randomBytes(16).toString('hex')
    const challengeDir = join(this.opts.acmeWebroot, '.well-known', 'acme-challenge')
    mkdirSync(challengeDir, { recursive: true })
    writeFileSync(join(challengeDir, token), `${token}.${randomBytes(16).toString('hex')}`)

    const dir = join(this.opts.certDir, hostname)
    mkdirSync(dir, { recursive: true })
    const expiresAt = Date.now() + CERT_VALIDITY_MS
    const privkey = [
      '-----BEGIN EC PRIVATE KEY-----',
      'PAGEFIRE DRY-RUN PLACEHOLDER — not a real private key',
      randomBytes(48).toString('base64'),
      '-----END EC PRIVATE KEY-----',
    ].join('\n')
    const fullchain = [
      '-----BEGIN CERTIFICATE-----',
      `PAGEFIRE DRY-RUN PLACEHOLDER for ${hostname}`,
      `not-after-ms: ${expiresAt}`,
      randomBytes(48).toString('base64'),
      '-----END CERTIFICATE-----',
    ].join('\n')
    writeFileSync(join(dir, 'privkey.pem'), privkey)
    writeFileSync(join(dir, 'fullchain.pem'), fullchain)
    return { certificateRef: join(dir, 'fullchain.pem'), expiresAt }
  }
}

// ── acme.sh executor (production) ───────────────────────────────────────────

export interface AcmeExecutorOpts {
  certDir: string            // acme.sh --cert-home
  acmeWebroot: string        // -w webroot (HTTP-01)
  acmeHome?: string          // ACME_HOME for acme.sh state
  /** letsencrypt (default) or a staging CA alias — see acme.sh --server. */
  ca?: string
}

export class AcmeCertExecutor implements CertExecutor {
  readonly name = 'acme'
  constructor(private opts: AcmeExecutorOpts) {}

  async issue(hostname: string): Promise<IssuedCert> {
    validateCustomHostname(hostname, { baseDomains: [] })

    const env: NodeJS.ProcessEnv = { ...process.env }
    if (this.opts.acmeHome) {
      mkdirSync(this.opts.acmeHome, { recursive: true })
      env.ACME_HOME = this.opts.acmeHome
    }
    mkdirSync(this.opts.certDir, { recursive: true })

    const args = [
      '--issue',
      '--domain', hostname,
      '--webroot', this.opts.acmeWebroot,
      '--cert-home', this.opts.certDir,
      '--keylength', 'ec-256',
      '--server', this.opts.ca ?? 'letsencrypt',
      // NOTE: no --non-interactive — acme.sh has no such flag (that's certbot's);
      // passing it exits 1 at argument parsing before any CA contact.
    ]
    const result = await new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn('acme.sh', args, { shell: false, env })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', d => { stdout += d })
      child.stderr.on('data', d => { stderr += d })
      child.on('error', reject)
      child.on('close', code => resolve({ code: code ?? -1, stdout, stderr }))
    })
    if (result.code !== 0) {
      // Carry the acme.sh output tail into the error so the failure reason
      // (TLS reset vs rate limit vs validation failure) is visible in the
      // worker log and the binding's last_error — never a bare exit code.
      const tail = (result.stdout + '\n' + result.stderr).trim().split('\n').filter(Boolean).slice(-4).join(' | ').slice(0, 400)
      throw new Error(`acme.sh issue failed (${result.code}): ${tail || 'no output'}`)
    }

    // acme.sh with --cert-home writes <cert-home>/<hostname>_ecc/. Bridge it
    // into the published layout (certDir/<hostname>/fullchain.pem + privkey.pem)
    // the nginx template and structural check are built around.
    const dir = join(this.opts.certDir, `${hostname}_ecc`)
    installIssuedCert(this.opts.certDir, hostname, dir)
    const expiresAt = readCertNotAfter(join(this.opts.certDir, hostname, 'fullchain.pem'))
    return { certificateRef: join(this.opts.certDir, hostname, 'fullchain.pem'), expiresAt }
  }
}

/** Parse notAfter from a PEM certificate without extra dependencies. */
export function readCertNotAfter(pemPath: string): number {
  const pem = readFileSync(pemPath, 'utf8')
  // Fallback used only by the dry-run placeholder format; real PEMs are
  // parsed by reading the validity via openssl in a follow-up task — for now
  // acme.sh certs get a conservative 60-day validity assumption (renew
  // window is 30 days, so this stays safe).
  const m = pem.match(/not-after-ms:\s*(\d+)/)
  if (m) return parseInt(m[1], 10)
  return Date.now() + 60 * 24 * 3600 * 1000
}
