// Migrations as inline strings so they survive webpack bundling without
// fs access at runtime. Append new entries to the bottom; the runner
// applies in array order and tracks them in the _migrations table by name.

import type { Database } from 'better-sqlite3'

export interface Migration {
  name: string
  /** Plain SQL, run inside an automatic transaction by the migration runner. */
  sql?: string
  /**
   * Imperative migration for steps SQL-in-a-transaction can't express — e.g.
   * toggling `PRAGMA foreign_keys` (a no-op inside a transaction) for a table
   * rebuild. The function manages its own transactions. Used by m0005.
   */
  run?: (db: Database) => void
}

/** Tables promoted to cr-sqlite CRRs in m0005 — the synced source of truth.
 * `kv` is deliberately excluded: it holds per-device state (schema version,
 * sync watermarks, semantic/adblock internals) that must NOT replicate. User
 * settings sync moves to a dedicated CRR table in a later milestone. */
export const SYNCED_TABLES = [
  'pages',
  'visits',
  'tags',
  'page_tags',
  'sessions',
  'exclusions',
  'userscripts',
] as const

const m0001 = `
CREATE TABLE sessions (
  id          TEXT PRIMARY KEY,
  started_at  INTEGER NOT NULL,
  ended_at    INTEGER,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX idx_sessions_started ON sessions(started_at);

CREATE TABLE tags (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  color       TEXT,
  updated_at  INTEGER NOT NULL,
  deleted_at  INTEGER
);

CREATE TABLE pages (
  id               TEXT PRIMARY KEY,
  canonical_url    TEXT NOT NULL UNIQUE,
  domain           TEXT NOT NULL,
  title            TEXT,
  favicon_blob     BLOB,
  first_seen_at    INTEGER NOT NULL,
  last_seen_at     INTEGER NOT NULL,
  visit_count      INTEGER NOT NULL DEFAULT 0,
  total_dwell_ms   INTEGER NOT NULL DEFAULT 0,
  starred          INTEGER NOT NULL DEFAULT 0,
  scraped_at       INTEGER,
  meta_description TEXT,
  og_data_json     TEXT,
  scraped_text     TEXT,
  updated_at       INTEGER NOT NULL,
  deleted_at       INTEGER
);
CREATE INDEX idx_pages_domain ON pages(domain);
CREATE INDEX idx_pages_last_seen ON pages(last_seen_at);
CREATE INDEX idx_pages_starred ON pages(starred) WHERE starred = 1;

CREATE TABLE visits (
  id               TEXT PRIMARY KEY,
  page_id          TEXT NOT NULL REFERENCES pages(id),
  tab_session_id   TEXT NOT NULL,
  parent_visit_id  TEXT REFERENCES visits(id),
  parent_kind      TEXT,
  session_id       TEXT REFERENCES sessions(id),
  opened_at        INTEGER NOT NULL,
  closed_at        INTEGER,
  dwell_ms         INTEGER NOT NULL DEFAULT 0,
  trigger          TEXT,
  was_incognito    INTEGER NOT NULL DEFAULT 0,
  updated_at       INTEGER NOT NULL,
  deleted_at       INTEGER
);
CREATE INDEX idx_visits_page ON visits(page_id);
CREATE INDEX idx_visits_parent ON visits(parent_visit_id);
CREATE INDEX idx_visits_session ON visits(session_id);
CREATE INDEX idx_visits_tab_session ON visits(tab_session_id);
CREATE INDEX idx_visits_opened ON visits(opened_at);
CREATE INDEX idx_visits_active ON visits(closed_at) WHERE closed_at IS NULL;

CREATE TABLE page_tags (
  page_id   TEXT NOT NULL REFERENCES pages(id),
  tag_id    TEXT NOT NULL REFERENCES tags(id),
  added_at  INTEGER NOT NULL,
  PRIMARY KEY (page_id, tag_id)
);
CREATE INDEX idx_page_tags_tag ON page_tags(tag_id);

CREATE TABLE exclusions (
  id          TEXT PRIMARY KEY,
  pattern     TEXT NOT NULL,
  kind        TEXT NOT NULL,
  reason      TEXT,
  updated_at  INTEGER NOT NULL,
  deleted_at  INTEGER
);
CREATE INDEX idx_exclusions_pattern ON exclusions(pattern);

CREATE TABLE thumbnails (
  id           TEXT PRIMARY KEY,
  page_id      TEXT NOT NULL REFERENCES pages(id),
  captured_at  INTEGER NOT NULL,
  webp_blob    BLOB NOT NULL
);
CREATE INDEX idx_thumbnails_page ON thumbnails(page_id, captured_at DESC);

CREATE TABLE kv (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);

INSERT INTO kv(key, value) VALUES ('schema_version', '1');
`

// User scripts. file_path is the absolute path of the source-of-truth file
// on disk when the script came from the watched userscripts directory;
// NULL for scripts created/edited only in-app (we then synthesize a path on
// next save). The matches / excludes / grants JSON columns hold arrays
// parsed from the script's metadata block; we keep `source` verbatim so a
// round-trip back to disk preserves comments and formatting.
const m0002 = `
CREATE TABLE userscripts (
  id            TEXT PRIMARY KEY,
  file_path     TEXT,
  source        TEXT NOT NULL,
  name          TEXT,
  namespace     TEXT,
  version       TEXT,
  description   TEXT,
  matches_json  TEXT NOT NULL DEFAULT '[]',
  excludes_json TEXT NOT NULL DEFAULT '[]',
  run_at        TEXT NOT NULL DEFAULT 'document-end',
  grants_json   TEXT NOT NULL DEFAULT '[]',
  enabled       INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  deleted_at    INTEGER
);
CREATE INDEX idx_userscripts_enabled ON userscripts(enabled) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX idx_userscripts_file ON userscripts(file_path) WHERE file_path IS NOT NULL AND deleted_at IS NULL;

UPDATE kv SET value = '2' WHERE key = 'schema_version';
`

// Queued visits — links the user wants to look at later but hasn't opened.
// is_queued=1 rows have NULL tab_session_id, dwell_ms=0, closed_at=NULL.
// All existing list queries already filter closed_at IS NULL / IS NOT NULL;
// they now also need AND is_queued = 0 so the new state doesn't leak into
// the active strip or the history list. Queued rows surface via the new
// /visits/queued endpoint and render as hollow nodes in the graph.
const m0003 = `
ALTER TABLE visits ADD COLUMN is_queued INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_visits_queued ON visits(is_queued) WHERE is_queued = 1 AND deleted_at IS NULL;

UPDATE kv SET value = '3' WHERE key = 'schema_version';
`

// Semantic layer: per-page sentence-transformer embeddings + k-means
// clustering into topics. All entirely opt-in; tables are empty until the
// user enables semantic indexing in Settings. `model` column on embeddings
// lets us detect a model swap (currently `Xenova/all-MiniLM-L6-v2`, 384d)
// and trigger a clean rebuild. Topics are derived data, kept in their own
// tables so they never collide with the user-owned `tags` namespace.
const m0004 = `
CREATE TABLE page_embeddings (
  page_id     TEXT PRIMARY KEY REFERENCES pages(id),
  model       TEXT NOT NULL,
  dim         INTEGER NOT NULL,
  vector      BLOB NOT NULL,
  indexed_at  INTEGER NOT NULL
);

CREATE TABLE topics (
  id          TEXT PRIMARY KEY,
  label       TEXT,
  centroid    BLOB NOT NULL,
  page_count  INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL,
  deleted_at  INTEGER
);

CREATE TABLE page_topics (
  page_id     TEXT PRIMARY KEY REFERENCES pages(id),
  topic_id    TEXT NOT NULL REFERENCES topics(id),
  score       REAL NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX idx_page_topics_topic ON page_topics(topic_id);

UPDATE kv SET value = '4' WHERE key = 'schema_version';
`

// m0005 — make the graph tables cr-sqlite CRRs so they can sync.
//
// cr-sqlite imposes two requirements our v4 schema violates:
//   1. Primary keys must be NON-NULL. SQLite's `TEXT PRIMARY KEY` is nullable
//      by quirk, so every synced table keyed that way must be rebuilt with an
//      explicit NOT NULL. (page_tags is exempt — its composite PK columns are
//      already NOT NULL.)
//   2. No non-PK UNIQUE constraints. We drop UNIQUE on pages.canonical_url and
//      tags.name (replaced by plain indexes; uniqueness now lives in app code
//      via deterministic ids) and make idx_userscripts_file non-unique.
// FK REFERENCES clauses are dropped from the rebuilt tables: cr-sqlite doesn't
// enforce FKs on CRRs anyway (merges arrive out of order), and the app + the
// post-sync merge routine maintain integrity.
//
// SQLite table rebuilds need `foreign_keys = OFF`, a no-op inside a
// transaction, so this migration is imperative rather than a SQL string.

interface TableRebuild {
  name: string
  /** CREATE TABLE <name>_new (...) — column set must match `cols`. */
  create: string
  /** Shared column list copied old -> new. */
  cols: string
  /** Index DDL recreated on the final (renamed) table. */
  indexes: string[]
}

// cr-sqlite also requires every NOT NULL column on a CRR to carry a DEFAULT
// (so a peer on an older schema can still apply changes). The app always
// supplies these on insert, so the defaults are purely a compatibility floor.
const REBUILDS: TableRebuild[] = [
  {
    name: 'pages',
    create: `CREATE TABLE pages_new (
      id               TEXT PRIMARY KEY NOT NULL,
      canonical_url    TEXT NOT NULL DEFAULT '',
      domain           TEXT NOT NULL DEFAULT '',
      title            TEXT,
      favicon_blob     BLOB,
      first_seen_at    INTEGER NOT NULL DEFAULT 0,
      last_seen_at     INTEGER NOT NULL DEFAULT 0,
      visit_count      INTEGER NOT NULL DEFAULT 0,
      total_dwell_ms   INTEGER NOT NULL DEFAULT 0,
      starred          INTEGER NOT NULL DEFAULT 0,
      scraped_at       INTEGER,
      meta_description TEXT,
      og_data_json     TEXT,
      scraped_text     TEXT,
      updated_at       INTEGER NOT NULL DEFAULT 0,
      deleted_at       INTEGER
    )`,
    cols:
      'id, canonical_url, domain, title, favicon_blob, first_seen_at, last_seen_at, ' +
      'visit_count, total_dwell_ms, starred, scraped_at, meta_description, og_data_json, ' +
      'scraped_text, updated_at, deleted_at',
    indexes: [
      'CREATE INDEX idx_pages_domain ON pages(domain)',
      'CREATE INDEX idx_pages_last_seen ON pages(last_seen_at)',
      'CREATE INDEX idx_pages_starred ON pages(starred) WHERE starred = 1',
      'CREATE INDEX idx_pages_canonical ON pages(canonical_url)',
    ],
  },
  {
    name: 'visits',
    create: `CREATE TABLE visits_new (
      id               TEXT PRIMARY KEY NOT NULL,
      page_id          TEXT NOT NULL DEFAULT '',
      tab_session_id   TEXT NOT NULL DEFAULT '',
      parent_visit_id  TEXT,
      parent_kind      TEXT,
      session_id       TEXT,
      opened_at        INTEGER NOT NULL DEFAULT 0,
      closed_at        INTEGER,
      dwell_ms         INTEGER NOT NULL DEFAULT 0,
      trigger          TEXT,
      was_incognito    INTEGER NOT NULL DEFAULT 0,
      updated_at       INTEGER NOT NULL DEFAULT 0,
      deleted_at       INTEGER,
      is_queued        INTEGER NOT NULL DEFAULT 0
    )`,
    cols:
      'id, page_id, tab_session_id, parent_visit_id, parent_kind, session_id, opened_at, ' +
      'closed_at, dwell_ms, trigger, was_incognito, updated_at, deleted_at, is_queued',
    indexes: [
      'CREATE INDEX idx_visits_page ON visits(page_id)',
      'CREATE INDEX idx_visits_parent ON visits(parent_visit_id)',
      'CREATE INDEX idx_visits_session ON visits(session_id)',
      'CREATE INDEX idx_visits_tab_session ON visits(tab_session_id)',
      'CREATE INDEX idx_visits_opened ON visits(opened_at)',
      'CREATE INDEX idx_visits_active ON visits(closed_at) WHERE closed_at IS NULL',
      'CREATE INDEX idx_visits_queued ON visits(is_queued) WHERE is_queued = 1 AND deleted_at IS NULL',
    ],
  },
  {
    name: 'tags',
    create: `CREATE TABLE tags_new (
      id          TEXT PRIMARY KEY NOT NULL,
      name        TEXT NOT NULL DEFAULT '',
      color       TEXT,
      updated_at  INTEGER NOT NULL DEFAULT 0,
      deleted_at  INTEGER
    )`,
    cols: 'id, name, color, updated_at, deleted_at',
    indexes: ['CREATE INDEX idx_tags_name ON tags(name)'],
  },
  {
    name: 'page_tags',
    create: `CREATE TABLE page_tags_new (
      page_id   TEXT NOT NULL,
      tag_id    TEXT NOT NULL,
      added_at  INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (page_id, tag_id)
    )`,
    cols: 'page_id, tag_id, added_at',
    indexes: ['CREATE INDEX idx_page_tags_tag ON page_tags(tag_id)'],
  },
  {
    name: 'exclusions',
    create: `CREATE TABLE exclusions_new (
      id          TEXT PRIMARY KEY NOT NULL,
      pattern     TEXT NOT NULL DEFAULT '',
      kind        TEXT NOT NULL DEFAULT '',
      reason      TEXT,
      updated_at  INTEGER NOT NULL DEFAULT 0,
      deleted_at  INTEGER
    )`,
    cols: 'id, pattern, kind, reason, updated_at, deleted_at',
    indexes: ['CREATE INDEX idx_exclusions_pattern ON exclusions(pattern)'],
  },
  {
    name: 'sessions',
    create: `CREATE TABLE sessions_new (
      id          TEXT PRIMARY KEY NOT NULL,
      started_at  INTEGER NOT NULL DEFAULT 0,
      ended_at    INTEGER,
      updated_at  INTEGER NOT NULL DEFAULT 0
    )`,
    cols: 'id, started_at, ended_at, updated_at',
    indexes: ['CREATE INDEX idx_sessions_started ON sessions(started_at)'],
  },
  {
    name: 'userscripts',
    create: `CREATE TABLE userscripts_new (
      id            TEXT PRIMARY KEY NOT NULL,
      file_path     TEXT,
      source        TEXT NOT NULL DEFAULT '',
      name          TEXT,
      namespace     TEXT,
      version       TEXT,
      description   TEXT,
      matches_json  TEXT NOT NULL DEFAULT '[]',
      excludes_json TEXT NOT NULL DEFAULT '[]',
      run_at        TEXT NOT NULL DEFAULT 'document-end',
      grants_json   TEXT NOT NULL DEFAULT '[]',
      enabled       INTEGER NOT NULL DEFAULT 1,
      created_at    INTEGER NOT NULL DEFAULT 0,
      updated_at    INTEGER NOT NULL DEFAULT 0,
      deleted_at    INTEGER
    )`,
    cols:
      'id, file_path, source, name, namespace, version, description, matches_json, ' +
      'excludes_json, run_at, grants_json, enabled, created_at, updated_at, deleted_at',
    // file index is now NON-unique (was UNIQUE — illegal on a CRR).
    indexes: [
      'CREATE INDEX idx_userscripts_enabled ON userscripts(enabled) WHERE deleted_at IS NULL',
      `CREATE INDEX idx_userscripts_file ON userscripts(file_path)
         WHERE file_path IS NOT NULL AND deleted_at IS NULL`,
    ],
  },
]

function m0005(db: Database): void {
  db.pragma('foreign_keys = OFF')
  try {
    const rebuild = db.transaction(() => {
      for (const t of REBUILDS) {
        db.exec(t.create)
        db.exec(`INSERT INTO ${t.name}_new (${t.cols}) SELECT ${t.cols} FROM ${t.name}`)
        db.exec(`DROP TABLE ${t.name}`)
        db.exec(`ALTER TABLE ${t.name}_new RENAME TO ${t.name}`)
        for (const ix of t.indexes) db.exec(ix)
      }
    })
    rebuild()

    const problems = db.pragma('foreign_key_check') as unknown[]
    if (Array.isArray(problems) && problems.length > 0) {
      throw new Error(`m0005: foreign_key_check failed: ${JSON.stringify(problems)}`)
    }
  } finally {
    db.pragma('foreign_keys = ON')
  }

  // Promote synced tables to CRRs (backfills clock metadata for existing rows).
  for (const t of SYNCED_TABLES) {
    db.prepare(`SELECT crsql_as_crr(?)`).get(t)
  }

  db.exec("UPDATE kv SET value = '5' WHERE key = 'schema_version'")
}

export const MIGRATIONS: ReadonlyArray<Migration> = [
  { name: '0001_initial', sql: m0001 },
  { name: '0002_userscripts', sql: m0002 },
  { name: '0003_queued_visits', sql: m0003 },
  { name: '0004_semantics', sql: m0004 },
  { name: '0005_crr', run: m0005 },
]
