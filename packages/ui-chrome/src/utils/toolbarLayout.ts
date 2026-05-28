// Toolbar layout — the right-side icon section of the chrome's top bar
// is user-customizable. Order, visibility, and dividers come from a kv
// JSON setting; this module owns the parse / serialize / defaults so
// the chrome render and the Settings UI agree on the schema.
//
// The Settings UI (ui-graph) keeps a mirror of this file because
// there's no shared inter-renderer package today. Keep them in sync —
// the canonical truth is the kv string.

export type ToolbarItemId =
  | 'active-views'
  | 'graph'
  | 'star'
  | 'userscripts'
  | 'extensions-list'
  | 'extensions-menu'
  | 'downloads'
  | 'settings'

export type ToolbarEntry =
  | { kind: 'item'; id: ToolbarItemId; visible: boolean }
  | { kind: 'divider' }

export const TOOLBAR_ITEM_LABELS: Record<ToolbarItemId, string> = {
  'active-views': 'Active visits (grid)',
  graph: 'Graph view',
  star: 'Star current page',
  userscripts: 'Userscripts indicator',
  'extensions-list': 'Pinned extension icons',
  'extensions-menu': 'Extensions menu (puzzle)',
  downloads: 'Downloads',
  settings: 'Settings (gear)',
}

const ALL_IDS: ReadonlyArray<ToolbarItemId> = [
  'active-views',
  'graph',
  'star',
  'userscripts',
  'extensions-list',
  'extensions-menu',
  'downloads',
  'settings',
]

export const DEFAULT_TOOLBAR_LAYOUT: ToolbarEntry[] = ALL_IDS.map((id) => ({
  kind: 'item' as const,
  id,
  visible: true,
}))

/**
 * Parse the kv JSON. Returns the default layout on any error and on
 * empty string. Unknown ids are dropped; missing visibility defaults
 * to true. Missing ids from the persisted layout are appended at the
 * end (still visible) so a chrome update introducing a new toolbar
 * item doesn't strand it invisible.
 */
export function parseToolbarLayout(raw: string | undefined | null): ToolbarEntry[] {
  if (!raw) return [...DEFAULT_TOOLBAR_LAYOUT]
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return [...DEFAULT_TOOLBAR_LAYOUT]
  }
  if (!Array.isArray(parsed)) return [...DEFAULT_TOOLBAR_LAYOUT]
  const validIds = new Set<string>(ALL_IDS)
  const seen = new Set<ToolbarItemId>()
  const out: ToolbarEntry[] = []
  for (const e of parsed) {
    if (!e || typeof e !== 'object') continue
    const obj = e as Record<string, unknown>
    if (obj.kind === 'divider') {
      out.push({ kind: 'divider' })
    } else if (obj.kind === 'item' && typeof obj.id === 'string' && validIds.has(obj.id)) {
      if (seen.has(obj.id as ToolbarItemId)) continue // dedupe
      seen.add(obj.id as ToolbarItemId)
      out.push({
        kind: 'item',
        id: obj.id as ToolbarItemId,
        visible: obj.visible !== false,
      })
    }
  }
  // Append any ids the user's persisted layout missed (new buttons we
  // shipped after they last saved).
  for (const id of ALL_IDS) {
    if (!seen.has(id)) out.push({ kind: 'item', id, visible: true })
  }
  return out
}

export function serializeToolbarLayout(entries: ToolbarEntry[]): string {
  return JSON.stringify(entries)
}
