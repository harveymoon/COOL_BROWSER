import { useEffect, useRef, useState } from 'react'
import { tokens } from '../styles/tokens'
import type { ChromeTab } from '../hooks/useChromeTabs'
import { useQueuedVisits } from '../hooks/useQueuedVisits'
import { isStayCoolPage } from '../utils/stayCool'

declare global {
  interface Window {
    coolBubble?: {
      open: (rect: { x: number; y: number; width: number; height: number }) => void
      close: () => void
      onOpened: (cb: () => void) => () => void
      onClosed: (cb: () => void) => () => void
    }
  }
}

interface Props {
  tabs: ChromeTab[]
  activeTabId: number | null
  onSelect: (id: number) => void
  onClose: (id: number) => void
  onSpawn: () => void
}

/**
 * Top-left corner pill that opens a floating popover BrowserWindow
 * positioned right below it. The popover itself is a separate window
 * (PopoverApp) — using a window instead of in-chrome HTML so it can
 * truly overlay the page WebContentsView, which would otherwise occlude
 * any CSS-positioned dropdown. The bubble keeps showing the active +
 * queued counts even when the popover is closed; the props for
 * onSelect/onClose/onSpawn are unused by this component now (the popover
 * window manages those actions via the API) but kept on the interface to
 * avoid breaking callers.
 */
export function ActiveVisitsBubble({
  tabs,
  activeTabId: _activeTabId,
  onSelect: _onSelect,
  onClose: _onClose,
  onSpawn: _onSpawn,
}: Props) {
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  // Timestamp of the last close event from main. Used to suppress an
  // immediate reopen when the user clicks the pill while the popover is
  // open: the click blurs the popover (closing it) BEFORE the pill's
  // onClick fires — without this guard, onClick sees open=false and
  // reopens. Standard dropdown-toggle race.
  const recentlyClosedAt = useRef(0)
  const { queued } = useQueuedVisits()

  // Listen for window-spawned and window-closed signals from main so the
  // pill highlight tracks the popover's actual lifecycle (including blur-
  // triggered close).
  useEffect(() => {
    if (!window.coolBubble) return
    const offOpen = window.coolBubble.onOpened(() => setOpen(true))
    const offClose = window.coolBubble.onClosed(() => {
      setOpen(false)
      recentlyClosedAt.current = Date.now()
    })
    return () => {
      offOpen()
      offClose()
    }
  }, [])

  const toggle = () => {
    if (open) {
      window.coolBubble?.close()
      return
    }
    // Just-closed-by-our-own-click guard: treat the click as the close,
    // don't immediately reopen.
    if (Date.now() - recentlyClosedAt.current < 250) return
    const btn = buttonRef.current
    if (!btn) return
    const rect = btn.getBoundingClientRect()
    window.coolBubble?.open({
      x: Math.round(rect.left),
      y: Math.round(rect.bottom + 4),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    })
  }

  // Exclude the stay-cool fallback page from the count — it's a
  // standby state, not a meaningful visit. The popover itself still
  // lists them (so the user can switch between blank tabs if they
  // really want to), only the bubble count is filtered.
  const activeCount = tabs.filter((t) => !isStayCoolPage(t.url)).length
  const queuedCount = queued.length

  return (
    <div
      style={{
        position: 'fixed',
        left: 'calc(env(titlebar-area-x, 0) + 6px)',
        top: 'calc(env(titlebar-area-y, 0) + 4px)',
        zIndex: 250,
        ['WebkitAppRegion' as any]: 'no-drag',
      }}
    >
      <button
        ref={buttonRef}
        onClick={toggle}
        title={`${activeCount} active${queuedCount ? ` · ${queuedCount} queued` : ''}`}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          height: 22,
          padding: '0 9px',
          background: open ? tokens.active : tokens.surface,
          border: `1px solid ${open ? tokens.accent : tokens.border}`,
          borderRadius: 999,
          color: tokens.text,
          fontSize: 11,
          fontWeight: 600,
          cursor: 'pointer',
          boxShadow: open ? `0 0 0 2px ${tokens.accentGlow}` : 'none',
          ['WebkitAppRegion' as any]: 'no-drag',
        }}
      >
        <span
          style={{
            display: 'inline-block',
            width: 6,
            height: 6,
            borderRadius: '50%',
            background: tokens.accent,
            boxShadow: `0 0 6px ${tokens.accentGlow}`,
          }}
        />
        {activeCount}
        {queuedCount > 0 && (
          <span
            style={{
              color: tokens.textMuted,
              fontWeight: 500,
              fontSize: 10,
            }}
          >
            +{queuedCount}
          </span>
        )}
      </button>
    </div>
  )
}
