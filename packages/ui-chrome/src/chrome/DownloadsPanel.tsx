import { useEffect, useMemo } from 'react'
import { tokens } from '../styles/tokens'
import { useDownloads, type DownloadEntry } from '../hooks/useDownloads'

interface Props {
  onClose: () => void
}

const PANEL_WIDTH = 360

/**
 * Right-side downloads pane. Mirrors FindPanel's layout (slide-in from
 * the right, reserves page width via window.coolFind.setPanelWidth).
 * Active downloads at top with progress bars; completed below with
 * open / show-in-folder actions. Clear button at the bottom.
 */
export function DownloadsPanel({ onClose }: Props) {
  const { items, cancel, open, showInFolder, clearCompleted } = useDownloads()

  // Reserve page width so the panel doesn't occlude the page content.
  // Re-uses coolFind's setPanelWidth IPC — both panels share the same
  // right-edge reservation slot (only one is open at a time anyway).
  useEffect(() => {
    window.coolFind?.setPanelWidth(PANEL_WIDTH)
    return () => {
      window.coolFind?.setPanelWidth(0)
    }
  }, [])

  // Esc to close, like FindPanel.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const { active, done } = useMemo(() => {
    const a: DownloadEntry[] = []
    const d: DownloadEntry[] = []
    for (const it of items) {
      if (it.state === 'progressing') a.push(it)
      else d.push(it)
    }
    return { active: a, done: d }
  }, [items])

  return (
    <div
      style={{
        position: 'fixed',
        top: 'calc(env(titlebar-area-height, 31px) + 32px)',
        right: 0,
        bottom: 0,
        width: PANEL_WIDTH,
        background: tokens.surface,
        borderLeft: `1px solid ${tokens.accent}`,
        boxShadow: '-10px 0 30px rgba(0,0,0,0.5)',
        zIndex: 210,
        display: 'flex',
        flexDirection: 'column',
        animation: 'cool-fade-in 140ms ease-out',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '10px 12px',
          borderBottom: `1px solid ${tokens.border}`,
        }}
      >
        <span style={{ fontWeight: 600, fontSize: 12, color: tokens.text }}>Downloads</span>
        <span style={{ color: tokens.textDim, fontSize: 11 }}>
          {active.length > 0 ? `· ${active.length} active` : ''}
        </span>
        <span style={{ flex: 1 }} />
        {done.length > 0 && (
          <button
            onClick={clearCompleted}
            title="Remove completed entries"
            style={{
              background: 'transparent',
              border: `1px solid ${tokens.border}`,
              color: tokens.textMuted,
              cursor: 'pointer',
              fontSize: 10.5,
              padding: '2px 8px',
              borderRadius: 999,
            }}
          >
            clear
          </button>
        )}
        <button
          onClick={onClose}
          title="Close (Esc)"
          style={{
            background: 'transparent',
            border: `1px solid ${tokens.border}`,
            color: tokens.textMuted,
            cursor: 'pointer',
            fontSize: 13,
            width: 22,
            height: 22,
            borderRadius: 999,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 0,
          }}
        >
          ×
        </button>
      </div>

      <div style={{ flex: 1, overflowY: 'auto' }}>
        {items.length === 0 && (
          <div style={{ padding: 14, color: tokens.textDim, fontSize: 11, fontStyle: 'italic' }}>
            No downloads yet. Anything you save will appear here.
          </div>
        )}
        {active.length > 0 && (
          <>
            <SectionHead title="In progress" />
            {active.map((d) => (
              <ActiveRow key={d.id} entry={d} onCancel={() => cancel(d.id)} />
            ))}
          </>
        )}
        {done.length > 0 && (
          <>
            <SectionHead title="Recent" />
            {done.map((d) => (
              <DoneRow
                key={d.id}
                entry={d}
                onOpen={() => open(d.id)}
                onShow={() => showInFolder(d.id)}
              />
            ))}
          </>
        )}
      </div>
    </div>
  )
}

function SectionHead({ title }: { title: string }) {
  return (
    <div
      style={{
        fontSize: 10,
        textTransform: 'uppercase',
        letterSpacing: 0.6,
        color: tokens.textDim,
        padding: '10px 12px 4px 12px',
        fontWeight: 600,
      }}
    >
      {title}
    </div>
  )
}

function ActiveRow({ entry, onCancel }: { entry: DownloadEntry; onCancel: () => void }) {
  const pct =
    entry.totalBytes > 0 ? Math.min(100, (entry.receivedBytes / entry.totalBytes) * 100) : null
  return (
    <div
      style={{
        padding: '8px 12px',
        borderBottom: `1px solid ${tokens.border}`,
        display: 'flex',
        flexDirection: 'column',
        gap: 5,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <div
          style={{
            flex: 1,
            color: tokens.text,
            fontSize: 12,
            fontWeight: 600,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          title={entry.filename}
        >
          {entry.filename}
        </div>
        <button
          onClick={onCancel}
          title="Cancel download"
          style={{
            background: 'transparent',
            border: `1px solid ${tokens.border}`,
            color: tokens.textMuted,
            cursor: 'pointer',
            fontSize: 10.5,
            padding: '2px 8px',
            borderRadius: 999,
            flexShrink: 0,
          }}
        >
          cancel
        </button>
      </div>
      <div
        style={{
          height: 4,
          background: tokens.bg,
          borderRadius: 2,
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            height: '100%',
            width: pct == null ? '40%' : `${pct}%`,
            background: tokens.accent,
            transition: 'width 200ms linear',
            animation: pct == null ? 'cool-indeterminate 1.4s linear infinite' : undefined,
          }}
        />
      </div>
      <div style={{ fontSize: 10.5, color: tokens.textDim }}>
        {fmtBytes(entry.receivedBytes)}
        {entry.totalBytes > 0 && ` / ${fmtBytes(entry.totalBytes)}`}
        {pct != null && ` · ${pct.toFixed(0)}%`}
      </div>
    </div>
  )
}

function DoneRow({
  entry,
  onOpen,
  onShow,
}: {
  entry: DownloadEntry
  onOpen: () => void
  onShow: () => void
}) {
  const cancelled = entry.state === 'cancelled' || entry.state === 'interrupted'
  return (
    <div
      style={{
        padding: '8px 12px',
        borderBottom: `1px solid ${tokens.border}`,
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
      }}
    >
      <div
        style={{
          color: cancelled ? tokens.textMuted : tokens.text,
          fontSize: 12,
          fontWeight: 600,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          textDecoration: cancelled ? 'line-through' : 'none',
        }}
        title={entry.savePath || entry.filename}
      >
        {entry.filename}
      </div>
      <div style={{ fontSize: 10.5, color: tokens.textDim }}>
        {cancelled ? entry.state : fmtBytes(entry.receivedBytes || entry.totalBytes)} ·{' '}
        {fmtAgo(entry.endedAt ?? entry.startedAt)}
      </div>
      {!cancelled && (
        <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
          <button onClick={onOpen} style={btnStyle()}>
            open
          </button>
          <button onClick={onShow} style={btnStyle()}>
            show in folder
          </button>
        </div>
      )}
    </div>
  )
}

function btnStyle(): React.CSSProperties {
  return {
    background: 'transparent',
    border: `1px solid ${tokens.border}`,
    color: tokens.textMuted,
    cursor: 'pointer',
    fontSize: 10.5,
    padding: '2px 8px',
    borderRadius: 999,
  }
}

function fmtBytes(n: number): string {
  if (!n || n < 0) return '0 B'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function fmtAgo(ms: number): string {
  const delta = Math.max(0, Date.now() - ms)
  const s = Math.floor(delta / 1000)
  if (s < 60) return `${s}s ago`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.floor(h / 24)
  return `${d}d ago`
}
