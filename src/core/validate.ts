import { resolve, extname, normalize } from 'path'

export const ALLOWED_EXTENSIONS = new Set([
  '.html', '.htm', '.css', '.js', '.mjs',
  '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.ico', '.avif',
  '.woff', '.woff2', '.ttf', '.eot',
  '.json', '.txt', '.md', '.xml', '.pdf', '.map', '.csv',
  '.wasm', '.webmanifest',
  '.mp4', '.webm',
  '.pptx', '.ppt', '.ppsx', '.pps', '.potx',
])

export class ValidationError extends Error {
  constructor(public code: string, message: string) {
    super(message)
    this.name = 'ValidationError'
  }
}

/**
 * True when `..` appears as a whole path segment (real traversal), false when
 * it is merely part of a filename — Turbopack emits chunk names like
 * "0lrc8o_4..x9b.js" that a substring check would wrongly reject.
 */
export function pathHasDotDotSegment(p: string): boolean {
  return p.split(/[\\/]/).includes('..')
}

export function validatePath(filePath: string, deployRoot: string): string {
  if (!filePath || filePath.startsWith('/') || pathHasDotDotSegment(filePath)) {
    throw new ValidationError('PATH_TRAVERSAL', `Invalid path: ${filePath}`)
  }
  const normalized = normalize(filePath).replace(/\\/g, '/')
  // NOTE: no startsWith('..') here — exact `..` segments are already rejected
  // above, and filenames like "..hidden.txt" are legal. The resolve()
  // containment check below is the real escape guard.
  if (normalized.startsWith('/')) {
    throw new ValidationError('PATH_TRAVERSAL', `Path escapes root: ${filePath}`)
  }
  const full = resolve(deployRoot, normalized)
  if (!full.startsWith(resolve(deployRoot))) {
    throw new ValidationError('PATH_TRAVERSAL', `Path escapes deployment root: ${filePath}`)
  }
  return full
}

export function validateExtension(filename: string): void {
  const ext = extname(filename).toLowerCase()
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new ValidationError('FORBIDDEN_EXTENSION', `File extension not allowed: ${ext}`)
  }
}

export function validateFileSize(bytes: number, limit: number, fileName?: string): void {
  if (bytes > limit) {
    const label = fileName ? `"${fileName}"` : '文件'
    throw new ValidationError(
      'FILE_TOO_LARGE',
      `${label} ${(bytes / 1024 / 1024).toFixed(1)} MB，超过 ${(limit / 1024 / 1024).toFixed(0)} MB 上限。`,
    )
  }
}

const MAX_CSP_LENGTH = 2000

export function validateContentSecurityPolicy(csp: string | null | undefined): void {
  if (csp == null) return
  const trimmed = csp.trim()
  if (!trimmed) return
  if (trimmed.length > MAX_CSP_LENGTH) {
    throw new ValidationError('INVALID_CSP', `Content-Security-Policy 超过 ${MAX_CSP_LENGTH} 字符上限`)
  }
  // Control characters are invalid in HTTP header values and would make
  // res.setHeader throw ERR_INVALID_CHAR → 500. Reject them at publish time.
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new ValidationError('INVALID_CSP', 'Content-Security-Policy 不能包含控制字符（换行/制表/NUL 等）')
  }
}

const SPACE_ID_RE = /^[a-z0-9][a-z0-9-]{2,18}[a-z0-9]$/
export const SPACE_ID_RESERVED = new Set([
  'www', 'api', 'mcp', 'admin', 'root', 'mail', 'ftp', 'smtp', 'imap',
  'pop', 'ns1', 'ns2', 'cdn', 'git', 'static', 'assets', 'media',
  'app', 'web', 'docs', 'help', 'support', 'status', 'dashboard',
])

// Custom deployment id (site alias). No hyphen so the router's `<did>-<space_id>`
// split stays unambiguous. Random dids are [a-z0-9]{6}; custom ones share the charset.
const DID_RE = /^[a-z0-9]{3,32}$/

export function validateCustomDid(did: string): void {
  if (!DID_RE.test(did)) {
    throw new ValidationError(
      'INVALID_DID',
      'did 须 3–32 位，仅 [a-z0-9]（不含连字符）',
    )
  }
}

export function validateCustomSpaceId(id: string): void {
  if (!SPACE_ID_RE.test(id)) {
    throw new ValidationError(
      'INVALID_SPACE_ID',
      'space_id must be 4–20 chars, only [a-z0-9-], cannot start/end with "-"',
    )
  }
  if (id.includes('--')) {
    throw new ValidationError('INVALID_SPACE_ID', 'space_id cannot contain consecutive hyphens "--"')
  }
  if (SPACE_ID_RESERVED.has(id)) {
    throw new ValidationError('INVALID_SPACE_ID', `"${id}" is a reserved name`)
  }
}

/**
 * Vanity default for a new account's first key: the username as space_id.
 * Usernames allow underscores and leading/trailing hyphens that space_ids
 * forbid, so the value is sanitized first; null when nothing usable remains
 * (too short, reserved, malformed) — callers fall back to a random id.
 */
export function vanitySpaceIdFromUsername(username: string): string | null {
  const s = username
    .toLowerCase()
    .replace(/_/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
  if (!s) return null
  try {
    validateCustomSpaceId(s)
  } catch {
    return null
  }
  return s
}
