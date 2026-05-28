import { useEffect, useMemo, useState } from 'react'
import { tokens } from '../styles/tokens'
import { apiFetch, config } from '../config'
import { useQueuedVisits } from '../hooks/useQueuedVisits'

type Layout = 'grid' | 'list'
type SortKey = 'date' | 'title' | 'domain'

interface ApiVisit {
  id: string
  page_id: string
  canonical_url: string
  domain: string
  title: string | null
  opened_at: number
  closed_at: number | null
}

interface Props {
  onClose: () => void
}

/**
 * Full-window overlay showing every currently-open visit as a clickable
 * thumbnail. Switch layouts (grid/list), sort by date/title/domain.
 *
 * Mounted by the chrome App when `activeViewsPanelOpen` is true. Reads
 * /visits/active on mount and (cheaply) on poll-tick so newly-opened tabs
 * appear without a full refresh.
 */
export function ActiveViewsOverlay({ onClose }: Props) {
  const [visits, setVisits] = useState<ApiVisit[]>([])
  const [layout, setLayout] = useState<Layout>('grid')
  const [sortKey, setSortKey] = useState<SortKey>('date')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        const res = await apiFetch('/visits/active')
        if (!res.ok) throw new Error(`${res.status}`)
        const data = (await res.json()) as { visits: ApiVisit[] }
        if (!cancelled) setVisits(data.visits)
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      }
    }
    load()
    // Light poll so newly-opened tabs surface without a manual refresh.
    const id = setInterval(load, 2500)
    return () => {
      cancelled = true
      clearInterval(id)
    }
  }, [])

  const { queued, promote, dequeue } = useQueuedVisits()

  const sortVisits = <
    T extends { title: string | null; canonical_url: string; domain: string; opened_at: number },
  >(
    arr: T[],
  ): T[] => {
    const copy = arr.slice()
    if (sortKey === 'date') copy.sort((a, b) => b.opened_at - a.opened_at)
    else if (sortKey === 'title')
      copy.sort((a, b) =>
        (a.title || a.canonical_url).localeCompare(b.title || b.canonical_url, undefined, {
          sensitivity: 'base',
        }),
      )
    else copy.sort((a, b) => a.domain.localeCompare(b.domain))
    return copy
  }

  const sorted = useMemo(() => sortVisits(visits), [visits, sortKey])
  const sortedQueued = useMemo(() => sortVisits(queued), [queued, sortKey])

  async function focusVisit(visitId: string) {
    try {
      await apiFetch(`/visits/${visitId}/focus`, { method: 'POST' })
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function promoteQueued(visitId: string) {
    try {
      await promote(visitId)
      // promote opens + focuses the new active visit on the main side.
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  function thumbnailUrl(pageId: string): string {
    return `${config.apiBase}/pages/${pageId}/thumbnail/latest?token=${encodeURIComponent(
      config.apiToken ?? '',
    )}`
  }

  return (
    <div
      style={{
        position: 'fixed',
        top: 'calc(env(titlebar-area-height, 31px) + 32px)',
        left: 0,
        right: 0,
        bottom: 0,
        background: tokens.bg,
        borderTop: `1px solid ${tokens.accent}`,
        zIndex: 200,
        boxShadow: '0 12px 32px rgba(0,0,0,0.6)',
        animation: 'cool-fade-in 140ms ease-out',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* Header: sort + layout + close */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '10px 16px',
          borderBottom: `1px solid ${tokens.border}`,
          fontSize: 12,
          color: tokens.text,
        }}
      >
        <span style={{ fontWeight: 600 }}>Visits</span>
        <span style={{ color: tokens.textDim }}>
          · {sorted.length} active
          {sortedQueued.length > 0 ? ` · ${sortedQueued.length} queued` : ''}
        </span>
        <span style={{ flex: 1 }} />

        <span
          style={{
            color: tokens.textDim,
            fontSize: 10,
            textTransform: 'uppercase',
            letterSpacing: 0.5,
          }}
        >
          Sort
        </span>
        {(['date', 'title', 'domain'] as const).map((k) => (
          <Pill key={k} active={sortKey === k} onClick={() => setSortKey(k)}>
            {k}
          </Pill>
        ))}

        <span style={{ width: 8 }} />

        <Pill active={layout === 'grid'} onClick={() => setLayout('grid')} title="Grid">
          <GridIcon />
        </Pill>
        <Pill active={layout === 'list'} onClick={() => setLayout('list')} title="List">
          <ListIcon />
        </Pill>

        <span style={{ width: 8 }} />
        <button
          onClick={onClose}
          title="Close (Esc)"
          style={{
            width: 26,
            height: 26,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'transparent',
            border: `1px solid ${tokens.border}`,
            borderRadius: 999,
            color: tokens.textMuted,
            cursor: 'pointer',
            fontSize: 14,
            padding: 0,
          }}
        >
          ×
        </button>
      </div>

      {error && (
        <div
          style={{
            padding: '8px 16px',
            background: '#3a1a22',
            color: tokens.danger,
            fontSize: 12,
          }}
        >
          {error}
        </div>
      )}

      {/* Body: scrollable grid or list */}
      <div style={{ flex: 1, overflowY: 'auto', padding: 16 }}>
        {sorted.length === 0 && sortedQueued.length === 0 ? (
          <div style={{ color: tokens.textDim, textAlign: 'center', marginTop: 60, fontSize: 12 }}>
            No open or queued visits.
          </div>
        ) : (
          <>
            {sorted.length > 0 && (
              <Section title="Active" count={sorted.length}>
                {layout === 'grid' ? (
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
                      gap: 14,
                    }}
                  >
                    {sorted.map((v) => (
                      <GridCard
                        key={v.id}
                        visit={v}
                        thumb={thumbnailUrl(v.page_id)}
                        onClick={() => focusVisit(v.id)}
                      />
                    ))}
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {sorted.map((v) => (
                      <ListRow
                        key={v.id}
                        visit={v}
                        thumb={thumbnailUrl(v.page_id)}
                        onClick={() => focusVisit(v.id)}
                      />
                    ))}
                  </div>
                )}
              </Section>
            )}
            {sortedQueued.length > 0 && (
              <Section title="Queued" count={sortedQueued.length} dimmed>
                {layout === 'grid' ? (
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
                      gap: 14,
                    }}
                  >
                    {sortedQueued.map((v) => (
                      <GridCard
                        key={v.id}
                        visit={v}
                        thumb={thumbnailUrl(v.page_id)}
                        onClick={() => promoteQueued(v.id)}
                        queued
                        onDequeue={() => dequeue(v.id)}
                      />
                    ))}
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {sortedQueued.map((v) => (
                      <ListRow
                        key={v.id}
                        visit={v}
                        thumb={thumbnailUrl(v.page_id)}
                        onClick={() => promoteQueued(v.id)}
                        queued
                        onDequeue={() => dequeue(v.id)}
                      />
                    ))}
                  </div>
                )}
              </Section>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function GridCard({
  visit,
  thumb,
  onClick,
  queued,
  onDequeue,
}: {
  visit: Pick<ApiVisit, 'id' | 'page_id' | 'canonical_url' | 'domain' | 'title'>
  thumb: string
  onClick: () => void
  queued?: boolean
  onDequeue?: () => void
}) {
  return (
    <div
      style={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: 8,
        background: tokens.surface,
        border: queued ? `1px dashed ${tokens.border}` : `1px solid ${tokens.border}`,
        borderRadius: 8,
        overflow: 'hidden',
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.borderColor = tokens.accent
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.borderColor = tokens.border
      }}
    >
      <button
        onClick={onClick}
        title={queued ? `Promote — ${visit.canonical_url}` : visit.canonical_url}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          background: 'transparent',
          border: 'none',
          padding: 0,
          cursor: 'pointer',
          textAlign: 'left',
          color: 'inherit',
          font: 'inherit',
        }}
      >
        <div
          style={{
            aspectRatio: '16 / 10',
            background: tokens.surfaceMuted,
            borderRadius: 4,
            overflow: 'hidden',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            opacity: queued ? 0.55 : 1,
          }}
        >
          <img
            src={thumb}
            alt=""
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            onError={(e) => {
              ;(e.currentTarget as HTMLImageElement).style.display = 'none'
            }}
          />
        </div>
        <div
          style={{
            fontSize: 12,
            color: tokens.text,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontWeight: 600,
          }}
        >
          {visit.title || visit.canonical_url}
        </div>
        <div
          style={{
            fontSize: 10.5,
            color: tokens.textDim,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {visit.domain}
          {queued && <span style={{ color: tokens.accent, marginLeft: 6 }}>· queued</span>}
        </div>
      </button>
      {queued && onDequeue && (
        <button
          onClick={(e) => {
            e.stopPropagation()
            onDequeue()
          }}
          title="Remove from queue"
          style={{
            position: 'absolute',
            top: 4,
            right: 4,
            width: 22,
            height: 22,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(0,0,0,0.45)',
            border: `1px solid ${tokens.border}`,
            borderRadius: 999,
            color: tokens.textMuted,
            cursor: 'pointer',
            fontSize: 12,
            padding: 0,
          }}
        >
          ×
        </button>
      )}
    </div>
  )
}

function ListRow({
  visit,
  thumb,
  onClick,
  queued,
  onDequeue,
}: {
  visit: Pick<ApiVisit, 'id' | 'page_id' | 'canonical_url' | 'domain' | 'title'>
  thumb: string
  onClick: () => void
  queued?: boolean
  onDequeue?: () => void
}) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '6px 10px',
        background: tokens.surface,
        border: queued ? `1px dashed ${tokens.border}` : `1px solid ${tokens.border}`,
        borderRadius: 6,
        overflow: 'hidden',
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.borderColor = tokens.accent
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.borderColor = tokens.border
      }}
    >
      <button
        onClick={onClick}
        title={queued ? `Promote — ${visit.canonical_url}` : visit.canonical_url}
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          background: 'transparent',
          border: 'none',
          padding: 0,
          cursor: 'pointer',
          textAlign: 'left',
          color: 'inherit',
          font: 'inherit',
          overflow: 'hidden',
        }}
      >
        <img
          src={thumb}
          alt=""
          style={{
            width: 72,
            height: 44,
            objectFit: 'cover',
            borderRadius: 3,
            background: tokens.surfaceMuted,
            flexShrink: 0,
            opacity: queued ? 0.55 : 1,
          }}
          onError={(e) => {
            ;(e.currentTarget as HTMLImageElement).style.visibility = 'hidden'
          }}
        />
        <div style={{ flex: 1, overflow: 'hidden' }}>
          <div
            style={{
              fontSize: 12,
              color: tokens.text,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              fontWeight: 600,
            }}
          >
            {visit.title || visit.canonical_url}
          </div>
          <div
            style={{
              fontSize: 10.5,
              color: tokens.textDim,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {visit.domain}
            {queued && <span style={{ color: tokens.accent, marginLeft: 6 }}>· queued</span>}
          </div>
        </div>
      </button>
      {queued && onDequeue && (
        <button
          onClick={(e) => {
            e.stopPropagation()
            onDequeue()
          }}
          title="Remove from queue"
          style={{
            width: 22,
            height: 22,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'transparent',
            border: `1px solid ${tokens.border}`,
            borderRadius: 999,
            color: tokens.textMuted,
            cursor: 'pointer',
            fontSize: 12,
            padding: 0,
            flexShrink: 0,
          }}
        >
          ×
        </button>
      )}
    </div>
  )
}

function Section({
  title,
  count,
  dimmed,
  children,
}: {
  title: string
  count: number
  dimmed?: boolean
  children: React.ReactNode
}) {
  return (
    <div style={{ marginBottom: 18 }}>
      <div
        style={{
          fontSize: 10.5,
          textTransform: 'uppercase',
          letterSpacing: 0.6,
          color: dimmed ? tokens.textDim : tokens.textMuted,
          marginBottom: 8,
          fontWeight: 600,
        }}
      >
        {title} <span style={{ color: tokens.textDim, fontWeight: 400 }}>· {count}</span>
      </div>
      {children}
    </div>
  )
}

function Pill({
  active,
  onClick,
  title,
  children,
}: {
  active?: boolean
  onClick: () => void
  title?: string
  children: React.ReactNode
}) {
  return (
    <button
      onClick={onClick}
      title={title}
      style={{
        padding: '3px 9px',
        background: active ? tokens.active : 'transparent',
        color: active ? tokens.text : tokens.textMuted,
        border: `1px solid ${active ? tokens.accent : tokens.border}`,
        borderRadius: 12,
        fontSize: 11,
        textTransform: 'capitalize',
        cursor: 'pointer',
        lineHeight: 1.2,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 4,
      }}
    >
      {children}
    </button>
  )
}

function GridIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="3" width="7" height="7" />
      <rect x="14" y="3" width="7" height="7" />
      <rect x="3" y="14" width="7" height="7" />
      <rect x="14" y="14" width="7" height="7" />
    </svg>
  )
}

function ListIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <line x1="8" y1="6" x2="21" y2="6" />
      <line x1="8" y1="12" x2="21" y2="12" />
      <line x1="8" y1="18" x2="21" y2="18" />
      <line x1="3" y1="6" x2="3.01" y2="6" />
      <line x1="3" y1="12" x2="3.01" y2="12" />
      <line x1="3" y1="18" x2="3.01" y2="18" />
    </svg>
  )
}
