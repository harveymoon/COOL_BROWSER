import { forwardRef, useEffect, useRef, useState } from 'react'
import { tokens } from '../styles/tokens'
import { buildGraphUrl, config } from '../config'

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
  const [value, setValue] = useState(url)
  const [focused, setFocused] = useState(false)
  const wrapRef = useRef<HTMLDivElement | null>(null)

  // Bubble every focus transition up — App.tsx coalesces all space
  // reservations into one place so we don't fight other reservers.
  useEffect(() => {
    onFocusChange?.(focused)
  }, [focused, onFocusChange])

  useEffect(() => {
    if (!focused) setValue(url)
  }, [url, focused])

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
            setValue(url)
            setFocused(false)
            ;(e.target as HTMLInputElement).blur()
          }
        }}
        spellCheck={false}
        placeholder="search history or enter URL"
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
          onLoad={onIframeLoad}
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
