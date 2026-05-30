import type Graph from 'graphology'
import type { ApiVisit } from '../api/useApi'

/**
 * Session Path lens: render every session as its own clean horizontal tree,
 * stacked vertically (newest at top). Within a session:
 *   - root visits sit at column 0
 *   - navigation children advance to the right on the same row
 *   - spawned children branch down into new rows
 * Nodes are visit-level (not page-level), so the same page visited in two
 * different sessions becomes two nodes in two different bands. That's the
 * point: each band tells the story of one session.
 */
export function applySessionPathLayout(
  graph: Graph,
  visits: ApiVisit[],
  activePageIds: Set<string>,
  starredPageIds: Set<string>,
  domainColor: (domain: string) => string,
): { nodeCount: number; edgeCount: number; sessionCount: number } {
  graph.clear()

  const bySession = new Map<string, ApiVisit[]>()
  for (const v of visits) {
    if (!v.session_id) continue
    if (!bySession.has(v.session_id)) bySession.set(v.session_id, [])
    bySession.get(v.session_id)!.push(v)
  }
  if (bySession.size === 0) {
    return { nodeCount: 0, edgeCount: 0, sessionCount: 0 }
  }

  // Sort sessions newest first (top of graph).
  const sessions = Array.from(bySession.entries())
    .map(([id, vs]) => ({
      id,
      vs: vs.slice().sort((a, b) => a.opened_at - b.opened_at),
      start: Math.min(...vs.map((v) => v.opened_at)),
    }))
    .sort((a, b) => b.start - a.start)

  // Generous spacing so labels stop overlapping in dense sessions. Sigma
  // labels render at world-unit scale that compresses on zoom-out, so the
  // larger the per-step, the more readable at default zoom.
  const X_STEP = 12
  const Y_STEP = 6
  // Each step right ALSO drifts down a fraction of Y_STEP so nav chains
  // staircase diagonally — adjacent nodes never share an x OR y, which keeps
  // their labels from overlapping. Spawned branches still get a fresh row,
  // then start their own diagonal from there.
  const Y_DRIFT_PER_COL = 0.5
  const SESSION_GAP = 5 // empty rows between session bands
  let cumulativeY = 0 // accumulates downward
  let totalEdges = 0

  for (const session of sessions) {
    const visitsById = new Map(session.vs.map((v) => [v.id, v]))

    // Build adjacency: parent → children, only within this session.
    const childrenOf = new Map<string | null, ApiVisit[]>()
    for (const v of session.vs) {
      const key = v.parent_visit_id && visitsById.has(v.parent_visit_id) ? v.parent_visit_id : null
      if (!childrenOf.has(key)) childrenOf.set(key, [])
      childrenOf.get(key)!.push(v)
    }

    // Row assignment within this session:
    //   first nav-child of a parent inherits parent's row (lane continuation)
    //   subsequent nav-children, and all spawn-children, branch to nextRow
    const rowOf = new Map<string, number>()
    let nextRow = 0
    const navLaneClaimed = new Set<string>() // parent ids whose nav lane is taken
    function assign(parentId: string | null, parentRow: number): void {
      const children = (childrenOf.get(parentId) ?? [])
        .slice()
        .sort((a, b) => a.opened_at - b.opened_at)
      for (const c of children) {
        let row: number
        const parentKey = parentId ?? `__root_${parentRow}`
        if (c.parent_kind === 'nav' && !navLaneClaimed.has(parentKey)) {
          row = parentRow
          navLaneClaimed.add(parentKey)
        } else {
          row = nextRow++
        }
        rowOf.set(c.id, row)
        assign(c.id, row)
      }
    }
    for (const root of childrenOf.get(null) ?? []) {
      rowOf.set(root.id, nextRow++)
      assign(root.id, rowOf.get(root.id)!)
    }

    // Column = hop distance from session root.
    const colOf = new Map<string, number>()
    function colize(v: ApiVisit): number {
      const cached = colOf.get(v.id)
      if (cached != null) return cached
      if (!v.parent_visit_id || !visitsById.has(v.parent_visit_id)) {
        colOf.set(v.id, 0)
        return 0
      }
      const c = colize(visitsById.get(v.parent_visit_id)!) + 1
      colOf.set(v.id, c)
      return c
    }
    for (const v of session.vs) colize(v)

    const maxRow = Math.max(0, ...Array.from(rowOf.values()))
    const maxCol = Math.max(0, ...Array.from(colOf.values()))
    // Effective band height includes the row spread + total diagonal drift,
    // so the next session starts below the deepest reach of this one.
    const bandHeight = maxRow + 1 + maxCol * Y_DRIFT_PER_COL

    // Session-marker node at column -1 of the top row showing date.
    const start = new Date(session.start)
    const sessionLabel = `${start.toLocaleDateString()} ${start.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
    graph.addNode(`__sess__${session.id}`, {
      label: `▸ ${sessionLabel} · ${session.vs.length}`,
      title: sessionLabel,
      url: '',
      domain: '',
      x: -X_STEP * 1.4,
      y: -cumulativeY * Y_STEP,
      size: 2.5,
      color: 'var(--cool-text-faint, #5a5a8a)',
      isSessionMarker: true,
    })

    for (const v of session.vs) {
      const isActive = activePageIds.has(v.page_id)
      const isStarred = starredPageIds.has(v.page_id) || !!v.starred
      const col = colOf.get(v.id) ?? 0
      const row = rowOf.get(v.id) ?? 0
      graph.addNode(v.id, {
        label: truncate(v.title || hostnameOf(v.canonical_url) || v.canonical_url, 40),
        title: v.title || '',
        url: v.canonical_url,
        domain: v.domain,
        // pageId so the inspector can look up the page even when the node key
        // is a visit id (session-path lens). Other lenses set pageId = node id.
        pageId: v.page_id,
        x: col * X_STEP,
        y: -(cumulativeY + row + col * Y_DRIFT_PER_COL) * Y_STEP,
        // Smaller dots in session-path so the connecting lines stay legible.
        size: isActive ? 8 : isStarred ? 6 : 4,
        color: isActive ? '#7ce8ff' : isStarred ? '#ffd166' : domainColor(v.domain),
        isActive,
        isStarred,
      })
    }

    for (const v of session.vs) {
      if (v.parent_visit_id && visitsById.has(v.parent_visit_id)) {
        const edgeId = `${v.parent_visit_id}->${v.id}`
        try {
          graph.addEdgeWithKey(edgeId, v.parent_visit_id, v.id, {
            color: v.parent_kind === 'spawn' ? '#b89eff' : '#7676a0',
            size: v.parent_kind === 'spawn' ? 3 : 2,
            kind: v.parent_kind,
          })
          totalEdges++
        } catch {
          /* missing endpoint */
        }
      }
    }

    cumulativeY += bandHeight + SESSION_GAP
  }

  return { nodeCount: graph.order, edgeCount: totalEdges, sessionCount: sessions.length }
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s
  return s.slice(0, max - 1) + '…'
}

function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname
  } catch {
    return null
  }
}
