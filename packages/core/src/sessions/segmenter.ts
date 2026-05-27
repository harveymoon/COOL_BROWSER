import type { Database } from 'better-sqlite3'
import { randomUUID } from 'node:crypto'

const nanoid = () => randomUUID()

const DEFAULT_IDLE_GAP_MS = 30 * 60 * 1000 // 30 min

/**
 * Idle-gap session segmenter.
 * - Holds the current open session id in memory.
 * - On every visit-open, decides whether to close+open a new session based on time since last activity.
 * - Persists session rows to the DB.
 */
export class SessionSegmenter {
  private currentSessionId: string | null = null
  private lastActivityAt = 0

  constructor(
    private db: Database,
    private idleGapMs: number = DEFAULT_IDLE_GAP_MS,
  ) {
    const row = this.db
      .prepare(
        'SELECT id, started_at FROM sessions WHERE ended_at IS NULL ORDER BY started_at DESC LIMIT 1',
      )
      .get() as { id: string; started_at: number } | undefined
    if (row) {
      this.currentSessionId = row.id
      this.lastActivityAt = row.started_at
    }
  }

  /** Record activity; returns the session id this activity belongs to (creates one if needed). */
  noteActivity(at: number = Date.now()): string {
    if (this.currentSessionId == null || at - this.lastActivityAt > this.idleGapMs) {
      if (this.currentSessionId != null) {
        this.db
          .prepare('UPDATE sessions SET ended_at = ?, updated_at = ? WHERE id = ?')
          .run(this.lastActivityAt, at, this.currentSessionId)
      }
      const id = nanoid()
      this.db
        .prepare('INSERT INTO sessions(id, started_at, updated_at) VALUES (?, ?, ?)')
        .run(id, at, at)
      this.currentSessionId = id
    }
    this.lastActivityAt = at
    return this.currentSessionId!
  }

  current(): string | null {
    return this.currentSessionId
  }
}
