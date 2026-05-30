import { useEffect, useRef } from 'react'

export interface NodeMenuItem {
  label: string
  onClick: () => void
  danger?: boolean
}

export interface NodeMenuProps {
  x: number
  y: number
  title: string
  url: string
  items: NodeMenuItem[]
  onClose: () => void
}

export function NodeMenu({ x, y, title, url, items, onClose }: NodeMenuProps) {
  const ref = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    // setTimeout so the click that opened the menu doesn't immediately close it.
    const t = setTimeout(() => {
      document.addEventListener('mousedown', onDocClick)
      document.addEventListener('keydown', onEsc)
    }, 0)
    return () => {
      clearTimeout(t)
      document.removeEventListener('mousedown', onDocClick)
      document.removeEventListener('keydown', onEsc)
    }
  }, [onClose])

  return (
    <div
      ref={ref}
      style={{
        position: 'absolute',
        left: x,
        top: y,
        zIndex: 100,
        minWidth: 220,
        background: 'var(--cool-surface, #141422)',
        border: '1px solid var(--cool-border-strong, #2c2c52)',
        borderRadius: 8,
        boxShadow: '0 12px 36px rgba(0, 0, 0, 0.6)',
        padding: 6,
        fontSize: 12,
        color: 'var(--cool-text, #d8d8e6)',
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        style={{
          padding: '6px 8px 8px',
          borderBottom: '1px solid var(--cool-border, #20203a)',
          marginBottom: 4,
        }}
      >
        <div
          style={{
            fontWeight: 600,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {title}
        </div>
        <div
          style={{
            color: 'var(--cool-text-dim, #7a7a99)',
            fontSize: 10.5,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            marginTop: 2,
          }}
        >
          {url}
        </div>
      </div>
      {items.map((item, i) => (
        <button
          key={i}
          onClick={() => {
            item.onClick()
            onClose()
          }}
          style={{
            display: 'block',
            width: '100%',
            textAlign: 'left',
            padding: '6px 10px',
            borderRadius: 4,
            background: 'transparent',
            border: 'none',
            color: item.danger ? '#ff7c8a' : 'var(--cool-text, #d8d8e6)',
            cursor: 'pointer',
            fontSize: 12,
          }}
          onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--cool-active, #26264d)')}
          onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}
