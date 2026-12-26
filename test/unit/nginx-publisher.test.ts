import { describe, test, expect, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { NginxPublisher, structuralCheck, runCommandTemplate } from '../../src/domains/nginx-publisher.js'
import { renderDomainConf, renderHttpConf } from '../../src/domains/nginx-template.js'

const HOST = 'site.customer.example'

let root: string
let confDir: string
let certDir: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pf-nginx-'))
  confDir = join(root, 'conf')
  certDir = join(root, 'certs')
  mkdirSync(join(certDir, HOST), { recursive: true })
  writeFileSync(join(certDir, HOST, 'fullchain.pem'), 'CERT')
  writeFileSync(join(certDir, HOST, 'privkey.pem'), 'KEY')
})

// Built lazily so confDir points at the current test's temp dir.
const noCmds = () => ({ confDir })
const runStub = (failOn: string) => async (template: string) => ({
  code: template.startsWith(failOn) ? 1 : 0, stdout: '', stderr: template.startsWith(failOn) ? 'stub failure' : '',
})

const conf = () => renderDomainConf(HOST, {
  certDir, acmeWebroot: join(root, 'webroot'), upstreamHost: '127.0.0.1', upstreamPort: 4000,
})

describe('structuralCheck', () => {
  test('accepts a well-formed config whose certs exist', () => {
    const p = join(confDir, 'c.conf')
    mkdirSync(confDir, { recursive: true })
    writeFileSync(p, conf())
    expect(structuralCheck(HOST, p, certDir)).toBeNull()
  })

  test('rejects missing cert files', () => {
    rmSync(join(certDir, HOST, 'fullchain.pem'))
    const p = join(confDir, 'c.conf')
    mkdirSync(confDir, { recursive: true })
    writeFileSync(p, conf())
    expect(structuralCheck(HOST, p, certDir)).toMatch(/not found/)
  })

  test('accepts a config rendered with an nginx-side path view (container mount)', () => {
    // The conf text embeds nginx's own view of the cert dir (e.g. a container
    // mount path that differs from the host path this process writes to);
    // the existence guarantee is on the host certDir keyed by hostname.
    const p = join(confDir, 'c.conf')
    mkdirSync(confDir, { recursive: true })
    writeFileSync(p, renderDomainConf(HOST, {
      certDir: '/etc/nginx-view/pagefire/certs', acmeWebroot: '/etc/nginx-view/pagefire/webroot',
      upstreamHost: '127.0.0.1', upstreamPort: 4000,
    }))
    expect(structuralCheck(HOST, p, certDir)).toBeNull()
  })

  test('rejects a cert path under a different hostname', () => {
    const p = join(confDir, 'c.conf')
    mkdirSync(confDir, { recursive: true })
    writeFileSync(p, 'server { server_name ' + HOST + '; ssl_certificate ' +
      join(certDir, 'other.example', 'fullchain.pem') + '; ssl_certificate_key ' +
      join(certDir, 'other.example', 'privkey.pem') + '; }')
    expect(structuralCheck(HOST, p, certDir)).toMatch(/outside domain cert dir/)
  })

  test('accepts the ACME-only pre-issuance block (no cert exists yet)', () => {
    // Phase 1 of issuance: the pure :80 ACME block is published BEFORE the
    // certificate exists so LE's HTTP-01 validator reaches the webroot.
    const p = join(confDir, 'c.conf')
    mkdirSync(confDir, { recursive: true })
    writeFileSync(p, renderHttpConf(HOST, {
      certDir, acmeWebroot: join(root, 'webroot'), upstreamHost: '127.0.0.1', upstreamPort: 4000,
    }))
    expect(readFileSync(p, 'utf8')).not.toContain('ssl_certificate')
    expect(structuralCheck(HOST, p, certDir)).toBeNull()
  })

  test('still rejects a config that has neither a cert nor the ACME challenge shape', () => {
    const p = join(confDir, 'c.conf')
    mkdirSync(confDir, { recursive: true })
    writeFileSync(p, 'server { server_name ' + HOST + '; return 404; }')
    expect(structuralCheck(HOST, p, certDir)).toMatch(/missing ssl_certificate/)
  })

  test('rejects unbalanced braces and wrong server_name', () => {
    mkdirSync(confDir, { recursive: true })
    const p = join(confDir, 'c.conf')
    writeFileSync(p, 'server { server_name ' + HOST + '; location / { }')
    expect(structuralCheck(HOST, p, certDir)).toMatch(/braces/)
    writeFileSync(p, 'server { server_name other.example; } ')
    expect(structuralCheck(HOST, p, certDir)).toMatch(/server_name/)
  })
})

describe('NginxPublisher.publish', () => {
  test('writes the config atomically (staging dir empty afterwards)', async () => {
    const pub = new NginxPublisher(noCmds())
    await pub.publish(HOST, conf(), certDir)
    expect(existsSync(join(confDir, HOST + '.conf'))).toBe(true)
    expect(existsSync(join(confDir, '.staging', HOST + '.conf'))).toBe(false)
  })

  test('check failure leaves the live tree untouched', async () => {
    mkdirSync(confDir, { recursive: true })
    writeFileSync(join(confDir, HOST + '.conf'), 'PREVIOUS')
    const pub = new NginxPublisher({ ...noCmds(), checkCmd: 'nginx -t', runCommand: runStub('nginx') })
    await expect(pub.publish(HOST, conf(), certDir)).rejects.toThrow(/check command failed/)
    expect(readFileSync(join(confDir, HOST + '.conf'), 'utf8')).toBe('PREVIOUS')
  })

  test('reload failure rolls back to the previous config and reloads again', async () => {
    mkdirSync(confDir, { recursive: true })
    writeFileSync(join(confDir, HOST + '.conf'), 'PREVIOUS')
    const calls: string[] = []
    const pub = new NginxPublisher({
      ...noCmds(),
      reloadCmd: 'nginx -s reload',
      runCommand: async (template) => {
        calls.push(template)
        // first reload (post-swap) fails; the rollback reload succeeds
        return { code: calls.length === 1 ? 1 : 0, stdout: '', stderr: 'stub' }
      },
    })
    await expect(pub.publish(HOST, conf(), certDir)).rejects.toThrow(/reload failed/)
    expect(readFileSync(join(confDir, HOST + '.conf'), 'utf8')).toBe('PREVIOUS')
    expect(calls.length).toBe(2) // failed reload + rollback reload
  })

  test('first publish with reload failure removes the file (nothing to roll back to)', async () => {
    const pub = new NginxPublisher({
      ...noCmds(),
      reloadCmd: 'nginx -s reload',
      runCommand: async () => ({ code: 1, stdout: '', stderr: 'stub' }),
    })
    await expect(pub.publish(HOST, conf(), certDir)).rejects.toThrow()
    expect(existsSync(join(confDir, HOST + '.conf'))).toBe(false)
  })

  test('serializes concurrent publishes — both land, last content wins', async () => {
    const pub = new NginxPublisher(noCmds())
    // Both variants are structurally valid configs (must pass the built-in
    // check), distinguishable by a marker comment.
    const variant = (marker: string) => conf() + `# variant ${marker}\n`
    const a = pub.publish(HOST, variant('A'), certDir)
    const b = pub.publish(HOST, variant('B'), certDir)
    await Promise.all([a, b])
    expect(readFileSync(join(confDir, HOST + '.conf'), 'utf8')).toContain('variant B')
  })
})

describe('NginxPublisher.remove', () => {
  test('removes the config and reports', async () => {
    const pub = new NginxPublisher(noCmds())
    await pub.publish(HOST, conf(), certDir)
    const r = await pub.remove(HOST)
    expect(existsSync(join(confDir, HOST + '.conf'))).toBe(false)
    expect(r.reloaded).toBe(false) // no reload command configured
  })

  test('failed reload restores the file', async () => {
    let calls = 0
    const pub = new NginxPublisher({
      ...noCmds(),
      reloadCmd: 'nginx -s reload',
      runCommand: async () => ({ code: ++calls === 1 ? 0 : 1, stdout: '', stderr: 'stub' }), // publish reload ok, remove reload fails
    })
    await pub.publish(HOST, conf(), certDir)
    await expect(pub.remove(HOST)).rejects.toThrow(/reload failed/)
    expect(existsSync(join(confDir, HOST + '.conf'))).toBe(true)
  })

  test('remove of a never-published domain is a no-op', async () => {
    const pub = new NginxPublisher(noCmds())
    await pub.remove(HOST)
    expect(existsSync(join(confDir, HOST + '.conf'))).toBe(false)
  })
})

describe('runCommandTemplate', () => {
  test('splits the template and substitutes {conf}', async () => {
    // Use node itself as the command so the test runs everywhere.
    const r = await runCommandTemplate('node -e console.log("{conf}")', { conf: 'HELLO' })
    expect(r.code).toBe(0)
    expect(r.stdout.trim()).toBe('HELLO')
  })
})
