// Migrations as inline strings so they survive webpack bundling without
// fs access at runtime. Append new entries to the bottom; the runner
// applies in array order and tracks them in the _migrations table by name.

export interface Migration {
  name: string
  sql: string
}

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

export const MIGRATIONS: ReadonlyArray<Migration> = [
  { name: '0001_initial', sql: m0001 },
  { name: '0002_userscripts', sql: m0002 },
  { name: '0003_queued_visits', sql: m0003 },
  { name: '0004_semantics', sql: m0004 },
]
