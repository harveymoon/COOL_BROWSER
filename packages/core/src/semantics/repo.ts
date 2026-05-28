import type { Database } from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { bufferToVector, vectorToBuffer } from './similarity'

const nanoid = () => randomUUID()

export interface PageEmbeddingRow {
  pageId: string
  model: string
  dim: number
  vector: Float32Array
  indexedAt: number
}

export interface TopicRow {
  id: string
  label: string | null
  centroid: Float32Array
  pageCount: number
  updatedAt: number
}

export interface PageTopicRow {
  pageId: string
  topicId: string
  score: number
}

/**
 * SQLite-backed storage for the semantic layer. Three tables:
 *   page_embeddings — per-page Float32Array vectors
 *   topics          — k-means cluster centroids + derived labels
 *   page_topics     — page → primary topic assignment
 *
 * Embeddings are stored as a BLOB of raw little-endian Float32 bytes;
 * `vectorToBuffer` and `bufferToVector` handle the round-trip.
 */
export class SemanticRepo {
  constructor(private db: Database) {}

  private get isOpen(): boolean {
    return this.db.open
  }

  upsertEmbedding(pageId: string, vector: Float32Array, model: string): void {
    if (!this.isOpen) return
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO page_embeddings (page_id, model, dim, vector, indexed_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(page_id) DO UPDATE SET
           model = excluded.model,
           dim = excluded.dim,
           vector = excluded.vector,
           indexed_at = excluded.indexed_at`,
      )
      .run(pageId, model, vector.length, vectorToBuffer(vector), now)
  }

  getEmbedding(pageId: string): PageEmbeddingRow | null {
    if (!this.isOpen) return null
    const row = this.db
      .prepare(
        'SELECT page_id, model, dim, vector, indexed_at FROM page_embeddings WHERE page_id = ?',
      )
      .get(pageId) as
      | { page_id: string; model: string; dim: number; vector: Buffer; indexed_at: number }
      | undefined
    if (!row) return null
    return {
      pageId: row.page_id,
      model: row.model,
      dim: row.dim,
      vector: bufferToVector(row.vector),
      indexedAt: row.indexed_at,
    }
  }

  listEmbeddings(): PageEmbeddingRow[] {
    if (!this.isOpen) return []
    const rows = this.db
      .prepare('SELECT page_id, model, dim, vector, indexed_at FROM page_embeddings')
      .all() as Array<{
      page_id: string
      model: string
      dim: number
      vector: Buffer
      indexed_at: number
    }>
    return rows.map((r) => ({
      pageId: r.page_id,
      model: r.model,
      dim: r.dim,
      vector: bufferToVector(r.vector),
      indexedAt: r.indexed_at,
    }))
  }

  /** Pages that have a scraped_text but no embedding yet — i.e. the
   * backfill queue. Ordered most-recent-first so the user sees the
   * pages they care about indexed first. */
  listPagesNeedingIndex(model: string, limit = 5000): string[] {
    if (!this.isOpen) return []
    const rows = this.db
      .prepare(
        `SELECT p.id FROM pages p
         LEFT JOIN page_embeddings e ON e.page_id = p.id
         WHERE p.scraped_text IS NOT NULL
           AND p.scraped_text != ''
           AND p.deleted_at IS NULL
           AND (e.page_id IS NULL OR e.model != ?)
         ORDER BY p.last_seen_at DESC
         LIMIT ?`,
      )
      .all(model, limit) as Array<{ id: string }>
    return rows.map((r) => r.id)
  }

  /** Replace all topics + assignments atomically. */
  replaceTopics(
    topics: Array<{ centroid: Float32Array; label: string | null; pageCount: number }>,
    assignments: Array<{ pageId: string; topicIndex: number; score: number }>,
  ): TopicRow[] {
    if (!this.isOpen) return []
    const now = Date.now()
    const ids = topics.map(() => nanoid())
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM page_topics').run()
      this.db.prepare('DELETE FROM topics').run()
      const insertTopic = this.db.prepare(
        'INSERT INTO topics (id, label, centroid, page_count, updated_at) VALUES (?, ?, ?, ?, ?)',
      )
      for (let i = 0; i < topics.length; i++) {
        insertTopic.run(
          ids[i],
          topics[i].label,
          vectorToBuffer(topics[i].centroid),
          topics[i].pageCount,
          now,
        )
      }
      const insertPT = this.db.prepare(
        'INSERT INTO page_topics (page_id, topic_id, score, updated_at) VALUES (?, ?, ?, ?)',
      )
      for (const a of assignments) {
        if (a.topicIndex < 0 || a.topicIndex >= ids.length) continue
        insertPT.run(a.pageId, ids[a.topicIndex], a.score, now)
      }
    })
    tx()
    return this.listTopics()
  }

  listTopics(): TopicRow[] {
    if (!this.isOpen) return []
    const rows = this.db
      .prepare(
        'SELECT id, label, centroid, page_count, updated_at FROM topics WHERE deleted_at IS NULL ORDER BY page_count DESC',
      )
      .all() as Array<{
      id: string
      label: string | null
      centroid: Buffer
      page_count: number
      updated_at: number
    }>
    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      centroid: bufferToVector(r.centroid),
      pageCount: r.page_count,
      updatedAt: r.updated_at,
    }))
  }

  getPageTopic(pageId: string): PageTopicRow | null {
    if (!this.isOpen) return null
    const row = this.db
      .prepare('SELECT page_id, topic_id, score FROM page_topics WHERE page_id = ?')
      .get(pageId) as { page_id: string; topic_id: string; score: number } | undefined
    if (!row) return null
    return { pageId: row.page_id, topicId: row.topic_id, score: row.score }
  }

  listPageTopics(): PageTopicRow[] {
    if (!this.isOpen) return []
    const rows = this.db
      .prepare('SELECT page_id, topic_id, score FROM page_topics')
      .all() as Array<{ page_id: string; topic_id: string; score: number }>
    return rows.map((r) => ({
      pageId: r.page_id,
      topicId: r.topic_id,
      score: r.score,
    }))
  }

  countEmbeddings(): number {
    if (!this.isOpen) return 0
    const r = this.db.prepare('SELECT COUNT(*) AS n FROM page_embeddings').get() as { n: number }
    return r.n
  }

  countScrapedPages(): number {
    if (!this.isOpen) return 0
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM pages
         WHERE scraped_text IS NOT NULL AND scraped_text != '' AND deleted_at IS NULL`,
      )
      .get() as { n: number }
    return r.n
  }

  /** Drop every row across all three tables. Used by Settings → Clear. */
  clearAll(): void {
    if (!this.isOpen) return
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM page_topics').run()
      this.db.prepare('DELETE FROM topics').run()
      this.db.prepare('DELETE FROM page_embeddings').run()
    })
    tx()
  }
}
