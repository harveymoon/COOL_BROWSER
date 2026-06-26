import type { Database } from 'better-sqlite3'
import type { EventBus } from '../events/bus'
import { dedupePagesByCanonical, recomputePageCounters } from '../db/recanonicalize'
import {
  type ChangeRow,
  siteId as getSiteId,
  dbVersion as getDbVersion,
  changesSince,
  applyChanges,
} from './changes'

/** Handshake a peer answers before exchanging changes. */
export interface PeerHello {
  siteId: string
  deviceId: string
  schemaVersion: string
  dbVersion: number
}

export interface ChangesResponse {
  rows: ChangeRow[]
  /** Peer's db_version at snapshot time — becomes our watermark for that peer. */
  dbVersion: number
}

/**
 * Transport to one peer. The HTTP implementation (over the /sync routes) lives
 * in the shell's SyncManager; tests pass an in-process stub. Pull-only: each
 * device pulls from the other, so running it on both sides is fully
 * bidirectional. Convergence is order-independent, so this composes to any
 * number of devices.
 */
export interface SyncPeer {
  label: string
  hello(): Promise<PeerHello>
  changes(since: number, excludeSiteId: string): Promise<ChangesResponse>
}

export class SyncEngine {
  constructor(
    private db: Database,
    private opts: { bus?: EventBus } = {},
  ) {}

  get siteId(): string {
    return getSiteId(this.db)
  }

  get dbVersion(): number {
    return getDbVersion(this.db)
  }

  get schemaVersion(): string {
    const row = this.db.prepare("SELECT value FROM kv WHERE key='schema_version'").pluck().get()
    return String(row ?? '')
  }

  hello(deviceId: string): PeerHello {
    return {
      siteId: this.siteId,
      deviceId,
      schemaVersion: this.schemaVersion,
      dbVersion: this.dbVersion,
    }
  }

  /** Changes a peer is missing — what their `since`/`excludeSiteId` ask for. */
  serveChanges(since: number, excludeSiteId: string): ChangesResponse {
    return {
      rows: changesSince(this.db, since, excludeSiteId),
      dbVersion: this.dbVersion,
    }
  }

  /** Pull a peer's changes and merge them. Returns the number applied. */
  async pull(peer: SyncPeer): Promise<number> {
    const now = Date.now()
    this.opts.bus?.emit({ type: 'sync.started', peer: peer.label, at: now })
    try {
      const hello = await peer.hello()
      if (hello.schemaVersion !== this.schemaVersion) {
        throw new Error(
          `schema mismatch (local ${this.schemaVersion}, peer ${hello.schemaVersion}) — upgrade both devices`,
        )
      }
      const since = this.watermark(hello.siteId)
      const resp = await peer.changes(since, this.siteId)

      const dbVBefore = this.dbVersion
      this.applyRemote(resp.rows)
      const dbVAfter = this.dbVersion
      this.setWatermark(hello.siteId, resp.dbVersion)

      // Loud log so the user can confirm rows actually moved without digging
      // into the bus. Pull silently returning 0 rows is the #1 "sync says it
      // worked but nothing happened" symptom.
      console.log(
        `[cool/sync] pulled from ${peer.label}: ${resp.rows.length} rows, ` +
          `peer dbV=${resp.dbVersion}, my dbV ${dbVBefore} -> ${dbVAfter}, ` +
          `watermark[peer]=${resp.dbVersion}`,
      )

      this.opts.bus?.emit({
        type: 'sync.completed',
        peer: peer.label,
        applied: resp.rows.length,
        at: Date.now(),
      })
      return resp.rows.length
    } catch (err) {
      this.opts.bus?.emit({
        type: 'sync.error',
        peer: peer.label,
        message: err instanceof Error ? err.message : String(err),
        at: Date.now(),
      })
      throw err
    }
  }

  /** Merge a remote changeset and run post-merge fixups. Returns rows applied. */
  applyRemote(rows: ChangeRow[]): number {
    if (rows.length > 0) {
      applyChanges(this.db, rows)
      this.postMerge()
    }
    return rows.length
  }

  /** Fixups that must run after a merge changes local rows. */
  private postMerge(): void {
    const tx = this.db.transaction(() => {
      dedupePagesByCanonical(this.db)
      recomputePageCounters(this.db)
    })
    tx()
  }

  // --- per-peer watermark (last peer db_version we've consumed) ---
  // Stored in kv, which is intentionally NOT a CRR, so watermarks stay local.

  private watermark(peerSiteId: string): number {
    const row = this.db
      .prepare('SELECT value FROM kv WHERE key = ?')
      .pluck()
      .get(`sync:watermark:${peerSiteId}`)
    return row ? Number(row) : 0
  }

  private setWatermark(peerSiteId: string, version: number): void {
    this.db
      .prepare(
        'INSERT INTO kv(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(`sync:watermark:${peerSiteId}`, String(version))
  }
}
