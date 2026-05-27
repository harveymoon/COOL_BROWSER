import { tokens } from '../styles/tokens'

interface Props {
  onBack: () => void
  onForward: () => void
  onReload: () => void
}

export function NavButtons({ onBack, onForward, onReload }: Props) {
  return (
    <div style={{ display: 'flex', gap: 2, marginRight: 8 }}>
      <IconButton onClick={onBack} title="Back">
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M15 18L9 12l6-6" />
        </svg>
      </IconButton>
      <IconButton onClick={onForward} title="Forward">
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M9 18l6-6-6-6" />
        </svg>
      </IconButton>
      <IconButton onClick={onReload} title="Reload">
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M3 12a9 9 0 1 0 3-6.7" />
          <path d="M3 4v5h5" />
        </svg>
      </IconButton>
    </div>
  )
}

interface ActionProps {
  onClick: () => void
  title: string
  highlight?: boolean
  children: React.ReactNode
}

export function ToolbarAction({ onClick, title, highlight, children }: ActionProps) {
  return (
    <IconButton onClick={onClick} title={title} highlight={highlight}>
      {children}
    </IconButton>
  )
}

function IconButton({
  onClick,
  title,
  highlight,
  children,
}: {
  onClick: () => void
  title: string
  highlight?: boolean
  children: React.ReactNode
}) {
  const base = highlight ? tokens.accent : tokens.textMuted
  return (
    <button
      onClick={onClick}
      title={title}
      style={{
        width: 26,
        height: 26,
        borderRadius: 6,
        color: base,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        transition: 'background 100ms ease, color 100ms ease, box-shadow 100ms ease',
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.background = tokens.hover
        e.currentTarget.style.color = highlight ? tokens.accentGlow : tokens.text
        if (highlight) e.currentTarget.style.boxShadow = `0 0 12px ${tokens.accentGlow}55`
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = 'transparent'
        e.currentTarget.style.color = base
        e.currentTarget.style.boxShadow = 'none'
      }}
    >
      {children}
    </button>
  )
}
