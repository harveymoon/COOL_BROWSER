import { forwardRef, useEffect, useRef, useState } from 'react'
import { tokens } from '../styles/tokens'
import { buildGraphUrl, config } from '../config'
import { isStayCoolPage } from '../utils/stayCool'

// Exposed by the shell preload via contextBridge. Asks main to reserve
// vertical space for the dropdown so it isn't occluded by the page view.
declare global {
  interface Window {
    coolUrlbar?: {
      requestSpace: (height: number) => void
      releaseSpace: () => void
      onCloseRequest: (cb: () => void) => () => void
    }
  }
}

interface Props {
  url: string
  onSubmit: (urlOrQuery: string) => void
  /** Bubbles the URL bar's focus state up to App.tsx so the single
   * coalesced requestSpace effect can include it. Without this, Urlbar
   * had its own competing requestSpace effect that fought App.tsx's,
   * causing the page WebContentsView bounds to thrash. */
  onFocusChange?: (focused: boolean) => void
}

/**
 * URL bar with history autocomplete dropdown.
 * - Focus → opens dropdown showing recent / matching visits
 * - Type → debounced search across title + URL
 * - ArrowDown/Up navigate; Enter selects highlighted (or submits typed input)
 * - Esc dismisses dropdown and restores the original URL
 *
 * Future (deferred): graph-overlay-on-focus behavior from the plan — the
 * dropdown is a tactical predecessor that ships value today.
 */
export const Urlbar = forwardRef<HTMLInputElement, Props>(function Urlbar(
  { url, onSubmit, onFocusChange }: Props,
  ref,
) {
  // Treat the stay-cool fallback URL as "no URL" — the input shows an
  // empty value with a "click here to start" placeholder instead of
  // exposing the internal chrome-extension://…/new-tab.html string.
  const stayCool = isStayCoolPage(url)
  const displayUrl = stayCool ? '' : url
  const [value, setValue] = useState(displayUrl)
  const [focused, setFocused] = useState(false)
  const wrapRef = useRef<HTMLDivElement | null>(null)

  // Bubble every focus transition up — App.tsx coalesces all space
  // reservations into one place so we don't fight other reservers.
  useEffect(() => {
    onFocusChange?.(focused)
  }, [focused, onFocusChange])

  useEffect(() => {
    if (!focused) setValue(displayUrl)
  }, [displayUrl, focused])

  // Clicks outside dismiss the overlay without committing.
  useEffect(() => {
    if (!focused) return
    const onDoc = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setFocused(false)
      }
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [focused])

  // Also close when main signals (page WebContentsView gained focus, or Esc
  // pressed while focused in the page). The chrome UI's own document
  // listeners can't see those.
  useEffect(() => {
    if (!window.coolUrlbar?.onCloseRequest) return
    return window.coolUrlbar.onCloseRequest(() => setFocused(false))
  }, [])

  // Space reservation for the URL-bar overlay is now handled by App.tsx's
  // single coalesced effect — we only own the focus state here.
  const overlayVisible = focused

  // Push search query into the graph iframe as the user types. The iframe
  // listens via window.message and updates its filters.search live, no reload.
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  useEffect(() => {
    if (!overlayVisible) return
    iframeRef.current?.contentWindow?.postMessage({ type: 'cool:search', q: value }, '*')
  }, [value, overlayVisible])

  // Graph iframe posts `cool:close-overlay` when the user clicks a node so
  // the WebContentsView reservation gets released before the page swap.
  useEffect(() => {
    if (!overlayVisible) return
    const onMsg = (e: MessageEvent) => {
      if (e.data && typeof e.data === 'object' && e.data.type === 'cool:close-overlay') {
        setFocused(false)
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [overlayVisible])
  const sendCurrentSearch = () => {
    iframeRef.current?.contentWindow?.postMessage({ type: 'cool:search', q: value }, '*')
  }

  const graphOverlayUrl = config.graphBase
    ? `${buildGraphUrl()}${buildGraphUrl().includes('?') ? '&' : '?'}overlay=1`
    : null

  return (
    <div
      ref={wrapRef}
      style={{
        flex: '1 0 auto',
        height: '100%',
        display: 'flex',
        alignItems: 'center',
        position: 'relative',
      }}
    >
      <input
        ref={ref}
        id="cool-urlbar"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onFocus={(e) => {
          setFocused(true)
          e.currentTarget.select()
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            onSubmit(resolveSubmission(value))
            setFocused(false)
          } else if (e.key === 'Escape') {
            setValue(displayUrl)
            setFocused(false)
            ;(e.target as HTMLInputElement).blur()
          }
        }}
        spellCheck={false}
        placeholder={stayCool ? 'click here to start' : 'search history or enter URL'}
        style={{
          width: '100%',
          height: '1.6rem',
          background: tokens.bg,
          color: tokens.text,
          border: `1px solid ${focused ? tokens.accent : tokens.border}`,
          borderRadius: 14,
          padding: '0 0.75rem',
          outline: 'none',
          transition: 'border-color 120ms ease, box-shadow 120ms ease',
          boxShadow: focused
            ? `0 0 0 3px var(--cool-accent-glow, rgba(124, 124, 255, 0.18))`
            : 'none',
        }}
      />
      {overlayVisible && (
        <FullScreenOverlay
          graphUrl={graphOverlayUrl}
          iframeRef={iframeRef}
          onIframeLoad={sendCurrentSearch}
          onClose={() => setFocused(false)}
        />
      )}
    </div>
  )
})

function FullScreenOverlay({
  graphUrl,
  iframeRef,
  onIframeLoad,
  onClose,
}: {
  graphUrl: string | null
  iframeRef: React.MutableRefObject<HTMLIFrameElement | null>
  onIframeLoad: () => void
  onClose: () => void
}) {
  // Position relative to the viewport (not the URL bar) so the overlay can
  // fill the entire cleared page-area below the toolbar. Suggestions are
  // not rendered — the graph itself filters + balloons matches per node.
  const [favOnly, setFavOnly] = useState(false)
  const [listMode, setListMode] = useState(false)
  // Push the favorites-only state into the graph iframe. The iframe
  // receives via window.message and updates its local filter, then
  // refreshes sigma.
  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage({ type: 'cool:filter-starred', on: favOnly }, '*')
  }, [favOnly, iframeRef])
  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage({ type: 'cool:list-mode', on: listMode }, '*')
  }, [listMode, iframeRef])
  // Iframe (graph) bubbles hotkey requests up here — chrome owns the
  // canonical toggle state so the pill display and the iframe filter
  // never drift apart.
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (!e.data || typeof e.data !== 'object') return
      if (e.data.type === 'cool:request-toggle-favorites') {
        setFavOnly((v) => !v)
      } else if (e.data.type === 'cool:request-toggle-list-mode') {
        setListMode((v) => !v)
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [])
  return (
    <div
      style={{
        position: 'fixed',
        top: 'calc(env(titlebar-area-height, 31px) + 32px)',
        left: 0,
        right: 0,
        bottom: 0,
        background: tokens.bg,
        borderTop: `1px solid ${tokens.accent}`,
        zIndex: 200,
        boxShadow: '0 12px 32px rgba(0,0,0,0.6)',
        animation: 'cool-fade-in 140ms ease-out',
      }}
    >
      {graphUrl && (
        <iframe
          ref={iframeRef}
          src={graphUrl}
          onLoad={() => {
            onIframeLoad()
            // Re-send the current toggle on iframe (re)load so a
            // page-internal navigation in the iframe doesn't drop the
            // user's setting silently.
            iframeRef.current?.contentWindow?.postMessage(
              { type: 'cool:filter-starred', on: favOnly },
              '*',
            )
          }}
          title="Graph overlay"
          style={{
            width: '100%',
            height: '100%',
            border: 'none',
            display: 'block',
            background: tokens.bg,
          }}
        />
      )}
      <button
        onClick={() => setListMode((v) => !v)}
        title={
          listMode
            ? 'List view — click for grid (or press L)'
            : 'List view (favorites pinned top, press L)'
        }
        style={{
          position: 'absolute',
          top: 12,
          right: 116,
          height: 26,
          padding: '0 12px',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          background: listMode ? tokens.accent : 'rgba(20, 20, 34, 0.92)',
          backdropFilter: 'blur(6px)',
          border: `1px solid ${listMode ? tokens.accent : tokens.border}`,
          borderRadius: 999,
          color: listMode ? tokens.bg : tokens.textMuted,
          cursor: 'pointer',
          fontSize: 11.5,
          fontWeight: 600,
          lineHeight: 1,
          boxShadow: '0 6px 18px rgba(0,0,0,0.5)',
          zIndex: 1,
        }}
        onMouseEnter={(e) => {
          if (listMode) return
          e.currentTarget.style.color = tokens.text
          e.currentTarget.style.borderColor = tokens.accent
        }}
        onMouseLeave={(e) => {
          if (listMode) return
          e.currentTarget.style.color = tokens.textMuted
          e.currentTarget.style.borderColor = tokens.border
        }}
      >
        ☰ list
      </button>
      <button
        onClick={() => setFavOnly((v) => !v)}
        title={
          favOnly ? 'Showing only saved pages — click to show all' : 'Show only saved pages (★)'
        }
        style={{
          position: 'absolute',
          top: 12,
          right: 46,
          height: 26,
          padding: '0 12px',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          background: favOnly ? tokens.accent : 'rgba(20, 20, 34, 0.92)',
          backdropFilter: 'blur(6px)',
          border: `1px solid ${favOnly ? tokens.accent : tokens.border}`,
          borderRadius: 999,
          color: favOnly ? tokens.bg : tokens.textMuted,
          cursor: 'pointer',
          fontSize: 11.5,
          fontWeight: 600,
          lineHeight: 1,
          boxShadow: '0 6px 18px rgba(0,0,0,0.5)',
          zIndex: 1,
        }}
        onMouseEnter={(e) => {
          if (favOnly) return
          e.currentTarget.style.color = tokens.text
          e.currentTarget.style.borderColor = tokens.accent
        }}
        onMouseLeave={(e) => {
          if (favOnly) return
          e.currentTarget.style.color = tokens.textMuted
          e.currentTarget.style.borderColor = tokens.border
        }}
      >
        <span style={{ fontSize: 13, lineHeight: 1 }}>★</span>
        only
      </button>
      <button
        onClick={onClose}
        title="Close (Esc)"
        aria-label="Close URL search overlay"
        style={{
          position: 'absolute',
          top: 12,
          right: 12,
          width: 26,
          height: 26,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'rgba(20, 20, 34, 0.92)',
          backdropFilter: 'blur(6px)',
          border: `1px solid ${tokens.border}`,
          borderRadius: 999,
          color: tokens.textMuted,
          cursor: 'pointer',
          fontSize: 14,
          lineHeight: 1,
          padding: 0,
          boxShadow: '0 6px 18px rgba(0,0,0,0.5)',
          zIndex: 1,
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.color = tokens.text
          e.currentTarget.style.borderColor = tokens.accent
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.color = tokens.textMuted
          e.currentTarget.style.borderColor = tokens.border
        }}
      >
        ×
      </button>
    </div>
  )
}

// Note: SuggestionList + Favicon components were removed when the URL bar
// switched to full-screen graph overlay (the graph itself now visually
// surfaces matches via balloon-on-match in bunch mode). Keeping the
// useUrlSuggestions hook around so the activeTab dropdown can come back
// later if we want a hybrid.

function resolveSubmission(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return 'about:blank'
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed
  if (/^[a-z]+:[^/]/i.test(trimmed)) return trimmed // chrome://, about:, cool://
  if (!trimmed.includes(' ') && /\./.test(trimmed)) {
    return `https://${trimmed}`
  }
  return `https://duckduckgo.com/?q=${encodeURIComponent(trimmed)}`
}
