import type { Database } from 'better-sqlite3'
import { canonicalize } from '../visits/canonical'

/**
 * The latest version of the canonicalization algorithm. Bump this whenever
 * `canonicalize()` in visits/canonical.ts changes (added a new tracking param,
 * normalized trailing slash, etc.). At startup we compare against
 * kv['canonicalization_version']; if it's behind we sweep every page through
 * the new canonicalizer and merge duplicates.
 *
 * History:
 *   1 — initial (utm/gclid stripped, hash dropped, params sorted)
 *   2 — adds steam `snr`, normalizes trailing slash on non-root paths
 *   3 — per-host tracking params: ra.co `p` (referrer source marker)
 *   4 — whole-host collapse for SPAs: calendar.google.com → origin only
 *   5 — adds accounts.google.com to collapse list (OAuth flow noise)
 */
export const CANONICALIZATION_VERSION = 5

interface PageMin {
  id: string
  canonical_url: string
  visit_count: number
  total_dwell_ms: number
  starred: number
  last_seen_at: number
  first_seen_at: number
}

/**
 * Re-canonicalize all pages and merge any that collide. Idempotent. Skips
 * when stored version >= CANONICALIZATION_VERSION.
 */
export function maybeRecanonicalize(db: Database): {
  ran: boolean
  scanned: number
  renamed: number
  merged: number
} {
  const row = db.prepare("SELECT value FROM kv WHERE key = 'canonicalization_version'").get() as
    | { value: string }
    | undefined
  const stored = row ? Number(row.value) : 1
  if (stored >= CANONICALIZATION_VERSION) {
    return { ran: false, scanned: 0, renamed: 0, merged: 0 }
  }

  let scanned = 0
  let renamed = 0
  let merged = 0

  const pages = db
    .prepare(
      'SELECT id, canonical_url, visit_count, total_dwell_ms, starred, last_seen_at, first_seen_at FROM pages WHERE deleted_at IS NULL',
    )
    .all() as PageMin[]

  const tx = db.transaction(() => {
    for (const p of pages) {
      scanned++
      let newCanonical: string
      try {
        newCanonical = canonicalize(p.canonical_url).canonicalUrl
      } catch {
        continue
      }
      if (newCanonical === p.canonical_url) continue

      const existing = db
        .prepare(
          'SELECT id, visit_count, total_dwell_ms, starred, last_seen_at, first_seen_at FROM pages WHERE canonical_url = ? AND deleted_at IS NULL',
        )
        .get(newCanonical) as PageMin | undefined

      if (!existing) {
        // No conflict — just rename in place.
        db.prepare('UPDATE pages SET canonical_url = ?, updated_at = ? WHERE id = ?').run(
          newCanonical,
          Date.now(),
          p.id,
        )
        renamed++
        continue
      }
      if (existing.id === p.id) continue

      mergePageInto(db, p.id, existing.id)
      merged++
    }

    db.prepare(
      "INSERT INTO kv(key, value) VALUES ('canonicalization_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(String(CANONICALIZATION_VERSION))
  })
  tx()

  return { ran: true, scanned, renamed, merged }
}

/**
 * Merge page `source` into page `target`: re-point visits, fold in tags /
 * thumbnails / semantic rows, roll up stats, then soft-delete the source.
 * Shared by canonicalization sweeps and post-sync dedupe. Caller wraps in a
 * transaction when batching.
 */
export function mergePageInto(db: Database, source: string, target: string): void {
  if (source === target) return
  const now = Date.now()

  db.prepare('UPDATE visits SET page_id = ?, updated_at = ? WHERE page_id = ?').run(
    target,
    now,
    source,
  )

  // Move tags, ignoring conflicts.
  db.prepare(
    'INSERT OR IGNORE INTO page_tags (page_id, tag_id, added_at) SELECT ?, tag_id, added_at FROM page_tags WHERE page_id = ?',
  ).run(target, source)
  db.prepare('DELETE FROM page_tags WHERE page_id = ?').run(source)

  // Move thumbnails (local-only table, not synced).
  db.prepare('UPDATE thumbnails SET page_id = ? WHERE page_id = ?').run(target, source)

  // Move semantic data. page_embeddings + page_topics are PK on page_id, so we
  // can only adopt the source row when the target doesn't already have one.
  db.prepare(
    'INSERT OR IGNORE INTO page_embeddings (page_id, model, dim, vector, indexed_at) SELECT ?, model, dim, vector, indexed_at FROM page_embeddings WHERE page_id = ?',
  ).run(target, source)
  db.prepare('DELETE FROM page_embeddings WHERE page_id = ?').run(source)
  db.prepare(
    'INSERT OR IGNORE INTO page_topics (page_id, topic_id, score, updated_at) SELECT ?, topic_id, score, updated_at FROM page_topics WHERE page_id = ?',
  ).run(target, source)
  db.prepare('DELETE FROM page_topics WHERE page_id = ?').run(source)

  // Roll up identity stats onto the target (counters are recomputed separately).
  db.prepare(
    `UPDATE pages SET
       starred = MAX(starred, (SELECT starred FROM pages WHERE id = ?)),
       last_seen_at = MAX(last_seen_at, (SELECT last_seen_at FROM pages WHERE id = ?)),
       first_seen_at = MIN(first_seen_at, (SELECT first_seen_at FROM pages WHERE id = ?)),
       title = COALESCE(title, (SELECT title FROM pages WHERE id = ?)),
       updated_at = ?
     WHERE id = ?`,
  ).run(source, source, source, source, now, target)

  // Soft-delete the loser.
  db.prepare('UPDATE pages SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, source)
}

/**
 * Collapse any pages that share a canonical_url into a single row. With
 * deterministic page ids this is rare (same URL → same id → CRDT merges
 * automatically), but legacy random-id rows from before m0005, or rows created
 * on two devices before the deterministic-id change, can still collide after a
 * sync. Keeps the earliest-seen row as the survivor. Returns merge count.
 */
export function dedupePagesByCanonical(db: Database): number {
  const dups = db
    .prepare(
      `SELECT canonical_url FROM pages
       WHERE deleted_at IS NULL
       GROUP BY canonical_url HAVING COUNT(*) > 1`,
    )
    .all() as Array<{ canonical_url: string }>
  if (dups.length === 0) return 0

  let merged = 0
  const tx = db.transaction(() => {
    for (const { canonical_url } of dups) {
      const rows = db
        .prepare(
          `SELECT id FROM pages WHERE canonical_url = ? AND deleted_at IS NULL
           ORDER BY first_seen_at ASC, id ASC`,
        )
        .all(canonical_url) as Array<{ id: string }>
      const target = rows[0].id
      for (const { id } of rows.slice(1)) {
        mergePageInto(db, id, target)
        merged++
      }
    }
  })
  tx()
  return merged
}

/**
 * Recompute the cached counter columns (`visit_count`, `total_dwell_ms`) on
 * pages from the authoritative `visits` rows. These columns live on a CRR but
 * must never be trusted from a peer (LWW on a counter loses concurrent
 * increments) — every device derives them locally from the merged visit set,
 * so all devices converge to the same correct totals. The WHERE guard skips
 * rows whose values are already correct, avoiding needless CRDT churn.
 */
export function recomputePageCounters(db: Database): number {
  const res = db
    .prepare(
      `UPDATE pages SET
         visit_count = calc.vc,
         total_dwell_ms = calc.td
       FROM (
         SELECT p.id AS id,
           (SELECT COUNT(*) FROM visits v
             WHERE v.page_id = p.id AND v.deleted_at IS NULL AND v.is_queued = 0) AS vc,
           (SELECT COALESCE(SUM(v.dwell_ms), 0) FROM visits v
             WHERE v.page_id = p.id AND v.deleted_at IS NULL) AS td
         FROM pages p WHERE p.deleted_at IS NULL
       ) AS calc
       WHERE pages.id = calc.id
         AND (pages.visit_count != calc.vc OR pages.total_dwell_ms != calc.td)`,
    )
    .run()
  return res.changes
}
