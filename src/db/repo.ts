import type Database from 'better-sqlite3'
import { randomUUID, randomBytes } from 'crypto'

// ── Token repo ──────────────────────────────────────────────────────────────

export interface TokenRow {
  id: string; slug: string; space_id: string; token_hash: string
  label: string | null; user_id: string | null; status: string
  quota_deployments: number; quota_bytes: number; wechat_app_id: string | null; created_at: number
}

export function createToken(db: Database.Database, fields: Omit<TokenRow, 'id' | 'created_at' | 'user_id' | 'wechat_app_id'> & { user_id?: string | null; wechat_app_id?: string | null }): TokenRow {
  const id = randomUUID()
  const created_at = Date.now()
  const user_id = fields.user_id ?? null
  const wechat_app_id = fields.wechat_app_id ?? null
  db.prepare(`INSERT INTO tokens (id,slug,space_id,token_hash,label,user_id,status,quota_deployments,quota_bytes,wechat_app_id,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, fields.slug, fields.space_id, fields.token_hash, fields.label ?? null, user_id, fields.status, fields.quota_deployments, fields.quota_bytes, wechat_app_id, created_at)
  return { id, created_at, user_id, wechat_app_id, ...fields }
}

// ── User-scoped API key management ────────────────────────────────────────────

export interface UserKeyRow extends TokenRow { token_enc: string | null; deployment_count: number }

export function listTokensByUser(db: Database.Database, userId: string): UserKeyRow[] {
  return db.prepare(`
    SELECT t.*, (SELECT COUNT(*) FROM deployments d WHERE d.token_id = t.id) AS deployment_count
    FROM tokens t WHERE t.user_id = ? ORDER BY t.created_at DESC
  `).all(userId) as UserKeyRow[]
}

export function getTokenByIdForUser(db: Database.Database, id: string, userId: string): TokenRow | undefined {
  return db.prepare('SELECT * FROM tokens WHERE id = ? AND user_id = ?').get(id, userId) as TokenRow | undefined
}

export function revokeTokenById(db: Database.Database, id: string): void {
  db.prepare("UPDATE tokens SET status = 'disabled' WHERE id = ?").run(id)
}

export function countActiveTokensByUser(db: Database.Database, userId: string): number {
  const r = db.prepare("SELECT COUNT(*) AS n FROM tokens WHERE user_id = ? AND status = 'active'").get(userId) as { n: number }
  return r.n
}

export interface TokenUsageStats {
  deployment_count: number
  total_bytes: number
}

/** Compute current storage usage for a token (live deployments only). */
export function getTokenUsage(db: Database.Database, tokenId: string): TokenUsageStats {
  const r = db.prepare(`SELECT
    COUNT(*) AS cnt, COALESCE(SUM(size_bytes), 0) AS total
    FROM deployments WHERE token_id = ? AND (pinned = 1 OR expires_at IS NULL OR expires_at > ?)`)
    .get(tokenId, Date.now()) as { cnt: number; total: number }
  return { deployment_count: r.cnt, total_bytes: r.total }
}

export function getTokenByHash(db: Database.Database, hash: string): TokenRow | undefined {
  return db.prepare('SELECT * FROM tokens WHERE token_hash = ?').get(hash) as TokenRow | undefined
}

export function getTokenById(db: Database.Database, id: string): TokenRow | undefined {
  return db.prepare('SELECT * FROM tokens WHERE id = ?').get(id) as TokenRow | undefined
}

export function getTokenBySpaceId(db: Database.Database, spaceId: string): TokenRow | undefined {
  return db.prepare('SELECT * FROM tokens WHERE space_id = ?').get(spaceId) as TokenRow | undefined
}

export function getTokenBySlug(db: Database.Database, slug: string): TokenRow | undefined {
  return db.prepare('SELECT * FROM tokens WHERE slug = ?').get(slug) as TokenRow | undefined
}

export function listTokens(db: Database.Database): TokenRow[] {
  return db.prepare('SELECT * FROM tokens ORDER BY created_at DESC').all() as TokenRow[]
}

export function disableToken(db: Database.Database, slug: string): void {
  db.prepare("UPDATE tokens SET status = 'disabled' WHERE slug = ?").run(slug)
}

export function rotateSpaceId(db: Database.Database, slug: string, newSpaceId: string): void {
  db.prepare('UPDATE tokens SET space_id = ? WHERE slug = ?').run(newSpaceId, slug)
}

export function setSpaceIdByTokenId(db: Database.Database, tokenId: string, newSpaceId: string): void {
  const existing = db.prepare('SELECT id FROM tokens WHERE space_id = ? AND id != ?').get(newSpaceId, tokenId)
  if (existing) throw { code: 'SPACE_ID_TAKEN', message: `space_id "${newSpaceId}" is already in use` }
  db.prepare('UPDATE tokens SET space_id = ? WHERE id = ?').run(newSpaceId, tokenId)
}

// ── Deployment repo ──────────────────────────────────────────────────────────

export interface DeploymentRow {
  id: string; token_id: string; did: string; domain: string
  title: string | null; access: string; pass_hash: string | null
  pinned: number; expires_at: number | null; size_bytes: number
  file_count: number; spa: number; views: number; author: string | null
  og_image: string | null; description: string | null; content_security_policy: string | null; created_at: number; updated_at: number
}

export interface CreateDeploymentFields {
  token_id: string; did: string; domain: string; title?: string | null
  access?: string; pass_hash?: string | null; pinned?: boolean
  expires_at?: number | null; size_bytes: number; file_count: number
  spa?: boolean; views?: number; author?: string | null
  og_image?: string | null
  description?: string | null
  content_security_policy?: string | null
}

export function createDeployment(db: Database.Database, fields: CreateDeploymentFields): DeploymentRow {
  const id = randomUUID()
  const now = Date.now()
  const row: DeploymentRow = {
    id, token_id: fields.token_id, did: fields.did, domain: fields.domain,
    title: fields.title ?? null, access: fields.access ?? 'public',
    pass_hash: fields.pass_hash ?? null, pinned: fields.pinned ? 1 : 0,
    expires_at: fields.expires_at ?? null, size_bytes: fields.size_bytes,
    file_count: fields.file_count, spa: fields.spa ? 1 : 0, views: fields.views ?? 0,
    author: fields.author ?? null, og_image: fields.og_image ?? null,
    description: fields.description ?? null,
    content_security_policy: fields.content_security_policy ?? null,
    created_at: now, updated_at: now,
  }
  db.prepare(`INSERT INTO deployments (id,token_id,did,domain,title,access,pass_hash,pinned,expires_at,size_bytes,file_count,spa,views,author,og_image,description,content_security_policy,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(row.id, row.token_id, row.did, row.domain, row.title, row.access, row.pass_hash, row.pinned, row.expires_at, row.size_bytes, row.file_count, row.spa, row.views, row.author, row.og_image, row.description, row.content_security_policy, row.created_at, row.updated_at)
  return row
}

export function getDeploymentByDid(db: Database.Database, did: string): DeploymentRow | undefined {
  return db.prepare('SELECT * FROM deployments WHERE did = ?').get(did) as DeploymentRow | undefined
}

export function getDeploymentById(db: Database.Database, id: string): DeploymentRow | undefined {
  return db.prepare('SELECT * FROM deployments WHERE id = ?').get(id) as DeploymentRow | undefined
}

export function listDeployments(db: Database.Database, tokenId: string, includeExpired = false): DeploymentRow[] {
  const now = Date.now()
  if (includeExpired) {
    return db.prepare('SELECT * FROM deployments WHERE token_id = ? ORDER BY created_at DESC').all(tokenId) as DeploymentRow[]
  }
  return db.prepare('SELECT * FROM deployments WHERE token_id = ? AND (pinned = 1 OR expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC').all(tokenId, now) as DeploymentRow[]
}

export interface UserDeploymentRow extends DeploymentRow {
  token_label: string | null
  space_id: string
}

/** All of a user's deployments across every API key, joined with the owning token. */
export function listDeploymentsByUser(db: Database.Database, userId: string, includeExpired = false): UserDeploymentRow[] {
  const now = Date.now()
  const expiry = includeExpired ? '' : 'AND (d.pinned = 1 OR d.expires_at IS NULL OR d.expires_at > ?)'
  const params = includeExpired ? [userId] : [userId, now]
  return db.prepare(`
    SELECT d.*, t.label AS token_label, t.space_id AS space_id
    FROM deployments d JOIN tokens t ON d.token_id = t.id
    WHERE t.user_id = ? ${expiry}
    ORDER BY t.created_at ASC, d.created_at DESC
  `).all(...params) as UserDeploymentRow[]
}

/** A single deployment, returned only if it belongs to one of the user's tokens. */
export function getDeploymentForUser(db: Database.Database, did: string, userId: string): DeploymentRow | undefined {
  return db.prepare(`
    SELECT d.* FROM deployments d JOIN tokens t ON d.token_id = t.id
    WHERE d.did = ? AND t.user_id = ?
  `).get(did, userId) as DeploymentRow | undefined
}

export function updateDeployment(db: Database.Database, did: string, updates: Partial<Pick<DeploymentRow, 'pinned' | 'expires_at' | 'access' | 'pass_hash' | 'size_bytes' | 'file_count' | 'title' | 'spa' | 'author' | 'og_image' | 'description' | 'content_security_policy'>>): void {
  const sets = Object.keys(updates).map(k => `${k} = ?`).join(', ')
  const values = [...Object.values(updates), Date.now(), did]
  db.prepare(`UPDATE deployments SET ${sets}, updated_at = ? WHERE did = ?`).run(...values)
}

export function deleteDeploymentRow(db: Database.Database, did: string): void {
  db.prepare('DELETE FROM deployments WHERE did = ?').run(did)
}

export function listExpiredDeployments(db: Database.Database): DeploymentRow[] {
  const now = Date.now()
  return db.prepare('SELECT * FROM deployments WHERE pinned = 0 AND expires_at IS NOT NULL AND expires_at <= ?').all(now) as DeploymentRow[]
}

// ── User repo ────────────────────────────────────────────────────────────────

export interface UserRow {
  id: string; username: string; password_hash: string
  token_id: string; invite_code: string | null; created_at: number
}

export function createUser(db: Database.Database, fields: Omit<UserRow, 'id' | 'created_at'>): UserRow {
  const id = randomUUID()
  const created_at = Date.now()
  db.prepare(`INSERT INTO users (id,username,password_hash,token_id,invite_code,created_at)
    VALUES (?,?,?,?,?,?)`).run(id, fields.username, fields.password_hash, fields.token_id, fields.invite_code ?? null, created_at)
  return { id, created_at, ...fields }
}

export function getUserByUsername(db: Database.Database, username: string): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE username = ?').get(username) as UserRow | undefined
}

export function updateUserPassword(db: Database.Database, userId: string, passwordHash: string): void {
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, userId)
}

// ── Invite code repo ─────────────────────────────────────────────────────────

export interface InviteRow {
  id: string; code: string; label: string | null
  max_uses: number; used: number; created_by: string | null; created_at: number
}

export function createInvite(db: Database.Database, fields: { code: string; label?: string | null; max_uses?: number; created_by?: string | null }): InviteRow {
  const id = randomUUID()
  const row: InviteRow = {
    id, code: fields.code, label: fields.label ?? null,
    max_uses: fields.max_uses ?? 1, used: 0,
    created_by: fields.created_by ?? null, created_at: Date.now(),
  }
  db.prepare(`INSERT INTO invites (id,code,label,max_uses,used,created_by,created_at)
    VALUES (?,?,?,?,?,?,?)`).run(row.id, row.code, row.label, row.max_uses, row.used, row.created_by, row.created_at)
  return row
}

export function getInviteByCode(db: Database.Database, code: string): InviteRow | undefined {
  return db.prepare('SELECT * FROM invites WHERE code = ?').get(code) as InviteRow | undefined
}

export function useInvite(db: Database.Database, code: string): void {
  db.prepare('UPDATE invites SET used = used + 1 WHERE code = ?').run(code)
}

export function listInvites(db: Database.Database): InviteRow[] {
  return db.prepare('SELECT * FROM invites ORDER BY created_at DESC').all() as InviteRow[]
}

// ── Session repo ─────────────────────────────────────────────────────────────

const SESSION_TTL = 30 * 24 * 3600_000 // 30 days

export function createSession(db: Database.Database, userId: string): string {
  const id = randomBytes(32).toString('hex')
  const now = Date.now()
  db.prepare('INSERT INTO sessions (id,user_id,created_at,expires_at) VALUES (?,?,?,?)')
    .run(id, userId, now, now + SESSION_TTL)
  return id
}

export function getSessionUser(db: Database.Database, sid: string): UserRow | undefined {
  const s = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sid) as { user_id: string; expires_at: number } | undefined
  if (!s || s.expires_at <= Date.now()) return undefined
  return db.prepare('SELECT * FROM users WHERE id = ?').get(s.user_id) as UserRow | undefined
}

export function deleteSession(db: Database.Database, sid: string): void {
  db.prepare('DELETE FROM sessions WHERE id = ?').run(sid)
}

// ── Custom domain bindings ──────────────────────────────────────────────────
//
// Hostname → deployment mapping with ownership verification and certificate
// lifecycle state. One hostname belongs to exactly one live binding (UNIQUE);
// one deployment may carry several bindings.

export interface CustomDomainRow {
  id: string
  hostname: string
  user_id: string
  token_id: string
  deployment_id: string
  did: string
  verification_token_hash: string | null
  // Plaintext verification value — kept ONLY while the binding is pending so
  // the console can always show "add this TXT record". Cleared once verified.
  // Safe to store: the value proves "this DNS zone contains it", it never
  // authenticates a user, and it is useless without control of the zone.
  verification_token: string | null
  verification_expires_at: number | null
  last_check_at: number | null
  verified_at: number | null
  bind_version: number
  status: string            // pending | verified | active | unbinding
  dns_status: string        // pending | checking | ok | error
  dns_error_code: string | null
  txt_status: string | null // pending | ok | error — ownership TXT check result, surfaced per-step in the console
  txt_error_code: string | null
  cert_status: string       // none | queued | issuing | issued | deployed | renewing | failed | expired
  certificate_ref: string | null
  cert_expires_at: number | null
  cert_renewed_at: number | null
  last_error_code: string | null
  last_error: string | null
  retry_at: number | null
  created_at: number
  updated_at: number
}

export function createCustomDomain(db: Database.Database, fields: {
  hostname: string
  user_id: string
  token_id: string
  deployment_id: string
  did: string
  verification_token_hash: string
  verification_token: string
  verification_expires_at: number
}): CustomDomainRow {
  const id = randomUUID()
  const now = Date.now()
  const row: CustomDomainRow = {
    id, hostname: fields.hostname,
    user_id: fields.user_id, token_id: fields.token_id,
    deployment_id: fields.deployment_id, did: fields.did,
    verification_token_hash: fields.verification_token_hash,
    verification_token: fields.verification_token,
    verification_expires_at: fields.verification_expires_at,
    verified_at: null, bind_version: 1,
    status: 'pending', dns_status: 'pending', dns_error_code: null,
    txt_status: 'pending', txt_error_code: null,
    cert_status: 'none', certificate_ref: null, cert_expires_at: null, cert_renewed_at: null,
    last_error_code: null, last_error: null, retry_at: null, last_check_at: null,
    created_at: now, updated_at: now,
  }
  db.prepare(`INSERT INTO custom_domains
    (id,hostname,user_id,token_id,deployment_id,did,verification_token_hash,verification_token,verification_expires_at,verified_at,bind_version,status,dns_status,dns_error_code,cert_status,certificate_ref,cert_expires_at,cert_renewed_at,last_error_code,last_error,retry_at,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(row.id, row.hostname, row.user_id, row.token_id, row.deployment_id, row.did,
      row.verification_token_hash, row.verification_token, row.verification_expires_at, row.verified_at, row.bind_version,
      row.status, row.dns_status, row.dns_error_code, row.cert_status,
      row.certificate_ref, row.cert_expires_at, row.cert_renewed_at,
      row.last_error_code, row.last_error, row.retry_at, row.created_at, row.updated_at)
  return row
}

/** Pending bindings due for an automatic DNS re-check (worker-side auto-detect).
 *  last_check_at NULL = never auto-checked → immediately due (so a freshly
 *  created binding whose DNS was pre-configured is detected on the first tick). */
export function listPendingDomainsDueForCheck(db: Database.Database, now: number, minIntervalMs: number): CustomDomainRow[] {
  return db.prepare(`SELECT * FROM custom_domains
    WHERE status = 'pending'
      AND verification_expires_at IS NOT NULL AND verification_expires_at > ?
      AND (last_check_at IS NULL OR last_check_at <= ?)
    ORDER BY created_at ASC`)
    .all(now, now - minIntervalMs) as CustomDomainRow[]
}

export function getCustomDomainById(db: Database.Database, id: string): CustomDomainRow | undefined {
  return db.prepare('SELECT * FROM custom_domains WHERE id = ?').get(id) as CustomDomainRow | undefined
}

export function getCustomDomainByHostname(db: Database.Database, hostname: string): CustomDomainRow | undefined {
  return db.prepare('SELECT * FROM custom_domains WHERE hostname = ?').get(hostname) as CustomDomainRow | undefined
}

export function getCustomDomainForUser(db: Database.Database, id: string, userId: string): CustomDomainRow | undefined {
  return db.prepare('SELECT * FROM custom_domains WHERE id = ? AND user_id = ?').get(id, userId) as CustomDomainRow | undefined
}

export function listCustomDomainsByUser(db: Database.Database, userId: string): CustomDomainRow[] {
  return db.prepare('SELECT * FROM custom_domains WHERE user_id = ? ORDER BY created_at DESC').all(userId) as CustomDomainRow[]
}

export function listCustomDomainsByDeployment(db: Database.Database, deploymentId: string): CustomDomainRow[] {
  return db.prepare('SELECT * FROM custom_domains WHERE deployment_id = ?').all(deploymentId) as CustomDomainRow[]
}

/** Live binding for routing: hostname → active binding + its deployment row. */
export function getActiveBindingForHost(db: Database.Database, hostname: string): { binding: CustomDomainRow; deployment: DeploymentRow } | undefined {
  const binding = db.prepare(`
    SELECT * FROM custom_domains WHERE hostname = ? AND status = 'active'
  `).get(hostname) as CustomDomainRow | undefined
  if (!binding) return undefined
  const deployment = db.prepare('SELECT * FROM deployments WHERE id = ?').get(binding.deployment_id) as DeploymentRow | undefined
  if (!deployment) return undefined
  return { binding, deployment }
}

export function countCustomDomainsByUser(db: Database.Database, userId: string): number {
  const r = db.prepare(`
    SELECT COUNT(*) AS n FROM custom_domains WHERE user_id = ? AND status != 'unbinding'
  `).get(userId) as { n: number }
  return r.n
}

export function updateCustomDomain(db: Database.Database, id: string, updates: Partial<Omit<CustomDomainRow, 'id' | 'hostname' | 'created_at'>>): void {
  const allowed = new Set([
    'verification_token_hash', 'verification_token', 'verification_expires_at', 'verified_at', 'bind_version',
    'last_check_at',
    'status', 'dns_status', 'dns_error_code', 'txt_status', 'txt_error_code', 'cert_status', 'certificate_ref',
    'cert_expires_at', 'cert_renewed_at', 'last_error_code', 'last_error', 'retry_at', 'updated_at',
  ])
  const sets: string[] = []
  const values: unknown[] = []
  for (const [k, v] of Object.entries(updates)) {
    if (!allowed.has(k)) throw new Error(`Unknown custom_domains column: ${k}`)
    sets.push(`${k} = ?`)
    values.push(v)
  }
  if (!sets.includes('updated_at')) { sets.push('updated_at = ?'); values.push(Date.now()) }
  values.push(id)
  db.prepare(`UPDATE custom_domains SET ${sets.join(', ')} WHERE id = ?`).run(...values)
}

export function bumpBindVersion(db: Database.Database, id: string): number {
  const row = db.prepare('UPDATE custom_domains SET bind_version = bind_version + 1, updated_at = ? WHERE id = ? RETURNING bind_version')
    .get(Date.now(), id) as { bind_version: number } | undefined
  return row?.bind_version ?? 0
}

export function deleteCustomDomainRow(db: Database.Database, id: string): void {
  db.prepare('DELETE FROM custom_domains WHERE id = ?').run(id)
}

// ── Certificate task queue ──────────────────────────────────────────────────
//
// Persisted async jobs (issue / renew / cleanup) so a restart can resume
// pending work. One open (queued|running) task per (domain, kind) is enforced
// by a partial unique index in schema.sql.

export interface CertTaskRow {
  id: string
  domain_id: string
  hostname: string
  kind: string             // issue | renew | cleanup
  bind_version: number
  status: string           // queued | running | done | failed | rejected
  attempts: number
  next_retry_at: number | null
  last_error: string | null
  created_at: number
  updated_at: number
}

export function createCertTask(db: Database.Database, fields: {
  domain_id: string
  hostname: string
  kind: string
  bind_version: number
}): CertTaskRow | undefined {
  const id = randomUUID()
  const now = Date.now()
  // The partial unique index makes a concurrent duplicate an exception; that
  // specific case means "already queued" → undefined. Any OTHER failure (disk
  // full, locked DB) must propagate — swallowing it would report success with
  // nothing in the queue.
  try {
    db.prepare(`INSERT INTO cert_tasks (id,domain_id,hostname,kind,bind_version,status,attempts,next_retry_at,last_error,created_at,updated_at)
      VALUES (?,?,?,?,?,'queued',0,NULL,NULL,?,?)`)
      .run(id, fields.domain_id, fields.hostname, fields.kind, fields.bind_version, now, now)
  } catch (err) {
    const code = (err as { code?: string } | null)?.code
    if (typeof code === 'string' && code.startsWith('SQLITE_CONSTRAINT')) return undefined
    throw err
  }
  return {
    id, domain_id: fields.domain_id, hostname: fields.hostname,
    kind: fields.kind, bind_version: fields.bind_version,
    status: 'queued', attempts: 0, next_retry_at: null, last_error: null,
    created_at: now, updated_at: now,
  }
}

export function getCertTaskById(db: Database.Database, id: string): CertTaskRow | undefined {
  return db.prepare('SELECT * FROM cert_tasks WHERE id = ?').get(id) as CertTaskRow | undefined
}

/** Next due task: queued, retry time passed (or never set), FIFO. */
export function nextDueCertTask(db: Database.Database, now: number): CertTaskRow | undefined {
  return db.prepare(`
    SELECT * FROM cert_tasks WHERE status = 'queued' AND (next_retry_at IS NULL OR next_retry_at <= ?)
    ORDER BY created_at ASC LIMIT 1
  `).get(now) as CertTaskRow | undefined
}

/** Tasks stuck in 'running' — the worker crashed mid-flight. Restart recovery requeues them. */
export function listRunningCertTasks(db: Database.Database): CertTaskRow[] {
  return db.prepare("SELECT * FROM cert_tasks WHERE status = 'running'").all() as CertTaskRow[]
}

export function updateCertTask(db: Database.Database, id: string, updates: Partial<Omit<CertTaskRow, 'id' | 'created_at'>>): void {
  const allowed = ['domain_id', 'hostname', 'kind', 'bind_version', 'status', 'attempts', 'next_retry_at', 'last_error', 'updated_at']
  const sets: string[] = []
  const values: unknown[] = []
  for (const [k, v] of Object.entries(updates)) {
    if (!allowed.includes(k)) throw new Error(`Unknown cert_tasks column: ${k}`)
    sets.push(`${k} = ?`)
    values.push(v)
  }
  if (!sets.includes('updated_at')) { sets.push('updated_at = ?'); values.push(Date.now()) }
  values.push(id)
  db.prepare(`UPDATE cert_tasks SET ${sets.join(', ')} WHERE id = ?`).run(...values)
}

export function listCertTasksForDomain(db: Database.Database, domainId: string): CertTaskRow[] {
  return db.prepare('SELECT * FROM cert_tasks WHERE domain_id = ? ORDER BY created_at DESC').all(domainId) as CertTaskRow[]
}

export function hasOpenCertTask(db: Database.Database, domainId: string, kind?: string): boolean {
  const r = kind
    ? db.prepare("SELECT COUNT(*) AS n FROM cert_tasks WHERE domain_id = ? AND kind = ? AND status IN ('queued','running')").get(domainId, kind) as { n: number }
    : db.prepare("SELECT COUNT(*) AS n FROM cert_tasks WHERE domain_id = ? AND status IN ('queued','running')").get(domainId) as { n: number }
  return r.n > 0
}

/** Bindings due for renewal: cert live, expiring inside the window (or already past it). */
export function listDomainsDueForRenewal(db: Database.Database, deadline: number): CustomDomainRow[] {
  return db.prepare(`
    SELECT * FROM custom_domains
    WHERE status = 'active' AND cert_expires_at IS NOT NULL AND cert_expires_at <= ?
  `).all(deadline) as CustomDomainRow[]
}

// ── Audit log ────────────────────────────────────────────────────────────────

export interface AuditFields {
  token_id?: string; deployment_id?: string; action: string
  file_count?: number; size_bytes?: number; ip?: string
}

export function insertAuditLog(db: Database.Database, fields: AuditFields): void {
  db.prepare(`INSERT INTO deploy_logs (token_id,deployment_id,action,file_count,size_bytes,ip,created_at)
    VALUES (?,?,?,?,?,?,?)`).run(fields.token_id ?? null, fields.deployment_id ?? null, fields.action, fields.file_count ?? null, fields.size_bytes ?? null, fields.ip ?? null, Date.now())
}
