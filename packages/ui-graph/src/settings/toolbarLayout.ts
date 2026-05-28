// Mirror of packages/ui-chrome/src/utils/toolbarLayout.ts — duplicated
// rather than shared because ui-chrome and ui-graph don't have an
// inter-renderer shared module today. Keep them in sync; the kv
// `toolbar_layout` string is the canonical schema.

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
      if (seen.has(obj.id as ToolbarItemId)) continue
      seen.add(obj.id as ToolbarItemId)
      out.push({
        kind: 'item',
        id: obj.id as ToolbarItemId,
        visible: obj.visible !== false,
      })
    }
  }
  for (const id of ALL_IDS) {
    if (!seen.has(id)) out.push({ kind: 'item', id, visible: true })
  }
  return out
}

export function serializeToolbarLayout(entries: ToolbarEntry[]): string {
  return JSON.stringify(entries)
}
