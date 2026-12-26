// Per-domain nginx server blocks. nginx stays the TLS terminator and passes
// the original Host through untouched — PageFire does the hostname →
// deployment mapping. One file per domain under PAGEFIRE_NGINX_CONF_DIR so a
// domain's config can be added/removed without touching shared files.
//
// Renderers are pure functions: given a validated hostname they produce the
// exact text that will be staged, checked, then atomically published.

import { join } from 'path'

export interface DomainConfOpts {
  /** Directory holding <hostname>/fullchain.pem + privkey.pem. */
  certDir: string
  /** ACME HTTP-01 webroot for this (or all) domains. */
  acmeWebroot: string
  /** Where PageFire's static HTTP server listens. */
  upstreamHost: string
  upstreamPort: number
}

const SERVER_NAME = (hostname: string) => hostname // hostname is validated ASCII by validateCustomHostname

/**
 * The 80-side block: serves ACME challenges straight from the webroot and
 * redirects everything else to HTTPS. Challenge requests never reach PageFire,
 * so they bypass every site-level access gate by construction.
 */
export function renderHttpConf(hostname: string, opts: DomainConfOpts): string {
  return `# PageFire managed — custom domain ${hostname} (HTTP/ACME + redirect)
server {
    listen 80;
    server_name ${SERVER_NAME(hostname)};

    location ^~ /.well-known/acme-challenge/ {
        root ${opts.acmeWebroot};
        default_type "text/plain";
    }

    location / {
        return 301 https://$host$request_uri;
    }
}
`
}

/**
 * The 443-side block: TLS with this domain's own certificate, proxy to the
 * static server with Host preserved so PageFire routes by the custom domain.
 */
export function renderHttpsConf(hostname: string, opts: DomainConfOpts): string {
  const certDir = join(opts.certDir, hostname)
  return `# PageFire managed — custom domain ${hostname} (HTTPS)
server {
    listen 443 ssl;
    http2 on;
    server_name ${SERVER_NAME(hostname)};

    ssl_certificate ${join(certDir, 'fullchain.pem')};
    ssl_certificate_key ${join(certDir, 'privkey.pem')};

    location / {
        proxy_pass http://${opts.upstreamHost}:${opts.upstreamPort};
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
    }
}
`
}

/** The full per-domain file (both blocks) — what gets staged and published. */
export function renderDomainConf(hostname: string, opts: DomainConfOpts): string {
  return renderHttpConf(hostname, opts) + '\n' + renderHttpsConf(hostname, opts)
}
