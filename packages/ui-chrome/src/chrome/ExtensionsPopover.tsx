import { useEffect, useRef, useState } from 'react'
import { tokens } from '../styles/tokens'
import { apiFetch } from '../config'

interface ApiExtension {
  id: string
  name: string
  version: string
  iconUrl: string | null
  optionsUrl: string | null
  hasBrowserAction: boolean
  enabled: boolean
}

interface Props {
  hiddenIds: Set<string>
  onToggle: (id: string) => void
  onClose: () => void
}

/**
 * Small popover anchored near the puzzle-piece toolbar button. Lists all
 * installed extensions with their icon + name + a show/hide toggle. The
 * Settings page hosts the same data in a more detailed view; this exists
 * for quick pinning without leaving the page.
 */
export function ExtensionsPopover({ hiddenIds, onToggle, onClose }: Props) {
  const [extensions, setExtensions] = useState<ApiExtension[]>([])
  const ref = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    let cancelled = false
    apiFetch('/extensions')
      .then((r) => r.json())
      .then((j: { extensions: ApiExtension[] }) => {
        // Disabled extensions have no toolbar icon to pin/hide; managed
        // separately in Settings → Extensions.
        if (!cancelled) setExtensions((j.extensions || []).filter((e) => e.enabled))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [onClose])

  return (
    <div
      ref={ref}
      style={{
        position: 'absolute',
        top: 'calc(100% + 6px)',
        right: 0,
        zIndex: 250,
        width: 280,
        maxHeight: 360,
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
        Extensions
      </div>
      {extensions.length === 0 ? (
        <div style={{ padding: 10, color: tokens.textDim, fontSize: 11 }}>None installed.</div>
      ) : (
        extensions.map((e) => {
          const isHidden = hiddenIds.has(e.id)
          return (
            <button
              key={e.id}
              onClick={() => e.hasBrowserAction && onToggle(e.id)}
              disabled={!e.hasBrowserAction}
              title={
                e.hasBrowserAction
                  ? isHidden
                    ? 'Click to pin to toolbar'
                    : 'Click to hide from toolbar'
                  : 'No toolbar icon'
              }
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 9,
                width: '100%',
                padding: '6px 8px',
                background: 'transparent',
                border: 'none',
                borderRadius: 5,
                color: tokens.text,
                cursor: e.hasBrowserAction ? 'pointer' : 'default',
                textAlign: 'left',
              }}
              onMouseEnter={(ev) => {
                if (e.hasBrowserAction) ev.currentTarget.style.background = tokens.hover
              }}
              onMouseLeave={(ev) => {
                ev.currentTarget.style.background = 'transparent'
              }}
            >
              {e.iconUrl ? (
                <img
                  src={e.iconUrl}
                  alt=""
                  style={{
                    width: 18,
                    height: 18,
                    borderRadius: 3,
                    flexShrink: 0,
                    opacity: isHidden ? 0.4 : 1,
                  }}
                />
              ) : (
                <span
                  style={{
                    width: 18,
                    height: 18,
                    borderRadius: 3,
                    background: tokens.surfaceMuted,
                    flexShrink: 0,
                  }}
                />
              )}
              <span
                style={{
                  flex: 1,
                  fontSize: 12,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  color: isHidden ? tokens.textMuted : tokens.text,
                }}
              >
                {e.name}
              </span>
              {e.hasBrowserAction && (
                <span
                  style={{
                    fontSize: 10,
                    padding: '2px 7px',
                    borderRadius: 10,
                    border: `1px solid ${isHidden ? tokens.border : tokens.accent}`,
                    color: isHidden ? tokens.textDim : tokens.text,
                  }}
                >
                  {isHidden ? 'hidden' : 'pinned'}
                </span>
              )}
            </button>
          )
        })
      )}
    </div>
  )
}
