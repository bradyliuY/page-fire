import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { resolveSiteIcon } from '../../src/http/favicon.js'

const ORIGIN = 'https://site.example'
let root: string
let dir: string
const svg = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h8v8z"/></svg>'

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pf-icon-'))
  dir = join(root, 'site')
  mkdirSync(dir)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function html(content: string) {
  writeFileSync(join(dir, 'index.html'), `<html><head>${content}</head></html>`)
}

describe('site icon discovery', () => {
  it('normalizes origin casing and default ports before resolving local references', () => {
    writeFileSync(join(dir, 'brand.svg'), svg)
    html('<link rel="icon" href="/brand.svg">')
    expect(resolveSiteIcon(dir, 'https://SITE.example:443')).toEqual({ kind: 'file', path: join(dir, 'brand.svg') })
  })

  it('resolves relative links against base href and decodes HTML entities and URL paths', () => {
    mkdirSync(join(dir, 'brand'))
    writeFileSync(join(dir, 'brand', 'our icon.svg'), svg)
    html(`<base href="/brand/"><link href='our%20icon.svg?v=1&amp;x=2' rel='shortcut ICON'>`)
    expect(resolveSiteIcon(dir, ORIGIN)).toEqual({ kind: 'file', path: join(dir, 'brand', 'our icon.svg') })
  })

  it('skips missing declarations and prefers ordinary icons over touch icons', () => {
    writeFileSync(join(dir, 'touch.png'), 'touch')
    writeFileSync(join(dir, 'actual.svg'), svg)
    html('<link rel="apple-touch-icon" href="/touch.png"><link rel="icon" href="/missing.png"><link rel="icon" href="/actual.svg">')
    expect(resolveSiteIcon(dir, ORIGIN)).toEqual({ kind: 'file', path: join(dir, 'actual.svg') })
  })

  it('uses a touch icon when it is the only site declaration', () => {
    writeFileSync(join(dir, 'touch.png'), 'touch')
    html('<link rel="apple-touch-icon" href="/touch.png">')
    expect(resolveSiteIcon(dir, ORIGIN)).toEqual({ kind: 'file', path: join(dir, 'touch.png') })
  })

  it('does not treat mask icons, comments, or script text as favicon declarations', () => {
    html('<!-- <link rel="icon" href="https://wrong.example/a.png"> --><script>var s=\'<link rel="icon" href="https://wrong.example/b.png">\'</script><link rel="mask-icon" href="https://wrong.example/c.svg">')
    expect(resolveSiteIcon(dir, ORIGIN)).toBeNull()
  })

  it('supports base64 inline images with the actual MIME type', () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aCioAAAAASUVORK5CYII=', 'base64')
    html(`<link rel="icon" href="data:image/png;base64,${png.toString('base64')}">`)
    expect(resolveSiteIcon(dir, ORIGIN)).toEqual({ kind: 'inline', type: 'image/png', body: png })
  })

  it('sanitizes active content from inline SVGs', () => {
    const unsafe = svg.replace('</svg>', '<script>alert(1)</script><foreignObject><p>bad</p></foreignObject></svg>').replace('<svg ', '<svg onload="alert(1)" ')
    html(`<link rel="icon" href="data:image/svg+xml;base64,${Buffer.from(unsafe).toString('base64')}">`)
    const icon = resolveSiteIcon(dir, ORIGIN)
    expect(icon?.kind).toBe('inline')
    if (icon?.kind !== 'inline') throw new Error('Expected inline icon')
    expect(icon.body.toString()).toContain('<path')
    expect(icon.body.toString()).not.toMatch(/script|foreignObject|onload|alert/)
  })

  it.each([
    'data:image/svg+xml,%ZZ',
    'data:image/svg+xml,not-an-svg',
    'data:text/html,%3Cscript%3Ealert(1)%3C/script%3E',
    'file:///etc/icon.png',
    'javascript:alert(1)',
    'https://user:password@cdn.example/icon.png',
    '/%00.png',
    '/%2e%2e%2foutside.png',
    '/%5c..%5coutside.png',
    '/index.html',
  ])('rejects invalid or unsafe declarations: %s', href => {
    writeFileSync(join(root, 'outside.png'), 'outside')
    html(`<link rel="icon" href="${href}">`)
    expect(resolveSiteIcon(dir, ORIGIN)).toBeNull()
  })

  it('does not serve icon files through directory symlinks outside the deployment', () => {
    const outside = join(root, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'icon.png'), 'private')
    symlinkSync(outside, join(dir, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
    html('<link rel="icon" href="/linked/icon.png">')
    expect(resolveSiteIcon(dir, ORIGIN)).toBeNull()
  })

  it('ignores oversized inline declarations', () => {
    html(`<link rel="icon" href="data:image/png;base64,${Buffer.alloc(256 * 1024 + 1).toString('base64')}">`)
    expect(resolveSiteIcon(dir, ORIGIN)).toBeNull()
  })

  it('redirects protocol-relative external declarations with the correct scheme', () => {
    html('<link rel="icon" href="//cdn.example/icon.svg">')
    expect(resolveSiteIcon(dir, ORIGIN)).toEqual({ kind: 'redirect', url: 'https://cdn.example/icon.svg' })
  })

  it('rechecks local files after deletion and falls back to the next available site icon', () => {
    writeFileSync(join(dir, 'brand.svg'), svg)
    writeFileSync(join(dir, 'favicon.png'), 'backup')
    html('<link rel="icon" href="/brand.svg">')
    expect(resolveSiteIcon(dir, ORIGIN)).toEqual({ kind: 'file', path: join(dir, 'brand.svg') })
    rmSync(join(dir, 'brand.svg'))
    expect(resolveSiteIcon(dir, ORIGIN)).toEqual({ kind: 'file', path: join(dir, 'favicon.png') })
  })
})
