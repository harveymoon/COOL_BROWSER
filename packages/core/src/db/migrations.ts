import type { Database } from 'better-sqlite3'
import { existsSync } from 'node:fs'
import { MIGRATIONS } from './migration-list'

export function runMigrations(db: Database): { applied: string[]; alreadyApplied: string[] } {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      name        TEXT PRIMARY KEY,
      applied_at  INTEGER NOT NULL
    )
  `)

  const already = new Set(
    db
      .prepare('SELECT name FROM _migrations')
      .all()
      .map((r: any) => r.name as string),
  )

  const pending = MIGRATIONS.filter((m) => !already.has(m.name))

  // Safety net: snapshot the DB before applying any pending migration. Several
  // migrations (m0005's table rebuild especially) are destructive; a consistent
  // single-file backup means a failed/partial migration is recoverable. One-time
  // only — once everything is applied there are no pending migrations to gate.
  if (pending.length > 0) backupBeforeMigrate(db, pending[pending.length - 1].name)

  const applied: string[] = []
  const alreadyApplied: string[] = [...already]

  for (const m of pending) {
    if (m.run) {
      // Imperative migration manages its own transactions (e.g. it toggles
      // PRAGMA foreign_keys, which can't change inside a transaction).
      m.run(db)
      db.prepare('INSERT INTO _migrations(name, applied_at) VALUES (?, ?)').run(m.name, Date.now())
    } else {
      const sql = m.sql ?? ''
      const tx = db.transaction(() => {
        db.exec(sql)
        db.prepare('INSERT INTO _migrations(name, applied_at) VALUES (?, ?)').run(
          m.name,
          Date.now(),
        )
      })
      tx()
    }
    applied.push(m.name)
  }

  return { applied, alreadyApplied }
}

/** VACUUM INTO a consistent snapshot next to the DB. Skips in-memory DBs and
 * never overwrites an existing snapshot for the same target migration. */
function backupBeforeMigrate(db: Database, targetMigration: string): void {
  const file = db.name
  if (!file || file === ':memory:' || file === '') return
  if (!existsSync(file)) return // brand-new DB — nothing to lose
  const dest = `${file}.pre-${targetMigration}.bak`
  if (existsSync(dest)) return
  try {
    // Single-quote escaping for the SQL string literal.
    db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`)
    console.log(`[cool/db] pre-migration backup written: ${dest}`)
  } catch (err) {
    console.warn('[cool/db] pre-migration backup failed (continuing):', err)
  }
}
