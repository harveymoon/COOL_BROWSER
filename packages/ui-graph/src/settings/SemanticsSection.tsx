import { useCallback, useEffect, useState } from 'react'
import type { ApiClient, ApiSemanticsStatus } from '../api/useApi'

interface Props {
  api: ApiClient
}

/**
 * Settings → Semantics. Master switch + status block + maintenance
 * actions (reindex, recluster, clear). The graph-side presentation
 * controls live separately in FilterPanel — this tab governs whether
 * the index exists at all.
 */
export function SemanticsSection({ api }: Props) {
  const [status, setStatus] = useState<ApiSemanticsStatus | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [topicCount, setTopicCount] = useState<string>('12')

  const refresh = useCallback(async () => {
    try {
      const s = await api.semanticsStatus()
      setStatus(s)
      setTopicCount(String(s.topicCount))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [api])

  useEffect(() => {
    refresh()
    const id = window.setInterval(refresh, 2000)
    return () => window.clearInterval(id)
  }, [refresh])

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label)
    setError(null)
    try {
      await fn()
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  const toggleEnabled = (next: boolean) =>
    run(next ? 'enabling' : 'disabling', () => api.setSemanticsEnabled(next))

  const reindex = () => run('reindexing', () => api.semanticsReindex())
  const recluster = () => {
    const k = Number(topicCount)
    if (!Number.isFinite(k) || k < 2 || k > 48) {
      setError('Topic count must be 2–48.')
      return
    }
    run('clustering', () => api.semanticsRecluster(k))
  }
  const clear = () => {
    if (!confirm('Drop all embeddings + topic assignments?')) return
    run('clearing', () => api.semanticsClear())
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Muted>
        Local sentence-transformer embeddings derive a topic per page from your scraped page text.
        Off by default. Stored only in cool's local database; nothing leaves your machine.
      </Muted>

      <Row>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <input
            type="checkbox"
            checked={!!status?.enabled}
            disabled={busy != null}
            onChange={(e) => toggleEnabled(e.target.checked)}
          />
          <strong>Enable semantic indexing</strong>
        </label>
      </Row>

      <div
        style={{
          background: 'var(--cool-surface, #141422)',
          border: '1px solid var(--cool-border, #20203a)',
          borderRadius: 6,
          padding: '10px 12px',
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: 10,
          fontSize: 12,
          color: 'var(--cool-text-muted, #a0a0c0)',
        }}
      >
        <StatRow label="Model" value="Xenova/all-MiniLM-L6-v2" />
        <StatRow label="Dim" value="384" />
        <StatRow
          label="Indexed"
          value={
            status
              ? status.indexed === status.total
                ? `${status.indexed} / ${status.total}`
                : `${status.indexed} / ${status.total} (queue ${status.queueDepth})`
              : '—'
          }
        />
        <StatRow
          label="Model ready"
          value={
            status?.modelReady
              ? 'yes'
              : status?.enabled && status.queueDepth > 0
                ? 'loading…'
                : status?.enabled
                  ? 'lazy (loads on next index)'
                  : 'idle'
          }
        />
        <StatRow label="Topics" value={status ? String(status.topics.length) : '—'} />
        <StatRow
          label="Last clustered"
          value={
            status?.lastBuiltAt && status.lastBuiltAt > 0
              ? new Date(status.lastBuiltAt).toLocaleString()
              : 'never'
          }
        />
      </div>

      {status && status.topics.length > 0 && (
        <div>
          <SectionLabel>Topic labels</SectionLabel>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {status.topics.map((t) => (
              <span
                key={t.id}
                title={`${t.count} pages`}
                style={{
                  padding: '3px 9px',
                  background: 'var(--cool-active, #26264d)',
                  border: '1px solid var(--cool-border-strong, #2c2c52)',
                  borderRadius: 999,
                  color: 'var(--cool-text, #d8d8e6)',
                  fontSize: 11,
                }}
              >
                {t.label || '(unlabeled)'}{' '}
                <span style={{ color: 'var(--cool-text-dim, #7a7a99)' }}>· {t.count}</span>
              </span>
            ))}
          </div>
        </div>
      )}

      <Row>
        <button onClick={reindex} disabled={!status?.enabled || busy != null} style={btn}>
          {busy === 'reindexing' ? 'Reindexing…' : 'Reindex all pages'}
        </button>
        <input
          type="number"
          min={2}
          max={48}
          value={topicCount}
          onChange={(e) => setTopicCount(e.target.value)}
          style={{ ...input, width: 60 }}
          title="Number of topics for k-means"
        />
        <button onClick={recluster} disabled={!status?.enabled || busy != null} style={btn}>
          {busy === 'clustering' ? 'Clustering…' : 'Recluster'}
        </button>
        <button
          onClick={clear}
          disabled={busy != null}
          style={{ ...btn, color: '#ff9aab', borderColor: '#5a2a32' }}
        >
          {busy === 'clearing' ? 'Clearing…' : 'Clear index'}
        </button>
      </Row>

      {error && <div style={{ color: '#ff7c8a', fontSize: 12 }}>{error}</div>}
    </div>
  )
}

function Row({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      {children}
    </div>
  )
}

function Muted({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ color: 'var(--cool-text-dim, #7a7a99)', fontSize: 12, lineHeight: 1.5 }}>
      {children}
    </div>
  )
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        fontSize: 10,
        color: 'var(--cool-text-dim, #7a7a99)',
        textTransform: 'uppercase',
        letterSpacing: 0.6,
        marginBottom: 6,
      }}
    >
      {children}
    </div>
  )
}

function StatRow({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div
        style={{
          fontSize: 10,
          color: 'var(--cool-text-dim, #7a7a99)',
          textTransform: 'uppercase',
          letterSpacing: 0.5,
        }}
      >
        {label}
      </div>
      <div
        style={{
          fontSize: 12.5,
          color: 'var(--cool-text, #d8d8e6)',
          marginTop: 2,
          wordBreak: 'break-word',
        }}
      >
        {value}
      </div>
    </div>
  )
}

const btn: React.CSSProperties = {
  padding: '6px 12px',
  background: 'var(--cool-active, #26264d)',
  color: 'var(--cool-text, #d8d8e6)',
  border: '1px solid var(--cool-border-strong, #2c2c52)',
  borderRadius: 6,
  fontSize: 12,
  cursor: 'pointer',
}

const input: React.CSSProperties = {
  padding: '5px 8px',
  background: 'var(--cool-bg, #0d0d14)',
  color: 'var(--cool-text, #d8d8e6)',
  border: '1px solid var(--cool-border-strong, #2c2c52)',
  borderRadius: 6,
  fontSize: 12,
  outline: 'none',
}
