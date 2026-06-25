const assert = require('assert')
const os = require('os')
const path = require('path')
const fs = require('fs')
const { Db } = require('../dist/db')

function tmpDb() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cool-db-')), 'cool.db')
  return new Db({ file })
}

// Make an arbitrary table a CRR so we can exercise the sync primitives without
// depending on the app schema (which becomes CRR in migration m0005).
function crrTable(db) {
  db.handle.exec('CREATE TABLE IF NOT EXISTS note (id TEXT PRIMARY KEY NOT NULL, body TEXT)')
  db.handle.exec("SELECT crsql_as_crr('note')")
}

describe('Db cr-sqlite integration', () => {
  it('loads the extension and exposes a stable site id + db version', () => {
    const db = tmpDb()
    try {
      const site = db.siteId()
      assert.match(site, /^[0-9a-f]+$/, 'site id is hex')
      assert.strictEqual(db.siteId(), site, 'site id is stable across calls')
      assert.strictEqual(db.dbVersion(), 0, 'fresh db starts at version 0')
    } finally {
      db.close()
    }
  })

  it('converges two replicas via changesSince / applyChanges', () => {
    const a = tmpDb()
    const b = tmpDb()
    try {
      crrTable(a)
      crrTable(b)
      a.handle.prepare("INSERT INTO note VALUES ('x', 'from-a')").run()
      b.handle.prepare("INSERT INTO note VALUES ('y', 'from-b')").run()

      // Exchange both directions, excluding each peer's own origin site.
      const aChanges = a.changesSince(0, b.siteId())
      const bChanges = b.changesSince(0, a.siteId())
      b.applyChanges(aChanges)
      a.applyChanges(bChanges)

      const dump = (db) =>
        JSON.stringify(db.handle.prepare('SELECT id, body FROM note ORDER BY id').all())
      assert.strictEqual(dump(a), dump(b), 'replicas converged')
      assert.strictEqual(
        dump(a),
        JSON.stringify([
          { id: 'x', body: 'from-a' },
          { id: 'y', body: 'from-b' },
        ]),
      )
    } finally {
      a.close()
      b.close()
    }
  })

  it('resolves a concurrent edit to the same row deterministically (LWW)', () => {
    const a = tmpDb()
    const b = tmpDb()
    try {
      crrTable(a)
      crrTable(b)
      // Both create the same row id, then both sync. Column-level LWW picks one.
      a.handle.prepare("INSERT INTO note VALUES ('k', 'a-wins?')").run()
      b.handle.prepare("INSERT INTO note VALUES ('k', 'b-wins?')").run()
      b.applyChanges(a.changesSince(0, b.siteId()))
      a.applyChanges(b.changesSince(0, a.siteId()))
      const dump = (db) =>
        JSON.stringify(db.handle.prepare('SELECT id, body FROM note ORDER BY id').all())
      assert.strictEqual(dump(a), dump(b), 'both sides agree after conflict')
      assert.strictEqual(
        db_rows(a),
        1,
        'concurrent same-id insert collapses to one row (not duplicated)',
      )
    } finally {
      a.close()
      b.close()
    }
  })
})

function db_rows(db) {
  return db.handle.prepare('SELECT count(*) FROM note').pluck().get()
}
