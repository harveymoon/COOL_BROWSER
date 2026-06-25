const assert = require('assert')
const os = require('os')
const path = require('path')
const fs = require('fs')
const Database = require('better-sqlite3')
const { extensionPath } = require('@vlcn.io/crsqlite')
const { MIGRATIONS } = require('../dist/db/migration-list')
const { runMigrations } = require('../dist/db/migrations')

// Build a database at schema v4 (pre-m0005), seeded with data, exactly as it
// would exist on disk before the CRR migration ships.
function seedV4() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cool-mig-'))
  const file = path.join(dir, 'cool.db')
  const db = new Database(file)
  db.loadExtension(extensionPath)
  db.pragma('foreign_keys = ON')
  db.exec(`CREATE TABLE _migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)`)
  for (const m of MIGRATIONS) {
    if (m.name.startsWith('0005')) break
    db.exec(m.sql)
    db.prepare('INSERT INTO _migrations(name, applied_at) VALUES (?, ?)').run(m.name, 1)
  }
  // Seed: a page, a visit referencing it, a tag + page_tag, a userscript.
  const now = 1700000000000
  db.prepare(
    `INSERT INTO pages (id, canonical_url, domain, first_seen_at, last_seen_at, updated_at)
     VALUES ('pg1','https://example.com/','example.com',?,?,?)`,
  ).run(now, now, now)
  db.prepare(
    `INSERT INTO visits (id, page_id, tab_session_id, parent_kind, opened_at, updated_at)
     VALUES ('v1','pg1','ts1','root',?,?)`,
  ).run(now, now)
  db.prepare(`INSERT INTO tags (id, name, updated_at) VALUES ('tg1','research',?)`).run(now)
  db.prepare(`INSERT INTO page_tags (page_id, tag_id, added_at) VALUES ('pg1','tg1',?)`).run(now)
  db.prepare(
    `INSERT INTO userscripts (id, source, created_at, updated_at)
     VALUES ('us1','// ==UserScript==',?,?)`,
  ).run(now, now)
  db.close()
  return file
}

function open(file) {
  const db = new Database(file)
  db.loadExtension(extensionPath)
  db.pragma('foreign_keys = ON')
  return db
}

describe('m0005 CRR migration', () => {
  it('preserves data, drops UNIQUE, promotes tables to CRRs', () => {
    const file = seedV4()
    const db = open(file)
    try {
      const res = runMigrations(db)
      assert.ok(res.applied.includes('0005_crr'), 'm0005 applied')

      // Data preserved.
      assert.strictEqual(
        db.prepare('SELECT canonical_url FROM pages WHERE id = ?').pluck().get('pg1'),
        'https://example.com/',
      )
      assert.strictEqual(db.prepare('SELECT count(*) FROM visits').pluck().get(), 1)
      assert.strictEqual(
        db.prepare('SELECT name FROM tags WHERE id = ?').pluck().get('tg1'),
        'research',
      )
      assert.strictEqual(db.prepare('SELECT count(*) FROM page_tags').pluck().get(), 1)
      assert.strictEqual(db.prepare('SELECT count(*) FROM userscripts').pluck().get(), 1)

      // Schema version bumped.
      assert.strictEqual(
        db.prepare("SELECT value FROM kv WHERE key='schema_version'").pluck().get(),
        '5',
      )

      // FK integrity intact after the rebuild.
      assert.strictEqual(db.pragma('foreign_key_check').length, 0)

      // UNIQUE on canonical_url is gone (a second row with the same URL now
      // inserts without error — uniqueness is enforced in app code instead).
      assert.doesNotThrow(() => {
        db.prepare(
          `INSERT INTO pages (id, canonical_url, domain, first_seen_at, last_seen_at, updated_at)
           VALUES ('pg2','https://example.com/','example.com',1,1,1)`,
        ).run()
      }, 'duplicate canonical_url allowed at the DB layer')

      // Tables are CRRs: a write shows up in crsql_changes tagged by table.
      const tables = new Set(
        db
          .prepare('SELECT DISTINCT "table" FROM crsql_changes')
          .all()
          .map((r) => r.table),
      )
      for (const t of ['pages', 'visits', 'tags', 'page_tags', 'userscripts']) {
        assert.ok(tables.has(t), `${t} is a CRR (present in crsql_changes)`)
      }
    } finally {
      db.prepare('SELECT crsql_finalize()').get()
      db.close()
    }
  })

  it('writes a pre-migration backup snapshot', () => {
    const file = seedV4()
    assert.ok(
      fs.existsSync(`${file}.pre-0005_crr.bak`) === false,
      'no backup before migration runs',
    )
    const db = open(file)
    try {
      runMigrations(db)
      assert.ok(
        fs.existsSync(`${file}.pre-0005_crr.bak`),
        'backup snapshot written before applying m0005',
      )
    } finally {
      db.prepare('SELECT crsql_finalize()').get()
      db.close()
    }
  })
})
