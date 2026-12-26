// Persistent certificate task worker.
//
// One task runs at a time (single-flight) — nginx config publishing is a
// globally serialized operation, and this is the serialization point for
// issue/renew/cleanup across all domains. Tasks are DB rows, so:
//   - restart recovery: 'running' tasks found at boot are requeued (attempts kept)
//   - idempotency: a task carries the binding's bind_version; if the binding
//     was rebound/unbound in the meantime the task is rejected, never applied
//   - exclusivity: the partial unique index prevents two open tasks of the
//     same kind for one domain
//
// Renewal: each poll also scans for active bindings whose cert expires within
// config.certRenewDays and enqueues renew tasks. Renewal failure keeps the
// old certificate files and the old nginx config — the site keeps serving on
// the still-present cert while backoff retries continue.

import type Database from 'better-sqlite3'
import type { Config } from '../config.js'
import {
  nextDueCertTask, listRunningCertTasks, updateCertTask,
  getCustomDomainById, updateCustomDomain, createCertTask, hasOpenCertTask,
  deleteCustomDomainRow, listDomainsDueForRenewal, listPendingDomainsDueForCheck,
  type CertTaskRow, type CustomDomainRow,
} from '../db/repo.js'
import { renderDomainConf, renderHttpConf } from './nginx-template.js'
import { NginxPublisher } from './nginx-publisher.js'
import { DryRunCertExecutor, AcmeCertExecutor } from './cert-executor.js'
import type { CertExecutor as CertExecutorType } from './cert-executor.js'
import { checkBinding } from './service.js'
import { defaultDnsAdapter, type DnsAdapter } from './dns.js'
import { MAX_TASK_ATTEMPTS, RETRY_BACKOFF_MS } from './service.js'
import { rmSync } from 'fs'
import { join } from 'path'

export { MAX_TASK_ATTEMPTS, RETRY_BACKOFF_MS }

/**
 * Auto-verify pass: pending bindings whose DNS (CNAME + TXT) the user has
 * added are detected and moved forward WITHOUT the user clicking anything —
 * the "no next step" end state. Re-checked at most once per binding per
 * AUTO_CHECK_INTERVAL_MS (checkBinding refreshes updated_at, which is the
 * throttle), so DNS query volume stays tiny.
 */
export const AUTO_CHECK_INTERVAL_MS = 5 * 60_000

export interface CertWorkerDeps {
  executor: CertExecutorType
  publisher: NginxPublisher
  pollMs?: number
  /** Injectable DNS adapter for the auto-verify pass (tests). */
  checkDns?: DnsAdapter
  /** Injectable clock for tests. */
  now?: () => number
}

export function buildExecutorFromConfig(config: Config): CertExecutorType {
  if (config.certExecutor === 'acme') {
    return new AcmeCertExecutor({
      certDir: config.certDir,
      acmeWebroot: config.acmeWebroot,
      acmeHome: config.acmeHome,
      ca: config.acmeCa,
    })
  }
  return new DryRunCertExecutor({ certDir: config.certDir, acmeWebroot: config.acmeWebroot })
}

export function buildPublisherFromConfig(config: Config): NginxPublisher {
  return new NginxPublisher({
    confDir: config.nginxConfDir,
    checkCmd: config.nginxCheckCmd,
    reloadCmd: config.nginxReloadCmd,
  })
}

function upstreamAddress(config: Config): { host: string; port: number } {
  return { host: config.httpHost === '0.0.0.0' ? '127.0.0.1' : config.httpHost, port: config.httpPort }
}

export class CertWorker {
  private timer: NodeJS.Timeout | null = null
  private busy = false
  private readonly now: () => number
  private readonly pollMs: number

  constructor(
    private db: Database.Database,
    private config: Config,
    private deps: CertWorkerDeps,
  ) {
    this.now = deps.now ?? (() => Date.now())
    this.pollMs = deps.pollMs ?? 30_000
  }

  start(): void {
    this.recover()
    this.timer = setInterval(() => { void this.tick() }, this.pollMs)
    this.timer.unref()
    // Kick once immediately so boot-time queued tasks run without waiting a poll.
    void this.tick()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Boot recovery: tasks stuck 'running' from a crashed process go back to the queue. */
  recover(): void {
    for (const t of listRunningCertTasks(this.db)) {
      updateCertTask(this.db, t.id, { status: 'queued', next_retry_at: this.now() })
    }
  }

  /** One poll: renewal scan, then run at most one due task. */
  async tick(): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      this.scanRenewals()
      await this.scanPendingVerifications()
      const task = nextDueCertTask(this.db, this.now())
      if (task) await this.runTask(task)
    } catch (err) {
      console.error('[cert-worker] tick error:', err)
    } finally {
      this.busy = false
    }
  }

  /** Run every queued task until the queue is empty (used by tests + CLI). */
  async drain(): Promise<void> {
    for (;;) {
      const task = nextDueCertTask(this.db, this.now())
      if (!task) return
      await this.runTask(task)
    }
  }

  private scanRenewals(): void {
    const now = this.now()
    const deadline = now + this.config.certRenewDays * 24 * 3600 * 1000
    for (const binding of listDomainsDueForRenewal(this.db, deadline)) {
      const expired = binding.cert_expires_at != null && binding.cert_expires_at <= now
      if (expired && binding.cert_status !== 'expired') {
        // Cert past its not-after: honest display state. Routing and the old
        // (expired) cert stay in place — removal is a separate decision.
        updateCustomDomain(this.db, binding.id, { cert_status: 'expired' })
      }
      if (hasOpenCertTask(this.db, binding.id)) continue
      createCertTask(this.db, {
        domain_id: binding.id, hostname: binding.hostname,
        kind: 'renew', bind_version: binding.bind_version,
      })
      // An already-expired cert keeps its 'expired' badge while renewal work
      // is queued — the badge flips back to deployed only when renewal lands.
      if (!expired) updateCustomDomain(this.db, binding.id, { cert_status: 'renewing' })
    }
  }

  /** Pending bindings: auto-run the ownership/DNS check so users never have
   *  to click "re-check" — adding the DNS records is the only required act.
   *  checkBinding itself enqueues issuance when everything passes. */
  private async scanPendingVerifications(): Promise<void> {
    const due = listPendingDomainsDueForCheck(this.db, this.now(), AUTO_CHECK_INTERVAL_MS)
    if (!due.length) return
    const dns = this.deps.checkDns ?? defaultDnsAdapter()
    for (const b of due) {
      try {
        await checkBinding(this.db, this.config, b.id, b.user_id, dns)
      } catch (err) {
        // Per-binding check failures (e.g. verification expired) are already
        // recorded by checkBinding's own state updates; never kill the tick.
        console.error(`[cert-worker] auto-check failed for ${b.hostname}:`, err instanceof Error ? err.message : err)
      }
      // Throttle the NEXT auto-check regardless of outcome (checkBinding also
      // bumps updated_at for the UI, but last_check_at is the auto-check clock).
      updateCustomDomain(this.db, b.id, { last_check_at: this.now() })
    }
  }

  /** Execute one task with bind_version validation. Public for tests. */
  async runTask(task: CertTaskRow): Promise<void> {
    updateCertTask(this.db, task.id, { status: 'running', updated_at: this.now() })
    const binding = getCustomDomainById(this.db, task.domain_id)

    // Stale-task guard: binding gone, already unbound, or rebound since this
    // task was created → the task must never touch the current state.
    if (!binding || (task.bind_version !== binding.bind_version)) {
      updateCertTask(this.db, task.id, {
        status: 'rejected',
        last_error: `stale task (bind_version ${task.bind_version} vs ${binding?.bind_version ?? 'gone'})`,
        updated_at: this.now(),
      })
      return
    }
    // A newer open task for the same domain supersedes this one (e.g. cleanup
    // queued while an issue is mid-flight) → drop the older work.
    if (task.kind !== 'cleanup' && binding.status === 'unbinding') {
      updateCertTask(this.db, task.id, { status: 'rejected', last_error: 'binding unbound before run', updated_at: this.now() })
      return
    }

    try {
      if (task.kind === 'cleanup') await this.runCleanup(task, binding)
      else await this.runIssueOrRenew(task, binding)
    } catch (err) {
      this.recordFailure(task, binding, err)
    }
  }

  private async runIssueOrRenew(task: CertTaskRow, binding: CustomDomainRow): Promise<void> {
    const isRenew = task.kind === 'renew'
    updateCustomDomain(this.db, binding.id, { cert_status: isRenew ? 'renewing' : 'issuing' })

    // 1. Issue/renew the certificate (files land under certDir/<hostname>/).
    //
    // Phase 0 — first issuance only: publish the per-domain ACME-only :80
    // block so Let's Encrypt's HTTP-01 validator reaches the webroot via this
    // domain's exact server_name (which beats any default_server). Without it
    // the challenge would land on some unrelated vhost and issuance could
    // never complete. Skipped when a config is already live (renew/retry) —
    // that config already carries the ACME location, and pre-publishing must
    // never clobber a serving config before issuance is known to succeed.
    const upstream = upstreamAddress(this.config)
    if (!this.deps.publisher.hasLiveConfig(binding.hostname)) {
      const preConf = renderHttpConf(binding.hostname, {
        certDir: this.config.certDir,
        acmeWebroot: this.config.nginxAcmeWebroot ?? this.config.acmeWebroot,
        upstreamHost: upstream.host,
        upstreamPort: upstream.port,
      })
      await this.deps.publisher.publish(binding.hostname, preConf, this.config.certDir)
    }

    const cert = await this.deps.executor.issue(binding.hostname)

    // 2. Publish the nginx config referencing it: staged → checked → atomic
    //    swap → reload, with automatic rollback to the previous config.
    // Conf text carries nginx's own view of the shared dirs (defaults to the
    // host paths when nginx reads them from the same filesystem).
    const conf = renderDomainConf(binding.hostname, {
      certDir: this.config.nginxCertDir ?? this.config.certDir,
      acmeWebroot: this.config.nginxAcmeWebroot ?? this.config.acmeWebroot,
      upstreamHost: upstream.host,
      upstreamPort: upstream.port,
    })
    const publish = await this.deps.publisher.publish(binding.hostname, conf, this.config.certDir)

    // 3. Only now does the domain go live. Checked+reloaded is recorded, but
    //    "deployed" here means config shipped — external probing remains the
    //    operator's verification step (documented).
    updateCustomDomain(this.db, binding.id, {
      status: 'active',
      cert_status: 'deployed',
      certificate_ref: cert.certificateRef,
      cert_expires_at: cert.expiresAt,
      cert_renewed_at: isRenew ? this.now() : binding.cert_renewed_at,
      last_error_code: null,
      last_error: null,
      retry_at: null,
    })
    console.log(`[cert-worker] ${task.kind} ok: ${binding.hostname} (conf ${publish.reloaded ? 'reloaded' : 'written'})`)
    updateCertTask(this.db, task.id, { status: 'done', attempts: task.attempts + 1, updated_at: this.now() })
  }

  private async runCleanup(task: CertTaskRow, binding: CustomDomainRow): Promise<void> {
    // Stop routing + renewal: remove the per-domain config, then revoke the
    // key material. Order matters — config removal first so nothing references
    // the deleted key.
    await this.deps.publisher.remove(binding.hostname)
    const dir = join(this.config.certDir, binding.hostname)
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
    // acme.sh's per-domain cert-home state (<hostname>_ecc) holds key material too.
    try { rmSync(`${dir}_ecc`, { recursive: true, force: true }) } catch { /* best effort */ }
    // Deleting the binding cascades its task rows (ON DELETE CASCADE) — the
    // queue entry ends here; nothing left to mark done.
    deleteCustomDomainRow(this.db, binding.id)
    console.log(`[cert-worker] cleanup ok: ${binding.hostname}`)
  }

  private recordFailure(task: CertTaskRow, binding: CustomDomainRow, err: unknown): void {
    const message = err instanceof Error ? err.message : String(err)
    // Error summaries are safe for the dashboard; they contain our messages,
    // never private key material (executors are forbidden from embedding it).
    const attempts = task.attempts + 1
    if (attempts >= MAX_TASK_ATTEMPTS) {
      updateCertTask(this.db, task.id, { status: 'failed', attempts, last_error: message.slice(0, 500), updated_at: this.now() })
    } else {
      const backoff = RETRY_BACKOFF_MS[Math.min(attempts - 1, RETRY_BACKOFF_MS.length - 1)]
      updateCertTask(this.db, task.id, {
        status: 'queued', attempts, next_retry_at: this.now() + backoff,
        last_error: message.slice(0, 500), updated_at: this.now(),
      })
    }
    if (task.kind === 'cleanup') {
      // Unbind cleanup must not wedge forever: keep the binding in 'unbinding'
      // (routing already stopped) and let retry/backoff converge. Row deletion
      // happens only after a successful cleanup.
      updateCustomDomain(this.db, binding.id, { last_error_code: 'CLEANUP_FAILED', last_error: message.slice(0, 300) })
    } else {
      // Renewal failure: old cert + config stay untouched (publisher only
      // swaps after success), so the site keeps serving during backoff. An
      // already-expired cert keeps the stronger 'expired' badge — renewal
      // failing again doesn't make the state less serious than it is.
      const alreadyExpired = binding.cert_expires_at != null && binding.cert_expires_at <= this.now()
      updateCustomDomain(this.db, binding.id, {
        cert_status: alreadyExpired ? 'expired' : 'failed',
        last_error_code: task.kind === 'renew' ? 'RENEW_FAILED' : 'ISSUE_FAILED',
        last_error: message.slice(0, 300),
        retry_at: this.now() + RETRY_BACKOFF_MS[Math.min(attempts - 1, RETRY_BACKOFF_MS.length - 1)],
      })
    }
    console.error(`[cert-worker] task ${task.kind} failed for ${binding.hostname} (attempt ${attempts}):`, message)
  }
}
