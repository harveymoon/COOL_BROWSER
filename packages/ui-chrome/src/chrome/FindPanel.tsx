import { useCallback, useEffect, useRef, useState } from 'react'
import { tokens } from '../styles/tokens'

declare global {
  interface Window {
    coolFind?: {
      search: (query: string) => Promise<FindMatch[]>
      jump: (query: string, idx: number) => void
      clear: () => void
      setPanelWidth: (width: number) => void
      onToggle: (cb: () => void) => () => void
    }
  }
}

export interface FindMatch {
  idx: number
  snippet: string
  hitOffset: number
  hitLen: number
}

interface Props {
  onClose: () => void
}

const PANEL_WIDTH = 340

/**
 * Right-side find-in-page panel. Type to scan the active page; results
 * appear as a list with surrounding snippets. Click a row to scroll the
 * page to that match and visually highlight it. Esc closes the panel and
 * clears highlights.
 */
export function FindPanel({ onClose }: Props) {
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<FindMatch[]>([])
  const [activeIdx, setActiveIdx] = useState<number | null>(null)
  const [searching, setSearching] = useState(false)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  // Reserve horizontal space + focus the search input on mount. The
  // main process calls win.webContents.focus() when sending the toggle
  // IPC so the chrome host has keyboard focus by the time we try to
  // grab the input — but we still schedule on rAF + select() so the
  // call lands after React paint and any prior selection is cleared.
  useEffect(() => {
    window.coolFind?.setPanelWidth(PANEL_WIDTH)
    const raf = requestAnimationFrame(() => {
      const el = inputRef.current
      if (!el) return
      el.focus()
      el.select()
    })
    return () => {
      cancelAnimationFrame(raf)
      window.coolFind?.setPanelWidth(0)
      window.coolFind?.clear()
    }
  }, [])

  // Debounced live search as the user types.
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    const q = query.trim()
    if (!q) {
      setMatches([])
      setActiveIdx(null)
      window.coolFind?.clear()
      return
    }
    setSearching(true)
    debounceRef.current = setTimeout(async () => {
      try {
        const found = (await window.coolFind?.search(q)) ?? []
        setMatches(found)
        if (found.length > 0) {
          setActiveIdx(0)
          window.coolFind?.jump(q, 0)
        } else {
          setActiveIdx(null)
        }
      } finally {
        setSearching(false)
      }
    }, 180)
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [query])

  const onJump = useCallback(
    (idx: number) => {
      setActiveIdx(idx)
      window.coolFind?.jump(query.trim(), idx)
    },
    [query],
  )

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'ArrowDown' || (e.key === 'Enter' && !e.shiftKey)) {
      if (matches.length === 0) return
      e.preventDefault()
      const next = activeIdx == null ? 0 : (activeIdx + 1) % matches.length
      onJump(next)
    } else if (e.key === 'ArrowUp' || (e.key === 'Enter' && e.shiftKey)) {
      if (matches.length === 0) return
      e.preventDefault()
      const prev =
        activeIdx == null ? matches.length - 1 : (activeIdx - 1 + matches.length) % matches.length
      onJump(prev)
    }
  }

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
        <span style={{ fontWeight: 600, fontSize: 12, color: tokens.text }}>Find in page</span>
        <span style={{ flex: 1 }} />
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

      <div style={{ padding: '8px 10px 6px 10px', position: 'relative' }}>
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="search this page…"
          spellCheck={false}
          style={{
            width: '100%',
            padding: '6px 28px 6px 10px',
            background: tokens.bg,
            color: tokens.text,
            border: `1px solid ${tokens.border}`,
            borderRadius: 6,
            fontSize: 12,
            outline: 'none',
            boxSizing: 'border-box',
          }}
        />
        <span
          style={{
            position: 'absolute',
            right: 18,
            top: '50%',
            transform: 'translateY(-50%)',
            color: tokens.textDim,
            fontSize: 10.5,
            pointerEvents: 'none',
          }}
        >
          {searching
            ? '…'
            : matches.length > 0
              ? `${(activeIdx ?? 0) + 1}/${matches.length}`
              : query.trim()
                ? '0'
                : ''}
        </span>
      </div>

      <div style={{ flex: 1, overflowY: 'auto' }}>
        {!query.trim() ? (
          <Hint text="Type to search the active page. Enter / ↓ / ↑ to navigate." />
        ) : matches.length === 0 && !searching ? (
          <Hint text="No matches on this page." />
        ) : (
          matches.map((m) => (
            <MatchRow
              key={m.idx}
              match={m}
              query={query.trim()}
              isActive={m.idx === activeIdx}
              onClick={() => onJump(m.idx)}
            />
          ))
        )}
      </div>
    </div>
  )
}

function MatchRow({
  match,
  query,
  isActive,
  onClick,
}: {
  match: FindMatch
  query: string
  isActive: boolean
  onClick: () => void
}) {
  const lower = match.snippet.toLowerCase()
  const q = query.toLowerCase()
  const idx = lower.indexOf(q)
  const before = idx >= 0 ? match.snippet.slice(0, idx) : match.snippet
  const hit = idx >= 0 ? match.snippet.slice(idx, idx + q.length) : ''
  const after = idx >= 0 ? match.snippet.slice(idx + q.length) : ''
  return (
    <div
      onClick={onClick}
      style={{
        padding: '7px 12px',
        background: isActive ? tokens.active : 'transparent',
        borderLeft: isActive ? `2px solid ${tokens.accent}` : '2px solid transparent',
        cursor: 'pointer',
        fontSize: 11.5,
        lineHeight: 1.45,
        color: tokens.text,
        wordBreak: 'break-word',
      }}
      onMouseEnter={(e) => {
        if (!isActive) e.currentTarget.style.background = tokens.hover
      }}
      onMouseLeave={(e) => {
        if (!isActive) e.currentTarget.style.background = 'transparent'
      }}
    >
      {before}
      <span style={{ background: '#ffd166', color: '#0d0d14', padding: '0 2px', borderRadius: 2 }}>
        {hit}
      </span>
      {after}
    </div>
  )
}

function Hint({ text }: { text: string }) {
  return (
    <div style={{ padding: 14, color: tokens.textDim, fontSize: 11, fontStyle: 'italic' }}>
      {text}
    </div>
  )
}
