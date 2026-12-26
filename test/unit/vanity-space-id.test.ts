import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { openDb } from '../../src/db/migrate.js'
import type Database from 'better-sqlite3'
import { vanitySpaceIdFromUsername, SPACE_ID_RESERVED } from '../../src/core/validate.js'
import { handleApiRequest } from '../../src/http/api.js'
import { config } from '../../src/config.js'
import { createToken } from '../../src/db/repo.js'
import { generateTokenSecret, hashToken } from '../../src/auth.js'

describe('vanitySpaceIdFromUsername', () => {
  test('clean usernames pass through', () => {
    expect(vanitySpaceIdFromUsername('alice')).toBe('alice')
    expect(vanitySpaceIdFromUsername('brady-liu')).toBe('brady-liu')
  })

  test('underscores become hyphens, runs collapse', () => {
    expect(vanitySpaceIdFromUsername('brady_liu')).toBe('brady-liu')
    expect(vanitySpaceIdFromUsername('amy__park')).toBe('amy-park')
    // collapse can shorten below the 4-char minimum → unusable
    expect(vanitySpaceIdFromUsername('a__b')).toBeNull()
  })

  test('leading/trailing hyphens are stripped', () => {
    expect(vanitySpaceIdFromUsername('_abcd_')).toBe('abcd')
    expect(vanitySpaceIdFromUsername('-abcd-')).toBe('abcd')
  })

  test('unusable names return null (caller falls back to random)', () => {
    expect(vanitySpaceIdFromUsername('abc')).toBeNull() // 3 chars < space_id minimum 4
    expect(vanitySpaceIdFromUsername('-ab-')).toBeNull() // strips to 2 chars
    expect(vanitySpaceIdFromUsername('___')).toBeNull() // strips to empty
    expect(vanitySpaceIdFromUsername('admin')).toBeNull() // reserved
    for (const reserved of SPACE_ID_RESERVED) {
      expect(vanitySpaceIdFromUsername(reserved), reserved).toBeNull()
    }
  })
})

describe('POST /api/register — vanity default space_id', () => {
  let root: string
  let db: Database.Database
  let cfg: typeof config

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pf-vanity-'))
    db = openDb(join(root, 'test.db'))
    cfg = { ...config, baseDomain: 'pagefire.platform.example', baseDomains: ['pagefire.platform.example'], requireInvite: false } as typeof config
  })

  afterEach(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })

  // The register endpoint rate-limits 5/hour/IP via a module-level Map —
  // give each registration its own IP so cases never trip each other.
  let registerSeq = 0
  async function register(username: string) {
    const payload = JSON.stringify({ username, password: 'secret123' })
    const res: any = {
      headers: {}, statusCode: 0, body: '',
      setHeader() {}, writeHead(c: number) { this.statusCode = c },
      end(b?: Buffer | string) { if (b) this.body += b.toString() },
    }
    registerSeq += 1
    const req: any = {
      headers: { host: cfg.baseDomain, 'content-type': 'application/json' },
      url: '/api/register', method: 'POST',
      socket: { remoteAddress: `10.0.0.${registerSeq}` },
      on(ev: string, cb: (a?: unknown) => void) {
        if (ev === 'data') setImmediate(() => cb(Buffer.from(payload)))
        if (ev === 'end') setImmediate(() => cb())
        return this
      },
    }
    const handled = await handleApiRequest(req, res, db, cfg)
    return { handled, status: res.statusCode, json: res.body ? JSON.parse(res.body) : null }
  }

  test('clean username becomes the first key space_id (URL-readable)', async () => {
    const r = await register('vanityuser')
    expect(r.status).toBe(200)
    expect(r.json.space_id).toBe('vanityuser')
  })

  test('underscore username is sanitized into the space_id', async () => {
    const r = await register('amy_park')
    expect(r.status).toBe(200)
    expect(r.json.space_id).toBe('amy-park')
  })

  test('username whose space_id is already claimed by another key falls back to random', async () => {
    // Someone (CLI / another key) already owns 'takenname' as a space_id.
    createToken(db, {
      slug: 'k-cli', space_id: 'takenname', token_hash: hashToken(generateTokenSecret()),
      label: null, status: 'active', quota_deployments: 10, quota_bytes: 1024 * 1024,
    })
    const r = await register('takenname')
    expect(r.status).toBe(200) // registration never blocked
    expect(r.json.space_id).not.toBe('takenname')
    expect(r.json.space_id).toMatch(/^[a-z0-9]{4,20}$/)
  })

  test('too-short username falls back to random', async () => {
    const r = await register('abc')
    expect(r.status).toBe(200)
    expect(r.json.space_id).not.toBe('abc')
    expect(r.json.space_id).toMatch(/^[a-z0-9]{4,20}$/)
  })

  test('reserved username falls back to random', async () => {
    const r = await register('admin')
    expect(r.status).toBe(200)
    expect(r.json.space_id).not.toBe('admin')
  })
})
