import { useState } from 'react'
import { DEFAULT_CLUSTERS, resolveTimeRange, timeCutoff } from './filters'
import type { GraphFilters, NodeScale, TimeWindow } from './filters'

interface Props {
  filters: GraphFilters
  onChange: (next: GraphFilters) => void
  availableDomains: string[]
  availableTags: string[]
  heatmapOn: boolean
  onHeatmapChange: (on: boolean) => void
  /** How many visits the API returned for the current time window. */
  loadedCount: number
}

const TIME_OPTIONS: ReadonlyArray<{ id: TimeWindow; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: 'week', label: 'Last 7 days' },
  { id: 'month', label: 'Last 30 days' },
  { id: 'quarter', label: 'Last 3 months' },
  { id: 'year', label: 'Last year' },
  { id: 'all', label: 'All time' },
  { id: 'custom', label: 'Custom range…' },
]

/** Format an epoch-ms timestamp for a <input type="date"> value (yyyy-mm-dd, local). */
function toDateInputValue(ms: number): string {
  if (!ms) return ''
  const d = new Date(ms)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** Parse a date-input value back to ms. Empty string → 0 (unbounded). */
function fromDateInputValue(s: string, endOfDay = false): number {
  if (!s) return 0
  const [y, m, d] = s.split('-').map(Number)
  if (!y || !m || !d) return 0
  return endOfDay
    ? new Date(y, m - 1, d, 23, 59, 59, 999).getTime()
    : new Date(y, m - 1, d, 0, 0, 0, 0).getTime()
}

const SCALE_OPTIONS: ReadonlyArray<{ id: NodeScale; label: string; hint: string }> = [
  { id: 'count', label: 'Visit count', hint: 'Bigger = visited more often' },
  { id: 'duration', label: 'Total time on page', hint: 'Bigger = more cumulative dwell' },
  { id: 'recency', label: 'Recency', hint: 'Bigger = more recently visited' },
]

const QUIET_MAX_MS = 300_000 // 5 minutes

function activeFilterCount(f: GraphFilters, heatmapOn: boolean): number {
  let n = 0
  if (f.time !== 'all') n++
  if (f.starredOnly) n++
  if (f.minDwellMs > 0) n++
  if (f.domains.size > 0) n++
  if (f.tags.size > 0) n++
  if (f.search.length > 0) n++
  if (heatmapOn) n++
  // Default is ON; only count toward "active filters" when the user has
  // explicitly hidden queued visits so the badge reminds them.
  if (!f.showQueued) n++
  if (!f.showEdges) n++
  return n
}

function formatDwell(ms: number): string {
  if (ms <= 0) return 'Off'
  const s = Math.round(ms / 1000)
  if (s < 60) return s + 's'
  const m = Math.floor(s / 60)
  const rem = s - m * 60
  return rem === 0 ? m + 'm' : m + 'm ' + rem + 's'
}

/**
 * Floating, collapsible panel hosting every non-essential filter + the
 * domain-heatmap toggle. Sits in the top-left of the graph area. Collapsed,
 * it's a small pill ("Filters · 3") so the canvas isn't crowded.
 */
export function FilterPanel({
  filters,
  onChange,
  availableDomains,
  availableTags,
  heatmapOn,
  onHeatmapChange,
  loadedCount,
}: Props) {
  const [open, setOpen] = useState(false)
  const [domainOpen, setDomainOpen] = useState(false)
  const [tagOpen, setTagOpen] = useState(false)
  const count = activeFilterCount(filters, heatmapOn)
  const hasAny = count > 0

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        title={
          hasAny ? `${count} active filter${count === 1 ? '' : 's'} · click to expand` : 'Filters'
        }
        style={{
          ...PILL_BASE,
          background: hasAny ? 'var(--cool-active, #26264d)' : 'rgba(20, 20, 34, 0.92)',
          color: hasAny ? '#fff' : '#d8d8e6',
          borderColor: hasAny ? 'var(--cool-accent, #7c7cff)' : 'var(--cool-border, #20203a)',
        }}
      >
        <FunnelIcon />
        <span>Filters{hasAny ? ` · ${count}` : ''}</span>
      </button>
    )
  }

  return (
    <div
      style={{
        ...PANEL_BASE,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '8px 10px',
          borderBottom: '1px solid var(--cool-border, #20203a)',
        }}
      >
        <FunnelIcon />
        <span style={{ fontWeight: 600, color: '#d8d8e6', fontSize: 11.5 }}>Filters</span>
        {hasAny && (
          <span style={{ fontSize: 10, color: 'var(--cool-accent, #7c7cff)' }}>· {count}</span>
        )}
        <span style={{ flex: 1 }} />
        {hasAny && (
          <button
            onClick={() => {
              onChange({
                time: 'all',
                starredOnly: false,
                domains: new Set(),
                tags: new Set(),
                minDwellMs: 0,
                search: '',
                nodeScale: filters.nodeScale,
                showQueued: true,
                showEdges: true,
                customSinceMs: 0,
                customUntilMs: 0,
                clusters: DEFAULT_CLUSTERS,
              })
              onHeatmapChange(false)
            }}
            title="Reset everything"
            style={{
              padding: '2px 7px',
              background: 'transparent',
              border: '1px solid var(--cool-border, #20203a)',
              borderRadius: 10,
              color: '#ff9aab',
              fontSize: 10,
              cursor: 'pointer',
            }}
          >
            Clear
          </button>
        )}
        <button
          onClick={() => setOpen(false)}
          title="Collapse (panel keeps state)"
          style={{
            background: 'transparent',
            border: 'none',
            color: '#a0a0c0',
            cursor: 'pointer',
            fontSize: 13,
            padding: '0 4px',
            lineHeight: 1,
          }}
        >
          −
        </button>
      </div>

      <div style={{ padding: '10px 12px 12px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <Field label="Search">
          <SearchBox value={filters.search} onChange={(v) => onChange({ ...filters, search: v })} />
        </Field>

        <Field
          label={`Time · ${loadedCount.toLocaleString()} visit${loadedCount === 1 ? '' : 's'} in window`}
        >
          <TimeRangePicker filters={filters} onChange={onChange} />
          {loadedCount >= 50000 && (
            <div
              style={{
                fontSize: 10,
                color: '#ffb46e',
                marginTop: 4,
              }}
            >
              At server cap (50,000) — older visits not loaded. Narrow the window to see them.
            </div>
          )}
        </Field>

        <Field label="Scale nodes by">
          <select
            value={filters.nodeScale}
            onChange={(e) => onChange({ ...filters, nodeScale: e.target.value as NodeScale })}
            title={SCALE_OPTIONS.find((o) => o.id === filters.nodeScale)?.hint}
            style={{
              width: '100%',
              padding: '4px 6px',
              background: 'var(--cool-bg, #0d0d14)',
              color: '#d8d8e6',
              border: '1px solid var(--cool-border, #20203a)',
              borderRadius: 6,
              fontSize: 11.5,
              outline: 'none',
              cursor: 'pointer',
            }}
          >
            {SCALE_OPTIONS.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>

        <Field label={`Quiet > ${formatDwell(filters.minDwellMs)}`}>
          <input
            type="range"
            min={0}
            max={QUIET_MAX_MS}
            step={1000}
            value={filters.minDwellMs}
            onChange={(e) => onChange({ ...filters, minDwellMs: Number(e.target.value) })}
            title="Pages with less total dwell render as tiny dots (active + starred exempt)"
            style={{ width: '100%', accentColor: 'var(--cool-accent, #7c7cff)' }}
          />
        </Field>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Chip
            active={filters.starredOnly}
            gold={filters.starredOnly}
            onClick={() => onChange({ ...filters, starredOnly: !filters.starredOnly })}
            title="Show only starred pages"
          >
            ★ Saved only
          </Chip>
          <Chip
            active={heatmapOn}
            onClick={() => onHeatmapChange(!heatmapOn)}
            title="Translucent per-domain bubbles behind the graph"
          >
            ◑ Heatmap
          </Chip>
          <Chip
            active={filters.showQueued}
            onClick={() => onChange({ ...filters, showQueued: !filters.showQueued })}
            title="Hollow nodes for links you queued for later but haven't opened"
          >
            ◯ Queued
          </Chip>
          <Chip
            active={filters.showEdges}
            onClick={() => onChange({ ...filters, showEdges: !filters.showEdges })}
            title="Show navigation / spawn / search edges. Off frees nodes from link springs so domain / tag / topic centroid pulls organize the layout."
          >
            ── Edges
          </Chip>
        </div>

        <Field label="Domain">
          <MultiSelect
            open={domainOpen}
            setOpen={setDomainOpen}
            all={availableDomains}
            selected={filters.domains}
            onToggle={(d) => {
              const next = new Set(filters.domains)
              if (next.has(d)) next.delete(d)
              else next.add(d)
              onChange({ ...filters, domains: next })
            }}
            onClear={() => onChange({ ...filters, domains: new Set() })}
          />
        </Field>

        <Field label="Tag">
          <MultiSelect
            open={tagOpen}
            setOpen={setTagOpen}
            all={availableTags}
            selected={filters.tags}
            onToggle={(t) => {
              const next = new Set(filters.tags)
              if (next.has(t)) next.delete(t)
              else next.add(t)
              onChange({ ...filters, tags: next })
            }}
            onClear={() => onChange({ ...filters, tags: new Set() })}
          />
        </Field>
      </div>
    </div>
  )
}

const PILL_BASE: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '5px 11px',
  border: '1px solid var(--cool-border, #20203a)',
  borderRadius: 999,
  fontSize: 11,
  cursor: 'pointer',
  backdropFilter: 'blur(6px)',
  boxShadow: '0 6px 18px rgba(0,0,0,0.4)',
}

const PANEL_BASE: React.CSSProperties = {
  width: 280,
  background: 'rgba(20, 20, 34, 0.96)',
  backdropFilter: 'blur(8px)',
  border: '1px solid var(--cool-border, #20203a)',
  borderRadius: 10,
  boxShadow: '0 14px 36px rgba(0,0,0,0.55)',
  color: '#d8d8e6',
  fontSize: 11,
  overflow: 'visible',
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span
        style={{
          fontSize: 9.5,
          color: '#7a7a99',
          textTransform: 'uppercase',
          letterSpacing: 0.6,
          fontWeight: 600,
        }}
      >
        {label}
      </span>
      {children}
    </div>
  )
}

function SearchBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <span
      style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', width: '100%' }}
    >
      <span
        style={{
          position: 'absolute',
          left: 8,
          color: '#7a7a99',
          fontSize: 11,
          pointerEvents: 'none',
        }}
      >
        ⌕
      </span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onChange('')
        }}
        placeholder="title / url / tag"
        spellCheck={false}
        style={{
          width: '100%',
          padding: '4px 22px 4px 22px',
          background: 'var(--cool-bg, #0d0d14)',
          border: '1px solid var(--cool-border, #20203a)',
          borderRadius: 14,
          color: '#d8d8e6',
          fontSize: 11,
          outline: 'none',
          boxSizing: 'border-box',
        }}
        onFocus={(e) => (e.currentTarget.style.borderColor = 'var(--cool-accent, #7c7cff)')}
        onBlur={(e) => (e.currentTarget.style.borderColor = 'var(--cool-border, #20203a)')}
      />
      {value && (
        <button
          onClick={() => onChange('')}
          title="Clear search (Esc)"
          style={{
            position: 'absolute',
            right: 4,
            background: 'transparent',
            border: 'none',
            color: '#a0a0c0',
            cursor: 'pointer',
            fontSize: 12,
            padding: '0 4px',
          }}
        >
          ×
        </button>
      )}
    </span>
  )
}

function Chip({
  active,
  gold,
  title,
  onClick,
  children,
}: {
  active?: boolean
  gold?: boolean
  title?: string
  onClick: () => void
  children: React.ReactNode
}) {
  const bg = gold && active ? '#3d3315' : active ? 'var(--cool-active, #26264d)' : 'transparent'
  const fg = gold && active ? '#ffd166' : active ? '#fff' : '#a0a0c0'
  const border = active
    ? gold
      ? '#ffd16655'
      : 'var(--cool-accent, #7c7cff)'
    : 'var(--cool-border, #20203a)'
  return (
    <button
      onClick={onClick}
      title={title}
      style={{
        padding: '3px 9px',
        borderRadius: 14,
        border: `1px solid ${border}`,
        background: bg,
        color: fg,
        fontSize: 11,
        cursor: 'pointer',
      }}
    >
      {children}
    </button>
  )
}

function MultiSelect({
  open,
  setOpen,
  all,
  selected,
  onToggle,
  onClear,
}: {
  open: boolean
  setOpen: (b: boolean) => void
  all: string[]
  selected: ReadonlySet<string>
  onToggle: (v: string) => void
  onClear: () => void
}) {
  const count = selected.size
  const summary = count === 0 ? 'All' : count === 1 ? Array.from(selected)[0] : count + ' selected'
  return (
    <span style={{ position: 'relative', display: 'inline-block' }}>
      <button
        onClick={() => setOpen(!open)}
        style={{
          width: '100%',
          textAlign: 'left',
          padding: '4px 8px',
          background: count > 0 ? 'var(--cool-active, #26264d)' : 'transparent',
          color: count > 0 ? '#fff' : '#a0a0c0',
          border:
            '1px solid ' +
            (count > 0 ? 'var(--cool-accent, #7c7cff)' : 'var(--cool-border, #20203a)'),
          borderRadius: 6,
          fontSize: 11,
          cursor: 'pointer',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {summary}
      </button>
      {open && (
        <>
          <div
            onClick={() => setOpen(false)}
            style={{
              position: 'fixed',
              inset: 0,
              background: 'transparent',
              zIndex: 90,
            }}
          />
          <div
            style={{
              position: 'absolute',
              top: '110%',
              left: 0,
              right: 0,
              zIndex: 91,
              maxHeight: 280,
              overflowY: 'auto',
              background: 'var(--cool-surface, #141422)',
              border: '1px solid var(--cool-border-strong, #2c2c52)',
              borderRadius: 8,
              boxShadow: '0 10px 30px rgba(0,0,0,0.5)',
              padding: 4,
            }}
          >
            {all.length === 0 ? (
              <div style={{ padding: 8, color: '#7a7a99' }}>None yet</div>
            ) : (
              <>
                {count > 0 && (
                  <button
                    onClick={onClear}
                    style={{
                      display: 'block',
                      width: '100%',
                      textAlign: 'left',
                      padding: '4px 8px',
                      color: '#ff9aab',
                      background: 'transparent',
                      border: 'none',
                      cursor: 'pointer',
                      fontSize: 11,
                      borderRadius: 4,
                    }}
                  >
                    Clear
                  </button>
                )}
                {all.map((v) => {
                  const on = selected.has(v)
                  return (
                    <button
                      key={v}
                      onClick={() => onToggle(v)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        width: '100%',
                        textAlign: 'left',
                        padding: '4px 8px',
                        background: on ? 'var(--cool-active, #26264d)' : 'transparent',
                        border: 'none',
                        cursor: 'pointer',
                        color: on ? '#fff' : '#a0a0c0',
                        fontSize: 11,
                        borderRadius: 4,
                      }}
                    >
                      <span style={{ width: 12 }}>{on ? '✓' : ''}</span>
                      <span
                        style={{
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {v}
                      </span>
                    </button>
                  )
                })}
              </>
            )}
          </div>
        </>
      )}
    </span>
  )
}

function TimeRangePicker({
  filters,
  onChange,
}: {
  filters: GraphFilters
  onChange: (next: GraphFilters) => void
}) {
  // Resolve the current effective range so the date inputs always show what
  // is actually being applied — even for presets, the user can see "Today"
  // meaning May 25–26.
  const range = resolveTimeRange(filters)
  const sinceVal = toDateInputValue(range.since)
  // For an open-ended `until` (current presets), show today's date.
  const untilVal = toDateInputValue(range.until || Date.now())

  const handlePresetChange = (id: TimeWindow) => {
    if (id === 'custom') {
      // Switching INTO custom: seed the inputs from whatever preset was
      // active so the user starts from a familiar place rather than empty.
      onChange({
        ...filters,
        time: 'custom',
        customSinceMs: range.since,
        customUntilMs: range.until || Date.now(),
      })
      return
    }
    // Selecting a preset clears the explicit custom range.
    const presetSince = timeCutoff(id)
    onChange({
      ...filters,
      time: id,
      customSinceMs: presetSince,
      customUntilMs: Date.now(),
    })
  }

  const handleDateChange = (which: 'since' | 'until', s: string) => {
    const ms = fromDateInputValue(s, which === 'until')
    // Any manual edit switches to 'custom' so the dropdown reflects intent.
    onChange({
      ...filters,
      time: 'custom',
      customSinceMs: which === 'since' ? ms : filters.customSinceMs || range.since,
      customUntilMs: which === 'until' ? ms : filters.customUntilMs || range.until || Date.now(),
    })
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <select
        value={filters.time}
        onChange={(e) => handlePresetChange(e.target.value as TimeWindow)}
        style={{
          width: '100%',
          padding: '4px 6px',
          background: 'var(--cool-bg, #0d0d14)',
          color: '#d8d8e6',
          border: '1px solid var(--cool-border, #20203a)',
          borderRadius: 6,
          fontSize: 11.5,
          outline: 'none',
          cursor: 'pointer',
        }}
      >
        {TIME_OPTIONS.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      <div style={{ display: 'flex', gap: 6 }}>
        <DateInput label="From" value={sinceVal} onChange={(s) => handleDateChange('since', s)} />
        <DateInput label="To" value={untilVal} onChange={(s) => handleDateChange('until', s)} />
      </div>
    </div>
  )
}

function DateInput({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (s: string) => void
}) {
  return (
    <label style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
      <span
        style={{
          fontSize: 9,
          color: '#5a5a8a',
          textTransform: 'uppercase',
          letterSpacing: 0.5,
        }}
      >
        {label}
      </span>
      <input
        type="date"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{
          width: '100%',
          padding: '3px 5px',
          background: 'var(--cool-bg, #0d0d14)',
          color: '#d8d8e6',
          border: '1px solid var(--cool-border, #20203a)',
          borderRadius: 5,
          fontSize: 10.5,
          outline: 'none',
          fontFamily: 'inherit',
          colorScheme: 'dark',
        }}
      />
    </label>
  )
}

function FunnelIcon() {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
    </svg>
  )
}
