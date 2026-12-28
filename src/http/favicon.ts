import { readFileSync, realpathSync, statSync } from 'fs'
import { extname, isAbsolute, relative, resolve } from 'path'
import { JSDOM } from 'jsdom'
import { sanitizeSvg } from '../core/svg.js'

export type SiteIcon =
  | { kind: 'file'; path: string }
  | { kind: 'inline'; body: Buffer; type: string }
  | { kind: 'redirect'; url: string }

const IMAGE_TYPES: Record<string, string> = {
  '.ico': 'image/x-icon', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif',
}
const STANDARD_ICONS = ['favicon.ico', 'favicon.svg', 'favicon.png', 'favicon-32.png', 'favicon-64.png', 'apple-touch-icon.png']
const MAX_INLINE_BYTES = 256 * 1024
const MAX_CACHE_BYTES = 4 * 1024 * 1024

// Cache only parsed declarations, not icon contents. Redeploys invalidate via
// index.html's stat; local files are checked again on every request.
const declarations = new Map<string, { version: string; base: string | null; hrefs: string[]; bytes: number }>()
let cachedBytes = 0

function readDeclarations(dir: string): { base: string | null; hrefs: string[] } {
  const path = resolve(dir, 'index.html')
  try {
    const stat = statSync(path)
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return { base: null, hrefs: [] }
    const version = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`
    const cached = declarations.get(path)
    if (cached?.version === version) return cached
    // Fragment parsing is inert: no scripts run and no resources are fetched.
    const doc = JSDOM.fragment(readFileSync(path, 'utf8'))
    const links = [...doc.querySelectorAll('link[href]')]
    const icons = links.filter(link => (link.getAttribute('rel') ?? '').toLowerCase().split(/\s+/).includes('icon'))
    const touchIcons = links.filter(link => (link.getAttribute('rel') ?? '').toLowerCase().split(/\s+/).includes('apple-touch-icon'))
    const value = {
      version,
      base: doc.querySelector('base[href]')?.getAttribute('href') ?? null,
      hrefs: [...icons, ...touchIcons].map(link => link.getAttribute('href')!.trim()).filter(Boolean),
      bytes: 0,
    }
    value.bytes = Buffer.byteLength(value.base ?? '', 'utf16le')
      + value.hrefs.reduce((sum, href) => sum + Buffer.byteLength(href, 'utf16le'), 0)
    cachedBytes -= cached?.bytes ?? 0
    declarations.set(path, value)
    cachedBytes += value.bytes
    while (declarations.size > 64 || cachedBytes > MAX_CACHE_BYTES) {
      const oldest = declarations.keys().next().value!
      cachedBytes -= declarations.get(oldest)!.bytes
      declarations.delete(oldest)
    }
    return value
  } catch { return { base: null, hrefs: [] } }
}

function localIcon(dir: string, pathname: string): SiteIcon | null {
  try {
    const decoded = decodeURIComponent(pathname)
    if (decoded.includes('\0') || decoded.includes('\\')) return null
    const root = realpathSync(dir)
    const path = realpathSync(resolve(root, '.' + decoded))
    const rel = relative(root, path)
    if (rel === '..' || rel.startsWith('..\\') || rel.startsWith('../') || isAbsolute(rel)) return null
    if (!IMAGE_TYPES[extname(path).toLowerCase()] || !statSync(path).isFile()) return null
    return { kind: 'file', path }
  } catch { return null }
}

function inlineIcon(href: string): SiteIcon | null {
  // A favicon can be a data URI, including an inline SVG.
  // Decode it into a real image response; browsers don't reliably follow data redirects.
  if (href.length > MAX_INLINE_BYTES * 4) return null
  const match = /^data:(image\/(?:svg\+xml|png|x-icon|vnd\.microsoft\.icon|jpeg|gif|webp|avif))((?:;[^,]*)?),(.*)$/is.exec(href)
  if (!match) return null
  try {
    let body = /;base64(?:;|$)/i.test(match[2])
      ? Buffer.from(decodeURIComponent(match[3]), 'base64')
      : Buffer.from(decodeURIComponent(match[3]), 'utf8')
    if (!body.length || body.length > MAX_INLINE_BYTES) return null
    const type = match[1].toLowerCase()
    if (type === 'image/svg+xml') {
      const clean = sanitizeSvg(body.toString('utf8'))
      if (!clean || !/<svg\b/i.test(clean)) return null
      body = Buffer.from(clean)
    }
    return { kind: 'inline', body, type }
  } catch { return null }
}

/** Resolve an absent favicon alias using this deployment only. Never fetch URLs server-side. */
export function resolveSiteIcon(dir: string, origin: string): SiteIcon | null {
  origin = new URL(origin).origin
  const { base, hrefs } = readDeclarations(dir)
  let baseUrl = origin + '/'
  try { if (base) baseUrl = new URL(base, baseUrl).href } catch { /* use site root */ }
  for (const href of hrefs) {
    if (/^data:/i.test(href)) {
      const icon = inlineIcon(href)
      if (icon) return icon
      continue
    }
    try {
      const url = new URL(href, baseUrl)
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) continue
      if (url.origin !== origin) return { kind: 'redirect', url: url.href }
      // Resolve local references directly, avoiding redirects back to missing
      // /favicon.ico aliases (and hence redirect loops / SPA HTML responses).
      const icon = localIcon(dir, url.pathname)
      if (icon) return icon
    } catch { /* malformed or missing icon: try the next declaration */ }
  }
  for (const name of STANDARD_ICONS) {
    const icon = localIcon(dir, '/' + name)
    if (icon) return icon
  }
  return null
}
