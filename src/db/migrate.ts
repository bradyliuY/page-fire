import Database from 'better-sqlite3'
import { readFileSync, mkdirSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))

export function openDb(dbPath: string): Database.Database {
  mkdirSync(dirname(dbPath), { recursive: true })
  const db = new Database(dbPath)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  const schema = readFileSync(join(__dirname, 'schema.sql'), 'utf8')
  // Execute each statement individually (SQLite driver doesn't support multi-statement exec by default in strict mode)
  const statements = schema
    .split(';')
    .map(s => s.trim())
    .filter(s => s.length > 0 && !s.startsWith('--'))
  for (const stmt of statements) {
    try {
      db.prepare(stmt).run()
    } catch {
      // PRAGMA statements return info, not rows — ignore errors from those
    }
  }

  // Column migrations — safe to run on existing DBs (errors mean column already exists)
  const colMigrations = [
    'ALTER TABLE deployments ADD COLUMN spa INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE deployments ADD COLUMN views INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE deployments ADD COLUMN author TEXT',
    'ALTER TABLE tokens ADD COLUMN token_enc TEXT',
    'ALTER TABLE tokens ADD COLUMN user_id TEXT',
    'ALTER TABLE tokens ADD COLUMN wechat_app_id TEXT',
    'ALTER TABLE deployments ADD COLUMN og_image TEXT',
    'ALTER TABLE deployments ADD COLUMN description TEXT',
    'ALTER TABLE deployments ADD COLUMN content_security_policy TEXT',
    'ALTER TABLE custom_domains ADD COLUMN verification_token TEXT',
    'ALTER TABLE custom_domains ADD COLUMN last_check_at INTEGER',
    'ALTER TABLE custom_domains ADD COLUMN txt_status TEXT',
    'ALTER TABLE custom_domains ADD COLUMN txt_error_code TEXT',
  ]
  for (const stmt of colMigrations) {
    try { db.prepare(stmt).run() } catch { /* column already exists */ }
  }

  return db
}
