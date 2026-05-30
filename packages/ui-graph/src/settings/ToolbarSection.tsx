import { useCallback, useEffect, useState } from 'react'
import type { ApiClient } from '../api/useApi'
import {
  DEFAULT_TOOLBAR_LAYOUT,
  parseToolbarLayout,
  serializeToolbarLayout,
  TOOLBAR_ITEM_LABELS,
  type ToolbarEntry,
  type ToolbarItemId,
} from './toolbarLayout'

interface Props {
  api: ApiClient
}

/**
 * Settings → Toolbar. A pixel-accurate replica of the chrome's
 * right-side icon strip; users drag the actual icon buttons left/right
 * to reorder, drop the Divider chip in for a vertical separator, or
 * drag any icon down into the Hidden tray. No text labels in the
 * strip — it should look exactly like the real toolbar.
 */
export function ToolbarSection({ api }: Props) {
  const [entries, setEntries] = useState<ToolbarEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  // dragFrom semantics:
  //   >= 0  = index in `entries`
  //   -1    = palette divider
  //   -2    = restoring overflow item (paired with paletteHiddenId)
  const [dragFrom, setDragFrom] = useState<number | null>(null)
  const [paletteHiddenId, setPaletteHiddenId] = useState<ToolbarItemId | null>(null)
  const [dropTarget, setDropTarget] = useState<number | null>(null)
  const [dropOnTray, setDropOnTray] = useState(false)
  const [trayDropTarget, setTrayDropTarget] = useState<number | null>(null)

  const reload = useCallback(async () => {
    try {
      const s = await api.getSettings()
      setEntries(parseToolbarLayout(s.toolbar_layout))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [api])

  useEffect(() => {
    reload()
  }, [reload])

  const save = async (next: ToolbarEntry[]) => {
    setEntries(next)
    try {
      await api.updateSettings({ toolbar_layout: serializeToolbarLayout(next) })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const resetDefault = () => save([...DEFAULT_TOOLBAR_LAYOUT])

  if (!entries) return <Muted>Loading…</Muted>

  // Strip = visible items + every divider. Tray = hidden items only.
  const strip: { entry: ToolbarEntry; sourceIdx: number }[] = []
  const tray: { id: ToolbarItemId; sourceIdx: number }[] = []
  entries.forEach((e, i) => {
    if (e.kind === 'item' && !e.visible) tray.push({ id: e.id, sourceIdx: i })
    else strip.push({ entry: e, sourceIdx: i })
  })

  const onDragStart = (e: React.DragEvent, from: number, hiddenId?: ToolbarItemId) => {
    setDragFrom(from)
    setPaletteHiddenId(hiddenId ?? null)
    e.dataTransfer.setData('text/plain', String(from))
    e.dataTransfer.effectAllowed = 'move'
  }

  const onDragEnd = () => {
    setDragFrom(null)
    setPaletteHiddenId(null)
    setDropTarget(null)
    setDropOnTray(false)
    setTrayDropTarget(null)
  }

  const onStripDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    if (dragFrom == null) return
    const container = e.currentTarget as HTMLElement
    const chips = Array.from(container.querySelectorAll<HTMLElement>('[data-chip]'))
    let target = strip.length
    for (let i = 0; i < chips.length; i++) {
      const r = chips[i].getBoundingClientRect()
      if (e.clientX < r.left + r.width / 2) {
        target = i
        break
      }
    }
    let entriesIdx: number
    if (target >= strip.length) {
      entriesIdx = strip.length === 0 ? entries.length : strip[strip.length - 1].sourceIdx + 1
    } else {
      entriesIdx = strip[target].sourceIdx
    }
    setDropTarget(entriesIdx)
    setDropOnTray(false)
  }

  const onTrayDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    if (dragFrom == null) return
    setDropOnTray(true)
    setDropTarget(null)
    // Compute drop slot within tray for reorder-within-overflow. Only
    // meaningful when dragging an already-hidden item; for strip→tray
    // moves we just append to the end and the order in the popover
    // matches the order in `entries`.
    const container = e.currentTarget as HTMLElement
    const chips = Array.from(container.querySelectorAll<HTMLElement>('[data-tray-chip]'))
    let tIdx = tray.length
    for (let i = 0; i < chips.length; i++) {
      const r = chips[i].getBoundingClientRect()
      if (e.clientX < r.left + r.width / 2) {
        tIdx = i
        break
      }
    }
    setTrayDropTarget(tIdx)
  }

  const onStripDrop = () => {
    if (dragFrom == null || dropTarget == null) return onDragEnd()
    if (dragFrom === -1) {
      const next = [...entries]
      const insertAt = Math.max(0, Math.min(entries.length, dropTarget))
      next.splice(insertAt, 0, { kind: 'divider' })
      save(next)
    } else if (dragFrom === -2 && paletteHiddenId) {
      const idx = entries.findIndex((x) => x.kind === 'item' && x.id === paletteHiddenId)
      if (idx >= 0) {
        const next = [...entries]
        next[idx] = { ...(next[idx] as Extract<ToolbarEntry, { kind: 'item' }>), visible: true }
        const [moved] = next.splice(idx, 1)
        const adjustedTarget = dropTarget > idx ? dropTarget - 1 : dropTarget
        next.splice(Math.max(0, Math.min(next.length, adjustedTarget)), 0, moved)
        save(next)
      }
    } else if (dragFrom >= 0) {
      const next = [...entries]
      const [moved] = next.splice(dragFrom, 1)
      const adjustedTarget = dropTarget > dragFrom ? dropTarget - 1 : dropTarget
      next.splice(Math.max(0, Math.min(next.length, adjustedTarget)), 0, moved)
      save(next)
    }
    onDragEnd()
  }

  const onTrayDrop = () => {
    if (dragFrom == null) return onDragEnd()
    // Palette divider on tray → no-op.
    if (dragFrom < 0) return onDragEnd()
    const entry = entries[dragFrom]
    if (!entry) return onDragEnd()
    // Dividers dropped on the tray are removed (they can't be in
    // overflow — they're a strip-only ornament).
    if (entry.kind === 'divider') {
      save(entries.filter((_, i) => i !== dragFrom))
      return onDragEnd()
    }
    // Already-hidden item dragged within the tray → reorder amongst
    // the tray items. We have to place the moved entry at a position
    // in `entries` such that the relative order of tray items matches
    // the user's drop. Simplest: rebuild entries by walking strip
    // (unchanged) and inserting tray in the new order.
    if (!entry.visible) {
      const newTrayIds: ToolbarItemId[] = []
      // Compute the tray's new id list from current trayDropTarget.
      const trayIds = tray.map((t) => t.id)
      const fromTrayIdx = trayIds.indexOf(entry.id)
      if (fromTrayIdx < 0) return onDragEnd()
      const drop = trayDropTarget ?? tray.length
      const reordered = [...trayIds]
      reordered.splice(fromTrayIdx, 1)
      const adjusted = drop > fromTrayIdx ? drop - 1 : drop
      reordered.splice(Math.max(0, Math.min(reordered.length, adjusted)), 0, entry.id)
      newTrayIds.push(...reordered)
      // Rebuild entries: strip entries first (in their current order),
      // then tray entries in newTrayIds order — all hidden.
      const itemById = new Map<ToolbarItemId, ToolbarEntry>()
      const dividers: ToolbarEntry[] = []
      for (const e of entries) {
        if (e.kind === 'item') itemById.set(e.id, e)
        else dividers.push(e)
      }
      const rebuilt: ToolbarEntry[] = []
      for (const s of strip) {
        rebuilt.push(s.entry)
      }
      for (const id of newTrayIds) {
        const e = itemById.get(id)
        if (e && e.kind === 'item') rebuilt.push({ ...e, visible: false })
      }
      save(rebuilt)
      return onDragEnd()
    }
    // Visible item dragged to tray → hide it (and let array position stay).
    const next = [...entries]
    next[dragFrom] = { ...entry, visible: false }
    save(next)
    onDragEnd()
  }

  return (
    <>
      {error && (
        <div
          style={{
            padding: '8px 12px',
            background: '#3a1a22',
            border: '1px solid #ff7c8a',
            borderRadius: 6,
            color: '#ff9aab',
            fontSize: 12,
            marginBottom: 12,
          }}
        >
          {error}
        </div>
      )}
      <Muted>
        This is the real top bar's right-side icon section. Drag any icon left/right to reorder,
        drag down into the Overflow menu to move it off the bar (it stays accessible via the ⋮
        button at the right edge), or drag the Divider chip in to add a separator. Saves immediately
        — watch the bar at the top of the window as you change it.
      </Muted>

      {/* The strip — same height, padding, surface, border-bottom as the real chrome bar */}
      <SectionLabel>Toolbar preview</SectionLabel>
      <div
        onDragOver={onStripDragOver}
        onDrop={onStripDrop}
        style={{
          marginTop: 6,
          height: '1.875rem',
          background: 'var(--cool-surface, #141422)',
          borderBottom: '1px solid var(--cool-border, #20203a)',
          borderRadius: 4,
          display: 'flex',
          alignItems: 'center',
          padding: '0 0.5rem',
          gap: 6,
          // Push contents to the right so it visually matches the real bar
          // (where left-side is the URL bar and right-side is the icon strip).
          justifyContent: 'flex-end',
        }}
      >
        {/* Spacer text on the left so the strip reads as "this is the right side". */}
        {strip.length === 0 && (
          <span
            style={{
              color: 'var(--cool-text-faint, #5a5a8a)',
              fontSize: 11,
              fontStyle: 'italic',
              marginRight: 'auto',
            }}
          >
            (empty — drag from below)
          </span>
        )}
        {strip.map((s) => (
          <StripChip
            key={`strip-${s.sourceIdx}`}
            entry={s.entry}
            onDragStart={(e) => onDragStart(e, s.sourceIdx)}
            onDragEnd={onDragEnd}
            showDropMarkerBefore={dropTarget != null && dropTarget === s.sourceIdx}
          />
        ))}
        {dropTarget != null && dropTarget >= entries.length && <DropMarker />}
      </div>

      {/* Palette + Hidden — utility, not WYSIWYG, so they can be labeled chips */}
      <div style={{ display: 'flex', gap: 18, marginTop: 14, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 200 }}>
          <SectionLabel inline>Drag in</SectionLabel>
          <div
            style={{
              marginTop: 6,
              padding: '8px 10px',
              background: 'var(--cool-surface-muted, #0f0f1a)',
              border: '1px dashed var(--cool-border, #20203a)',
              borderRadius: 6,
              display: 'flex',
              gap: 6,
              flexWrap: 'wrap',
              minHeight: 36,
              alignItems: 'center',
            }}
          >
            <PaletteChip
              label="Divider"
              icon={<DividerIcon />}
              onDragStart={(e) => onDragStart(e, -1)}
              onDragEnd={onDragEnd}
            />
          </div>
        </div>

        <div style={{ flex: 2, minWidth: 240 }}>
          <SectionLabel inline>Overflow menu (⋮)</SectionLabel>
          <div
            onDragOver={onTrayDragOver}
            onDrop={onTrayDrop}
            style={{
              marginTop: 6,
              padding: '8px 10px',
              background: dropOnTray ? '#2a1a32' : 'var(--cool-surface-muted, #0f0f1a)',
              border: `1px dashed ${dropOnTray ? 'var(--cool-accent, #7c7cff)' : 'var(--cool-border, #20203a)'}`,
              borderRadius: 6,
              display: 'flex',
              gap: 6,
              flexWrap: 'wrap',
              minHeight: 36,
              alignItems: 'center',
              transition: 'background 120ms, border-color 120ms',
            }}
          >
            {tray.length === 0 ? (
              <span
                style={{
                  color: 'var(--cool-text-faint, #5a5a8a)',
                  fontSize: 11,
                  fontStyle: 'italic',
                }}
              >
                Drop chips here — they'll live inside the ⋮ dropdown
              </span>
            ) : (
              tray.map((t, i) => (
                <span key={`tray-${t.id}`} style={{ display: 'inline-flex', alignItems: 'center' }}>
                  {trayDropTarget === i && <DropMarker />}
                  <TrayChip
                    id={t.id}
                    onDragStart={(e) => onDragStart(e, t.sourceIdx)}
                    onDragEnd={onDragEnd}
                  />
                </span>
              ))
            )}
            {trayDropTarget != null && trayDropTarget >= tray.length && tray.length > 0 && (
              <DropMarker />
            )}
          </div>
        </div>
      </div>

      <div style={{ marginTop: 14, display: 'flex', gap: 8 }}>
        <button onClick={resetDefault} style={smallBtn}>
          Reset to default
        </button>
      </div>
    </>
  )
}

/**
 * A chip in the toolbar strip — looks exactly like a real
 * ToolbarAction (26×26 icon-only button, rounded, hover glow). Just
 * with `draggable=true` and `cursor: grab`.
 */
function StripChip({
  entry,
  onDragStart,
  onDragEnd,
  showDropMarkerBefore,
}: {
  entry: ToolbarEntry
  onDragStart: (e: React.DragEvent) => void
  onDragEnd: () => void
  showDropMarkerBefore?: boolean
}) {
  if (entry.kind === 'divider') {
    return (
      <>
        {showDropMarkerBefore && <DropMarker />}
        <div
          data-chip="1"
          draggable
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          title="Divider — drag to reposition, drop in Hidden to remove"
          style={{
            width: 9,
            height: 26,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'grab',
          }}
        >
          <span
            style={{
              width: 1,
              height: 16,
              background: 'var(--cool-border-strong, #2c2c52)',
            }}
          />
        </div>
      </>
    )
  }
  return (
    <>
      {showDropMarkerBefore && <DropMarker />}
      <button
        data-chip="1"
        draggable
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        title={TOOLBAR_ITEM_LABELS[entry.id]}
        style={{
          width: 26,
          height: 26,
          borderRadius: 6,
          background: 'transparent',
          border: 'none',
          padding: 0,
          color: 'var(--cool-text-muted, #a0a0c0)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'grab',
          transition: 'background 100ms ease, color 100ms ease',
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.background = 'var(--cool-hover, #1c1c33)'
          e.currentTarget.style.color = 'var(--cool-text, #d8d8e6)'
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = 'transparent'
          e.currentTarget.style.color = 'var(--cool-text-muted, #a0a0c0)'
        }}
      >
        <ItemIcon id={entry.id} />
      </button>
    </>
  )
}

/**
 * A chip in the Hidden tray — same 26×26 button look but dimmed so
 * the user can see what's available to restore.
 */
function TrayChip({
  id,
  onDragStart,
  onDragEnd,
}: {
  id: ToolbarItemId
  onDragStart: (e: React.DragEvent) => void
  onDragEnd: () => void
}) {
  return (
    <button
      data-tray-chip="1"
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      title={TOOLBAR_ITEM_LABELS[id] + ' — drag back up onto the bar to restore'}
      style={{
        width: 26,
        height: 26,
        borderRadius: 6,
        background: 'transparent',
        border: '1px dashed var(--cool-border, #20203a)',
        padding: 0,
        color: 'var(--cool-text-dim, #7a7a99)',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        cursor: 'grab',
        opacity: 0.7,
      }}
    >
      <ItemIcon id={id} />
    </button>
  )
}

function PaletteChip({
  label,
  icon,
  onDragStart,
  onDragEnd,
}: {
  label: string
  icon: React.ReactNode
  onDragStart: (e: React.DragEvent) => void
  onDragEnd: () => void
}) {
  return (
    <div
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      title={label + ' — drag onto the toolbar preview to insert'}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        padding: '3px 8px 3px 5px',
        background: 'transparent',
        border: '1px dashed var(--cool-accent, #7c7cff)',
        borderRadius: 6,
        color: 'var(--cool-accent, #7c7cff)',
        fontSize: 11,
        cursor: 'grab',
        userSelect: 'none',
      }}
    >
      <span
        style={{
          width: 14,
          height: 14,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {icon}
      </span>
      <span>{label}</span>
    </div>
  )
}

function DropMarker() {
  return (
    <span
      style={{
        width: 3,
        height: 20,
        background: 'var(--cool-accent, #7c7cff)',
        borderRadius: 2,
        boxShadow: '0 0 8px var(--cool-accent, #7c7cff)',
        flexShrink: 0,
      }}
    />
  )
}

function ItemIcon({ id }: { id: ToolbarItemId }) {
  switch (id) {
    case 'active-views':
      return (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="3" y="3" width="7" height="7" />
          <rect x="14" y="3" width="7" height="7" />
          <rect x="3" y="14" width="7" height="7" />
          <rect x="14" y="14" width="7" height="7" />
        </svg>
      )
    case 'graph':
      return (
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="currentColor"
          stroke="currentColor"
          strokeWidth="1"
        >
          <circle cx="6" cy="7" r="2" />
          <circle cx="18" cy="6" r="1.7" />
          <circle cx="20" cy="14" r="1.5" />
          <circle cx="13" cy="18" r="2" />
          <circle cx="5" cy="16" r="1.7" />
          <line x1="6" y1="7" x2="18" y2="6" strokeWidth="1" opacity="0.55" />
          <line x1="18" y1="6" x2="20" y2="14" strokeWidth="1" opacity="0.55" />
          <line x1="20" y1="14" x2="13" y2="18" strokeWidth="1" opacity="0.55" />
          <line x1="13" y1="18" x2="5" y2="16" strokeWidth="1" opacity="0.55" />
          <line x1="5" y1="16" x2="6" y2="7" strokeWidth="1" opacity="0.55" />
        </svg>
      )
    case 'star':
      return (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M12 2l3 7h7l-5.5 4.5L18 22l-6-4-6 4 1.5-8.5L2 9h7z" />
        </svg>
      )
    case 'userscripts':
      return (
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <polyline points="16 18 22 12 16 6" />
          <polyline points="8 6 2 12 8 18" />
        </svg>
      )
    case 'extensions-list':
      return (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="3" y="5" width="6" height="6" rx="1" />
          <rect x="11" y="5" width="6" height="6" rx="1" />
          <rect x="3" y="13" width="6" height="6" rx="1" />
        </svg>
      )
    case 'extensions-menu':
      return (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M19 11h-1V8a3 3 0 0 0-3-3h-3V4a2 2 0 1 0-4 0v1H5a2 2 0 0 0-2 2v3h1a2 2 0 1 1 0 4H3v3a2 2 0 0 0 2 2h3v-1a2 2 0 1 1 4 0v1h3a3 3 0 0 0 3-3v-3h1a2 2 0 1 0 0-4z" />
        </svg>
      )
    case 'downloads':
      return (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M12 3v12" />
          <path d="M7 10l5 5 5-5" />
          <path d="M5 21h14" />
        </svg>
      )
    case 'settings':
      return (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
      )
  }
}

function DividerIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <line x1="12" y1="3" x2="12" y2="21" />
    </svg>
  )
}

function Muted({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ color: 'var(--cool-text-dim, #7a7a99)', fontSize: 12, lineHeight: 1.5 }}>
      {children}
    </div>
  )
}

function SectionLabel({ children, inline }: { children: React.ReactNode; inline?: boolean }) {
  return (
    <div
      style={{
        fontSize: 10,
        fontWeight: 700,
        color: 'var(--cool-text-dim, #7a7a99)',
        textTransform: 'uppercase',
        letterSpacing: 0.7,
        marginTop: inline ? 0 : 14,
      }}
    >
      {children}
    </div>
  )
}

const smallBtn: React.CSSProperties = {
  padding: '4px 10px',
  background: 'transparent',
  border: '1px solid var(--cool-border-strong, #2c2c52)',
  borderRadius: 4,
  color: 'var(--cool-text-muted, #a0a0c0)',
  fontSize: 11,
  cursor: 'pointer',
}
