import { describe, it, expect } from 'vitest'
import { renderHome } from '../../src/http/home.js'
import { renderDashboard } from '../../src/http/dashboard.js'
import { renderLoginPage } from '../../src/http/login.js'
import { renderPlayground } from '../../src/http/playground.js'

// tsc never looks inside template literals, and no test executes the pages'
// inline <script> blocks — so a broken script ships silently: the HTML renders,
// there is no compile error, and every behaviour on the page is simply dead.
// Real incident: dashboard.en interpolated an English i18n string containing an
// apostrophe ("Here's") raw into a single-quoted JS string; the whole script
// failed to parse and the English dashboard was non-functional, while zh
// (no apostrophe) kept working so local development never noticed.
//
// This guard renders each page in every language and parse-checks each bare
// <script> block. Parse-only: new Function compiles the code without running
// it, so no browser globals are needed.

const PAGES: [string, () => string][] = [
  ['home.zh', () => renderHome('guard.invalid', false, 'zh')],
  ['home.en', () => renderHome('guard.invalid', true, 'en')],
  ['dashboard.zh', () => renderDashboard('guard.invalid', 'zh')],
  ['dashboard.en', () => renderDashboard('guard.invalid', 'en')],
  // The mcpDownload=false branch changes both the modal markup and the
  // emitted script (MCP_DL const) — parse it too, or a future template
  // break could ship green on default renders and break disabled instances.
  ['dashboard.zh.no-mcp-download', () => renderDashboard('guard.invalid', 'zh', false)],
  ['dashboard.en.no-mcp-download', () => renderDashboard('guard.invalid', 'en', false)],
  ['login', () => renderLoginPage()],
  ['playground.zh', () => renderPlayground('guard.invalid', 'zh')],
  ['playground.en', () => renderPlayground('guard.invalid', 'en')],
]

describe('inline <script> parse guard (rendered pages)', () => {
  for (const [name, render] of PAGES) {
    it(`parses: ${name}`, () => {
      const html = render()
      // Only bare <script> blocks hold JS; <script type="application/ld+json">
      // is data and must not be parsed as code.
      const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1])
      expect(scripts.length, 'no bare <script> found — page structure changed?').toBeGreaterThan(0)
      for (const [i, code] of scripts.entries()) {
        expect(() => new Function(code), `script #${i} fails to parse`).not.toThrow()
      }
    })
  }
})
