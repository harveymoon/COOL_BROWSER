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

      // Merge p (source) into existing (target). Target wins for identity;
      // accumulate stats and migrate child rows.
      const target = existing.id
      const source = p.id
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

      // Move thumbnails.
      db.prepare('UPDATE thumbnails SET page_id = ? WHERE page_id = ?').run(target, source)

      // Move semantic data. page_embeddings + page_topics PK on page_id, so
      // we can only adopt the source row when the target doesn't already
      // have one; otherwise drop the loser's. Either way the source's
      // vector is at least as stale as the target's (target is the row we
      // kept), so picking target's row when both exist is safe.
      db.prepare(
        'INSERT OR IGNORE INTO page_embeddings (page_id, model, dim, vector, indexed_at) SELECT ?, model, dim, vector, indexed_at FROM page_embeddings WHERE page_id = ?',
      ).run(target, source)
      db.prepare('DELETE FROM page_embeddings WHERE page_id = ?').run(source)
      db.prepare(
        'INSERT OR IGNORE INTO page_topics (page_id, topic_id, score, updated_at) SELECT ?, topic_id, score, updated_at FROM page_topics WHERE page_id = ?',
      ).run(target, source)
      db.prepare('DELETE FROM page_topics WHERE page_id = ?').run(source)

      // Roll up stats.
      db.prepare(
        `UPDATE pages SET
           visit_count = visit_count + ?,
           total_dwell_ms = total_dwell_ms + ?,
           starred = MAX(starred, ?),
           last_seen_at = MAX(last_seen_at, ?),
           first_seen_at = MIN(first_seen_at, ?),
           updated_at = ?
         WHERE id = ?`,
      ).run(
        p.visit_count,
        p.total_dwell_ms,
        p.starred,
        p.last_seen_at,
        p.first_seen_at,
        now,
        target,
      )

      // Soft-delete the loser.
      db.prepare('UPDATE pages SET deleted_at = ?, updated_at = ? WHERE id = ?').run(
        now,
        now,
        source,
      )
      merged++
    }

    db.prepare(
      "INSERT INTO kv(key, value) VALUES ('canonicalization_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(String(CANONICALIZATION_VERSION))
  })
  tx()

  return { ran: true, scanned, renamed, merged }
}
