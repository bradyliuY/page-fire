// Custom-domain binding service: create / verify / retry / unbind.
// The HTTP API layer (api.ts) handles session auth + rate limits and calls
// into these functions; everything state-changing goes through here so the
// lifecycle rules live in exactly one place.

import type Database from 'better-sqlite3'
import type { Config } from '../config.js'
import { ValidationError } from '../core/validate.js'
import { validateCustomHostname, verificationTxtValue } from '../core/custom-domain.js'
import {
  createCustomDomain, getCustomDomainById, getCustomDomainByHostname,
  getCustomDomainForUser, getDeploymentForUser, updateCustomDomain, bumpBindVersion,
  deleteCustomDomainRow, countCustomDomainsByUser, createCertTask, hasOpenCertTask,
  listCustomDomainsByDeployment, type CustomDomainRow,
} from '../db/repo.js'
import {
  generateVerificationSecret, hashVerificationSecret, verifyTxtOwnership,
  checkCnameIngress, type DnsAdapter,
} from './dns.js'

export const VERIFICATION_TTL_MS = 48 * 3600 * 1000
export const MAX_DOMAINS_PER_USER = 10
/** Max attempts per cert task before it parks as failed (backoff between tries). */
export const MAX_TASK_ATTEMPTS = 5
export const RETRY_BACKOFF_MS = [1 * 3600_000, 4 * 3600_000, 12 * 3600_000, 24 * 3600_000, 24 * 3600_000]

/**
 * Failure-type-aware backoff (cert-manager-style): CA rate limits must be
 * respected with a long wait; transient network/TLS blips (e.g. intermittent
 * blocking of the CA endpoint from some networks) deserve a short retry
 * window since they pass on their own; everything else follows the standard
 * escalation ladder. ±15% jitter keeps multiple failing bindings from
 * retrying in lockstep (thundering herd).
 */
export function backoffFor(attempts: number, message: string): number {
  let base: number
  if (/rateLimited|too many (failed )?(validations|requests)|Status: 429/i.test(message)) {
    base = 2 * 3600_000
  } else if (/curl|SSL|TLS|error code: 3\d|timed out|Unknown status|connection|Refused|reset by peer/i.test(message)) {
    base = 10 * 60_000
  } else {
    base = RETRY_BACKOFF_MS[Math.min(attempts - 1, RETRY_BACKOFF_MS.length - 1)]
  }
  return Math.round(base * (0.85 + Math.random() * 0.3))
}

export class DomainError extends Error {
  constructor(public code: string, message: string) {
    super(message)
    this.name = 'DomainError'
  }
}

export interface CreateBindingResult {
  binding: CustomDomainRow
  /** TXT record users must create — returned once at creation. */
  txtName: string
  txtValue: string
  cnameTarget: string
  verificationExpiresAt: number
}

/**
 * Create a binding request. Ownership of the target deployment is checked
 * against the user (all their tokens), the hostname is strictly validated,
 * globally unique, and quota-limited. The verification secret is returned
 * once; only its hash is stored.
 */
export function createBinding(
  db: Database.Database,
  config: Config,
  userId: string,
  deploymentDid: string,
  hostnameInput: string,
): CreateBindingResult {
  if (!config.customDomainsEnabled) {
    throw new DomainError('FEATURE_DISABLED', '自定义域名功能未启用')
  }
  const deployment = getDeploymentForUser(db, deploymentDid, userId)
  if (!deployment) throw new DomainError('DEPLOYMENT_NOT_FOUND', '站点不存在或无权访问')

  const reservedSuffixes = [config.customDomainTarget]
  let hostname: string
  try {
    hostname = validateCustomHostname(hostnameInput, { baseDomains: config.baseDomains, reservedSuffixes })
  } catch (e) {
    if (e instanceof ValidationError) throw new DomainError(e.code, e.message)
    throw new DomainError('INVALID_HOSTNAME', '域名格式无效')
  }

  const existing = getCustomDomainByHostname(db, hostname)
  if (existing) {
    // Re-claim of an unbound hostname would require the row to be gone — it
    // is deleted when cleanup finishes, so any existing row owns the name.
    throw new DomainError('HOSTNAME_TAKEN', `"${hostname}" 已被绑定`)
  }
  if (countCustomDomainsByUser(db, userId) >= MAX_DOMAINS_PER_USER) {
    throw new DomainError('QUOTA_EXCEEDED', `最多绑定 ${MAX_DOMAINS_PER_USER} 个自定义域名`)
  }

  const secret = generateVerificationSecret()
  const binding = createCustomDomain(db, {
    hostname,
    user_id: userId,
    token_id: deployment.token_id,
    deployment_id: deployment.id,
    did: deployment.did,
    verification_token_hash: hashVerificationSecret(secret),
    // Plaintext kept so the console can always show "add this TXT record"
    // while pending; cleared the moment ownership is proven.
    verification_token: secret,
    verification_expires_at: Date.now() + VERIFICATION_TTL_MS,
  })
  return {
    binding,
    txtName: `_pagefire-verification.${hostname}`,
    txtValue: verificationTxtValue(secret),
    cnameTarget: config.customDomainTarget,
    verificationExpiresAt: binding.verification_expires_at ?? 0,
  }
}

/** Regenerate the verification secret (e.g. when the user lost the first one). */
export function rotateVerification(db: Database.Database, binding: CustomDomainRow): {
  txtName: string; txtValue: string; verificationExpiresAt: number
} {
  if (binding.status === 'unbinding') throw new DomainError('BINDING_GONE', '该域名正在解绑')
  const secret = generateVerificationSecret()
  const expiresAt = Date.now() + VERIFICATION_TTL_MS
  updateCustomDomain(db, binding.id, {
    verification_token_hash: hashVerificationSecret(secret),
    verification_token: secret,
    verification_expires_at: expiresAt,
  })
  return {
    txtName: `_pagefire-verification.${binding.hostname}`,
    txtValue: verificationTxtValue(secret),
    verificationExpiresAt: expiresAt,
  }
}

export interface CheckResult {
  txtOk: boolean
  dnsOk: boolean
  txtCode?: string
  dnsCode?: string
  issuanceQueued: boolean
  status: string
}

/**
 * Run ingress (CNAME) checks — and, for not-yet-verified bindings, ownership
 * (TXT) checks — updating all recorded state. When everything passes and the
 * cert hasn't been issued yet, an issue task is enqueued; issuance is strictly
 * asynchronous, never run in-request.
 *
 * TXT verification is a ONE-TIME gate, not an ongoing lease: the verification
 * value expires 48h after bind by design, so re-checking a healthy domain
 * must not demand it again (nor flag VERIFICATION_EXPIRED on a serving
 * domain). Re-checking an already-issued domain must NOT re-enqueue issuance —
 * each ACME order burns the CA's duplicate-certificate quota, and a stray
 * issue task could race an open renew task.
 */
export async function checkBinding(
  db: Database.Database,
  config: Config,
  bindingId: string,
  userId: string,
  dns: DnsAdapter,
): Promise<CheckResult> {
  const binding = getCustomDomainForUser(db, bindingId, userId)
  if (!binding) throw new DomainError('NOT_FOUND', '域名绑定不存在或无权访问')
  if (binding.status === 'unbinding') throw new DomainError('BINDING_GONE', '该域名正在解绑')

  // Ownership already proven once → don't re-verify (and never flag the
  // expired verification value on a live binding).
  const ownershipProven = binding.verified_at != null
  const txt: { ok: true } | { ok: false; code: string } = ownershipProven
    ? { ok: true }
    : await verifyTxtOwnership(
        dns, binding.hostname, binding.verification_token_hash, binding.verification_expires_at,
      )
  const dnsCheck = await checkCnameIngress(dns, binding.hostname, config.customDomainTarget)

  // Sticky per-record states: once a check passes it stays passed — a
  // transient resolver blip on a later re-check must not flip the shown ✓
  // back to ✗ (ownership/ingress were already proven once; DNS oscillation
  // in the console is pure noise for the user).
  const dnsOkNow = dnsCheck.ok || binding.dns_status === 'ok'
  const txtOkNow = txt.ok || binding.txt_status === 'ok'
  const updates: Partial<CustomDomainRow> = {
    dns_status: dnsOkNow ? 'ok' : 'error',
    dns_error_code: dnsOkNow ? null : dnsCheck.code,
    txt_status: txtOkNow ? 'ok' : 'error',
    txt_error_code: txtOkNow ? null : txt.code,
  }
  if (txt.ok && binding.status === 'pending') {
    updates.status = 'verified'
    updates.verified_at = Date.now()
    // Ownership proven — the plaintext value's job is done.
    updates.verification_token = null
  }
  updateCustomDomain(db, binding.id, updates)

  // Issue only when no cert exists yet (or issuance failed before) — never
  // re-issue a deployed/renewing cert just because someone clicked re-check.
  const certPending = binding.cert_status === 'none' || binding.cert_status === 'failed'
  let issuanceQueued = false
  if (txt.ok && dnsCheck.ok && certPending && !hasOpenCertTask(db, binding.id)) {
    const current = getCustomDomainById(db, binding.id)!
    if (current.status !== 'unbinding') {
      updateCustomDomain(db, binding.id, { cert_status: 'queued', retry_at: null })
      createCertTask(db, {
        domain_id: binding.id, hostname: binding.hostname,
        kind: 'issue', bind_version: current.bind_version,
      })
      issuanceQueued = true
    }
  }

  const after = getCustomDomainById(db, binding.id)!
  return {
    txtOk: txt.ok,
    dnsOk: dnsCheck.ok,
    txtCode: txt.ok ? undefined : txt.code,
    dnsCode: dnsCheck.ok ? undefined : (dnsCheck.ok === false ? dnsCheck.code : undefined),
    issuanceQueued,
    status: after.status,
  }
}

/**
 * Re-enqueue a failed cert task (limited retry). Only allowed when the last
 * run actually failed — healthy bindings go through check/renewal instead.
 */
export function retryIssuance(db: Database.Database, bindingId: string, userId: string): { queued: boolean } {
  const binding = getCustomDomainForUser(db, bindingId, userId)
  if (!binding) throw new DomainError('NOT_FOUND', '域名绑定不存在或无权访问')
  if (binding.status === 'unbinding') throw new DomainError('BINDING_GONE', '该域名正在解绑')
  if (binding.cert_status !== 'failed') {
    throw new DomainError('NOT_RETRYABLE', '当前状态无需重试签发')
  }
  if (hasOpenCertTask(db, binding.id, 'issue')) return { queued: false }
  createCertTask(db, {
    domain_id: binding.id, hostname: binding.hostname,
    kind: 'issue', bind_version: binding.bind_version,
  })
  updateCustomDomain(db, binding.id, { cert_status: 'queued', retry_at: null })
  return { queued: true }
}

/**
 * Unbind: stop routing immediately, bump the bind version (in-flight tasks
 * for the old version get rejected), and enqueue a cleanup task that removes
 * the nginx config + challenge material + private key, then deletes the row.
 */
export async function unbindBinding(
  db: Database.Database,
  bindingId: string,
  userId: string,
): Promise<void> {
  const binding = getCustomDomainForUser(db, bindingId, userId)
  if (!binding) throw new DomainError('NOT_FOUND', '域名绑定不存在或无权访问')
  return unbindBindingRow(db, binding)
}

export function unbindBindingRow(db: Database.Database, binding: CustomDomainRow): void {
  if (binding.status === 'unbinding') return // idempotent
  const version = bumpBindVersion(db, binding.id)
  updateCustomDomain(db, binding.id, {
    status: 'unbinding',
    verification_token_hash: null,
    verification_token: null,
    verification_expires_at: null,
    last_error_code: null,
    last_error: null,
  })
  createCertTask(db, {
    domain_id: binding.id, hostname: binding.hostname,
    kind: 'cleanup', bind_version: version,
  })
}

/**
 * A deployment is gone → its bindings must never keep resolving (and a
 * re-created deployment with the same did must not inherit them). Marks each
 * binding unbinding + enqueues cleanup.
 */
export function invalidateBindingsForDeployment(db: Database.Database, deploymentId: string): void {
  for (const binding of listCustomDomainsByDeployment(db, deploymentId)) {
    unbindBindingRow(db, binding)
  }
}

/** Does this hostname resolve right now (used by the router)? */
export function resolveBindingForHost(db: Database.Database, hostname: string): CustomDomainRow | undefined {
  return getCustomDomainByHostname(db, hostname)
}

// Re-export for the API layer.
export { getCustomDomainForUser }
