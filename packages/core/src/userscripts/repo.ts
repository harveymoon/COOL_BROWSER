import { randomUUID } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import { parseMetadata, type RunAt } from './parse'

export interface UserscriptRow {
  id: string
  file_path: string | null
  source: string
  name: string | null
  namespace: string | null
  version: string | null
  description: string | null
  matches_json: string
  excludes_json: string
  run_at: RunAt
  grants_json: string
  enabled: 0 | 1
  created_at: number
  updated_at: number
  deleted_at: number | null
}

export interface UserscriptRecord {
  id: string
  filePath: string | null
  source: string
  name: string | null
  namespace: string | null
  version: string | null
  description: string | null
  matches: string[]
  excludes: string[]
  runAt: RunAt
  grants: string[]
  enabled: boolean
  createdAt: number
  updatedAt: number
}

function rowToRecord(r: UserscriptRow): UserscriptRecord {
  return {
    id: r.id,
    filePath: r.file_path,
    source: r.source,
    name: r.name,
    namespace: r.namespace,
    version: r.version,
    description: r.description,
    matches: JSON.parse(r.matches_json) as string[],
    excludes: JSON.parse(r.excludes_json) as string[],
    runAt: r.run_at,
    grants: JSON.parse(r.grants_json) as string[],
    enabled: r.enabled === 1,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

/**
 * Thin CRUD layer over the userscripts table. Parses metadata on every
 * upsert so the indexed columns (matches_json, run_at, etc.) stay in sync
 * with the source. Soft-deletes; the watcher uses these to roundtrip
 * file_path → script id.
 */
export class UserscriptRepo {
  constructor(private db: Database) {}

  list(): UserscriptRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM userscripts WHERE deleted_at IS NULL ORDER BY name')
      .all() as UserscriptRow[]
    return rows.map(rowToRecord)
  }

  get(id: string): UserscriptRecord | null {
    const r = this.db
      .prepare('SELECT * FROM userscripts WHERE id = ? AND deleted_at IS NULL')
      .get(id) as UserscriptRow | undefined
    return r ? rowToRecord(r) : null
  }

  getByFilePath(filePath: string): UserscriptRecord | null {
    const r = this.db
      .prepare('SELECT * FROM userscripts WHERE file_path = ? AND deleted_at IS NULL')
      .get(filePath) as UserscriptRow | undefined
    return r ? rowToRecord(r) : null
  }

  /** Insert a new row from a parsed source. Returns the created record. */
  create(opts: { source: string; filePath?: string | null }): UserscriptRecord {
    const meta = parseMetadata(opts.source) ?? {
      name: null,
      namespace: null,
      version: null,
      description: null,
      matches: [],
      excludes: [],
      runAt: 'document-end' as RunAt,
      grants: [],
      requires: [],
      icon: null,
      noframes: false,
    }
    const now = Date.now()
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO userscripts(
            id, file_path, source, name, namespace, version, description,
            matches_json, excludes_json, run_at, grants_json,
            enabled, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(
        id,
        opts.filePath ?? null,
        opts.source,
        meta.name,
        meta.namespace,
        meta.version,
        meta.description,
        JSON.stringify(meta.matches),
        JSON.stringify(meta.excludes),
        meta.runAt,
        JSON.stringify(meta.grants),
        now,
        now,
      )
    return this.get(id)!
  }

  /**
   * Update an existing script. If `source` is provided we re-parse metadata.
   * If `enabled` is provided we set just that. Returns the fresh record.
   */
  update(
    id: string,
    patch: { source?: string; enabled?: boolean; filePath?: string | null },
  ): UserscriptRecord | null {
    const existing = this.get(id)
    if (!existing) return null
    const now = Date.now()
    if (patch.source != null) {
      const meta = parseMetadata(patch.source) ?? {
        name: existing.name,
        namespace: existing.namespace,
        version: existing.version,
        description: existing.description,
        matches: existing.matches,
        excludes: existing.excludes,
        runAt: existing.runAt,
        grants: existing.grants,
        requires: [],
        icon: null,
        noframes: false,
      }
      this.db
        .prepare(
          `UPDATE userscripts
              SET source=?, name=?, namespace=?, version=?, description=?,
                  matches_json=?, excludes_json=?, run_at=?, grants_json=?,
                  updated_at=?,
                  file_path=COALESCE(?, file_path)
            WHERE id=?`,
        )
        .run(
          patch.source,
          meta.name,
          meta.namespace,
          meta.version,
          meta.description,
          JSON.stringify(meta.matches),
          JSON.stringify(meta.excludes),
          meta.runAt,
          JSON.stringify(meta.grants),
          now,
          patch.filePath ?? null,
          id,
        )
    }
    if (patch.enabled != null) {
      this.db
        .prepare('UPDATE userscripts SET enabled=?, updated_at=? WHERE id=?')
        .run(patch.enabled ? 1 : 0, now, id)
    }
    return this.get(id)
  }

  /** Soft-delete. Does NOT remove the source file from disk. */
  remove(id: string): boolean {
    const now = Date.now()
    const r = this.db
      .prepare(
        'UPDATE userscripts SET deleted_at=?, updated_at=? WHERE id=? AND deleted_at IS NULL',
      )
      .run(now, now, id)
    return r.changes > 0
  }

  /** Soft-delete by file_path — used when a watched file is removed. */
  removeByFilePath(filePath: string): string | null {
    const existing = this.getByFilePath(filePath)
    if (!existing) return null
    this.remove(existing.id)
    return existing.id
  }
}
