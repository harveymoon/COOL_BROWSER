import Database from 'better-sqlite3'
import type { Database as DbType } from 'better-sqlite3'
import { runMigrations } from './migrations'

export interface OpenOptions {
  /** Absolute path to the .db file. Created if missing. */
  file: string
  /** Optional: log applied migrations to console. */
  verbose?: boolean
}

export class Db {
  readonly handle: DbType

  constructor(opts: OpenOptions) {
    this.handle = new Database(opts.file)
    this.handle.pragma('journal_mode = WAL')
    this.handle.pragma('foreign_keys = ON')
    this.handle.pragma('synchronous = NORMAL')

    const result = runMigrations(this.handle)
    if (opts.verbose && result.applied.length > 0) {
      console.log(`[cool/db] applied migrations: ${result.applied.join(', ')}`)
    }
  }

  close(): void {
    this.handle.close()
  }
}

export { runMigrations }
