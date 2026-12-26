import type { IncomingMessage, ServerResponse } from 'http'
import { request as httpRequest } from 'http'
import type Database from 'better-sqlite3'
import bcrypt from 'bcryptjs'
import type { Config } from '../config.js'
import { generateTokenSecret, hashToken } from '../auth.js'
import { generateSpaceId } from '../core/ids.js'
import { encryptToken, decryptToken } from '../core/token-enc.js'
import {
  createToken, createUser, getUserByUsername, insertAuditLog,
  getInviteByCode, useInvite,
  createSession, getSessionUser, deleteSession, updateUserPassword,
  listTokensByUser, getTokenByIdForUser, revokeTokenById, countActiveTokensByUser,
  getTokenBySpaceId,
  listDeploymentsByUser, getDeploymentForUser, getDeploymentById, deleteDeploymentRow, updateDeployment,
  setSpaceIdByTokenId, getTokenUsage,
  listCustomDomainsByUser, getCustomDomainById,
  type UserRow,
} from '../db/repo.js'
import { deleteDeploymentFiles } from '../core/deploy.js'
import { validateCustomSpaceId, ValidationError, vanitySpaceIdFromUsername } from '../core/validate.js'
import { verificationTxtName, verificationTxtValue } from '../core/custom-domain.js'
import { DEFAULT_QUOTA_DEPLOYMENTS, DEFAULT_QUOTA_BYTES } from '../core/quota.js'
import { SECURITY_HEADERS } from './headers.js'
import { resolveBaseDomain } from './base-domain.js'
import {
  createBinding, checkBinding, retryIssuance, unbindBinding, rotateVerification,
  invalidateBindingsForDeployment,
  DomainError, VERIFICATION_TTL_MS, MAX_DOMAINS_PER_USER,
} from '../domains/service.js'
import { defaultDnsAdapter } from '../domains/dns.js'
import type { CustomDomainRow } from '../db/repo.js'

const USERNAME_RE = /^[a-z0-9_-]{3,20}$/
const SESSION_COOKIE = 'pf_session'
const MAX_KEYS_PER_USER = 10

// Tools allowed through the public Playground proxy. Excludes set_space_id
// (would rewrite every existing URL of the key) — destructive global change.
const PLAYGROUND_TOOLS = new Set([
  'list_deployments', 'get_deployment',
  'deploy_page', 'deploy_markdown', 'deploy_docs', 'deploy_files', 'deploy_zip',
  'deploy_presentation',
  'pin_deployment', 'set_access', 'delete_deployment',
])

// In-memory IP rate limiter for register endpoint (max 5/hour)
const registerLimiter = new Map<string, number[]>()

function checkRegisterRate(ip: string): boolean {
  const now = Date.now()
  const window = 3600_000
  const prev = registerLimiter.get(ip) ?? []
  const recent = prev.filter(t => t > now - window)
  if (recent.length >= 5) return false
  recent.push(now)
  registerLimiter.set(ip, recent)
  return true
}

// Windowed rate limiter for custom-domain DNS/issuance checks: these hit
// real resolvers and eventually real CAs, so both per-user and per-binding
// budgets apply. Keyed "<scope>:<id>", each id its own window.
const domainCheckLimiter = new Map<string, number[]>()
function checkDomainRate(scope: string, id: string, max: number): boolean {
  const now = Date.now()
  const key = `${scope}:${id}`
  const prev = (domainCheckLimiter.get(key) ?? []).filter(t => now - t < 3600_000)
  if (prev.length >= max) return false
  prev.push(now)
  domainCheckLimiter.set(key, prev)
  return true
}

function json(res: ServerResponse, status: number, data: unknown, extraHeaders?: Record<string, string>): void {
  const body = Buffer.from(JSON.stringify(data), 'utf8')
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v)
  if (extraHeaders) for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v)
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Content-Length', body.length)
  res.writeHead(status)
  res.end(body)
}

function readJson(req: IncomingMessage, maxBytes = 8192): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let body = ''
    req.on('data', chunk => { body += chunk; if (body.length > maxBytes) reject(new Error('too large')) })
    req.on('end', () => { try { resolve(JSON.parse(body)) } catch { resolve({}) } })
    req.on('error', reject)
  })
}

function parseCookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {}
  const raw = req.headers['cookie']
  if (!raw) return out
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=')
    if (idx > 0) out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim()
  }
  return out
}

function sessionCookie(sid: string): string {
  // 30 days; Secure because served over HTTPS via nginx; Lax so it survives top-level nav
  return `${SESSION_COOKIE}=${sid}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${30 * 24 * 3600}`
}

function clearCookie(): string {
  return `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`
}

function currentUser(req: IncomingMessage, db: Database.Database): UserRow | undefined {
  const sid = parseCookies(req)[SESSION_COOKIE]
  if (!sid) return undefined
  return getSessionUser(db, sid)
}

/**
 * Decode a path segment from the URL. Returns null on malformed escapes
 * (e.g. `%E0%A4%A`) so the route can answer a clean 404 instead of letting a
 * URIError escape as a 500 — scanners probe exactly these shapes.
 */
function decodePathSegment(s: string): string | null {
  try {
    return decodeURIComponent(s)
  } catch {
    return null
  }
}

// Mask a token for display: pf_1234••••••cdef
function maskToken(enc: string | null, keyHex: string): string {
  if (!enc) return 'pf_••••••'
  try {
    const t = decryptToken(enc, keyHex)
    return t.slice(0, 7) + '••••••' + t.slice(-4)
  } catch { return 'pf_••••••' }
}

export async function handleApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  db: Database.Database,
  config: Config,
): Promise<boolean> {
  const url = (req.url ?? '').split('?')[0]
  const method = req.method ?? 'GET'
  const ip = (req.headers['x-real-ip'] as string | undefined) ?? req.socket.remoteAddress ?? ''

  // ── Host isolation ──────────────────────────────────────────────────────
  // The account API may only be reached through platform domains. A custom
  // domain (or any other host) routes to sites only — never to the dashboard
  // API. Must run before any route handler, not just in the page router.
  const apiHost = (req.headers['host'] ?? '').split(':')[0].toLowerCase()
  if (!apiHost || !resolveBaseDomain(apiHost, config.baseDomains)) {
    json(res, 404, { error: 'Not Found' })
    return true
  }

  // ── Register ────────────────────────────────────────────────────────────────
  if (method === 'POST' && url === '/api/register') {
    const body = await readJson(req) as any
    const { username, password, invite_code } = body ?? {}

    if (!username || !USERNAME_RE.test(username)) {
      json(res, 400, { error: '用户名须 3–20 位，仅 [a-z0-9_-]' }); return true
    }
    if (!password || typeof password !== 'string' || password.length < 6) {
      json(res, 400, { error: '密码至少 6 位' }); return true
    }

    if (config.requireInvite) {
      if (!invite_code) { json(res, 400, { error: '需要邀请码才能注册' }); return true }
      const inv = getInviteByCode(db, invite_code)
      if (!inv || inv.used >= inv.max_uses) {
        json(res, 400, { error: '邀请码无效或已用完' }); return true
      }
    }

    const existing = getUserByUsername(db, username)
    if (existing) { json(res, 409, { error: '用户名已被注册' }); return true }

    // Rate limit check: only count actual new account creations
    if (!checkRegisterRate(ip)) {
      json(res, 429, { error: '注册太频繁，请 1 小时后再试' }); return true
    }

    const passwordHash = await bcrypt.hash(password, 10)
    // Two tables reference each other (users.token_id ↔ tokens.user_id).
    // Order to satisfy FKs: create token (user_id null) → create user → backfill token.user_id.
    // Vanity default: the first key's space_id follows the username (sanitized,
    // e.g. brady_liu → brady-liu). Falls back to a random id when the sanitized
    // name is unsuitable (too short / reserved) or already claimed by another key.
    const vanity = vanitySpaceIdFromUsername(username)
    const preferVanity = vanity != null && !getTokenBySpaceId(db, vanity)
    let createdKey: ReturnType<typeof createApiKey>
    try {
      createdKey = createApiKey(db, config, null, username, preferVanity ? vanity : undefined)
    } catch (e) {
      // Rare race: another key claimed the vanity id between check and insert.
      if (!preferVanity) throw e
      createdKey = createApiKey(db, config, null, username)
    }
    const { token, plainToken, spaceId } = createdKey
    const user = createUser(db, {
      username, password_hash: passwordHash,
      token_id: token.id, invite_code: invite_code ?? null,
    })
    db.prepare('UPDATE tokens SET user_id = ? WHERE id = ?').run(user.id, token.id)

    if (config.requireInvite && invite_code) useInvite(db, invite_code)
    insertAuditLog(db, { token_id: token.id, action: 'user_register', ip })

    const sid = createSession(db, user.id)
    json(res, 200, { username: user.username, space_id: spaceId, token: plainToken },
      { 'Set-Cookie': sessionCookie(sid) })
    return true
  }

  // ── Login ─────────────────────────────────────────────────────────────────────
  if (method === 'POST' && url === '/api/login') {
    const body = await readJson(req) as any
    const { username, password } = body ?? {}

    if (!username || !password) {
      json(res, 400, { error: '用户名和密码不能为空' }); return true
    }

    const user = getUserByUsername(db, username)
    if (!user) {
      await bcrypt.compare('dummy', '$2b$10$aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      json(res, 401, { error: '用户名或密码错误' }); return true
    }

    const ok = await bcrypt.compare(password, user.password_hash)
    if (!ok) { json(res, 401, { error: '用户名或密码错误' }); return true }

    const sid = createSession(db, user.id)
    json(res, 200, { username: user.username }, { 'Set-Cookie': sessionCookie(sid) })
    return true
  }

  // ── Logout ──────────────────────────────────────────────────────────────────
  if (method === 'POST' && url === '/api/logout') {
    const sid = parseCookies(req)[SESSION_COOKIE]
    if (sid) deleteSession(db, sid)
    json(res, 200, { ok: true }, { 'Set-Cookie': clearCookie() })
    return true
  }

  // ── Current user ──────────────────────────────────────────────────────────────
  if (method === 'GET' && url === '/api/me') {
    const user = currentUser(req, db)
    if (!user) { json(res, 401, { error: '未登录' }); return true }
    // Aggregate usage across all API keys for this user
    const agg = db.prepare(`
      SELECT
        COUNT(d.id) AS dep_cnt,
        COALESCE(SUM(d.size_bytes), 0) AS dep_bytes,
        COALESCE(SUM(t.quota_deployments), 0) AS max_deps,
        COALESCE(SUM(t.quota_bytes), 0) AS max_bytes
      FROM tokens t LEFT JOIN deployments d ON d.token_id = t.id
        AND (d.pinned = 1 OR d.expires_at IS NULL OR d.expires_at > ?)
      WHERE t.user_id = ? AND t.status = 'active'
    `).get(Date.now(), user.id) as { dep_cnt: number; dep_bytes: number; max_deps: number; max_bytes: number }
    json(res, 200, {
      username: user.username,
      created_at: user.created_at,
      usage: {
        deployments: agg.dep_cnt,
        size_bytes: agg.dep_bytes,
        quota_deployments: agg.max_deps,
        quota_bytes: agg.max_bytes,
      },
    })
    return true
  }

  // ── Change password ───────────────────────────────────────────────────────────
  if (method === 'POST' && url === '/api/account/password') {
    const user = currentUser(req, db)
    if (!user) { json(res, 401, { error: '未登录' }); return true }
    const body = await readJson(req) as any
    const current = typeof body?.current === 'string' ? body.current : ''
    const next = typeof body?.new === 'string' ? body.new : ''
    if (next.length < 6) { json(res, 400, { error: '新密码至少 6 位' }); return true }
    const ok = await bcrypt.compare(current, user.password_hash)
    if (!ok) { json(res, 401, { error: '当前密码错误' }); return true }
    const hash = await bcrypt.hash(next, 10)
    updateUserPassword(db, user.id, hash)
    insertAuditLog(db, { token_id: user.token_id, action: 'password_change', ip })
    json(res, 200, { ok: true })
    return true
  }

  // ── List API keys ─────────────────────────────────────────────────────────────
  if (method === 'GET' && url === '/api/keys') {
    const user = currentUser(req, db)
    if (!user) { json(res, 401, { error: '未登录' }); return true }
    const keys = listTokensByUser(db, user.id).map(k => {
      const usage = getTokenUsage(db, k.id)
      return {
        id: k.id,
        label: k.label,
        space_id: k.space_id,
        token_masked: maskToken(k.token_enc, config.tokenEncKey),
        status: k.status,
        deployment_count: k.deployment_count,
        size_bytes: usage.total_bytes,
        quota_deployments: k.quota_deployments,
        quota_bytes: k.quota_bytes,
        created_at: k.created_at,
        base_url: `https://${k.space_id}.${config.baseDomain}`,
      }
    })
    json(res, 200, { keys })
    return true
  }

  // ── List the user's deployments, grouped by API key ───────────────────────────
  if (method === 'GET' && url === '/api/deployments') {
    const user = currentUser(req, db)
    if (!user) { json(res, 401, { error: '未登录' }); return true }
    const scheme = config.baseDomain === 'localhost' ? 'http' : 'https'
    const rows = listDeploymentsByUser(db, user.id)
    const groups = new Map<string, any>()
    for (const d of rows) {
      let g = groups.get(d.token_id)
      if (!g) {
        g = {
          token_id: d.token_id,
          label: d.token_label,
          space_id: d.space_id,
          base_url: `${scheme}://${d.space_id}.${config.baseDomain}`,
          deployments: [],
        }
        groups.set(d.token_id, g)
      }
      g.deployments.push({
        did: d.did,
        url: `${scheme}://${d.domain}/`,
        domain: d.domain,
        title: d.title,
        access: d.access,
        pinned: d.pinned === 1,
        spa: d.spa === 1,
        views: d.views,
        author: d.author,
        og_image: d.og_image,
        description: d.description,
        size_bytes: d.size_bytes,
        file_count: d.file_count,
        expires_at: d.expires_at ? new Date(d.expires_at).toISOString() : null,
        created_at: new Date(d.created_at).toISOString(),
      })
    }
    json(res, 200, { groups: [...groups.values()], total: rows.length })
    return true
  }

  // ── Pin / unpin one of the user's deployments ─────────────────────────────────
  if (method === 'POST' && url.startsWith('/api/deployments/') && url.endsWith('/pin')) {
    const user = currentUser(req, db)
    if (!user) { json(res, 401, { error: '未登录' }); return true }
    const did = decodePathSegment(url.slice('/api/deployments/'.length, -'/pin'.length))
    if (did === null) { json(res, 404, { error: '部署不存在或无权访问' }); return true }
    const d = getDeploymentForUser(db, did, user.id)
    if (!d) { json(res, 404, { error: '部署不存在或无权访问' }); return true }
    const body = await readJson(req) as any
    const pinned = !!body?.pinned
    updateDeployment(db, did, pinned
      ? { pinned: 1, expires_at: null }
      : { pinned: 0, expires_at: Date.now() + 7 * 24 * 3600 * 1000 })
    insertAuditLog(db, { token_id: d.token_id, deployment_id: d.id, action: pinned ? 'pin' : 'unpin', ip })
    json(res, 200, { ok: true, pinned })
    return true
  }

  // ── Delete one of the user's deployments ──────────────────────────────────────
  if (method === 'DELETE' && url.startsWith('/api/deployments/')) {
    const user = currentUser(req, db)
    if (!user) { json(res, 401, { error: '未登录' }); return true }
    const did = decodePathSegment(url.slice('/api/deployments/'.length))
    if (did === null) { json(res, 404, { error: '部署不存在或无权访问' }); return true }
    const d = getDeploymentForUser(db, did, user.id)
    if (!d) { json(res, 404, { error: '部署不存在或无权访问' }); return true }
    deleteDeploymentFiles(config.sites, d.token_id, d.did)
    // Custom-domain bindings must die with the deployment — a re-created
    // deployment reusing the did must not inherit old hostnames.
    invalidateBindingsForDeployment(db, d.id)
    deleteDeploymentRow(db, did)
    insertAuditLog(db, { token_id: d.token_id, deployment_id: d.id, action: 'delete', ip })
    json(res, 200, { ok: true })
    return true
  }

  // ── Custom domains: list bindings ───────────────────────────────────────
  // Shapes are owner-scoped (every query filters by user_id) and the stored
  // verification hash never leaves this module.
  if (method === 'GET' && url === '/api/domains') {
    const user = currentUser(req, db)
    if (!user) { json(res, 401, { error: '未登录' }); return true }
    const bindings = listCustomDomainsByUser(db, user.id).map(b => serializeBinding(db, config, b))
    json(res, 200, {
      domains: bindings,
      enabled: config.customDomainsEnabled,
      cname_target: config.customDomainTarget,
      quota: { max: MAX_DOMAINS_PER_USER, used: bindings.filter(b => b.status !== 'unbinding').length },
      verification_ttl_ms: VERIFICATION_TTL_MS,
    })
    return true
  }

  // ── Custom domains: create a binding (returns verification values once) ──
  if (method === 'POST' && url === '/api/domains') {
    const user = currentUser(req, db)
    if (!user) { json(res, 401, { error: '未登录' }); return true }
    if (!config.customDomainsEnabled) {
      json(res, 403, { error: '自定义域名功能未启用', code: 'FEATURE_DISABLED' }); return true
    }
    const body = await readJson(req) as any
    const did = typeof body?.did === 'string' ? body.did.trim() : ''
    const hostname = typeof body?.hostname === 'string' ? body.hostname.trim() : ''
    if (!did || !hostname) { json(res, 400, { error: '需要站点(did)和域名(hostname)' }); return true }
    try {
      const r = createBinding(db, config, user.id, did, hostname)
      insertAuditLog(db, { token_id: r.binding.token_id, action: 'domain_bind', ip })
      json(res, 200, {
        id: r.binding.id,
        hostname: r.binding.hostname,
        did: r.binding.did,
        status: r.binding.status,
        dns: {
          cname_record: r.binding.hostname,
          cname_target: r.cnameTarget,
          txt_record: r.txtName,
          txt_value: r.txtValue,
        },
        verification_expires_at: new Date(r.verificationExpiresAt).toISOString(),
      })
    } catch (e) {
      if (e instanceof DomainError) { json(res, domainErrorStatus(e.code), { error: e.message, code: e.code }); return true }
      throw e
    }
    return true
  }

  // ── Custom domains: run DNS/ownership checks (+ enqueue issuance when green) ──
  if (method === 'POST' && url.startsWith('/api/domains/') && url.endsWith('/check')) {
    const user = currentUser(req, db)
    if (!user) { json(res, 401, { error: '未登录' }); return true }
    const id = decodePathSegment(url.slice('/api/domains/'.length, -'/check'.length))
    if (id === null) { json(res, 404, { error: '域名绑定不存在或无权访问' }); return true }
    const binding = getCustomDomainById(db, id)
    if (!binding || binding.user_id !== user.id) { json(res, 404, { error: '域名绑定不存在或无权访问' }); return true }
    if (!checkDomainRate('user', user.id, 30) || !checkDomainRate('binding', binding.id, 10)) {
      json(res, 429, { error: '检测太频繁，请一小时后再试', code: 'RATE_LIMITED' }); return true
    }
    try {
      const r = await checkBinding(db, config, binding.id, user.id, defaultDnsAdapter())
      insertAuditLog(db, { action: 'domain_check', ip })
      json(res, 200, r)
    } catch (e) {
      if (e instanceof DomainError) { json(res, domainErrorStatus(e.code), { error: e.message, code: e.code }); return true }
      throw e
    }
    return true
  }

  // ── Custom domains: regenerate the verification TXT value ───────────────
  if (method === 'POST' && url.startsWith('/api/domains/') && url.endsWith('/rotate')) {
    const user = currentUser(req, db)
    if (!user) { json(res, 401, { error: '未登录' }); return true }
    const id = decodePathSegment(url.slice('/api/domains/'.length, -'/rotate'.length))
    if (id === null) { json(res, 404, { error: '域名绑定不存在或无权访问' }); return true }
    const binding = getCustomDomainById(db, id)
    if (!binding || binding.user_id !== user.id) { json(res, 404, { error: '域名绑定不存在或无权访问' }); return true }
    try {
      const r = rotateVerification(db, binding)
      json(res, 200, {
        txt_record: r.txtName,
        txt_value: r.txtValue,
        verification_expires_at: new Date(r.verificationExpiresAt).toISOString(),
      })
    } catch (e) {
      if (e instanceof DomainError) { json(res, domainErrorStatus(e.code), { error: e.message, code: e.code }); return true }
      throw e
    }
    return true
  }

  // ── Custom domains: retry a failed issuance (limited) ───────────────────
  if (method === 'POST' && url.startsWith('/api/domains/') && url.endsWith('/retry')) {
    const user = currentUser(req, db)
    if (!user) { json(res, 401, { error: '未登录' }); return true }
    const id = decodePathSegment(url.slice('/api/domains/'.length, -'/retry'.length))
    if (id === null) { json(res, 404, { error: '域名绑定不存在或无权访问' }); return true }
    const binding = getCustomDomainById(db, id)
    if (!binding || binding.user_id !== user.id) { json(res, 404, { error: '域名绑定不存在或无权访问' }); return true }
    if (!checkDomainRate('retry', binding.id, 5)) {
      json(res, 429, { error: '重试太频繁，请一小时后再试', code: 'RATE_LIMITED' }); return true
    }
    try {
      const r = retryIssuance(db, binding.id, user.id)
      insertAuditLog(db, { token_id: binding.token_id, action: 'domain_retry', ip })
      json(res, 200, r)
    } catch (e) {
      if (e instanceof DomainError) { json(res, domainErrorStatus(e.code), { error: e.message, code: e.code }); return true }
      throw e
    }
    return true
  }

  // ── Custom domains: unbind ──────────────────────────────────────────────
  if (method === 'DELETE' && url.startsWith('/api/domains/')) {
    const user = currentUser(req, db)
    if (!user) { json(res, 401, { error: '未登录' }); return true }
    const id = decodePathSegment(url.slice('/api/domains/'.length))
    if (id === null) { json(res, 404, { error: '域名绑定不存在或无权访问' }); return true }
    const binding = getCustomDomainById(db, id)
    if (!binding || binding.user_id !== user.id) { json(res, 404, { error: '域名绑定不存在或无权访问' }); return true }
    try {
      await unbindBinding(db, binding.id, user.id)
      insertAuditLog(db, { token_id: binding.token_id, action: 'domain_unbind', ip })
      json(res, 200, { ok: true })
    } catch (e) {
      if (e instanceof DomainError) { json(res, domainErrorStatus(e.code), { error: e.message, code: e.code }); return true }
      throw e
    }
    return true
  }

  // ── Create API key ──────────────────────────────────────────────────────────
  if (method === 'POST' && url === '/api/keys') {
    const user = currentUser(req, db)
    if (!user) { json(res, 401, { error: '未登录' }); return true }
    if (countActiveTokensByUser(db, user.id) >= MAX_KEYS_PER_USER) {
      json(res, 400, { error: `最多创建 ${MAX_KEYS_PER_USER} 个 API Key` }); return true
    }
    const body = await readJson(req) as any
    const label = typeof body?.label === 'string' ? body.label.trim().slice(0, 40) : ''
    const customSpaceId = typeof body?.space_id === 'string' ? body.space_id.trim() : ''

    if (customSpaceId) {
      try { validateCustomSpaceId(customSpaceId) }
      catch (e) { json(res, 400, { error: (e as ValidationError).message }); return true }
    }

    try {
      const { token, plainToken, spaceId } = createApiKey(db, config, user.id, label || user.username, customSpaceId || undefined)
      json(res, 200, { id: token.id, token: plainToken, space_id: spaceId, label: label || null })
    } catch (e: any) {
      json(res, 400, { error: e?.message ?? '创建失败' })
    }
    return true
  }

  // ── Change a key's space_id (vanity subdomain) ────────────────────────────────
  if (method === 'POST' && url.startsWith('/api/keys/') && url.endsWith('/space-id')) {
    const user = currentUser(req, db)
    if (!user) { json(res, 401, { error: '未登录' }); return true }
    const id = decodePathSegment(url.slice('/api/keys/'.length, -'/space-id'.length))
    if (id === null) { json(res, 404, { error: 'Key 不存在' }); return true }
    const tok = getTokenByIdForUser(db, id, user.id)
    if (!tok) { json(res, 404, { error: 'Key 不存在' }); return true }
    const body = await readJson(req) as any
    const sid = typeof body?.space_id === 'string' ? body.space_id.trim() : ''
    try { validateCustomSpaceId(sid) }
    catch (e) { json(res, 400, { error: (e as ValidationError).message }); return true }
    try { setSpaceIdByTokenId(db, id, sid) }
    catch (e: any) { json(res, 400, { error: e?.message ?? '修改失败', code: e?.code }); return true }
    // Keep deployment domains consistent with the new space_id.
    db.prepare("UPDATE deployments SET domain = did || '-' || ? WHERE token_id = ?")
      .run(`${sid}.${config.baseDomain}`, id)
    insertAuditLog(db, { token_id: id, action: 'set_space_id', ip })
    const scheme = config.baseDomain === 'localhost' ? 'http' : 'https'
    json(res, 200, { ok: true, space_id: sid, base_url: `${scheme}://${sid}.${config.baseDomain}` })
    return true
  }

  // ── Test API key (loopback to the real MCP endpoint) ──────────────────────────
  if (method === 'POST' && url.startsWith('/api/keys/') && url.endsWith('/test')) {
    const user = currentUser(req, db)
    if (!user) { json(res, 401, { error: '未登录' }); return true }
    const id = decodePathSegment(url.slice('/api/keys/'.length, -'/test'.length))
    if (id === null) { json(res, 404, { error: 'Key 不存在' }); return true }
    const tok = getTokenByIdForUser(db, id, user.id)
    if (!tok) { json(res, 404, { error: 'Key 不存在' }); return true }
    if (tok.status !== 'active') { json(res, 400, { error: 'Key 已吊销' }); return true }
    const row = db.prepare('SELECT token_enc FROM tokens WHERE id = ?').get(id) as { token_enc: string | null } | undefined
    if (!row?.token_enc) { json(res, 400, { error: '无法读取该 Key（请重建）' }); return true }
    let plain: string
    try { plain = decryptToken(row.token_enc, config.tokenEncKey) }
    catch { json(res, 500, { error: '密钥解密失败' }); return true }
    try {
      const data = await mcpLoopback(config.mcpPort, config.httpHost, plain, 'list_deployments', {})
      if (data?.error) throw new Error(data.error)
      const count = Array.isArray(data?.deployments) ? data.deployments.length : 0
      json(res, 200, { ok: true, deployment_count: count })
    } catch (e: any) {
      json(res, 502, { ok: false, error: e?.message ?? 'MCP 连接失败' })
    }
    return true
  }

  // ── Playground: call an MCP tool with one of the user's own keys (same-origin proxy) ──
  if (method === 'POST' && url === '/api/playground') {
    const user = currentUser(req, db)
    if (!user) { json(res, 401, { error: '未登录' }); return true }
    let body: any
    try { body = await readJson(req, 24 * 1024 * 1024) }  // allow file uploads (zip/base64)
    catch { json(res, 413, { error: '请求体过大（上限 24 MB）' }); return true }
    const keyId = String(body?.key_id ?? '')
    const tool = String(body?.tool ?? '')
    const toolArgs = body?.arguments ?? {}
    if (!PLAYGROUND_TOOLS.has(tool)) {
      json(res, 400, { error: `演练场不支持工具 "${tool}"` }); return true
    }
    const tok = getTokenByIdForUser(db, keyId, user.id)
    if (!tok || tok.status !== 'active') { json(res, 400, { error: 'API Key 无效或已吊销' }); return true }
    const row = db.prepare('SELECT token_enc FROM tokens WHERE id = ?').get(keyId) as { token_enc: string | null } | undefined
    if (!row?.token_enc) { json(res, 400, { error: '无法读取该 Key（请重建）' }); return true }
    let plain: string
    try { plain = decryptToken(row.token_enc, config.tokenEncKey) }
    catch { json(res, 500, { error: '密钥解密失败' }); return true }
    const started = Date.now()
    try {
      const data = await mcpLoopback(config.mcpPort, config.httpHost, plain, tool, toolArgs)
      json(res, 200, {
        ok: !data?.error,
        request: { name: tool, arguments: toolArgs },
        result: data,
        ms: Date.now() - started,
      })
    } catch (e: any) {
      json(res, 502, { ok: false, error: e?.message ?? 'MCP 调用失败' })
    }
    return true
  }

  // ── Download mcp.json for one of the user's keys ─────────────────────────
  // Produces a ready-to-drop stdio connector config with the decrypted token
  // embedded (same trust level as the playground loopback, which already
  // decrypts server-side). Audited like every other token-adjacent action.
  if (method === 'GET' && url.startsWith('/api/keys/') && url.endsWith('/mcp-config')) {
    const user = currentUser(req, db)
    if (!user) { json(res, 401, { error: '未登录' }); return true }
    if (!config.mcpConfigDownload) {
      json(res, 403, { error: '配置下载功能已关闭', code: 'FEATURE_DISABLED' }); return true
    }
    const id = decodePathSegment(url.slice('/api/keys/'.length, -'/mcp-config'.length))
    if (id === null) { json(res, 404, { error: 'Key 不存在' }); return true }
    const tok = getTokenByIdForUser(db, id, user.id)
    if (!tok) { json(res, 404, { error: 'Key 不存在' }); return true }
    if (tok.status !== 'active') { json(res, 400, { error: 'Key 已吊销' }); return true }
    const row = db.prepare('SELECT token_enc FROM tokens WHERE id = ?').get(id) as { token_enc: string | null } | undefined
    if (!row?.token_enc) { json(res, 400, { error: '无法读取该 Key（请重建）' }); return true }
    let plain: string
    try { plain = decryptToken(row.token_enc, config.tokenEncKey) }
    catch { json(res, 500, { error: '密钥解密失败' }); return true }
    // Same derivation the landing page snippets use; dev (localhost) points at
    // the local MCP port so the downloaded file actually works out of the box.
    const scheme = config.baseDomain === 'localhost' ? 'http' : 'https'
    const mcpUrl = scheme === 'http'
      ? `http://127.0.0.1:${config.mcpPort}/mcp`
      : `https://mcp.${config.baseDomain}/mcp`
    const mcpConfig = {
      mcpServers: {
        pagefire: {
          type: 'stdio',
          command: 'npx',
          args: ['-y', 'pagefire-mcp@latest'],
          env: {
            PAGEFIRE_TOKEN: plain,
            PAGEFIRE_URL: mcpUrl,
          },
        },
      },
    }
    insertAuditLog(db, { token_id: id, action: 'token_download', ip })
    json(res, 200, mcpConfig, {
      'Content-Disposition': 'attachment; filename="mcp.json"',
      'Cache-Control': 'no-store',
    })
    return true
  }

  // ── Revoke API key ──────────────────────────────────────────────────────────
  if (method === 'DELETE' && url.startsWith('/api/keys/')) {
    const user = currentUser(req, db)
    if (!user) { json(res, 401, { error: '未登录' }); return true }
    const id = decodePathSegment(url.slice('/api/keys/'.length))
    if (id === null) { json(res, 404, { error: 'Key 不存在' }); return true }
    const tok = getTokenByIdForUser(db, id, user.id)
    if (!tok) { json(res, 404, { error: 'Key 不存在' }); return true }
    revokeTokenById(db, id)
    insertAuditLog(db, { token_id: id, action: 'key_revoke', ip })
    json(res, 200, { ok: true })
    return true
  }

  return false
}

// ── Custom domain helpers ─────────────────────────────────────────────────

/** HTTP status for a DomainError code. */
function domainErrorStatus(code: string): number {
  switch (code) {
    case 'NOT_FOUND': return 404
    case 'DEPLOYMENT_NOT_FOUND': return 404
    case 'HOSTNAME_TAKEN': return 409
    case 'BINDING_GONE': return 409
    case 'FEATURE_DISABLED': return 403
    case 'RATE_LIMITED': return 429
    case 'QUOTA_EXCEEDED': return 400
    default: return 400
  }
}

/**
 * Binding → API shape. The verification token hash and any certificate file
 * paths stay server-side; the client gets statuses and timestamps only.
 * Site availability problems (expired deployment / disabled key) surface as
 * `site_state` so the dashboard can explain why routing is denied.
 */
function serializeBinding(db: Database.Database, config: Config, b: CustomDomainRow) {
  const site = getDeploymentById(db, b.deployment_id)
  let siteState = 'ok'
  if (!site) siteState = 'deleted'
  else {
    const token = db.prepare('SELECT status FROM tokens WHERE id = ?').get(b.token_id) as { status: string } | undefined
    if (!token || token.status !== 'active') siteState = 'key_disabled'
    else if (!site.pinned && site.expires_at && site.expires_at <= Date.now()) siteState = 'expired'
  }
  // While pending, always show exactly which DNS records to add (the mature
  // products' pattern: records stay visible until ownership is proven).
  const dnsRecords = b.status === 'pending' && b.verification_token
    ? {
        cname_record: b.hostname,
        cname_value: config.customDomainTarget,
        txt_record: verificationTxtName(b.hostname),
        txt_value: verificationTxtValue(b.verification_token),
      }
    : null
  return {
    id: b.id,
    hostname: b.hostname,
    did: b.did,
    title: site?.title ?? null,
    site_url: site?.domain ? 'https://' + site.domain : null,
    dns_records: dnsRecords,
    status: b.status,
    dns_status: b.dns_status,
    dns_error_code: b.dns_error_code,
    txt_status: b.txt_status ?? 'pending',
    txt_error_code: b.txt_error_code,
    last_check_at: b.last_check_at ? new Date(b.last_check_at).toISOString() : null,
    cert_status: b.cert_status,
    certificate_ref: null, // server-side path — never exposed
    cert_expires_at: b.cert_expires_at ? new Date(b.cert_expires_at).toISOString() : null,
    cert_renewed_at: b.cert_renewed_at ? new Date(b.cert_renewed_at).toISOString() : null,
    verified_at: b.verified_at ? new Date(b.verified_at).toISOString() : null,
    verification_expires_at: b.verification_expires_at ? new Date(b.verification_expires_at).toISOString() : null,
    last_error_code: b.last_error_code,
    last_error: b.last_error,
    retry_at: b.retry_at ? new Date(b.retry_at).toISOString() : null,
    site_state: siteState,
    created_at: new Date(b.created_at).toISOString(),
    updated_at: new Date(b.updated_at).toISOString(),
  }
}

// Call the real MCP endpoint over loopback with the given token, returning the tool's
// parsed JSON result. Used by the connection test and the playground proxy — exercising
// the full MCP auth + transport path the same way an external client would.
function mcpLoopback(
  mcpPort: number, host: string, token: string, name: string, args: unknown,
): Promise<any> {
  const payload = JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name, arguments: args ?? {} },
  })
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: host === '0.0.0.0' ? '127.0.0.1' : host, port: mcpPort, path: '/mcp', method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json, text/event-stream',
        'Authorization': 'Bearer ' + token,
        'Content-Length': Buffer.byteLength(payload),
      },
    }, (resp) => {
      let body = ''
      resp.on('data', (c) => { body += c })
      resp.on('end', () => {
        const m = body.match(/\{[\s\S]*\}/)
        if (!m) return reject(new Error('MCP 无有效响应'))
        try {
          const parsed = JSON.parse(m[0])
          const text = parsed?.result?.content?.[0]?.text
          resolve(text ? JSON.parse(text) : (parsed?.result ?? parsed))
        } catch { reject(new Error('解析 MCP 响应失败')) }
      })
    })
    req.on('error', (e) => reject(e))
    req.setTimeout(15000, () => { req.destroy(new Error('MCP 连接超时')) })
    req.end(payload)
  })
}

// Create a token (API key) for a user. Handles space_id allocation + token_enc storage.
function createApiKey(
  db: Database.Database, config: Config, userId: string | null, label: string, customSpaceId?: string,
): { token: ReturnType<typeof createToken>; plainToken: string; spaceId: string } {
  const plainToken = generateTokenSecret()
  const tokenHash = hashToken(plainToken)
  const tokenEnc = encryptToken(plainToken, config.tokenEncKey)
  const spaceId = customSpaceId ?? generateSpaceId(db)
  // unique, human-meaningless slug
  const slug = `k-${spaceId}`

  const token = createToken(db, {
    slug, space_id: spaceId, token_hash: tokenHash,
    label: label || null, user_id: userId, status: 'active',
    quota_deployments: DEFAULT_QUOTA_DEPLOYMENTS, quota_bytes: DEFAULT_QUOTA_BYTES,
  })
  db.prepare('UPDATE tokens SET token_enc = ? WHERE id = ?').run(tokenEnc, token.id)
  return { token, plainToken, spaceId }
}
