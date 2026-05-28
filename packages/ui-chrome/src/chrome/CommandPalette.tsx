import { useEffect, useMemo, useRef, useState } from 'react'
import { tokens } from '../styles/tokens'
import { apiFetch } from '../config'

declare global {
  interface Window {
    coolCommandPalette?: {
      onToggle: (cb: () => void) => () => void
    }
  }
}

export interface Command {
  id: string
  label: string
  /** Group hint shown to the right of the row (e.g. "Settings", "View"). */
  category: string
  /** Extra search terms not visible in the label. */
  keywords?: string
  /** Hotkey hint shown faintly on the right (e.g. "Ctrl+G"). */
  hotkey?: string
  /** Icon to render at the start of the row. Plain JSX. */
  icon?: React.ReactNode
  action: () => void | Promise<void>
}

interface Props {
  commands: Command[]
  onClose: () => void
}

/**
 * VS Code style command palette. Ctrl+Shift+P opens it; type to fuzzy
 * filter; ↑/↓ + Enter run. Results render below the input, ranked by
 * how strongly the query matches each command's label / category /
 * keywords.
 */
export function CommandPalette({ commands, onClose }: Props) {
  const [query, setQuery] = useState('')
  const [highlight, setHighlight] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    })
    return () => cancelAnimationFrame(raf)
  }, [])

  // Esc closes globally — listen on window so it works even when
  // focus drifts to a result row via keyboard navigation.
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

  const results = useMemo(() => rankCommands(commands, query), [commands, query])

  // Clamp highlight to valid range when results shrink.
  useEffect(() => {
    if (highlight >= results.length) setHighlight(Math.max(0, results.length - 1))
  }, [results.length, highlight])

  const run = async (cmd: Command) => {
    onClose()
    try {
      await cmd.action()
    } catch (err) {
      console.warn('[CommandPalette] action failed', cmd.id, err)
    }
  }

  return (
    <div
      onMouseDown={(e) => {
        // Click on backdrop dismisses; click inside the card doesn't.
        if (e.target === e.currentTarget) onClose()
      }}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0, 0, 0, 0.45)',
        backdropFilter: 'blur(2px)',
        zIndex: 300,
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'flex-start',
        paddingTop: 'min(15vh, 120px)',
        animation: 'cool-fade-in 120ms ease-out',
      }}
    >
      <div
        style={{
          width: 'min(640px, 90vw)',
          background: tokens.surface,
          border: `1px solid ${tokens.borderStrong}`,
          borderRadius: 10,
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.55)',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          maxHeight: '70vh',
        }}
      >
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setHighlight(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setHighlight((h) => Math.min(results.length - 1, h + 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setHighlight((h) => Math.max(0, h - 1))
            } else if (e.key === 'Enter') {
              e.preventDefault()
              const cmd = results[highlight]
              if (cmd) void run(cmd)
            }
          }}
          placeholder="Type a command…"
          spellCheck={false}
          style={{
            width: '100%',
            padding: '12px 16px',
            background: tokens.bg,
            color: tokens.text,
            border: 'none',
            borderBottom: `1px solid ${tokens.border}`,
            fontSize: 14,
            outline: 'none',
            boxSizing: 'border-box',
          }}
        />
        <div style={{ flex: 1, overflowY: 'auto', padding: 4 }}>
          {results.length === 0 ? (
            <div style={{ padding: 16, color: tokens.textDim, fontSize: 12 }}>
              No matching commands.
            </div>
          ) : (
            results.map((cmd, i) => (
              <button
                key={cmd.id}
                onClick={() => void run(cmd)}
                onMouseEnter={() => setHighlight(i)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  width: '100%',
                  padding: '8px 12px',
                  background: i === highlight ? tokens.hover : 'transparent',
                  border: 'none',
                  borderRadius: 5,
                  color: tokens.text,
                  cursor: 'pointer',
                  textAlign: 'left',
                  fontSize: 12.5,
                  borderLeft:
                    i === highlight ? `2px solid ${tokens.accent}` : '2px solid transparent',
                }}
              >
                <span
                  style={{
                    width: 16,
                    height: 16,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: tokens.textMuted,
                    flexShrink: 0,
                  }}
                >
                  {cmd.icon}
                </span>
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {cmd.label}
                </span>
                <span
                  style={{
                    fontSize: 10.5,
                    color: tokens.textDim,
                    textTransform: 'uppercase',
                    letterSpacing: 0.5,
                    flexShrink: 0,
                  }}
                >
                  {cmd.category}
                </span>
                {cmd.hotkey && (
                  <span
                    style={{
                      fontSize: 10.5,
                      color: tokens.textDim,
                      fontFamily: 'Consolas, monospace',
                      flexShrink: 0,
                    }}
                  >
                    {cmd.hotkey}
                  </span>
                )}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * Simple fuzzy ranker. Returns commands whose query matches:
 *   - exact label  → score 100
 *   - label prefix → score 80 + length-bonus
 *   - label substring → score 50 + position-bonus
 *   - keyword/category substring → score 25
 * Empty query returns all commands in declared order.
 */
function rankCommands(commands: Command[], query: string): Command[] {
  const q = query.trim().toLowerCase()
  if (!q) return commands
  const scored: Array<{ cmd: Command; score: number }> = []
  for (const cmd of commands) {
    const label = cmd.label.toLowerCase()
    const cat = cmd.category.toLowerCase()
    const kw = (cmd.keywords ?? '').toLowerCase()
    let score = 0
    if (label === q) score = 100
    else if (label.startsWith(q)) score = 80 + Math.max(0, 10 - q.length)
    else if (label.includes(q)) score = 50 - Math.min(20, label.indexOf(q))
    else if (kw.includes(q) || cat.includes(q)) score = 25
    else {
      // Letter-sequence fuzzy as a fallback (chars in order).
      let i = 0
      for (const ch of label) {
        if (ch === q[i]) i++
        if (i === q.length) break
      }
      if (i === q.length) score = 10
    }
    if (score > 0) scored.push({ cmd, score })
  }
  scored.sort((a, b) => b.score - a.score || a.cmd.label.localeCompare(b.cmd.label))
  return scored.map((s) => s.cmd)
}

// Settings tab navigation — opens the settings overlay routed to a
// specific tab via the `?tab=` query param the SettingsView reads.
export function openSettingsTabFromPalette(tab: string): void {
  void apiFetch('/settings').catch(() => {}) // touch to keep api warm
  // Actual navigation is done by the host App via openSettingsTab; this
  // helper exists for documentation only.
  void tab
}
