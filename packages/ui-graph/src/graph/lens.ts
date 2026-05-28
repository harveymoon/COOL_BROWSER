// Constellation is THE persistent layout — draggable, saved positions.
// Other lenses are ephemeral views derived from the same nodes.
// (Topic lens was folded into the composable Clusters panel; the
// "View topics only" preset there replicates it.)
export type Lens = 'constellation' | 'session-path' | 'tag' | 'live'

export interface LensSpec {
  id: Lens
  label: string
  /** One-line title-attribute tooltip; should be a full sentence. */
  hint: string
  /** Longer multi-line description for richer surfaces (e.g. the legend panel). */
  description: string
}

export const ALL_LENSES: ReadonlyArray<LensSpec> = [
  {
    id: 'constellation',
    label: 'Constellation',
    hint: 'The persistent layout. Drag any node to reposition it; saved between sessions. Soft physics keeps nodes from overlapping.',
    description:
      'Constellation is the canonical map of every page you have visited. Positions are persistent — drag a node and it stays put across reloads and new graph tabs. Soft repulsion keeps nodes from overlapping; new visits join smoothly. Other lenses re-pose these same nodes for specific tasks without disturbing Constellation.',
  },
  {
    id: 'session-path',
    label: 'Session Path',
    hint: 'Every session as its own horizontal tree, stacked newest-on-top. Time flows left → right; spawns branch downward.',
    description:
      'A timeline view. Each browsing session (separated by ≥30 min idle) becomes its own horizontal tree. Navigation hops step right on the same row; spawned new tabs step down into branch rows. Sessions stack vertically, newest at the top.',
  },
  {
    id: 'tag',
    label: 'Tag',
    hint: 'Only pages you have tagged. A clique edge between every pair sharing a tag. Color = primary tag.',
    description:
      "Only pages that have at least one tag. Pages sharing a tag are wired together (one edge per pair), edge color matches the tag. Force layout pulls each tag's pages into its own cluster. Tag pages from the inspector (right-click a node → Inspect details).",
  },
  {
    id: 'live',
    label: 'Live',
    hint: 'Only your currently-open visits, each rendered as a live page thumbnail.',
    description:
      'Only currently-open visits. Each node is a large live screenshot of the page (refreshes every ~15s). Use this as a visual visit-switcher — click a thumbnail to inspect, right-click → Focus to switch to it.',
  },
]

export const DEFAULT_LENS: Lens = 'constellation'
