import { useEffect, useState } from 'react'
import type { ApiClient, ApiSemanticsStatus } from '../api/useApi'
import {
  DEFAULT_CLUSTERS,
  type ClustersFilter,
  type ColorBy,
  type GraphFilters,
  type HeatmapColorBy,
} from './filters'

interface Props {
  api: ApiClient
  filters: GraphFilters
  onChange: (next: GraphFilters) => void
}

/**
 * Floating Clusters panel — sibling to FilterPanel on the opposite
 * side of the canvas. Splits the v1 semantics "mode" dropdown into
 * three independent axes:
 *   1) Layout influence: domain / tag / topic strength sliders
 *   2) Color theme: pick one palette for node fills (domain | tag |
 *      topic | source | none). 'source' colors each node by which
 *      centroid pulls it strongest right now.
 *   3) Heatmap: optional background bubbles, can use any palette
 *      including 'source' so the heatmap reveals which factor is
 *      organizing each region of the canvas.
 *
 * Plus: similarity edges toggle, topic recluster button, preset
 * shortcut buttons.
 */
export function ClustersPanel({ api, filters, onChange }: Props) {
  const [expanded, setExpanded] = useState(false)
  const [status, setStatus] = useState<ApiSemanticsStatus | null>(null)
  const c = filters.clusters

  const set = (patch: Partial<ClustersFilter>) => {
    onChange({ ...filters, clusters: { ...c, ...patch } })
  }

  useEffect(() => {
    if (!expanded) return
    let alive = true
    const poll = () => {
      api
        .semanticsStatus()
        .then((s) => {
          if (alive) setStatus(s)
        })
        .catch(() => {})
    }
    poll()
    const id = window.setInterval(poll, 3000)
    return () => {
      alive = false
      window.clearInterval(id)
    }
  }, [api, expanded])

  const indexedAtLeastSome = (status?.indexed ?? 0) > 0
  const semanticsEnabled = !!status?.enabled

  // Count axes that diverge from default so the pill shows "Clusters · 2"
  // when the user has tweaked things.
  const tweakCount = (() => {
    let n = 0
    if (c.domainStrength !== DEFAULT_CLUSTERS.domainStrength) n++
    if (c.tagStrength !== DEFAULT_CLUSTERS.tagStrength) n++
    if (c.topicStrength !== DEFAULT_CLUSTERS.topicStrength) n++
    if (c.colorBy !== DEFAULT_CLUSTERS.colorBy) n++
    if (c.heatmap !== DEFAULT_CLUSTERS.heatmap) n++
    if (c.showSemanticEdges !== DEFAULT_CLUSTERS.showSemanticEdges) n++
    if (!filters.showEdges) n++
    return n
  })()

  if (!expanded) {
    return (
      <button
        onClick={() => setExpanded(true)}
        title="Clusters & semantics layout"
        style={pillStyle}
      >
        ◇ Clusters
        {tweakCount > 0 && <span style={pillBadge}>{tweakCount}</span>}
      </button>
    )
  }

  return (
    <div style={panelStyle}>
      <div style={panelHeader}>
        <span style={{ fontWeight: 700, fontSize: 12, color: 'var(--cool-text, #d8d8e6)' }}>
          Clusters
        </span>
        <span style={{ flex: 1 }} />
        <button onClick={() => setExpanded(false)} style={collapseBtn} title="Collapse">
          ×
        </button>
      </div>

      <SectionLabel>Layout influence</SectionLabel>
      <Muted>How strongly each grouping pulls nodes toward its centroid.</Muted>
      <Slider
        label="Domain"
        value={c.domainStrength}
        onChange={(v) => set({ domainStrength: v })}
      />
      <Slider label="Tag" value={c.tagStrength} onChange={(v) => set({ tagStrength: v })} />
      <Slider
        label="Topic"
        value={c.topicStrength}
        onChange={(v) => set({ topicStrength: v })}
        disabled={!semanticsEnabled || !indexedAtLeastSome}
        disabledHint={
          !semanticsEnabled
            ? 'Enable semantic indexing in Settings → Semantics'
            : !indexedAtLeastSome
              ? 'No pages indexed yet'
              : undefined
        }
      />

      <SectionLabel>Color by</SectionLabel>
      <ChipGroup<ColorBy>
        value={c.colorBy}
        options={[
          { id: 'domain', label: 'Domain' },
          { id: 'tag', label: 'Tag' },
          { id: 'topic', label: 'Topic', disabled: !semanticsEnabled || !indexedAtLeastSome },
          { id: 'source', label: 'Source', hint: 'Each node colored by its strongest attractor' },
          { id: 'none', label: 'None' },
        ]}
        onChange={(v) => set({ colorBy: v })}
      />

      <SectionLabel>Heatmap</SectionLabel>
      <label style={toggleLabel}>
        <input
          type="checkbox"
          checked={c.heatmap}
          onChange={(e) => set({ heatmap: e.target.checked })}
        />
        <span>Show colored bubbles behind nodes</span>
      </label>
      {c.heatmap && (
        <ChipGroup<HeatmapColorBy>
          value={c.heatmapColorBy}
          options={[
            { id: 'source', label: 'Source', hint: 'Color by strongest attractor (default)' },
            { id: 'domain', label: 'Domain' },
            { id: 'tag', label: 'Tag' },
            { id: 'topic', label: 'Topic', disabled: !semanticsEnabled || !indexedAtLeastSome },
          ]}
          onChange={(v) => set({ heatmapColorBy: v })}
        />
      )}

      <SectionLabel>Edges</SectionLabel>
      <label style={toggleLabel}>
        <input
          type="checkbox"
          checked={filters.showEdges}
          onChange={(e) => onChange({ ...filters, showEdges: e.target.checked })}
        />
        <span>Show navigation / spawn / search edges</span>
      </label>
      <Muted>
        Off frees nodes from link springs so domain / tag / topic centroid pulls dominate the layout
        — clusters separate more cleanly.
      </Muted>

      <label style={{ ...toggleLabel, marginTop: 10 }}>
        <input
          type="checkbox"
          checked={c.showSemanticEdges}
          disabled={!semanticsEnabled || !indexedAtLeastSome}
          onChange={(e) => set({ showSemanticEdges: e.target.checked })}
        />
        <span>Draw thin teal edges between similar pages</span>
      </label>
      {c.showSemanticEdges && (
        <>
          <Slider
            label={`Threshold · ${c.edgeThreshold.toFixed(2)}`}
            value={(c.edgeThreshold - 0.4) / 0.55}
            onChange={(v) => set({ edgeThreshold: 0.4 + v * 0.55 })}
          />
          <Muted style={{ marginTop: 4 }}>Higher = only very-similar pages get linked.</Muted>
        </>
      )}

      <SectionLabel>Presets</SectionLabel>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
        <button
          onClick={() =>
            onChange({ ...filters, clusters: { ...DEFAULT_CLUSTERS }, showEdges: true })
          }
          style={presetBtn}
        >
          Reset
        </button>
        <button
          onClick={() =>
            onChange({
              ...filters,
              showEdges: true,
              clusters: {
                ...c,
                domainStrength: 1,
                tagStrength: 1,
                topicStrength: 0,
                colorBy: 'domain',
                heatmap: false,
                showSemanticEdges: false,
              },
            })
          }
          style={presetBtn}
          title="Domain wheel, no topic effects, edges on"
        >
          Pure constellation
        </button>
        <button
          onClick={() =>
            onChange({
              ...filters,
              // Hiding nav edges lets topic centroids dominate cleanly.
              showEdges: false,
              clusters: {
                ...c,
                domainStrength: 0,
                tagStrength: 0,
                topicStrength: 1,
                colorBy: 'topic',
                heatmap: true,
                heatmapColorBy: 'topic',
                showSemanticEdges: true,
              },
            })
          }
          style={presetBtn}
          disabled={!semanticsEnabled || !indexedAtLeastSome}
          title="Topics dominate layout + color + heatmap; nav edges off"
        >
          View topics only
        </button>
      </div>

      <SectionLabel>Topic management</SectionLabel>
      {status ? (
        <Muted>
          {status.indexed} / {status.total} indexed · {status.topics.length} topics
          {status.lastBuiltAt > 0 && (
            <>
              {' · last cluster '}
              {new Date(status.lastBuiltAt).toLocaleDateString()}
            </>
          )}
        </Muted>
      ) : (
        <Muted>Loading status…</Muted>
      )}
      <div style={{ marginTop: 6 }}>
        <button
          onClick={() => api.semanticsRecluster()}
          disabled={!semanticsEnabled || !indexedAtLeastSome}
          style={{
            ...presetBtn,
            opacity: !semanticsEnabled || !indexedAtLeastSome ? 0.5 : 1,
          }}
          title="Re-run k-means on current embeddings"
        >
          Recluster
        </button>
      </div>
    </div>
  )
}

function Slider({
  label,
  value,
  onChange,
  disabled,
  disabledHint,
}: {
  label: string
  value: number
  onChange: (v: number) => void
  disabled?: boolean
  disabledHint?: string
}) {
  return (
    <label
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        fontSize: 11,
        color: disabled ? 'var(--cool-text-faint, #5a5a8a)' : 'var(--cool-text-muted, #a0a0c0)',
        marginTop: 6,
        opacity: disabled ? 0.6 : 1,
      }}
      title={disabled ? disabledHint : undefined}
    >
      <span>
        {label}{' '}
        {!disabled && (
          <span style={{ color: 'var(--cool-text-dim, #7a7a99)' }}>· {value.toFixed(2)}</span>
        )}
      </span>
      <input
        type="range"
        min={0}
        max={1}
        step={0.05}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ width: '100%', accentColor: 'var(--cool-accent, #7c7cff)' }}
      />
    </label>
  )
}

function ChipGroup<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T
  options: Array<{ id: T; label: string; hint?: string; disabled?: boolean }>
  onChange: (v: T) => void
}) {
  return (
    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
      {options.map((o) => {
        const active = o.id === value
        return (
          <button
            key={o.id}
            onClick={() => !o.disabled && onChange(o.id)}
            disabled={o.disabled}
            title={o.hint}
            style={{
              padding: '3px 9px',
              background: active ? 'var(--cool-active, #26264d)' : 'transparent',
              color: active
                ? '#fff'
                : o.disabled
                  ? 'var(--cool-text-faint, #5a5a8a)'
                  : 'var(--cool-text-muted, #a0a0c0)',
              border: `1px solid ${active ? 'var(--cool-accent, #7c7cff)' : 'var(--cool-border, #20203a)'}`,
              borderRadius: 12,
              fontSize: 11,
              cursor: o.disabled ? 'not-allowed' : 'pointer',
              opacity: o.disabled ? 0.5 : 1,
            }}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

function Muted({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <div
      style={{
        color: 'var(--cool-text-dim, #7a7a99)',
        fontSize: 10.5,
        lineHeight: 1.45,
        marginTop: 4,
        ...style,
      }}
    >
      {children}
    </div>
  )
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        fontSize: 9.5,
        fontWeight: 700,
        color: 'var(--cool-text-dim, #7a7a99)',
        textTransform: 'uppercase',
        letterSpacing: 0.6,
        marginTop: 14,
      }}
    >
      {children}
    </div>
  )
}

const pillStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '4px 10px',
  background: 'rgba(20, 20, 34, 0.92)',
  backdropFilter: 'blur(6px)',
  border: '1px solid var(--cool-border, #20203a)',
  borderRadius: 999,
  color: 'var(--cool-text-muted, #a0a0c0)',
  fontSize: 11.5,
  cursor: 'pointer',
  boxShadow: '0 6px 18px rgba(0,0,0,0.4)',
}

const pillBadge: React.CSSProperties = {
  minWidth: 18,
  padding: '0 5px',
  background: 'var(--cool-accent, #7c7cff)',
  color: '#fff',
  borderRadius: 999,
  fontSize: 10,
  fontWeight: 700,
  textAlign: 'center',
  lineHeight: '14px',
}

const panelStyle: React.CSSProperties = {
  width: 260,
  maxHeight: '80vh',
  overflowY: 'auto',
  padding: '8px 12px 14px',
  background: 'rgba(20, 20, 34, 0.96)',
  backdropFilter: 'blur(6px)',
  border: '1px solid var(--cool-border, #20203a)',
  borderRadius: 8,
  boxShadow: '0 12px 32px rgba(0,0,0,0.55)',
  color: 'var(--cool-text, #d8d8e6)',
  fontSize: 12,
}

const panelHeader: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  marginBottom: 4,
}

const collapseBtn: React.CSSProperties = {
  width: 22,
  height: 22,
  borderRadius: 999,
  border: '1px solid var(--cool-border, #20203a)',
  background: 'transparent',
  color: 'var(--cool-text-muted, #a0a0c0)',
  cursor: 'pointer',
  fontSize: 13,
  padding: 0,
}

const toggleLabel: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  fontSize: 11,
  color: 'var(--cool-text, #d8d8e6)',
  cursor: 'pointer',
  marginTop: 6,
}

const presetBtn: React.CSSProperties = {
  padding: '3px 10px',
  background: 'transparent',
  border: '1px solid var(--cool-border-strong, #2c2c52)',
  borderRadius: 999,
  color: 'var(--cool-text-muted, #a0a0c0)',
  fontSize: 11,
  cursor: 'pointer',
}
