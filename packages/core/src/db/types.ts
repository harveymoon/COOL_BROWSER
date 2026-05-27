export interface Page {
  id: string
  canonical_url: string
  domain: string
  title: string | null
  favicon_blob: Buffer | null
  first_seen_at: number
  last_seen_at: number
  visit_count: number
  total_dwell_ms: number
  starred: 0 | 1
  scraped_at: number | null
  meta_description: string | null
  og_data_json: string | null
  scraped_text: string | null
  updated_at: number
  deleted_at: number | null
}

export type VisitTrigger =
  | 'link'
  | 'typed'
  | 'back'
  | 'forward'
  | 'reload'
  | 'in_page'
  | 'spawn'
  | 'other'

export type ParentKind = 'nav' | 'spawn' | 'search' | null

export interface Visit {
  id: string
  page_id: string
  /** Empty string for queued visits (they have no live tab yet). */
  tab_session_id: string
  parent_visit_id: string | null
  parent_kind: ParentKind
  session_id: string | null
  opened_at: number
  closed_at: number | null
  dwell_ms: number
  trigger: VisitTrigger | null
  was_incognito: 0 | 1
  updated_at: number
  deleted_at: number | null
  /** 1 = link the user queued for later. Excluded from active/previous lists. */
  is_queued: 0 | 1
}

export interface Session {
  id: string
  started_at: number
  ended_at: number | null
  updated_at: number
}

export interface Tag {
  id: string
  name: string
  color: string | null
  updated_at: number
  deleted_at: number | null
}

export interface PageTag {
  page_id: string
  tag_id: string
  added_at: number
}

export interface Exclusion {
  id: string
  pattern: string
  kind: 'domain' | 'regex'
  reason: string | null
  updated_at: number
  deleted_at: number | null
}

export interface Thumbnail {
  id: string
  page_id: string
  captured_at: number
  webp_blob: Buffer
}
