import type { Database } from 'better-sqlite3'

/**
 * One row of cr-sqlite's `crsql_changes` virtual table — the atom of CRDT sync.
 * Blob columns (`pk`, `siteId`, and `val` when it holds a blob) are hex-encoded
 * so a changeset is plain JSON and rides the HTTP API unmodified.
 */
export interface ChangeRow {
  table: string
  /** hex-encoded blob */
  pk: string
  cid: string
  /** number | string | null, or { b: hex } for a blob value */
  val: number | string | null | { b: string }
  col_version: number
  db_version: number
  /** hex-encoded blob */
  siteId: string
  cl: number
  seq: number
}

const hex = (buf: Buffer): string => buf.toString('hex')
const unhex = (s: string): Buffer => Buffer.from(s, 'hex')

/** Stable cr-sqlite site id for this replica, hex-encoded. */
export function siteId(db: Database): string {
  return hex(db.prepare('SELECT crsql_site_id()').pluck().get() as Buffer)
}

/** Monotonic local logical clock — high-water mark of all changes seen. */
export function dbVersion(db: Database): number {
  return Number(db.prepare('SELECT crsql_db_version()').pluck().get())
}

/**
 * All CRDT changes with db_version greater than `since`, optionally excluding
 * those that originated at `excludeSiteHex` (so we never echo a peer's own
 * changes back to it). Blob columns are hex-encoded for JSON transport.
 */
export function changesSince(db: Database, since: number, excludeSiteHex?: string): ChangeRow[] {
  // ORDER BY db_version, seq matches cr-sqlite's recommended pull pattern --
  // out-of-order application is supposed to work but ordering has been a
  // reported source of "rows accepted but never materialize" issues; cheap to
  // get right and matches the vlcn-io docs/examples.
  const sql =
    'SELECT "table" AS tbl, pk, cid, val, col_version, db_version, site_id, cl, seq ' +
    'FROM crsql_changes WHERE db_version > ?' +
    (excludeSiteHex ? ' AND site_id IS NOT ?' : '') +
    ' ORDER BY db_version, seq'
  const stmt = db.prepare(sql)
  const rows = excludeSiteHex
    ? (stmt.all(since, unhex(excludeSiteHex)) as any[])
    : (stmt.all(since) as any[])
  return rows.map((r) => ({
    table: r.tbl,
    pk: hex(r.pk),
    cid: r.cid,
    val: Buffer.isBuffer(r.val) ? { b: hex(r.val) } : r.val,
    col_version: Number(r.col_version),
    db_version: Number(r.db_version),
    siteId: hex(r.site_id),
    cl: Number(r.cl),
    seq: Number(r.seq),
  }))
}

/** Merge a peer's changeset into this DB. Conflict-free, idempotent. */
export function applyChanges(db: Database, rows: ChangeRow[]): void {
  const stmt = db.prepare(
    'INSERT INTO crsql_changes ' +
      '("table",pk,cid,val,col_version,db_version,site_id,cl,seq) ' +
      'VALUES (?,?,?,?,?,?,?,?,?)',
  )
  const tx = db.transaction((changes: ChangeRow[]) => {
    for (const r of changes) {
      const val =
        r.val !== null && typeof r.val === 'object' && 'b' in r.val ? unhex(r.val.b) : r.val
      stmt.run(
        r.table,
        unhex(r.pk),
        r.cid,
        val as any,
        r.col_version,
        r.db_version,
        unhex(r.siteId),
        r.cl,
        r.seq,
      )
    }
  })
  tx(rows)
}
