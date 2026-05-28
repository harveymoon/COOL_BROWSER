import { useCallback, useEffect, useMemo, useState } from 'react'
import { tokens } from './styles/tokens'
import { useAccent } from './hooks/useAccent'
import { useActiveVisitsApi, type ActiveVisit } from './hooks/useActiveVisitsApi'
import { useQueuedVisits, type QueuedVisit } from './hooks/useQueuedVisits'
import { apiFetch } from './config'

declare global {
  interface Window {
    coolBubblePopover?: {
      close: () => void
      newVisit: () => void
    }
  }
}

/**
 * Standalone full-window app for the floating popover BrowserWindow. The
 * chrome host loads `?mode=popover` which routes here instead of <App />.
 * Renders only the active + queued sections, transparent backdrop, and
 * closes itself on row activation. Window blur is handled main-side
 * (BrowserWindow.on('blur') closes the popover).
 */
export function PopoverApp() {
  useAccent()
  const { visits, currentVisitId, focus, close } = useActiveVisitsApi()
  const { queued, promote, dequeue } = useQueuedVisits()
  const [queuedPulse, setQueuedPulse] = useState(false)

  // Pin the currently-selected active visit to the top of the list and
  // tag it so the row can render with a "you are here" treatment.
  const sortedVisits = useMemo(() => {
    if (!currentVisitId) return visits
    const idx = visits.findIndex((v) => v.id === currentVisitId)
    if (idx <= 0) return visits
    const next = visits.slice()
    const [pinned] = next.splice(idx, 1)
    next.unshift(pinned)
    return next
  }, [visits, currentVisitId])

  const closeWindow = useCallback(() => {
    window.coolBubblePopover?.close()
  }, [])

  // Esc closes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeWindow()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [closeWindow])

  // Closing a tab in main triggers Chromium to reshuffle OS focus for a
  // few frames — that blurs our popover, which then auto-closes via the
  // main-side blur handler. For "stay open" actions (close-active,
  // dequeue) we re-grab focus right after kicking off the API call so
  // the brief focus excursion doesn't dismiss us. For actions that
  // INTENTIONALLY shift focus (select-active, promote-queued, spawn),
  // we let the popover close naturally.
  const keepFocused = () => {
    // Two re-grabs at different timings — the focus race window depends on
    // how long the underlying tab destroy/create takes. 50 ms catches the
    // immediate shuffle; 200 ms covers slower devices.
    setTimeout(() => {
      try {
        window.focus()
      } catch (_e) {
        /* ignore */
      }
    }, 50)
    setTimeout(() => {
      try {
        window.focus()
      } catch (_e) {
        /* ignore */
      }
    }, 200)
  }
  const onSelectActive = (id: string) => {
    focus(id).catch((err) => console.warn('[popover] focus failed', err))
  }
  const onCloseActive = (id: string) => {
    close(id).catch((err) => console.warn('[popover] close failed', err))
    keepFocused()
    if (queued.length > 0) {
      setQueuedPulse(true)
      window.setTimeout(() => setQueuedPulse(false), 700)
    }
  }
  const onPromoteQueued = (id: string) => {
    promote(id).catch((err) => console.warn('[popover] promote failed', err))
  }
  const onDismissQueued = (id: string) => {
    dequeue(id).catch((err) => console.warn('[popover] dequeue failed', err))
    keepFocused()
  }
  const onSpawn = () => {
    apiFetch('/visits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.google.com' }),
    }).catch((err) => console.warn('[popover] spawn failed', err))
  }

  return (
    <div
      style={{
        // Window itself is the card — solid surface color edge to edge, OS
        // provides the drop shadow. No internal padding / border / radius
        // (frameless windows on Windows don't render CSS border-radius at
        // the OS bounds anyway).
        position: 'fixed',
        inset: 0,
        background: tokens.surface,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        <div style={{ overflowY: 'auto', flex: 1 }}>
          <SectionHeader
            label="Active"
            count={visits.length}
            trailing={
              <button
                onClick={onSpawn}
                title="Spawn new visit"
                style={{
                  fontSize: 14,
                  lineHeight: 1,
                  color: tokens.textMuted,
                  background: 'transparent',
                  border: 'none',
                  cursor: 'pointer',
                  padding: '0 4px',
                }}
              >
                +
              </button>
            }
          />
          {sortedVisits.length === 0 ? (
            <EmptyHint text="No active visits — open a link to start." />
          ) : (
            sortedVisits.map((v) => (
              <ActiveRow
                key={v.id}
                visit={v}
                isCurrent={v.id === currentVisitId}
                onSelect={() => onSelectActive(v.id)}
                onClose={() => onCloseActive(v.id)}
              />
            ))
          )}

          <SectionHeader
            label="Queued"
            count={queued.length}
            pulse={queuedPulse}
            hint="Right-click or Ctrl+click a link to add"
          />
          {queued.length === 0 ? (
            <EmptyHint text="Nothing queued yet." />
          ) : (
            queued.map((q) => (
              <QueuedRow
                key={q.id}
                visit={q}
                onPromote={() => onPromoteQueued(q.id)}
                onDismiss={() => onDismissQueued(q.id)}
              />
            ))
          )}
        </div>
      </div>
    </div>
  )
}

function SectionHeader({
  label,
  count,
  pulse,
  trailing,
  hint,
}: {
  label: string
  count: number
  pulse?: boolean
  trailing?: React.ReactNode
  hint?: string
}) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '8px 12px 4px 12px',
        fontSize: 10,
        textTransform: 'uppercase',
        letterSpacing: 0.7,
        color: tokens.textDim,
        position: 'sticky',
        top: 0,
        background: tokens.surface,
        borderBottom: `1px solid ${tokens.border}`,
        boxShadow: pulse ? `inset 0 -2px 0 0 ${tokens.accent}` : 'none',
        transition: 'box-shadow 240ms ease-out',
      }}
      title={hint}
    >
      <span style={{ fontWeight: 700, color: pulse ? tokens.accent : tokens.textMuted }}>
        {label}
      </span>
      <span style={{ color: tokens.textDim }}>· {count}</span>
      <span style={{ flex: 1 }} />
      {trailing}
    </div>
  )
}

function EmptyHint({ text }: { text: string }) {
  return (
    <div
      style={{
        padding: '12px 14px',
        color: tokens.textDim,
        fontSize: 11,
        fontStyle: 'italic',
      }}
    >
      {text}
    </div>
  )
}

function ActiveRow({
  visit,
  isCurrent,
  onSelect,
  onClose,
}: {
  visit: ActiveVisit
  isCurrent: boolean
  onSelect: () => void
  onClose: () => void
}) {
  const [hover, setHover] = useState(false)
  return (
    <div
      onClick={onSelect}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      title={visit.canonical_url + (isCurrent ? ' · you are here' : '')}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '6px 10px 6px 8px',
        background: isCurrent ? tokens.active : hover ? tokens.hover : 'transparent',
        cursor: 'pointer',
        position: 'relative',
        borderLeft: isCurrent ? `3px solid ${tokens.accent}` : '3px solid transparent',
      }}
    >
      <span
        style={{
          display: 'inline-block',
          width: 8,
          height: 8,
          borderRadius: '50%',
          background: visit.starred ? '#ffd166' : '#7ce8ff',
          flexShrink: 0,
          marginLeft: 2,
          boxShadow: `0 0 6px ${visit.starred ? '#ffd16688' : '#7ce8ff88'}`,
        }}
      />
      <div style={{ flex: 1, overflow: 'hidden' }}>
        <div
          style={{
            fontSize: 11.5,
            color: isCurrent ? '#fff' : tokens.text,
            fontWeight: isCurrent ? 600 : 400,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {visit.title || visit.canonical_url}
        </div>
        <div
          style={{
            fontSize: 10,
            color: tokens.textDim,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {visit.domain}
        </div>
      </div>
      <button
        onClick={(e) => {
          e.stopPropagation()
          onClose()
        }}
        title="Done with this view"
        style={{
          width: 18,
          height: 18,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          background: 'transparent',
          border: 'none',
          borderRadius: '50%',
          color: hover ? tokens.textMuted : 'transparent',
          fontSize: 12,
          cursor: 'pointer',
          padding: 0,
          transition: 'color 120ms',
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.background = tokens.surfaceMuted
          e.currentTarget.style.color = tokens.text
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = 'transparent'
          e.currentTarget.style.color = hover ? tokens.textMuted : 'transparent'
        }}
      >
        ×
      </button>
    </div>
  )
}

function QueuedRow({
  visit,
  onPromote,
  onDismiss,
}: {
  visit: QueuedVisit
  onPromote: () => void
  onDismiss: () => void
}) {
  const [hover, setHover] = useState(false)
  return (
    <div
      onClick={onPromote}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      title={visit.canonical_url}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '6px 10px',
        background: hover ? tokens.hover : 'transparent',
        cursor: 'pointer',
      }}
    >
      <span
        style={{
          display: 'inline-block',
          width: 10,
          height: 10,
          borderRadius: '50%',
          border: `1.5px solid ${tokens.accent}`,
          background: 'transparent',
          flexShrink: 0,
          marginLeft: 2,
        }}
      />
      <div style={{ flex: 1, overflow: 'hidden' }}>
        <div
          style={{
            fontSize: 11.5,
            color: tokens.text,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {visit.title || visit.canonical_url}
        </div>
        <div
          style={{
            fontSize: 10,
            color: tokens.textDim,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {visit.domain}
        </div>
      </div>
      <button
        onClick={(e) => {
          e.stopPropagation()
          onDismiss()
        }}
        title="Remove from queue"
        style={{
          width: 18,
          height: 18,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          background: 'transparent',
          border: 'none',
          borderRadius: '50%',
          color: hover ? tokens.textMuted : 'transparent',
          fontSize: 12,
          cursor: 'pointer',
          padding: 0,
          transition: 'color 120ms',
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.background = tokens.surfaceMuted
          e.currentTarget.style.color = tokens.text
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = 'transparent'
          e.currentTarget.style.color = hover ? tokens.textMuted : 'transparent'
        }}
      >
        ×
      </button>
    </div>
  )
}
