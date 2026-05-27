import { tokens } from '../styles/tokens'

// Mirror of ui-graph's Lens union — duplicated here because the two packages
// don't share a runtime. Keep in sync with ui-graph/src/graph/lens.ts.
export type GraphLens = 'constellation' | 'session-path' | 'tag' | 'live'

interface Spec {
  id: GraphLens
  label: string
  hint: string
}

const LENSES: ReadonlyArray<Spec> = [
  {
    id: 'constellation',
    label: 'Constellation',
    hint: 'The persistent layout. Drag any node; positions are saved.',
  },
  {
    id: 'session-path',
    label: 'Session Path',
    hint: 'Each session as its own horizontal tree, stacked newest-on-top.',
  },
  {
    id: 'tag',
    label: 'Tag',
    hint: 'Only tagged pages. Pages sharing a tag are wired together.',
  },
  {
    id: 'live',
    label: 'Live',
    hint: 'Only currently-open visits, rendered as live thumbnails.',
  },
]

export function GraphLensPicker({
  active,
  onChange,
}: {
  active: GraphLens
  onChange: (lens: GraphLens) => void
}) {
  return (
    <div style={{ display: 'flex', gap: 4 }}>
      {LENSES.map((l) => {
        const isActive = l.id === active
        return (
          <button
            key={l.id}
            onClick={() => onChange(l.id)}
            title={l.hint}
            style={{
              padding: '3px 9px',
              borderRadius: 5,
              border: '1px solid ' + (isActive ? tokens.accent : tokens.border),
              background: isActive ? tokens.hover : 'transparent',
              color: isActive ? tokens.text : tokens.textMuted,
              cursor: 'pointer',
              fontSize: 11.5,
              lineHeight: 1.2,
            }}
          >
            {l.label}
          </button>
        )
      })}
    </div>
  )
}
