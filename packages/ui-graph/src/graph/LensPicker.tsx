import { useState } from 'react'
import { ALL_LENSES, type Lens } from './lens'

export function LensPicker({ active, onChange }: { active: Lens; onChange: (lens: Lens) => void }) {
  const [hovered, setHovered] = useState<Lens | null>(null)
  return (
    <div style={{ display: 'flex', gap: 4, position: 'relative' }}>
      {ALL_LENSES.map((l) => {
        const isActive = l.id === active
        return (
          <button
            key={l.id}
            onClick={() => onChange(l.id)}
            onMouseEnter={() => setHovered(l.id)}
            onMouseLeave={() => setHovered((h) => (h === l.id ? null : h))}
            title={l.hint}
            style={{
              padding: '4px 10px',
              borderRadius: 6,
              border:
                '1px solid ' +
                (isActive ? 'var(--cool-accent, #7c7cff)' : 'var(--cool-border, #20203a)'),
              background: isActive ? 'var(--cool-active, #26264d)' : 'transparent',
              color: isActive ? '#fff' : 'var(--cool-text-muted, #a0a0c0)',
              cursor: 'pointer',
              fontSize: 12,
            }}
          >
            {l.label}
          </button>
        )
      })}
      {hovered && <LensTooltip lens={hovered} />}
    </div>
  )
}

function LensTooltip({ lens }: { lens: Lens }) {
  const spec = ALL_LENSES.find((l) => l.id === lens)
  if (!spec) return null
  return (
    <div
      style={{
        position: 'absolute',
        top: 'calc(100% + 6px)',
        left: 0,
        zIndex: 110,
        maxWidth: 320,
        background: 'rgba(20, 20, 34, 0.97)',
        border: '1px solid var(--cool-border-strong, #2c2c52)',
        borderRadius: 8,
        padding: '8px 12px',
        fontSize: 11.5,
        color: 'var(--cool-text, #d8d8e6)',
        boxShadow: '0 10px 30px rgba(0,0,0,0.5)',
        pointerEvents: 'none',
        lineHeight: 1.45,
      }}
    >
      <div style={{ fontWeight: 600, color: '#fff', marginBottom: 4 }}>{spec.label}</div>
      <div>{spec.description}</div>
    </div>
  )
}
