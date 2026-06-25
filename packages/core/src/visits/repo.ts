import type { Database } from 'better-sqlite3'
import { randomUUID } from 'node:crypto'

const nanoid = () => randomUUID()
import { pageId as derivePageId } from '../db/ids'
import { canonicalize, isTrackable } from './canonical'
import type { ParentKind, Visit, VisitTrigger } from '../db/types'

export interface UpsertPageInput {
  url: string
  title?: string | null
  faviconBlob?: Buffer | null
}

export interface OpenVisitInput {
  pageId: string
  tabSessionId: string
  parentVisitId: string | null
  parentKind: ParentKind
  sessionId: string | null
  trigger: VisitTrigger | null
  wasIncognito: boolean
  at?: number
}

export interface QueueVisitInput {
  pageId: string
  parentVisitId: string | null
  parentKind: ParentKind
  trigger: VisitTrigger | null
}

export interface QueueVisitResult {
  visit: Visit
  /** True if an existing queued row was returned instead of creating a new one. */
  deduped: boolean
}

export interface UpsertPageResult {
  pageId: string
  canonicalUrl: string
  domain: string
  wasNew: boolean
}

/** All mutations for the visits/pages domain. Returns ids so callers can emit events. */
export class VisitRepo {
  constructor(private db: Database) {}

  /** True while the DB connection is still open. Used as a guard during shutdown
   * — Electron tears down WebContents AFTER 'before-quit', so detachTab events
   * keep firing while the db is being closed; mutations no-op rather than throw. */
  private get isOpen(): boolean {
    return this.db.open
  }

  /** Returns null if URL is untrackable (about:blank, chrome://, etc.). */
  upsertPage(input: UpsertPageInput): UpsertPageResult | null {
    if (!this.isOpen) return null
    if (!isTrackable(input.url)) return null
    let canonical
    try {
      canonical = canonicalize(input.url)
    } catch {
      return null
    }
    const now = Date.now()

    const existing = this.db
      .prepare('SELECT id FROM pages WHERE canonical_url = ?')
      .get(canonical.canonicalUrl) as { id: string } | undefined

    if (existing) {
      this.db
        .prepare(
          `UPDATE pages
           SET last_seen_at = ?, updated_at = ?,
               title = COALESCE(?, title),
               favicon_blob = COALESCE(?, favicon_blob)
           WHERE id = ?`,
        )
        .run(now, now, input.title ?? null, input.faviconBlob ?? null, existing.id)
      return {
        pageId: existing.id,
        canonicalUrl: canonical.canonicalUrl,
        domain: canonical.domain,
        wasNew: false,
      }
    }

    // Deterministic id so the same URL collapses to one row across devices.
    const id = derivePageId(canonical.canonicalUrl)
    this.db
      .prepare(
        `INSERT INTO pages
         (id, canonical_url, domain, title, favicon_blob, first_seen_at, last_seen_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        canonical.canonicalUrl,
        canonical.domain,
        input.title ?? null,
        input.faviconBlob ?? null,
        now,
        now,
        now,
      )
    return {
      pageId: id,
      canonicalUrl: canonical.canonicalUrl,
      domain: canonical.domain,
      wasNew: true,
    }
  }

  openVisit(input: OpenVisitInput): Visit {
    if (!this.isOpen) throw new Error('VisitRepo.openVisit: db closed')
    const id = nanoid()
    const at = input.at ?? Date.now()
    this.db
      .prepare(
        `INSERT INTO visits
         (id, page_id, tab_session_id, parent_visit_id, parent_kind, session_id,
          opened_at, dwell_ms, trigger, was_incognito, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      )
      .run(
        id,
        input.pageId,
        input.tabSessionId,
        input.parentVisitId,
        input.parentKind,
        input.sessionId,
        at,
        input.trigger,
        input.wasIncognito ? 1 : 0,
        at,
      )

    this.db
      .prepare(
        `UPDATE pages SET visit_count = visit_count + 1, last_seen_at = ?, updated_at = ? WHERE id = ?`,
      )
      .run(at, at, input.pageId)

    return this.getVisit(id)!
  }

  closeVisit(visitId: string, dwellAccum: number, at: number = Date.now()): void {
    if (!this.isOpen) return
    const tx = this.db.transaction(() => {
      const row = this.db
        .prepare('SELECT page_id, dwell_ms FROM visits WHERE id = ?')
        .get(visitId) as { page_id: string; dwell_ms: number } | undefined
      if (!row) return
      const newDwell = row.dwell_ms + dwellAccum
      // Guard against double-close (navigate + tab-destroyed both fire
      // closeVisit). The visits row is filtered on closed_at IS NULL so
      // it only updates once; the page dwell increment must only apply
      // when that visit update actually changed a row — otherwise the
      // page's total dwell silently doubles every duplicate-close.
      const result = this.db
        .prepare(
          `UPDATE visits SET closed_at = ?, dwell_ms = ?, updated_at = ? WHERE id = ? AND closed_at IS NULL`,
        )
        .run(at, newDwell, at, visitId)
      if (result.changes === 0) return
      this.db
        .prepare(
          `UPDATE pages SET total_dwell_ms = total_dwell_ms + ?, updated_at = ? WHERE id = ?`,
        )
        .run(dwellAccum, at, row.page_id)
    })
    tx()
  }

  /** Commit accumulated dwell mid-visit (e.g., when tab loses focus) without closing. */
  flushDwell(visitId: string, dwellAccum: number, at: number = Date.now()): void {
    if (!this.isOpen) return
    if (dwellAccum <= 0) return
    const tx = this.db.transaction(() => {
      const row = this.db.prepare('SELECT page_id FROM visits WHERE id = ?').get(visitId) as
        | { page_id: string }
        | undefined
      if (!row) return
      this.db
        .prepare('UPDATE visits SET dwell_ms = dwell_ms + ?, updated_at = ? WHERE id = ?')
        .run(dwellAccum, at, visitId)
      this.db
        .prepare(
          `UPDATE pages SET total_dwell_ms = total_dwell_ms + ?, updated_at = ? WHERE id = ?`,
        )
        .run(dwellAccum, at, row.page_id)
    })
    tx()
  }

  getVisit(id: string): Visit | null {
    const row = this.db.prepare('SELECT * FROM visits WHERE id = ?').get(id) as Visit | undefined
    return row ?? null
  }

  getActiveVisits(): Visit[] {
    return this.db
      .prepare(
        'SELECT * FROM visits WHERE closed_at IS NULL AND deleted_at IS NULL AND is_queued = 0 ORDER BY opened_at',
      )
      .all() as Visit[]
  }

  getQueuedVisits(): Visit[] {
    return this.db
      .prepare(
        'SELECT * FROM visits WHERE is_queued = 1 AND deleted_at IS NULL ORDER BY opened_at DESC',
      )
      .all() as Visit[]
  }

  /**
   * Create a queued visit for a page the user wants to read later. If an
   * undeleted queued row already exists for the same page, returns that one
   * with `deduped: true` so we don't accumulate duplicates when the user
   * right-clicks the same link twice.
   */
  queueVisit(input: QueueVisitInput): QueueVisitResult {
    if (!this.isOpen) throw new Error('VisitRepo.queueVisit: db closed')
    const existing = this.db
      .prepare(
        'SELECT id FROM visits WHERE page_id = ? AND is_queued = 1 AND deleted_at IS NULL LIMIT 1',
      )
      .get(input.pageId) as { id: string } | undefined
    if (existing) {
      return { visit: this.getVisit(existing.id)!, deduped: true }
    }
    const id = nanoid()
    const at = Date.now()
    this.db
      .prepare(
        `INSERT INTO visits
         (id, page_id, tab_session_id, parent_visit_id, parent_kind, session_id,
          opened_at, dwell_ms, trigger, was_incognito, updated_at, is_queued)
         VALUES (?, ?, '', ?, ?, NULL, ?, 0, ?, 0, ?, 1)`,
      )
      .run(id, input.pageId, input.parentVisitId, input.parentKind, at, input.trigger, at)
    return { visit: this.getVisit(id)!, deduped: false }
  }

  /**
   * Soft-delete a queued visit. Used both when the user explicitly dismisses
   * a queued item AND when one is promoted to an active visit (the promotion
   * opens a fresh active row; the queue marker is no longer needed).
   * Returns true if a row was updated.
   */
  dequeueVisit(visitId: string): boolean {
    if (!this.isOpen) return false
    const at = Date.now()
    const r = this.db
      .prepare(
        'UPDATE visits SET deleted_at = ?, updated_at = ? WHERE id = ? AND is_queued = 1 AND deleted_at IS NULL',
      )
      .run(at, at, visitId)
    return r.changes > 0
  }

  /** Persist a captured thumbnail; prunes oldest beyond `keep`. */
  insertThumbnail(pageId: string, webpBlob: Buffer, keep = 5): void {
    if (!this.isOpen) return
    const now = Date.now()
    const id = randomUUID()
    const tx = this.db.transaction(() => {
      this.db
        .prepare('INSERT INTO thumbnails(id, page_id, captured_at, webp_blob) VALUES (?, ?, ?, ?)')
        .run(id, pageId, now, webpBlob)
      // Prune all but the most recent `keep` per page.
      this.db
        .prepare(
          `DELETE FROM thumbnails
           WHERE page_id = ?
             AND id NOT IN (
               SELECT id FROM thumbnails WHERE page_id = ? ORDER BY captured_at DESC LIMIT ?
             )`,
        )
        .run(pageId, pageId, keep)
    })
    tx()
  }

  /** Most recent thumbnail for a page, or null. */
  getLatestThumbnail(pageId: string): { captured_at: number; webp_blob: Buffer } | null {
    if (!this.isOpen) return null
    const row = this.db
      .prepare(
        'SELECT captured_at, webp_blob FROM thumbnails WHERE page_id = ? ORDER BY captured_at DESC LIMIT 1',
      )
      .get(pageId) as { captured_at: number; webp_blob: Buffer } | undefined
    return row ?? null
  }

  updatePageMeta(
    pageId: string,
    fields: Partial<
      Pick<
        import('../db/types').Page,
        | 'title'
        | 'favicon_blob'
        | 'scraped_at'
        | 'meta_description'
        | 'og_data_json'
        | 'scraped_text'
      >
    >,
  ): void {
    if (!this.isOpen) return
    const now = Date.now()
    const sets: string[] = []
    const values: unknown[] = []
    for (const [k, v] of Object.entries(fields)) {
      sets.push(`${k} = ?`)
      values.push(v)
    }
    if (sets.length === 0) return
    sets.push('updated_at = ?')
    values.push(now, pageId)
    this.db.prepare(`UPDATE pages SET ${sets.join(', ')} WHERE id = ?`).run(...values)
  }
}
