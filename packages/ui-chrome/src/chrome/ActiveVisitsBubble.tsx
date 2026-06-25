import { useEffect, useRef, useState, type MouseEvent } from 'react'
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
    coolPip?: {
      openActive: () => Promise<{ ok: boolean; reason?: string }>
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
  activeTabId,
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
  // chrome.tabs API surfaces `audible` (Electron's media-started-playing
  // / media-paused → onUpdated). If ANY visible tab is currently
  // emitting sound, light up a speaker glyph on the pill so the user
  // knows which window is making noise without having to click in.
  const audibleCount = tabs.filter((t) => t.audible && !isStayCoolPage(t.url)).length
  // PiP target is the currently-selected tab. We only enable the click
  // when the selected tab is itself audible; if the user is hearing
  // sound from a background tab, the click would just try to PiP the
  // silent foreground page. Cleaner to require an explicit switch.
  const activeIsAudible = !!tabs.find((t) => t.id === activeTabId)?.audible
  const triggerPip = (e: MouseEvent) => {
    e.stopPropagation()
    window.coolPip?.openActive().then((r) => {
      if (!r?.ok && r?.reason === 'no-video') {
        console.warn('[cool/pip] no <video> on the active page')
      }
    })
  }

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
        title={`${activeCount} active${queuedCount ? ` · ${queuedCount} queued` : ''}${audibleCount ? ` · ${audibleCount} playing audio` : ''}`}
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
        {audibleCount > 0 &&
          (activeIsAudible ? (
            <span
              role="button"
              aria-label="Pop out video (Picture in Picture)"
              title="Pop out video — Picture in Picture"
              onClick={triggerPip}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                marginLeft: 2,
                padding: 1,
                borderRadius: 4,
                cursor: 'pointer',
              }}
              onMouseEnter={(e) => {
                ;(e.currentTarget as HTMLSpanElement).style.background = tokens.hover
              }}
              onMouseLeave={(e) => {
                ;(e.currentTarget as HTMLSpanElement).style.background = 'transparent'
              }}
            >
              <svg width={11} height={11} viewBox="0 0 11 11" fill="none">
                <path d="M1.5 4 H3.2 L5.4 2 V9 L3.2 7 H1.5 Z" fill={tokens.accent} />
                <path
                  d="M6.6 3.5 Q8.4 5.5 6.6 7.5"
                  stroke={tokens.accent}
                  strokeWidth={1}
                  strokeLinecap="round"
                  fill="none"
                />
                <path
                  d="M7.9 2.4 Q10.4 5.5 7.9 8.6"
                  stroke={tokens.accent}
                  strokeWidth={1}
                  strokeLinecap="round"
                  opacity={0.6}
                  fill="none"
                />
              </svg>
              {/* Tiny pop-out chevron overlay so the click affordance reads as "pop out" */}
              <svg
                width={6}
                height={6}
                viewBox="0 0 6 6"
                fill="none"
                style={{ marginLeft: 1, opacity: 0.85 }}
              >
                <path
                  d="M1 5 L5 1 M3 1 H5 V3"
                  stroke={tokens.accent}
                  strokeWidth={1}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
          ) : (
            <span
              aria-hidden
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                marginLeft: 2,
              }}
            >
              <svg width={11} height={11} viewBox="0 0 11 11" fill="none">
                <path d="M1.5 4 H3.2 L5.4 2 V9 L3.2 7 H1.5 Z" fill={tokens.accent} />
                <path
                  d="M6.6 3.5 Q8.4 5.5 6.6 7.5"
                  stroke={tokens.accent}
                  strokeWidth={1}
                  strokeLinecap="round"
                  fill="none"
                />
                <path
                  d="M7.9 2.4 Q10.4 5.5 7.9 8.6"
                  stroke={tokens.accent}
                  strokeWidth={1}
                  strokeLinecap="round"
                  opacity={0.6}
                  fill="none"
                />
              </svg>
            </span>
          ))}
      </button>
    </div>
  )
}
