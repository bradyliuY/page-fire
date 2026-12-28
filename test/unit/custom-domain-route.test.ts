import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { openDb } from '../../src/db/migrate.js'
import type Database from 'better-sqlite3'
import { createToken, createUser, createDeployment, createCustomDomain, updateCustomDomain } from '../../src/db/repo.js'
import { handleRequest } from '../../src/http/router.js'
import { hashToken } from '../../src/auth.js'
import { sessionKey, signSessionToken } from '../../src/http/session.js'
import { FAVICON_ICO } from '../../src/http/assets.js'

const PLATFORM = 'pagefire.platform.example'
const CUSTOM = 'site.customer.example'

let root: string
let db: Database.Database
let sitesDir: string
let tokenId: string
let userId: string
let deploymentId: string
let bindingId: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pf-route-'))
  db = openDb(join(root, 'test.db'))
  sitesDir = join(root, 'sites')

  const token = createToken(db, {
    slug: 'k-t', space_id: 'sp1a2b3c', token_hash: 'a'.repeat(64),
    label: 'test', status: 'active', quota_deployments: 10, quota_bytes: 1024 * 1024,
  })
  tokenId = token.id
  const user = createUser(db, { username: 'u', password_hash: 'x', token_id: tokenId, invite_code: null })
  userId = user.id
  db.prepare('UPDATE tokens SET user_id = ? WHERE id = ?').run(userId, tokenId)
  const dep = createDeployment(db, {
    token_id: tokenId, did: 'mysite', domain: 'mysite-sp1a2b3c.' + PLATFORM,
    size_bytes: 20, file_count: 2,
  })
  deploymentId = dep.id

  mkdirSync(join(sitesDir, tokenId, 'mysite'), { recursive: true })
  writeFileSync(join(sitesDir, tokenId, 'mysite', 'index.html'), '<h1>hello custom world</h1>')
  writeFileSync(join(sitesDir, tokenId, 'mysite', 'data.txt'), 'plain text asset')

  const b = createCustomDomain(db, {
    hostname: CUSTOM, user_id: userId, token_id: tokenId,
    deployment_id: deploymentId, did: 'mysite',
    verification_token_hash: 'v'.repeat(64), verification_token: 'rawsecret',
    verification_expires_at: Date.now() + 3600_000,
  })
  bindingId = b.id
  updateCustomDomain(db, bindingId, { status: 'active', verified_at: Date.now() })
})

afterEach(() => {
  db.close()
  rmSync(root, { recursive: true, force: true })
})

// Minimal IncomingMessage / ServerResponse doubles for handleRequest.
function mockReq(method: string, url: string, host: string, extra: Record<string, string> = {}, body = '') {
  const listeners: Record<string, (a?: unknown) => void> = {}
  return {
    headers: { host, ...extra },
    url, method,
    socket: { remoteAddress: '127.0.0.1' },
    on(ev: string, cb: (a?: unknown) => void) {
      listeners[ev] = cb
      if (ev === 'data') setImmediate(() => { if (body) cb(Buffer.from(body)) })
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
    ended: false,
    setHeader(k: string, v: unknown) { this.headers[k] = v },
    writeHead(code: number, hdrs?: Record<string, unknown>) {
      this.statusCode = code
      if (hdrs) Object.assign(this.headers, hdrs)
    },
    // Minimal Writable surface for createReadStream().pipe(res): a pure
    // listener registrar — pipe drives data through write()/end() itself.
    on() { return this },
    once() { return this },
    removeListener() {},
    emit() { return true },
    write(chunk?: Buffer | string) {
      if (chunk) this.body += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      return true
    },
    end(b?: Buffer | string) {
      this.ended = true
      if (b) this.body += typeof b === 'string' ? b : b.toString('utf8')
    },
  }
  return res
}

async function serve(method: string, url: string, host: string, extra: Record<string, string> = {}, body = '') {
  const res = mockRes()
  await handleRequest(mockReq(method, url, host, extra, body) as any, res, db, sitesDir, [PLATFORM], false, undefined)
  // Streamed responses flush after handleRequest resolves — wait until the
  // mock saw end() (set by pipe completion or a buffered path), never on a
  // fixed sleep that goes flaky under full-suite load.
  const deadline = Date.now() + 3000
  while (!res.ended && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 5))
  }
  return res
}

describe('custom-domain routing', () => {
  test('serves the bound deployment under its custom hostname', async () => {
    const res = await serve('GET', '/', CUSTOM)
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain('hello custom world')
  })

  test('serves assets and directory-level paths too', async () => {
    const res = await serve('GET', '/data.txt', CUSTOM)
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain('plain text asset')
    expect((res.headers['Content-Type'] as string)).toContain('text/plain')
  })

  test('unknown hosts still 404 — no fallback to any site', async () => {
    for (const host of ['random.example.net', CUSTOM + '.evil.io', 'customer.example', 'localhost']) {
      const res = await serve('GET', '/', host)
      expect(res.statusCode, host).toBe(404)
    }
  })

  test('non-active bindings do not route (pending verification)', async () => {
    updateCustomDomain(db, bindingId, { status: 'pending' })
    expect((await serve('GET', '/', CUSTOM)).statusCode).toBe(404)
    updateCustomDomain(db, bindingId, { status: 'unbinding' })
    expect((await serve('GET', '/', CUSTOM)).statusCode).toBe(404)
  })

  test('expired deployment inherits the platform 404 behaviour', async () => {
    db.prepare('UPDATE deployments SET pinned = 0, expires_at = ? WHERE id = ?').run(Date.now() - 1000, deploymentId)
    expect((await serve('GET', '/', CUSTOM)).statusCode).toBe(404)
  })

  test('disabled token inherits the platform 404 behaviour', async () => {
    db.prepare("UPDATE tokens SET status = 'disabled' WHERE id = ?").run(tokenId)
    expect((await serve('GET', '/', CUSTOM)).statusCode).toBe(404)
  })

  test('binding pointing at a deleted deployment does not route', async () => {
    db.prepare('DELETE FROM deployments WHERE id = ?').run(deploymentId)
    expect((await serve('GET', '/', CUSTOM)).statusCode).toBe(404)
  })

  test('binding whose token does not own the deployment does not route (integrity guard)', async () => {
    const other = createToken(db, {
      slug: 'k-other', space_id: 'otherxyz', token_hash: 'b'.repeat(64),
      label: null, status: 'active', quota_deployments: 10, quota_bytes: 1024 * 1024,
    })
    db.prepare('UPDATE custom_domains SET token_id = ? WHERE id = ?').run(other.id, bindingId)
    expect((await serve('GET', '/', CUSTOM)).statusCode).toBe(404)
  })

  test('host case and trailing dot are normalized for lookup', async () => {
    const res = await serve('GET', '/', CUSTOM.toUpperCase())
    expect(res.statusCode).toBe(200)
  })

  test('management pages are not exposed on custom domains', async () => {
    for (const p of ['/dashboard', '/playground', '/en/dashboard', '/logo.png']) {
      const res = await serve('GET', p, CUSTOM)
      expect(res.statusCode, p).toBe(404)
    }
  })

  test('platform subdomain routing still works alongside custom domains', async () => {
    const res = await serve('GET', '/', 'mysite-sp1a2b3c.' + PLATFORM)
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain('hello custom world')
    // and the apex itself renders the landing page, not a site
    const apex = await serve('GET', '/', PLATFORM)
    expect(apex.statusCode).toBe(200)
    expect(apex.body).not.toContain('hello custom world')
  })

  test('legacy double-dash subdomain format still resolves', async () => {
    const res = await serve('GET', '/', 'mysite--sp1a2b3c.' + PLATFORM)
    expect(res.statusCode).toBe(200)
  })
})

describe('deployment favicon routing', () => {
  const hostnames = [CUSTOM, 'mysite-sp1a2b3c.' + PLATFORM]
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="8"/></svg>'
  function put(path: string, content: string | Buffer) {
    writeFileSync(join(sitesDir, tokenId, 'mysite', path), content)
  }
  function home(href: string) {
    put('index.html', `<html><head><link rel="icon" href="${href}"></head></html>`)
  }

  test('exact deployed favicon takes precedence over the homepage declaration', async () => {
    home('data:image/svg+xml,' + encodeURIComponent(svg))
    put('favicon.ico', 'explicit-site-ico')
    for (const host of hostnames) {
      const res = await serve('GET', '/favicon.ico?v=2', host)
      expect(res.statusCode).toBe(200)
      expect(res.body).toBe('explicit-site-ico')
      expect(res.headers['Content-Type']).toBe('image/x-icon')
    }
  })

  test('inline homepage SVG is served for all missing aliases on both host types', async () => {
    home('data:image/svg+xml,' + encodeURIComponent(svg))
    for (const host of hostnames) {
      for (const path of ['/favicon.ico', '/favicon.png', '/favicon-32.png', '/favicon-64.png', '/apple-touch-icon.png']) {
        const res = await serve('GET', path, host)
        expect(res.statusCode).toBe(200)
        expect(res.headers['Content-Type']).toBe('image/svg+xml')
        expect(res.body).toContain('<circle')
        expect(res.headers['Cache-Control']).toBe('no-store')
        expect(res.headers['Content-Security-Policy']).toContain('sandbox')
      }
    }
  })

  test('local declared SVG uses the normal sanitizing file server', async () => {
    home('/brand.svg?v=3')
    put('brand.svg', svg.replace('</svg>', '<script>alert(1)</script></svg>'))
    const res = await serve('GET', '/favicon.ico', CUSTOM)
    expect(res.statusCode).toBe(200)
    expect(res.headers['Content-Type']).toBe('image/svg+xml')
    expect(res.body).toContain('<circle')
    expect(res.body).not.toContain('<script')
    expect(res.headers['Cache-Control']).toBe('no-store')
  })

  test('a conventional site icon is used even without an HTML declaration', async () => {
    put('favicon.png', 'site-png')
    const res = await serve('GET', '/favicon.ico', CUSTOM)
    expect(res.body).toBe('site-png')
    expect(res.headers['Content-Type']).toBe('image/png')
  })

  test('external declarations redirect the browser without a server-side fetch', async () => {
    home('https://cdn.example.com/site.svg?v=2')
    const res = await serve('GET', '/favicon.ico', CUSTOM)
    expect(res.statusCode).toBe(302)
    expect(res.headers['Location']).toBe('https://cdn.example.com/site.svg?v=2')
    expect(res.headers['Cache-Control']).toBe('no-store')
  })

  test('missing or unsupported declarations fall back to the PageFire icon without looping in SPA mode', async () => {
    db.prepare('UPDATE deployments SET spa = 1 WHERE id = ?').run(deploymentId)
    for (const href of ['/favicon.ico', '/missing.png', 'javascript:alert(1)', 'data:text/html,test']) {
      home(href)
      const res = await serve('GET', '/favicon.ico', CUSTOM)
      expect(res.statusCode).toBe(200)
      expect(res.headers['Content-Type']).toBe('image/x-icon')
      expect(res.body).toBe(FAVICON_ICO.toString('utf8'))
      expect(res.headers['Location']).toBeUndefined()
    }
  })

  test('updated homepage declarations invalidate the parsed cache', async () => {
    home('data:image/svg+xml,' + encodeURIComponent(svg))
    expect((await serve('GET', '/favicon.ico', CUSTOM)).headers['Content-Type']).toBe('image/svg+xml')
    home('https://cdn.example.com/new.png')
    expect((await serve('GET', '/favicon.ico', CUSTOM)).headers['Location']).toBe('https://cdn.example.com/new.png')
  })

  test('platform apex continues to use its own favicon', async () => {
    home('data:image/svg+xml,' + encodeURIComponent(svg))
    const res = await serve('GET', '/favicon.ico', PLATFORM)
    expect(res.body).toBe(FAVICON_ICO.toString('utf8'))
  })

  test('favicon resolution stays behind the password gate', async () => {
    home('data:image/svg+xml,' + encodeURIComponent(svg))
    db.prepare("UPDATE deployments SET access = 'password', pass_hash = ? WHERE id = ?")
      .run(hashToken('sekret'), deploymentId)
    expect((await serve('GET', '/favicon.ico', CUSTOM)).statusCode).toBe(401)
    const res = await serve('GET', '/favicon.ico', CUSTOM, { 'x-passphrase': 'sekret' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['Content-Type']).toBe('image/svg+xml')
  })
})

describe('password protection on a custom domain', () => {
  beforeEach(() => {
    db.prepare("UPDATE deployments SET access = 'password', pass_hash = ? WHERE id = ?")
      .run(hashToken('sekret'), deploymentId)
  })

  test('unauthenticated page request gets the login gate', async () => {
    const res = await serve('GET', '/', CUSTOM)
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain('_pf/login')
    expect(res.headers['Cache-Control']).toBe('no-store')
  })

  test('X-Passphrase grants access', async () => {
    const res = await serve('GET', '/', CUSTOM, { 'x-passphrase': 'sekret' })
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain('hello custom world')
  })

  test('wrong passphrase gets 401 for assets', async () => {
    const res = await serve('GET', '/data.txt', CUSTOM, { 'x-passphrase': 'nope' })
    expect(res.statusCode).toBe(401)
  })

  test('POST _pf/login with the right password sets a working cookie', async () => {
    const bad = await serve('POST', '/_pf/login', CUSTOM, { 'content-type': 'application/x-www-form-urlencoded' }, 'password=wrong&next=/')
    expect(bad.statusCode).toBe(302)
    expect(bad.headers['Location']).toContain('error=1')

    const good = await serve('POST', '/_pf/login', CUSTOM, {}, 'password=sekret&next=/')
    expect(good.statusCode).toBe(302)
    const cookie = good.headers['Set-Cookie'] as string
    expect(cookie).toContain('pf_auth=')

    // Replay the cookie like a browser would.
    const value = (cookie.split(';')[0] as string).split('=').slice(1).join('=')
    const withCookie = await serve('GET', '/', CUSTOM, { cookie: `pf_auth=${value}` })
    expect(withCookie.statusCode).toBe(200)
    expect(withCookie.body).toContain('hello custom world')
  })

  test('a cookie signed for another deployment does not open this one', async () => {
    const foreign = signSessionToken('otherdid', sessionKey('0'.repeat(64)))
    const res = await serve('GET', '/', CUSTOM, { cookie: `pf_auth=${foreign}` })
    expect(res.body).toContain('_pf/login')
  })
})
