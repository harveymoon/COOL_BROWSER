import { useState } from 'react'
import { ALL_LENSES, type Lens } from './lens'

function lensLabel(id: Lens): string {
  return ALL_LENSES.find((l) => l.id === id)?.label ?? id
}

interface NodeEntry {
  swatch:
    | string
    | { kind: 'ring'; outer: string; inner: string }
    | { kind: 'hue' }
    | { kind: 'hollow'; ring: string }
  label: string
}

interface EdgeEntry {
  color: string
  label: string
}

const NODES: NodeEntry[] = [
  { swatch: '#7ce8ff', label: 'Active visit (open now) · largest' },
  { swatch: '#ffd166', label: 'Saved visit (starred) · medium gold' },
  { swatch: { kind: 'hue' }, label: 'Closed visit · color = domain' },
  {
    swatch: { kind: 'hollow', ring: 'var(--cool-accent, #7c7cff)' },
    label: 'Queued visit · click in bubble to open',
  },
]

// Each lens explains its OWN edges so legend doesn't lie about what's drawn.
const EDGES_BY_LENS: Record<Lens, EdgeEntry[]> = {
  constellation: [
    { color: '#9d7cff', label: 'Spawn (right-click → "Visit site")' },
    { color: '#ffb46e', label: 'Search (right-click → search the web)' },
    { color: '#6868a0', label: 'Navigation (within-tab link click)' },
  ],
  'session-path': [
    { color: '#9d7cff', label: 'Spawn (branch downward to new row)' },
    { color: '#4d4d75', label: 'Navigation (continues right on same row)' },
  ],
  tag: [{ color: '#ff8e5c', label: "Shared-tag edge (color = tag's color)" }],
  live: [],
}

export function Legend({
  lens,
  nodeCount,
  edgeCount,
}: {
  lens: Lens
  nodeCount: number
  edgeCount: number
}) {
  const [open, setOpen] = useState(true)
  const edges = EDGES_BY_LENS[lens]

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        title="Show legend"
        style={{
          position: 'absolute',
          bottom: 16,
          left: 16,
          // Above the active-ring overlay SVG (zIndex 50) and the sigma
          // canvas — otherwise sigma eats the click and you can't reopen.
          zIndex: 60,
          padding: '5px 11px',
          background: 'rgba(20, 20, 34, 0.92)',
          backdropFilter: 'blur(6px)',
          border: '1px solid var(--cool-border, #20203a)',
          borderRadius: 999,
          color: 'var(--cool-text, #d8d8e6)',
          fontSize: 11,
          cursor: 'pointer',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          boxShadow: '0 6px 18px rgba(0, 0, 0, 0.4)',
        }}
      >
        <span style={{ color: 'var(--cool-accent, #7c7cff)', fontWeight: 700, fontSize: 12 }}>
          ?
        </span>
        Key
      </button>
    )
  }

  return (
    <div
      style={{
        position: 'absolute',
        bottom: 16,
        left: 16,
        // Above the active-ring overlay SVG (zIndex 50) and the sigma
        // canvas so node draws don't paint over the legend AND clicks on
        // the minimize button aren't swallowed by sigma.
        zIndex: 60,
        background: 'rgba(20, 20, 34, 0.92)',
        backdropFilter: 'blur(6px)',
        border: '1px solid var(--cool-border, #20203a)',
        borderRadius: 8,
        fontSize: 11,
        color: 'var(--cool-text, #d8d8e6)',
        minWidth: 240,
        boxShadow: '0 10px 30px rgba(0, 0, 0, 0.5)',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '7px 10px 7px 12px',
          borderBottom: '1px solid var(--cool-border, #20203a)',
        }}
      >
        <span style={{ color: 'var(--cool-accent, #7c7cff)', fontWeight: 700, fontSize: 12 }}>
          ?
        </span>
        <span style={{ fontWeight: 600, color: 'var(--cool-text, #d8d8e6)', fontSize: 11.5 }}>
          Key
        </span>
        <span style={{ flex: 1 }} />
        <button
          onClick={() => setOpen(false)}
          title="Minimize"
          style={{
            background: 'transparent',
            border: 'none',
            color: 'var(--cool-text-muted, #a0a0c0)',
            cursor: 'pointer',
            fontSize: 13,
            padding: '0 4px',
            lineHeight: 1,
          }}
        >
          −
        </button>
      </div>
      <div style={{ padding: '10px 14px', pointerEvents: 'none' }}>
        <SectionLabel>Nodes</SectionLabel>
        {NODES.map((e, i) => (
          <Row key={i} swatch={e.swatch} label={e.label} />
        ))}

        {edges.length > 0 && (
          <>
            <Divider />
            <SectionLabel>Edges · {lensLabel(lens)} lens</SectionLabel>
            {edges.map((e, i) => (
              <Row key={i} swatch={e.color} label={e.label} isEdge />
            ))}
          </>
        )}

        <Divider />
        <div style={{ color: 'var(--cool-text-dim, #7a7a99)', fontSize: 10 }}>
          {nodeCount} nodes · {edgeCount} edges
        </div>
      </div>
    </div>
  )
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        fontWeight: 600,
        fontSize: 10,
        color: 'var(--cool-text-muted, #a0a0c0)',
        textTransform: 'uppercase',
        letterSpacing: 0.6,
        marginBottom: 6,
      }}
    >
      {children}
    </div>
  )
}

function Divider() {
  return (
    <div
      style={{
        height: 1,
        background: 'var(--cool-border, #20203a)',
        margin: '8px 0',
      }}
    />
  )
}

function Row({
  swatch,
  label,
  isEdge,
}: {
  swatch: NodeEntry['swatch']
  label: string
  isEdge?: boolean
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0' }}>
      <Swatch swatch={swatch} isEdge={isEdge} />
      <span>{label}</span>
    </div>
  )
}

function Swatch({ swatch, isEdge }: { swatch: NodeEntry['swatch']; isEdge?: boolean }) {
  if (typeof swatch === 'string') {
    if (isEdge) {
      // Edges render as a short line segment so they read as edges not nodes.
      return (
        <span
          style={{
            display: 'inline-block',
            width: 14,
            height: 2,
            background: swatch,
            borderRadius: 1,
            flexShrink: 0,
            boxShadow: `0 0 4px ${swatch}80`,
          }}
        />
      )
    }
    return (
      <span
        style={{
          width: 12,
          height: 12,
          borderRadius: '50%',
          background: swatch,
          boxShadow: `0 0 6px ${swatch}80`,
          flexShrink: 0,
        }}
      />
    )
  }
  if (swatch.kind === 'ring') {
    return (
      <span
        style={{
          width: 12,
          height: 12,
          borderRadius: '50%',
          background: swatch.inner,
          border: `2px solid ${swatch.outer}`,
          boxShadow: `0 0 8px ${swatch.outer}`,
          flexShrink: 0,
        }}
      />
    )
  }
  if (swatch.kind === 'hollow') {
    return (
      <span
        style={{
          width: 12,
          height: 12,
          borderRadius: '50%',
          background: 'transparent',
          border: `1.5px solid ${swatch.ring}`,
          flexShrink: 0,
        }}
      />
    )
  }
  return (
    <span
      style={{
        width: 12,
        height: 12,
        borderRadius: '50%',
        background:
          'conic-gradient(from 0deg, #ff6b6b, #ffd166, #06d6a0, #118ab2, #c77dff, #ff6b6b)',
        flexShrink: 0,
      }}
    />
  )
}
