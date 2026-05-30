import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../config'

interface Bounds {
  x: number
  y: number
  width: number
  height: number
}
interface DebugTab {
  id: number
  url: string
  title: string
  visible: boolean
  isDestroyed: boolean
  bounds: Bounds | null
}
interface DebugWindow {
  id: number
  focused: boolean
  bounds: Bounds
  contentBounds: Bounds
  extraTopOffset: number
  extraRightInset: number
  tabs: DebugTab[]
  selectedTabId: number | null
}
interface DebugBubblePopover {
  parentWindowId: number
  bounds: Bounds
  destroyed: boolean
}
interface DebugSnapshot {
  windows: DebugWindow[]
  bubblePopover: DebugBubblePopover | null
}

interface Props {
  onClose: () => void
}

/**
 * Floating diagnostic panel that polls /debug/views every second so we can
 * actually SEE which tab is selected, where each WebContentsView sits,
 * what extraTopOffset is set on the window, and whether the bubble popover
 * is alive. Toggled with Ctrl+Shift+D (intercepted in main and dispatched
 * to the chrome host).
 */
export function DebugOverlay({ onClose }: Props) {
  const [snap, setSnap] = useState<DebugSnapshot | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const r = await apiFetch('/debug/views')
      if (!r.ok) throw new Error(String(r.status))
      const data = (await r.json()) as DebugSnapshot
      setSnap(data)
      setErr(null)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
  }, [])

  useEffect(() => {
    refresh()
    const id = window.setInterval(refresh, 1000)
    return () => window.clearInterval(id)
  }, [refresh])

  return (
    <div
      style={{
        position: 'fixed',
        top: 'calc(env(titlebar-area-height, 31px) + 40px)',
        right: 12,
        width: 460,
        maxHeight: '80vh',
        background: 'rgba(10, 10, 18, 0.96)',
        border: '1px solid #ff8e5c',
        borderRadius: 8,
        boxShadow: '0 18px 48px rgba(0,0,0,0.7)',
        zIndex: 9000,
        color: 'var(--cool-text, #d8d8e6)',
        fontFamily: 'ui-monospace, Menlo, Consolas, monospace',
        fontSize: 11,
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '8px 12px',
          borderBottom: '1px solid #2c2c52',
          background: 'rgba(255, 142, 92, 0.08)',
        }}
      >
        <span style={{ color: '#ff8e5c', fontWeight: 700 }}>◉ DEBUG</span>
        <span style={{ color: 'var(--cool-text-muted, #a0a0c0)' }}>views · refreshes every 1s</span>
        <span style={{ flex: 1 }} />
        <button
          onClick={refresh}
          title="Refresh now"
          style={{
            background: 'transparent',
            border: '1px solid #2c2c52',
            color: 'var(--cool-text-muted, #a0a0c0)',
            padding: '2px 8px',
            borderRadius: 4,
            cursor: 'pointer',
            fontSize: 10,
          }}
        >
          ↻
        </button>
        <button
          onClick={onClose}
          title="Close (Ctrl+Shift+D)"
          style={{
            background: 'transparent',
            border: 'none',
            color: 'var(--cool-text-muted, #a0a0c0)',
            cursor: 'pointer',
            fontSize: 14,
            padding: '0 4px',
          }}
        >
          ×
        </button>
      </div>

      <div style={{ overflowY: 'auto', padding: 12, flex: 1 }}>
        {err && <div style={{ color: '#ff7c8a', marginBottom: 8 }}>error: {err}</div>}
        {!snap && !err && <div style={{ color: 'var(--cool-text-dim, #7a7a99)' }}>loading…</div>}
        {snap && (
          <>
            <div style={{ color: '#7ce8ff', marginBottom: 6 }}>
              windows: {snap.windows.length}
              {snap.bubblePopover ? ' · popover: alive' : ' · popover: -'}
            </div>
            {snap.windows.map((w) => (
              <WindowCard key={w.id} win={w} />
            ))}
            {snap.bubblePopover && (
              <div
                style={{
                  marginTop: 10,
                  padding: '8px 10px',
                  background: 'rgba(125, 92, 255, 0.1)',
                  border: '1px solid #7c7cff',
                  borderRadius: 6,
                }}
              >
                <div style={{ color: '#9d7cff', fontWeight: 700, marginBottom: 4 }}>
                  bubble popover
                </div>
                <div>parent window: {snap.bubblePopover.parentWindowId}</div>
                <div>
                  bounds: x={snap.bubblePopover.bounds.x} y={snap.bubblePopover.bounds.y}{' '}
                  {snap.bubblePopover.bounds.width}×{snap.bubblePopover.bounds.height}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function WindowCard({ win }: { win: DebugWindow }) {
  return (
    <div
      style={{
        marginBottom: 12,
        border: `1px solid ${win.focused ? '#7ce8ff' : '#2c2c52'}`,
        borderRadius: 6,
        padding: 8,
        background: 'rgba(20, 20, 34, 0.5)',
      }}
    >
      <div
        style={{
          color: win.focused ? '#7ce8ff' : 'var(--cool-text-muted, #a0a0c0)',
          fontWeight: 700,
        }}
      >
        window {win.id} {win.focused ? '· FOCUSED' : ''}
      </div>
      <div style={{ color: 'var(--cool-text-dim, #7a7a99)', fontSize: 10 }}>
        content {win.contentBounds.width}×{win.contentBounds.height} @ ({win.contentBounds.x},
        {win.contentBounds.y})
      </div>
      <div style={{ color: '#ffb46e', fontSize: 10, marginTop: 2 }}>
        extraTopOffset: <b>{win.extraTopOffset}</b> · extraRightInset: <b>{win.extraRightInset}</b>
      </div>
      <div style={{ color: '#9d7cff', fontSize: 10, marginTop: 2 }}>
        tabs: {win.tabs.length} · selected: {win.selectedTabId ?? 'none'}
      </div>
      <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
        {win.tabs.map((t) => (
          <TabRow key={t.id} tab={t} isSelected={t.id === win.selectedTabId} />
        ))}
      </div>
    </div>
  )
}

function TabRow({ tab, isSelected }: { tab: DebugTab; isSelected: boolean }) {
  const tag = tab.isDestroyed ? '☠' : !tab.visible ? '◎' : isSelected ? '◉' : '○'
  const tagColor = tab.isDestroyed
    ? '#ff7c8a'
    : !tab.visible
      ? 'var(--cool-text-dim, #7a7a99)'
      : isSelected
        ? '#7ce8ff'
        : 'var(--cool-text, #d8d8e6)'
  // Diagnose "stuck on stay cool / about:blank" tabs.
  const isStayCool = tab.url.includes('new-tab.html') || tab.url === 'about:blank' || tab.url === ''
  const titleColor = isStayCool ? '#ffb46e' : 'var(--cool-text, #d8d8e6)'
  return (
    <div
      style={{
        padding: '4px 6px',
        background: isSelected ? 'rgba(125, 232, 255, 0.08)' : 'transparent',
        border: `1px solid ${isSelected ? '#7ce8ff44' : '#1c1c33'}`,
        borderRadius: 4,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
        <span style={{ color: tagColor, width: 14 }}>{tag}</span>
        <span style={{ color: 'var(--cool-text-muted, #a0a0c0)' }}>{tab.id}</span>
        <span
          style={{
            color: titleColor,
            flex: 1,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {tab.title || tab.url || '(blank)'}
        </span>
      </div>
      {tab.bounds && (
        <div style={{ color: 'var(--cool-text-faint, #5a5a8a)', fontSize: 9.5, marginLeft: 20 }}>
          {tab.bounds.width}×{tab.bounds.height} @ ({tab.bounds.x},{tab.bounds.y})
        </div>
      )}
      <div
        style={{
          color: 'var(--cool-text-faint, #5a5a8a)',
          fontSize: 9.5,
          marginLeft: 20,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {tab.url || '(no url)'}
      </div>
    </div>
  )
}
