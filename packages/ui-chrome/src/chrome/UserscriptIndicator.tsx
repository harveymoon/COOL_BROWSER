import { useEffect, useRef, useState } from 'react'
import { tokens } from '../styles/tokens'
import { apiFetch } from '../config'
import { ToolbarAction } from './NavButtons'

interface Match {
  id: string
  name: string | null
  matches: string[]
  run_at: string
}

interface Props {
  url: string | undefined
  /** Open the Settings panel routed to the Userscripts tab. */
  onOpenUserscripts: () => void
  /** Controlled — App owns this so it can include the popover's height
   * in the page-view top-inset (otherwise the dropdown is occluded by
   * the page's WebContentsView). */
  open: boolean
  onOpenChange: (next: boolean) => void
}

/**
 * Toolbar indicator: lights up when ≥1 enabled userscript matches the
 * current tab's URL. Click → small popover that lists matched scripts and
 * offers a "Create one for this site" shortcut to Settings → Userscripts.
 *
 * Polls /userscripts/matches on every URL change (and once every 8s as a
 * cheap heartbeat for in-place navigations the chrome.tabs API misses).
 */
export function UserscriptIndicator({ url, onOpenUserscripts, open, onOpenChange }: Props) {
  const [matches, setMatches] = useState<Match[]>([])
  const popoverOpen = open
  const setPopoverOpen = (next: boolean | ((prev: boolean) => boolean)) =>
    onOpenChange(typeof next === 'function' ? next(open) : next)
  const popoverRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!url) {
      setMatches([])
      return
    }
    let cancelled = false
    function fetchMatches(): void {
      apiFetch('/userscripts/matches?url=' + encodeURIComponent(url!))
        .then((r) => r.json())
        .then((j: { matches: Match[] }) => {
          if (cancelled) return
          setMatches(j.matches || [])
        })
        .catch(() => {})
    }
    fetchMatches()
    const id = setInterval(fetchMatches, 8000)
    return () => {
      cancelled = true
      clearInterval(id)
    }
  }, [url])

  // Click-outside closes the popover.
  useEffect(() => {
    if (!popoverOpen) return
    const onDoc = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setPopoverOpen(false)
      }
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [popoverOpen])

  const active = matches.length > 0
  const title = active
    ? `${matches.length} userscript${matches.length === 1 ? '' : 's'} active`
    : 'No userscripts on this page'

  return (
    <div style={{ position: 'relative' }}>
      <ToolbarAction title={title} highlight={active} onClick={() => setPopoverOpen((v) => !v)}>
        {/* code/curly-braces glyph — universally legible for "script" */}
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
        {active && (
          <span
            style={{
              position: 'absolute',
              top: -2,
              right: -2,
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: 'var(--cool-accent, #7c7cff)',
              boxShadow: '0 0 6px var(--cool-accent, #7c7cff)',
              pointerEvents: 'none',
            }}
          />
        )}
      </ToolbarAction>
      {popoverOpen && (
        <div
          ref={popoverRef}
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            right: 0,
            zIndex: 250,
            width: 260,
            maxHeight: 340,
            overflowY: 'auto',
            background: tokens.surface,
            border: `1px solid ${tokens.borderStrong}`,
            borderRadius: 8,
            boxShadow: '0 12px 32px rgba(0,0,0,0.55)',
            padding: 6,
          }}
        >
          <div
            style={{
              fontSize: 10,
              color: tokens.textDim,
              textTransform: 'uppercase',
              letterSpacing: 0.6,
              padding: '6px 8px 4px',
              fontWeight: 600,
            }}
          >
            Userscripts {active ? `· ${matches.length} running` : '· none'}
          </div>
          {active ? (
            matches.map((m) => (
              <button
                key={m.id}
                onClick={() => {
                  onOpenUserscripts()
                  setPopoverOpen(false)
                }}
                title={m.matches.join('\n')}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                  width: '100%',
                  padding: '6px 8px',
                  background: 'transparent',
                  border: 'none',
                  borderRadius: 5,
                  color: tokens.text,
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = tokens.hover
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = 'transparent'
                }}
              >
                <span style={{ fontSize: 12, fontWeight: 600 }}>{m.name || '(no @name)'}</span>
                <span
                  style={{
                    fontSize: 10,
                    color: tokens.textDim,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {m.run_at} · {m.matches[0]}
                  {m.matches.length > 1 ? ` +${m.matches.length - 1}` : ''}
                </span>
              </button>
            ))
          ) : (
            <div style={{ padding: 10, color: tokens.textDim, fontSize: 11.5 }}>
              No userscripts run on this page.
            </div>
          )}
          <div
            style={{
              borderTop: `1px solid ${tokens.border}`,
              marginTop: 4,
              paddingTop: 6,
            }}
          >
            <button
              onClick={() => {
                onOpenUserscripts()
                setPopoverOpen(false)
              }}
              style={{
                width: '100%',
                padding: '6px 8px',
                background: 'transparent',
                border: 'none',
                color: tokens.accent,
                fontSize: 11.5,
                fontWeight: 600,
                cursor: 'pointer',
                textAlign: 'left',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = tokens.hover
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = 'transparent'
              }}
            >
              {active ? 'Manage userscripts…' : '+ Create one for this site…'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
