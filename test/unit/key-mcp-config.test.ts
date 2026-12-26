import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { openDb } from '../../src/db/migrate.js'
import type Database from 'better-sqlite3'
import { handleApiRequest } from '../../src/http/api.js'
import { config } from '../../src/config.js'
import { createToken, createUser, createDeployment } from '../../src/db/repo.js'
import { generateTokenSecret, hashToken } from '../../src/auth.js'
import { encryptToken, decryptToken } from '../../src/core/token-enc.js'
import { createSession } from '../../src/db/repo.js'

const PLATFORM = 'pagefire.platform.example'

let root: string
let db: Database.Database
let cfg: typeof config
let userId: string
let keyId: string
let plainToken: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pf-mcpjson-'))
  db = openDb(join(root, 'test.db'))
  cfg = {
    ...config,
    baseDomain: PLATFORM, baseDomains: [PLATFORM],
    tokenEncKey: 'a'.repeat(64),
    mcpConfigDownload: true,
  } as typeof config

  plainToken = generateTokenSecret()
  const token = createToken(db, {
    slug: 'k-1', space_id: 'myspace1', token_hash: hashToken(plainToken),
    label: 'main', status: 'active', quota_deployments: 10, quota_bytes: 1024 * 1024,
  })
  keyId = token.id
  const user = createUser(db, { username: 'alice', password_hash: 'x', token_id: keyId, invite_code: null })
  userId = user.id
  db.prepare('UPDATE tokens SET user_id = ?, token_enc = ? WHERE id = ?')
    .run(userId, encryptToken(plainToken, cfg.tokenEncKey), keyId)
  createDeployment(db, {
    token_id: keyId, did: 'site1', domain: 'site1-myspace1.' + PLATFORM, size_bytes: 1, file_count: 1,
  })
})

afterEach(() => {
  db.close()
  rmSync(root, { recursive: true, force: true })
})

function mockReq(method: string, url: string, headers: Record<string, string>) {
  return {
    headers, url, method, socket: { remoteAddress: '127.0.0.1' },
    on() { return this },
  }
}

function mockRes() {
  const res: any = {
    headers: {} as Record<string, unknown>,
    statusCode: 0,
    body: '' as string | Buffer,
    setHeader(k: string, v: unknown) { this.headers[k] = v },
    writeHead(code: number, hdrs?: Record<string, unknown>) {
      this.statusCode = code
      if (hdrs) Object.assign(this.headers, hdrs)
    },
    end(b?: Buffer | string) { if (b) this.body = b },
  }
  return res
}

async function api(method: string, url: string, opts: { userId?: string; cfg?: typeof config; host?: string } = {}) {
  const headers: Record<string, string> = { host: opts.host ?? PLATFORM }
  if (opts.userId) headers.cookie = 'pf_session=' + createSession(db, opts.userId)
  const res = mockRes()
  const handled = await handleApiRequest(mockReq(method, url, headers) as any, res, db, opts.cfg ?? cfg)
  let json: any = null
  if (typeof res.body === 'string' && res.body) { try { json = JSON.parse(res.body) } catch { /* attachment body is still json text */ } }
  return { handled, status: res.statusCode, headers: res.headers, raw: res.body, json }
}

function otherUser(): string {
  const token = createToken(db, {
    slug: 'k-other', space_id: 'otherxyz', token_hash: hashToken(generateTokenSecret()),
    label: null, status: 'active', quota_deployments: 10, quota_bytes: 1024 * 1024,
  })
  const user = createUser(db, { username: 'bob', password_hash: 'x', token_id: token.id, invite_code: null })
  db.prepare('UPDATE tokens SET user_id = ?, token_enc = ? WHERE id = ?')
    .run(user.id, encryptToken(generateTokenSecret(), cfg.tokenEncKey), token.id)
  return user.id
}

describe('GET /api/keys/:id/mcp-config', () => {
  test('returns a downloadable stdio connector config with the real token embedded', async () => {
    const r = await api('GET', `/api/keys/${keyId}/mcp-config`, { userId })
    expect(r.status).toBe(200)
    expect(r.headers['Content-Disposition']).toBe('attachment; filename="mcp.json"')
    expect(r.headers['Cache-Control']).toBe('no-store')
    // Round-trip through a real JSON.parse: the downloaded file must be valid.
    const parsed = JSON.parse(String(r.raw))
    const srv = parsed.mcpServers.pagefire
    expect(srv.type).toBe('stdio')
    expect(srv.command).toBe('npx')
    expect(srv.args).toEqual(['-y', 'pagefire-mcp@latest'])
    expect(srv.env.PAGEFIRE_TOKEN).toBe(plainToken) // decryptable back to the original
    expect(srv.env.PAGEFIRE_URL).toBe(`https://mcp.${PLATFORM}/mcp`)
  })

  test('dev instance (localhost) points PAGEFIRE_URL at the local MCP port', async () => {
    const devCfg = { ...cfg, baseDomain: 'localhost', baseDomains: ['localhost'] } as typeof config
    const r = await api('GET', `/api/keys/${keyId}/mcp-config`, { userId, cfg: devCfg, host: 'localhost' })
    const parsed = JSON.parse(String(r.raw))
    expect(parsed.mcpServers.pagefire.env.PAGEFIRE_URL).toBe(`http://127.0.0.1:${config.mcpPort}/mcp`)
  })

  test('requires a session', async () => {
    const r = await api('GET', `/api/keys/${keyId}/mcp-config`)
    expect(r.status).toBe(401)
  })

  test("another user's key is 404", async () => {
    const r = await api('GET', `/api/keys/${keyId}/mcp-config`, { userId: otherUser() })
    expect(r.status).toBe(404)
  })

  test('revoked key is refused', async () => {
    db.prepare("UPDATE tokens SET status = 'disabled' WHERE id = ?").run(keyId)
    const r = await api('GET', `/api/keys/${keyId}/mcp-config`, { userId })
    expect(r.status).toBe(400)
  })

  test('feature flag off → 403 and no token material', async () => {
    const r = await api('GET', `/api/keys/${keyId}/mcp-config`, {
      userId, cfg: { ...cfg, mcpConfigDownload: false },
    })
    expect(r.status).toBe(403)
    expect(String(r.raw)).not.toContain('pf_')
  })

  test('download is audited', async () => {
    await api('GET', `/api/keys/${keyId}/mcp-config`, { userId })
    const log = db.prepare("SELECT action FROM deploy_logs WHERE token_id = ? AND action = 'token_download'").get(keyId)
    expect(log).toBeDefined()
  })

  test('POST /api/keys returns the key id; that id works for mcp-config', async () => {
    const payload = JSON.stringify({ label: 'second' })
    const req = {
      headers: { host: PLATFORM, cookie: 'pf_session=' + createSession(db, userId), 'content-type': 'application/json' },
      url: '/api/keys', method: 'POST', socket: { remoteAddress: '127.0.0.1' },
      on(ev: string, cb: (a?: unknown) => void) {
        if (ev === 'data') setImmediate(() => cb(Buffer.from(payload)))
        if (ev === 'end') setImmediate(() => cb())
        return this
      },
    }
    const res = mockRes()
    await handleApiRequest(req as any, res, db, cfg)
    expect(res.statusCode).toBe(200)
    const created = JSON.parse(String(res.body))
    expect(created.id).toBeTruthy()
    expect(created.token).toMatch(/^pf_/)
    // The id the reveal modal just received must resolve to a downloadable config.
    const dl = await api('GET', `/api/keys/${created.id}/mcp-config`, { userId })
    expect(dl.status).toBe(200)
    const parsed = JSON.parse(String(dl.raw))
    expect(parsed.mcpServers.pagefire.env.PAGEFIRE_TOKEN).toBe(created.token)
  })

  test('decryptToken round-trip sanity for the embedded value', () => {
    expect(decryptToken(encryptToken(plainToken, cfg.tokenEncKey), cfg.tokenEncKey)).toBe(plainToken)
  })
})
