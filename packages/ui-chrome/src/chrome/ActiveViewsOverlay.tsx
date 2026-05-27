import { useEffect, useMemo, useState } from 'react'
import { tokens } from '../styles/tokens'
import { apiFetch, config } from '../config'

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

  const sorted = useMemo(() => {
    const arr = visits.slice()
    if (sortKey === 'date') arr.sort((a, b) => b.opened_at - a.opened_at)
    else if (sortKey === 'title')
      arr.sort((a, b) =>
        (a.title || a.canonical_url).localeCompare(b.title || b.canonical_url, undefined, {
          sensitivity: 'base',
        }),
      )
    else arr.sort((a, b) => a.domain.localeCompare(b.domain))
    return arr
  }, [visits, sortKey])

  async function focusVisit(visitId: string) {
    try {
      await apiFetch(`/visits/${visitId}/focus`, { method: 'POST' })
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
        <span style={{ fontWeight: 600 }}>Active visits</span>
        <span style={{ color: tokens.textDim }}>· {sorted.length}</span>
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
        {sorted.length === 0 ? (
          <div style={{ color: tokens.textDim, textAlign: 'center', marginTop: 60, fontSize: 12 }}>
            No open visits.
          </div>
        ) : layout === 'grid' ? (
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
      </div>
    </div>
  )
}

function GridCard({
  visit,
  thumb,
  onClick,
}: {
  visit: ApiVisit
  thumb: string
  onClick: () => void
}) {
  return (
    <button
      onClick={onClick}
      title={visit.canonical_url}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: 8,
        background: tokens.surface,
        border: `1px solid ${tokens.border}`,
        borderRadius: 8,
        cursor: 'pointer',
        textAlign: 'left',
        overflow: 'hidden',
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.borderColor = tokens.accent
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.borderColor = tokens.border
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
      </div>
    </button>
  )
}

function ListRow({
  visit,
  thumb,
  onClick,
}: {
  visit: ApiVisit
  thumb: string
  onClick: () => void
}) {
  return (
    <button
      onClick={onClick}
      title={visit.canonical_url}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '6px 10px',
        background: tokens.surface,
        border: `1px solid ${tokens.border}`,
        borderRadius: 6,
        cursor: 'pointer',
        textAlign: 'left',
        overflow: 'hidden',
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.borderColor = tokens.accent
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.borderColor = tokens.border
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
        </div>
      </div>
    </button>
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
