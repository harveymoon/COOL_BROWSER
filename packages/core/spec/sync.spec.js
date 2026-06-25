const assert = require('assert')
const os = require('os')
const path = require('path')
const fs = require('fs')
const { Db } = require('../dist/db')
const { VisitRepo } = require('../dist/visits/repo')
const { SyncEngine } = require('../dist/sync/engine')
const { getDeviceId } = require('../dist/sync/device')
const { dedupePagesByCanonical, recomputePageCounters } = require('../dist/db/recanonicalize')

function tmpDb() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cool-sync-')), 'cool.db')
  return new Db({ file })
}

// In-process transport wrapping another engine, so we can drive sync without HTTP.
function peerFor(db, label) {
  const engine = new SyncEngine(db.handle)
  const deviceId = getDeviceId(db.handle)
  return {
    label,
    async hello() {
      return engine.hello(deviceId)
    },
    async changes(since, excludeSiteId) {
      return engine.serveChanges(since, excludeSiteId)
    },
  }
}

function openVisit(repo, pageId) {
  return repo.openVisit({
    pageId,
    tabSessionId: 'ts',
    parentVisitId: null,
    parentKind: null,
    sessionId: null,
    trigger: null,
    wasIncognito: false,
  })
}

const pageIds = (db) =>
  JSON.stringify(
    db.handle.prepare('SELECT id, canonical_url FROM pages ORDER BY canonical_url').all(),
  )

describe('SyncEngine', () => {
  it('converges two replicas with real graph data (bidirectional pull)', async () => {
    const a = tmpDb()
    const b = tmpDb()
    try {
      const ra = new VisitRepo(a.handle)
      const rb = new VisitRepo(b.handle)
      const ea = new SyncEngine(a.handle)
      const eb = new SyncEngine(b.handle)

      const pa = ra.upsertPage({ url: 'https://alpha.example/' })
      openVisit(ra, pa.pageId)
      const pb = rb.upsertPage({ url: 'https://beta.example/' })
      openVisit(rb, pb.pageId)

      await ea.pull(peerFor(b, 'b'))
      await eb.pull(peerFor(a, 'a'))

      assert.strictEqual(pageIds(a), pageIds(b), 'page sets converged')
      assert.strictEqual(a.handle.prepare('SELECT count(*) FROM pages').pluck().get(), 2)
      assert.strictEqual(a.handle.prepare('SELECT count(*) FROM visits').pluck().get(), 2)
    } finally {
      a.close()
      b.close()
    }
  })

  it('recomputes counters as the true total across merged visits', async () => {
    const a = tmpDb()
    const b = tmpDb()
    try {
      const ra = new VisitRepo(a.handle)
      const rb = new VisitRepo(b.handle)
      const ea = new SyncEngine(a.handle)
      const eb = new SyncEngine(b.handle)

      // Both devices visit the SAME url -> deterministic id -> same page row.
      const url = 'https://shared.example/'
      const pa = ra.upsertPage({ url })
      openVisit(ra, pa.pageId)
      openVisit(ra, pa.pageId) // 2 visits on A
      const pb = rb.upsertPage({ url })
      openVisit(rb, pb.pageId)
      openVisit(rb, pb.pageId)
      openVisit(rb, pb.pageId) // 3 visits on B
      assert.strictEqual(pa.pageId, pb.pageId, 'same URL yields same deterministic id')

      await ea.pull(peerFor(b, 'b'))
      await eb.pull(peerFor(a, 'a'))

      // One page row, 5 visits total, visit_count recomputed to 5 on both.
      for (const db of [a, b]) {
        assert.strictEqual(db.handle.prepare('SELECT count(*) FROM pages').pluck().get(), 1)
        assert.strictEqual(db.handle.prepare('SELECT count(*) FROM visits').pluck().get(), 5)
        assert.strictEqual(
          db.handle.prepare('SELECT visit_count FROM pages WHERE id = ?').pluck().get(pa.pageId),
          5,
          'visit_count is the true cross-device total',
        )
      }
    } finally {
      a.close()
      b.close()
    }
  })

  it('propagates transitively across three devices (A->B, B->C)', async () => {
    const a = tmpDb()
    const b = tmpDb()
    const c = tmpDb()
    try {
      const ra = new VisitRepo(a.handle)
      const ea = new SyncEngine(a.handle)
      const eb = new SyncEngine(b.handle)
      const ec = new SyncEngine(c.handle)

      const pa = ra.upsertPage({ url: 'https://gamma.example/' })
      openVisit(ra, pa.pageId)

      // A and C never talk directly; data flows A -> B -> C.
      await eb.pull(peerFor(a, 'a'))
      await ec.pull(peerFor(b, 'b'))

      assert.strictEqual(
        c.handle.prepare('SELECT canonical_url FROM pages WHERE id = ?').pluck().get(pa.pageId),
        'https://gamma.example/',
        'C received A’s page transitively via B',
      )
    } finally {
      a.close()
      b.close()
      c.close()
    }
  })

  it('dedupes pages that share a canonical_url (legacy random ids)', () => {
    const a = tmpDb()
    try {
      const now = Date.now()
      const ins = a.handle.prepare(
        `INSERT INTO pages (id, canonical_url, domain, first_seen_at, last_seen_at, updated_at, visit_count)
         VALUES (?, 'https://dup.example/', 'dup.example', ?, ?, ?, ?)`,
      )
      ins.run('legacy-1', now, now, now, 1)
      ins.run('legacy-2', now + 1, now + 1, now + 1, 1)
      a.handle
        .prepare(
          `INSERT INTO visits (id, page_id, tab_session_id, parent_kind, opened_at, updated_at)
           VALUES ('v-leg','legacy-2','ts','root',?,?)`,
        )
        .run(now, now)

      const merged = dedupePagesByCanonical(a.handle)
      assert.strictEqual(merged, 1, 'one duplicate merged')

      const live = a.handle
        .prepare('SELECT id FROM pages WHERE canonical_url = ? AND deleted_at IS NULL')
        .all('https://dup.example/')
      assert.strictEqual(live.length, 1, 'one surviving page')
      assert.strictEqual(live[0].id, 'legacy-1', 'earliest-seen row survives')
      // The visit moved to the survivor.
      assert.strictEqual(
        a.handle.prepare('SELECT page_id FROM visits WHERE id = ?').pluck().get('v-leg'),
        'legacy-1',
      )
      recomputePageCounters(a.handle)
      assert.strictEqual(
        a.handle.prepare('SELECT visit_count FROM pages WHERE id = ?').pluck().get('legacy-1'),
        1,
      )
    } finally {
      a.close()
    }
  })
})
