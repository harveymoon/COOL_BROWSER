import type { ApiVisit } from '../api/useApi'

export type TimeWindow = 'all' | 'today' | 'week' | 'month' | 'quarter' | 'year' | 'custom'

export type NodeScale = 'count' | 'duration' | 'recency'

export type ColorBy = 'domain' | 'tag' | 'topic' | 'source' | 'none'
export type HeatmapColorBy = 'domain' | 'tag' | 'topic' | 'source'

export interface ClustersFilter {
  /** Layout-influence sliders: 0..1 multiplier on each axis's centroid
   * pull. Independent and additive — composable mental model is
   * "how strongly does X organize the layout". Domain at 1 = wheel
   * organization (current default). Topic at 1 = topics dominate. */
  domainStrength: number
  tagStrength: number
  topicStrength: number
  /** Single source of truth for what palette paints node fill. 'source'
   * colors each node by whichever centroid is pulling it hardest. */
  colorBy: ColorBy
  /** Background reveal — colored bubbles behind nodes. */
  heatmap: boolean
  heatmapColorBy: HeatmapColorBy
  /** Thin dashed teal edges between strongly-similar pages. */
  showSemanticEdges: boolean
  edgeThreshold: number
  edgesPerPage: number
}

export interface GraphFilters {
  time: TimeWindow
  starredOnly: boolean
  domains: ReadonlySet<string> // empty = all
  tags: ReadonlySet<string> // empty = all
  /** Pages with `total_dwell_ms` below this threshold render as tiny dots
   * with no label (visible on hover / when zoomed in). Active and starred
   * pages are exempt. 0 = no quieting. */
  minDwellMs: number
  /** Free-text search across title, URL, domain, and tags. Empty = all match.
   * Non-matching nodes render dimmed instead of being removed, so layout
   * stays stable when the query changes. */
  search: string
  /** What drives node size: visit count, total dwell, or recency. */
  nodeScale: NodeScale
  /** Render queued visits as hollow nodes. Off = hide them entirely. */
  showQueued: boolean
  /** Render edges between nodes. Off ALSO weakens the link-spring
   * force in d3sim, so nodes float freely and the domain / tag /
   * topic centroid pulls dominate the layout. Useful for seeing the
   * semantic clusters without the visual / physical clutter of all
   * the nav / spawn / search edges. */
  showEdges: boolean
  /** When `time === 'custom'`, these bound the window. 0 means "open-ended"
   * (no lower bound for sinceMs, "now" for untilMs). For presets the values
   * are still set so the date pickers can reflect the current range. */
  customSinceMs: number
  customUntilMs: number
  /** Composable layout / color / heatmap controls. Replaces the old
   * `semantics` field — splits the conflated mode/tint behaviors into
   * independent axes. */
  clusters: ClustersFilter
}

export const DEFAULT_CLUSTERS: ClustersFilter = {
  domainStrength: 1,
  tagStrength: 1,
  topicStrength: 0,
  colorBy: 'domain',
  heatmap: false,
  heatmapColorBy: 'source',
  showSemanticEdges: false,
  edgeThreshold: 0.65,
  edgesPerPage: 3,
}

export const EMPTY_FILTERS: GraphFilters = {
  time: 'all',
  starredOnly: false,
  domains: new Set(),
  tags: new Set(),
  minDwellMs: 0,
  search: '',
  nodeScale: 'count',
  showQueued: true,
  showEdges: true,
  customSinceMs: 0,
  customUntilMs: 0,
  clusters: DEFAULT_CLUSTERS,
}

/**
 * Map a visit's stats to a render size in graphology units, given the
 * user's chosen scale mode. Floor is small enough that quiet pages still
 * appear (without being mistaken for tiny dots); ceiling caps the largest
 * node so visually-dominant ones don't crowd the canvas.
 */
export function computeNodeSize(
  scale: NodeScale,
  stats: { visit_count: number; total_dwell_ms: number; opened_at: number },
  nowMs: number = Date.now(),
): number {
  const FLOOR = 3
  const CEILING = 10
  if (scale === 'count') {
    return Math.max(FLOOR, Math.min(CEILING, 4 + Math.log2(1 + (stats.visit_count ?? 1))))
  }
  if (scale === 'duration') {
    const sec = Math.max(1, (stats.total_dwell_ms ?? 0) / 1000)
    return Math.max(FLOOR, Math.min(CEILING, 2 + Math.log2(sec)))
  }
  // recency: pages visited recently are bigger; logarithmic falloff so the
  // last-week range stays differentiated rather than all maxing the ceiling.
  const ageHours = Math.max(0, (nowMs - (stats.opened_at ?? 0)) / 3_600_000)
  return Math.max(FLOOR, Math.min(CEILING, CEILING - Math.log2(ageHours + 1)))
}

export function timeCutoff(window: TimeWindow): number {
  const now = Date.now()
  const DAY = 24 * 60 * 60 * 1000
  switch (window) {
    case 'today':
      return now - DAY
    case 'week':
      return now - 7 * DAY
    case 'month':
      return now - 30 * DAY
    case 'quarter':
      return now - 90 * DAY
    case 'year':
      return now - 365 * DAY
    default:
      return 0
  }
}

/**
 * Resolve filters to an explicit { since, until } window. Presets compute
 * from "now"; `custom` reads the explicit timestamps. `0`/`0` means
 * unbounded (all visits).
 */
export function resolveTimeRange(filters: GraphFilters): { since: number; until: number } {
  if (filters.time === 'custom') {
    return {
      since: filters.customSinceMs || 0,
      until: filters.customUntilMs || Date.now(),
    }
  }
  return { since: timeCutoff(filters.time), until: Date.now() }
}

export function applyFilters(visits: ApiVisit[], filters: GraphFilters): ApiVisit[] {
  const { since, until } = resolveTimeRange(filters)
  return visits.filter((v) => {
    if (!filters.showQueued && v.is_queued) return false
    if (since && v.opened_at < since) return false
    if (until && v.opened_at > until) return false
    if (filters.starredOnly && !v.starred) return false
    if (filters.domains.size > 0 && !filters.domains.has(v.domain)) return false
    if (filters.tags.size > 0) {
      const names = parseTagNames(v.tag_names)
      let hit = false
      for (const t of filters.tags) {
        if (names.has(t)) {
          hit = true
          break
        }
      }
      if (!hit) return false
    }
    return true
  })
}

export function parseTagNames(s: string | null): Set<string> {
  if (!s) return new Set()
  return new Set(s.split('|').filter(Boolean))
}

/** Distinct domains across the visit list, sorted by frequency (desc). */
export function topDomains(visits: ApiVisit[], limit = 30): string[] {
  const counts = new Map<string, number>()
  for (const v of visits) counts.set(v.domain, (counts.get(v.domain) ?? 0) + 1)
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([d]) => d)
}

/** Distinct tags across the visit list, sorted by frequency (desc). */
export function topTags(visits: ApiVisit[], limit = 30): string[] {
  const counts = new Map<string, number>()
  for (const v of visits) {
    for (const t of parseTagNames(v.tag_names)) {
      counts.set(t, (counts.get(t) ?? 0) + 1)
    }
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([t]) => t)
}
