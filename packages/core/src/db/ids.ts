import { createHash } from 'node:crypto'

// Deterministic, content-addressed primary keys for the tables whose natural
// key used to be enforced by a now-removed UNIQUE constraint (see m0005).
//
// Why deterministic: two devices that independently (and offline) first-visit
// the same URL, or create the same tag, produce the SAME primary key. The CRDT
// then merges them into one row instead of creating cross-device duplicates.
// It also lets `INSERT OR IGNORE` dedupe on the PK now that UNIQUE is gone.

function hashId(prefix: string, input: string): string {
  return prefix + createHash('sha256').update(input).digest('hex').slice(0, 24)
}

/** Stable id for a page, keyed on its already-normalized canonical URL. */
export function pageId(canonicalUrl: string): string {
  return hashId('p_', canonicalUrl)
}

/** Stable id for a tag, keyed on its exact name (case-sensitive, matching the
 * prior UNIQUE(name) semantics). */
export function tagId(name: string): string {
  return hashId('t_', name)
}
