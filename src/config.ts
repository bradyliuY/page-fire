import { readFileSync } from 'fs'
import { join } from 'path'

function loadEnv() {
  try {
    const raw = readFileSync(join(process.cwd(), '.env'), 'utf8')
    for (const line of raw.split('\n')) {
      const [k, ...v] = line.split('=')
      if (k && !process.env[k]) process.env[k] = v.join('=').trim()
    }
  } catch { /* .env optional */ }
}
loadEnv()

export interface Config {
  db: string
  sites: string
  httpHost: string
  httpPort: number
  mcpPort: number
  baseDomain: string
  baseDomains: string[]  // all accepted domains; [0] === baseDomain
  rateLimit: number
  tokenEncKey: string   // 32-byte hex for AES-256-GCM token encryption
  requireInvite: boolean // if true, registration requires a valid invite code
  wechatSignApi?: string // WeChat JS-SDK signature API endpoint (e.g. https://domain.com/api/jssdk-signature)
  // ── Custom domains + managed TLS (see docs/plans/custom-domain-and-managed-tls.md) ──
  customDomainsEnabled: boolean   // master feature flag (PAGEFIRE_CUSTOM_DOMAINS)
  customDomainTarget: string      // CNAME target users must point at; default `custom.<baseDomain>`
  certDir: string                 // per-domain certs: certDir/<hostname>/{fullchain,privkey}.pem
  acmeWebroot: string             // HTTP-01 challenge webroot nginx serves on port 80
  certExecutor: 'dry-run' | 'acme'
  acmeCa: string                  // acme.sh --server alias (letsencrypt | letsencrypt_test | …)
  acmeHome?: string               // acme.sh ACME_HOME
  nginxConfDir: string            // where per-domain nginx server blocks are published
  nginxCheckCmd?: string          // operator template, e.g. "docker exec <nginx-container> nginx -t"; {conf} = confDir
  nginxReloadCmd?: string         // operator template, e.g. "docker exec <nginx-container> nginx -s reload"
  // Paths as embedded in the generated nginx conf — nginx's own view of the
  // shared dirs. Equal to certDir/acmeWebroot unless nginx reads them through
  // a different mount path (e.g. containerized nginx).
  nginxCertDir?: string
  nginxAcmeWebroot?: string
  certRenewDays: number           // renew when a cert expires within this many days
  mcpConfigDownload: boolean      // dashboard "download mcp.json" (set PAGEFIRE_MCP_CONFIG_DOWNLOAD=false to disable)
}

// Parse PAGEFIRE_BASE_DOMAIN — a single domain or a comma-separated list.
// First entry is the primary domain used for generated URLs; all entries are
// accepted by the router. Lowercased, deduped, order preserved.
export function parseBaseDomains(raw: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of raw.split(',')) {
    const d = part.trim().toLowerCase()
    if (d && !seen.has(d)) {
      seen.add(d)
      out.push(d)
    }
  }
  return out
}

const baseDomains = parseBaseDomains(process.env.PAGEFIRE_BASE_DOMAIN ?? 'localhost')
const primaryBaseDomain = baseDomains[0] ?? 'localhost'

// Trim helper: env values with quotes that some editors add.
const envStr = (name: string): string => {
  const v = process.env[name]
  return v ? v.trim().replace(/^["']|["']$/g, '') : ''
}

// Cert executor: fail loud at boot rather than silently falling back to
// dry-run — a typo here would issue placeholder certificates in production.
const certExecutorRaw = envStr('PAGEFIRE_CERT_EXECUTOR')
if (certExecutorRaw && certExecutorRaw !== 'dry-run' && certExecutorRaw !== 'acme') {
  throw new Error(`PAGEFIRE_CERT_EXECUTOR 必须是 "dry-run" 或 "acme"，当前为 "${certExecutorRaw}"`)
}

// Boolean opt-outs are recognized case-insensitively across the common
// conventions; anything else fails at boot — a silent no-op here would keep
// serving decrypted tokens on an instance the operator believes disabled.
function envFlag(name: string, defaultOn: boolean): boolean {
  const v = envStr(name).toLowerCase()
  if (!v) return defaultOn
  if (['true', '1', 'yes', 'on'].includes(v)) return true
  if (['false', '0', 'no', 'off'].includes(v)) return false
  throw new Error(`${name} 只接受 true/false（或 1/0、yes/no、on/off），当前为 "${v}"`)
}

export const config: Config = {
  db: process.env.PAGEFIRE_DB ?? './dev-data/pagefire.db',
  sites: process.env.PAGEFIRE_SITES ?? './dev-data/sites',
  httpHost: process.env.PAGEFIRE_HTTP_HOST ?? '127.0.0.1',
  httpPort: parseInt(process.env.PAGEFIRE_HTTP_PORT ?? '4000'),
  mcpPort: parseInt(process.env.PAGEFIRE_MCP_PORT ?? '4100'),
  baseDomain: primaryBaseDomain,
  baseDomains: baseDomains.length ? baseDomains : ['localhost'],
  // Requests per token per 60s (see src/mcp/rate-limit.ts).
  rateLimit: parseInt(process.env.PAGEFIRE_RATE_LIMIT ?? '20'),
  tokenEncKey: process.env.PAGEFIRE_TOKEN_ENC_KEY ?? '0'.repeat(64), // must be overridden in production
  requireInvite: process.env.PAGEFIRE_REQUIRE_INVITE === 'true',
  wechatSignApi: process.env.WECHAT_SIGN_API || undefined,
  customDomainsEnabled: envStr('PAGEFIRE_CUSTOM_DOMAINS') === 'true',
  customDomainTarget: envStr('PAGEFIRE_CUSTOM_DOMAIN_TARGET') || `custom.${primaryBaseDomain}`,
  certDir: envStr('PAGEFIRE_CERT_DIR') || './dev-data/certs',
  acmeWebroot: envStr('PAGEFIRE_ACME_WEBROOT') || './dev-data/acme-webroot',
  certExecutor: certExecutorRaw === 'acme' ? 'acme' : 'dry-run',
  acmeCa: envStr('PAGEFIRE_ACME_CA') || 'letsencrypt',
  acmeHome: envStr('PAGEFIRE_ACME_HOME') || undefined,
  nginxConfDir: envStr('PAGEFIRE_NGINX_CONF_DIR') || './dev-data/nginx-conf',
  nginxCheckCmd: envStr('PAGEFIRE_NGINX_CHECK_CMD') || undefined,
  nginxReloadCmd: envStr('PAGEFIRE_NGINX_RELOAD_CMD') || undefined,
  nginxCertDir: envStr('PAGEFIRE_NGINX_CERT_DIR') || undefined,
  nginxAcmeWebroot: envStr('PAGEFIRE_NGINX_ACME_WEBROOT') || undefined,
  certRenewDays: parseInt(envStr('PAGEFIRE_CERT_RENEW_DAYS') || '30'),
  // On by default: the session holder can already exercise a token via the
  // playground, so the download adds convenience, not privilege.
  mcpConfigDownload: envFlag('PAGEFIRE_MCP_CONFIG_DOWNLOAD', true),
}
