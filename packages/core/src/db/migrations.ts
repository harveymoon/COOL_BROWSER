import type { Database } from 'better-sqlite3'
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

  const applied: string[] = []
  const alreadyApplied: string[] = []

  for (const m of MIGRATIONS) {
    if (already.has(m.name)) {
      alreadyApplied.push(m.name)
      continue
    }
    const tx = db.transaction(() => {
      db.exec(m.sql)
      db.prepare('INSERT INTO _migrations(name, applied_at) VALUES (?, ?)').run(m.name, Date.now())
    })
    tx()
    applied.push(m.name)
  }

  return { applied, alreadyApplied }
}
