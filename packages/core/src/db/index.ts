import Database from 'better-sqlite3'
import type { Database as DbType } from 'better-sqlite3'
import { extensionPath } from '@vlcn.io/crsqlite'
import { runMigrations } from './migrations'
import {
  type ChangeRow,
  siteId as siteIdOf,
  dbVersion as dbVersionOf,
  changesSince as changesSinceOf,
  applyChanges as applyChangesOf,
} from '../sync/changes'

export type { ChangeRow }

export interface OpenOptions {
  /** Absolute path to the .db file. Created if missing. */
  file: string
  /** Optional: log applied migrations to console. */
  verbose?: boolean
}

export class Db {
  readonly handle: DbType
  private finalized = false

  constructor(opts: OpenOptions) {
    this.handle = new Database(opts.file)
    // cr-sqlite must load before any other statement so its hooks are in place.
    this.handle.loadExtension(extensionPath)
    this.handle.pragma('journal_mode = WAL')
    this.handle.pragma('foreign_keys = ON')
    this.handle.pragma('synchronous = NORMAL')

    const result = runMigrations(this.handle)
    if (opts.verbose && result.applied.length > 0) {
      console.log(`[cool/db] applied migrations: ${result.applied.join(', ')}`)
    }
  }

  /** Stable cr-sqlite site id for this replica, hex-encoded. */
  siteId(): string {
    return siteIdOf(this.handle)
  }

  /** Monotonic local logical clock — the high-water mark of all changes seen. */
  dbVersion(): number {
    return dbVersionOf(this.handle)
  }

  /** CRDT changes newer than `since`, excluding `excludeSiteHex`'s own. */
  changesSince(since: number, excludeSiteHex?: string): ChangeRow[] {
    return changesSinceOf(this.handle, since, excludeSiteHex)
  }

  /** Merge a peer's changeset into this DB. Conflict-free, idempotent. */
  applyChanges(rows: ChangeRow[]): void {
    applyChangesOf(this.handle, rows)
  }

  close(): void {
    // cr-sqlite requires finalizing its internal state before the connection
    // closes, or it leaks prepared statements and warns on exit.
    if (!this.finalized) {
      try {
        this.handle.prepare('SELECT crsql_finalize()').get()
      } catch {
        /* extension may not have loaded; nothing to finalize */
      }
      this.finalized = true
    }
    this.handle.close()
  }
}

export { runMigrations }
