import { useEffect, useState, useCallback, useMemo, type FormEvent } from 'react'
import type {
  ApiClient,
  ApiPageDetail,
  ApiVisitForPage,
  ApiTag,
  ApiSimilarPage,
} from '../api/useApi'
import { suggestTags } from './suggestTags'

interface Props {
  api: ApiClient
  pageId: string
  onClose: () => void
  onChange?: () => void // notify parent to refresh (e.g. after star/tag)
  /** Tags already used across the loaded visit set — source for the
   * fuzzy-match dropdown in the add-tag input. */
  availableTags?: ReadonlyArray<string>
}

export function NodeInspector({ api, pageId, onClose, onChange, availableTags = [] }: Props) {
  const [detail, setDetail] = useState<ApiPageDetail | null>(null)
  const [visits, setVisits] = useState<ApiVisitForPage[]>([])
  const [loading, setLoading] = useState(true)
  const [tagInput, setTagInput] = useState('')
  // Index of the currently highlighted match in the fuzzy dropdown. -1 means
  // "no highlight" — Enter submits the literal input as a new tag.
  const [highlightIdx, setHighlightIdx] = useState(-1)
  // Semantic neighbors. Populated lazily; empty list when semantics
  // indexing is disabled or this page has no embedding yet — section
  // hides itself in that case.
  const [related, setRelated] = useState<ApiSimilarPage[]>([])

  useEffect(() => {
    let alive = true
    setRelated([])
    api
      .pageSimilar(pageId, { n: 5, minScore: 0.35 })
      .then((items) => {
        if (alive) setRelated(items)
      })
      .catch(() => {
        /* semantics may not be enabled; ignore */
      })
    return () => {
      alive = false
    }
  }, [api, pageId])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [d, vs] = await Promise.all([api.pageDetail(pageId), api.pageVisits(pageId)])
      setDetail(d)
      setVisits(vs)
    } catch (err) {
      console.error('[NodeInspector] load failed', err)
    } finally {
      setLoading(false)
    }
  }, [api, pageId])

  useEffect(() => {
    load()
  }, [load])

  const toggleStar = async () => {
    if (!detail) return
    try {
      if (detail.starred) await api.unstarPage(pageId)
      else await api.starPage(pageId)
      onChange?.()
      load()
    } catch (err) {
      console.error('[NodeInspector] toggle star failed', err)
    }
  }

  const addNamedTag = async (name: string) => {
    const clean = name.trim()
    if (!clean) return
    try {
      await api.addTags(pageId, [clean])
      setTagInput('')
      setHighlightIdx(-1)
      onChange?.()
      load()
    } catch (err) {
      console.error('[NodeInspector] add tag failed', err)
    }
  }

  const addTag = async (e: FormEvent) => {
    e.preventDefault()
    // If the user has a fuzzy match highlighted, prefer that; otherwise
    // submit whatever they typed (creating a new tag).
    const chosen =
      highlightIdx >= 0 && fuzzyMatches[highlightIdx] ? fuzzyMatches[highlightIdx] : tagInput
    await addNamedTag(chosen)
  }

  const removeTag = async (name: string) => {
    try {
      await api.removeTags(pageId, [name])
      onChange?.()
      load()
    } catch (err) {
      console.error('[NodeInspector] remove tag failed', err)
    }
  }

  const addSuggestion = async (word: string) => {
    try {
      await api.addTags(pageId, [word])
      onChange?.()
      load()
    } catch (err) {
      console.error('[NodeInspector] add suggested tag failed', err)
    }
  }

  // Frequency-based tag suggestions from scraped_text, minus already-applied tags.
  const suggestions = useMemo(() => {
    if (!detail) return []
    const existing = new Set(detail.tags.map((t) => t.name.toLowerCase()))
    return suggestTags(detail.scraped_text, existing, { limit: 8 })
  }, [detail])

  // Fuzzy matches against the already-known tag list. Ranked by:
  //   1) prefix match (typed string starts the tag)
  //   2) earliest substring position
  //   3) shorter tag wins ties
  // Skips tags already on this page.
  const fuzzyMatches = useMemo<string[]>(() => {
    const q = tagInput.trim().toLowerCase()
    if (!q || !detail) return []
    const applied = new Set(detail.tags.map((t) => t.name.toLowerCase()))
    const scored: Array<{ name: string; score: number }> = []
    for (const t of availableTags) {
      const lower = t.toLowerCase()
      if (applied.has(lower)) continue
      const idx = lower.indexOf(q)
      if (idx < 0) continue
      // Lower score = better. Prefix match gets a -1000 bonus.
      const score = (idx === 0 ? -1000 : 0) + idx + lower.length / 100
      scored.push({ name: t, score })
    }
    scored.sort((a, b) => a.score - b.score)
    return scored.slice(0, 6).map((s) => s.name)
  }, [tagInput, availableTags, detail])

  // Keep highlight in range when matches change.
  useEffect(() => {
    if (fuzzyMatches.length === 0) {
      if (highlightIdx !== -1) setHighlightIdx(-1)
    } else if (highlightIdx >= fuzzyMatches.length) {
      setHighlightIdx(fuzzyMatches.length - 1)
    } else if (highlightIdx < 0) {
      setHighlightIdx(0)
    }
  }, [fuzzyMatches, highlightIdx])

  return (
    <aside
      style={{
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        width: 360,
        background: 'var(--cool-surface-muted, #0f0f1a)',
        borderLeft: '1px solid var(--cool-border, #20203a)',
        boxShadow: '-10px 0 30px rgba(0,0,0,0.45)',
        color: 'var(--cool-text, #d8d8e6)',
        fontSize: 12,
        display: 'flex',
        flexDirection: 'column',
        zIndex: 80,
        overflowY: 'auto',
      }}
    >
      <header
        style={{
          padding: '12px 14px',
          borderBottom: '1px solid var(--cool-border, #20203a)',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          background: 'var(--cool-surface, #141422)',
          position: 'sticky',
          top: 0,
        }}
      >
        <span
          style={{
            fontWeight: 600,
            fontSize: 11,
            color: 'var(--cool-text-muted, #a0a0c0)',
            flex: 1,
          }}
        >
          Visit details
        </span>
        <button
          onClick={onClose}
          title="Close (Esc)"
          style={{
            background: 'transparent',
            border: 'none',
            color: 'var(--cool-text-muted, #a0a0c0)',
            cursor: 'pointer',
            fontSize: 16,
            lineHeight: 1,
            padding: '4px 8px',
          }}
        >
          ×
        </button>
      </header>

      {loading && !detail ? (
        <div style={{ padding: 14, color: 'var(--cool-text-dim, #7a7a99)' }}>Loading…</div>
      ) : !detail ? (
        <div style={{ padding: 14, color: '#ff7c8a' }}>Couldn't load this page.</div>
      ) : (
        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <Thumbnail api={api} pageId={pageId} />
          <div>
            <div style={{ fontSize: 14, fontWeight: 600, color: '#fff', wordBreak: 'break-word' }}>
              {detail.title || hostnameOf(detail.canonical_url) || detail.canonical_url}
            </div>
            <a
              href={detail.canonical_url}
              onClick={(e) => {
                e.preventDefault()
                api.openVisit(detail.canonical_url).catch(console.error)
              }}
              style={{
                display: 'block',
                fontSize: 11,
                color: 'var(--cool-text-muted, #a0a0c0)',
                marginTop: 4,
                wordBreak: 'break-all',
              }}
            >
              {detail.canonical_url}
            </a>
            {detail.meta_description && (
              <p
                style={{
                  fontSize: 12,
                  color: 'var(--cool-text-muted, #a0a0c0)',
                  margin: '8px 0 0',
                  lineHeight: 1.4,
                }}
              >
                {detail.meta_description}
              </p>
            )}
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <button
              onClick={() => api.openVisit(detail.canonical_url).catch(console.error)}
              style={primaryBtn}
            >
              Visit site
            </button>
            <button onClick={toggleStar} style={detail.starred ? primaryBtnGold : secondaryBtn}>
              {detail.starred ? '★ Starred' : '☆ Star'}
            </button>
          </div>

          <Stats detail={detail} />

          {related.length > 0 && (
            <section>
              <SectionLabel>Related (semantic)</SectionLabel>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 }}>
                {related.map((r) => (
                  <button
                    key={r.page_id}
                    onClick={() => api.openVisit(r.canonical_url).catch(console.error)}
                    title={`${r.canonical_url}\nscore ${r.score.toFixed(2)}`}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'stretch',
                      gap: 2,
                      padding: '5px 8px',
                      background: 'var(--cool-surface, #141422)',
                      border: '1px solid var(--cool-border, #20203a)',
                      borderRadius: 5,
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.borderColor = '#5dd5c8'
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.borderColor = 'var(--cool-border, #20203a)'
                    }}
                  >
                    <div
                      style={{
                        fontSize: 11.5,
                        color: 'var(--cool-text, #d8d8e6)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {r.title || r.canonical_url}
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 10,
                        color: 'var(--cool-text-dim, #7a7a99)',
                      }}
                    >
                      <span
                        style={{
                          display: 'inline-block',
                          width: 40,
                          height: 4,
                          background: 'var(--cool-bg, #0d0d14)',
                          borderRadius: 2,
                          overflow: 'hidden',
                          flexShrink: 0,
                        }}
                      >
                        <span
                          style={{
                            display: 'block',
                            height: '100%',
                            width: `${Math.round(r.score * 100)}%`,
                            background: '#5dd5c8',
                          }}
                        />
                      </span>
                      <span>{r.domain}</span>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}

          <section>
            <SectionLabel>Tags</SectionLabel>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
              {detail.tags.length === 0 && (
                <span style={{ color: 'var(--cool-text-dim, #7a7a99)' }}>None yet</span>
              )}
              {detail.tags.map((t: ApiTag) => (
                <TagChip key={t.id} name={t.name} onRemove={() => removeTag(t.name)} />
              ))}
            </div>
            <form onSubmit={addTag} style={{ display: 'flex', gap: 6, position: 'relative' }}>
              <input
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    if (fuzzyMatches.length === 0) return
                    e.preventDefault()
                    setHighlightIdx((i) => (i < fuzzyMatches.length - 1 ? i + 1 : 0))
                  } else if (e.key === 'ArrowUp') {
                    if (fuzzyMatches.length === 0) return
                    e.preventDefault()
                    setHighlightIdx((i) => (i <= 0 ? fuzzyMatches.length - 1 : i - 1))
                  } else if (e.key === 'Escape') {
                    e.preventDefault()
                    if (tagInput) setTagInput('')
                    else (e.target as HTMLInputElement).blur()
                  }
                }}
                placeholder="add tag…"
                style={inputStyle}
              />
              <button type="submit" style={secondaryBtn} disabled={!tagInput.trim()}>
                Add
              </button>
              {fuzzyMatches.length > 0 && (
                <div
                  style={{
                    position: 'absolute',
                    top: '100%',
                    left: 0,
                    right: 0,
                    marginTop: 4,
                    background: 'var(--cool-surface, #141422)',
                    border: '1px solid var(--cool-border-strong, #2c2c52)',
                    borderRadius: 6,
                    boxShadow: '0 8px 24px rgba(0,0,0,0.5)',
                    zIndex: 90,
                    maxHeight: 220,
                    overflowY: 'auto',
                  }}
                >
                  {fuzzyMatches.map((name, i) => (
                    <button
                      key={name}
                      type="button"
                      onMouseEnter={() => setHighlightIdx(i)}
                      onMouseDown={(e) => {
                        // mousedown not click so the input's blur doesn't
                        // dismiss the dropdown first.
                        e.preventDefault()
                        addNamedTag(name)
                      }}
                      style={{
                        display: 'block',
                        width: '100%',
                        textAlign: 'left',
                        padding: '5px 10px',
                        background:
                          i === highlightIdx ? 'var(--cool-active, #26264d)' : 'transparent',
                        color: i === highlightIdx ? '#fff' : 'var(--cool-text, #d8d8e6)',
                        border: 'none',
                        cursor: 'pointer',
                        fontSize: 12,
                      }}
                    >
                      {highlightMatch(name, tagInput)}
                    </button>
                  ))}
                </div>
              )}
            </form>
            {suggestions.length > 0 && (
              <div style={{ marginTop: 10 }}>
                <div
                  style={{
                    fontSize: 10,
                    color: 'var(--cool-text-dim, #7a7a99)',
                    textTransform: 'uppercase',
                    letterSpacing: 0.5,
                    marginBottom: 4,
                  }}
                >
                  Suggested
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {suggestions.map((s) => (
                    <button
                      key={s.word}
                      onClick={() => addSuggestion(s.word)}
                      title={`${s.count}× on this page — click to add`}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '3px 8px 3px 4px',
                        background: 'transparent',
                        border: '1px dashed var(--cool-border-strong, #2c2c52)',
                        borderRadius: 999,
                        color: 'var(--cool-text-muted, #a0a0c0)',
                        fontSize: 11,
                        cursor: 'pointer',
                      }}
                      onMouseEnter={(e) => {
                        e.currentTarget.style.background = 'var(--cool-hover, #1c1c33)'
                        e.currentTarget.style.color = 'var(--cool-text, #d8d8e6)'
                        e.currentTarget.style.borderColor = 'var(--cool-accent, #7c7cff)'
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.style.background = 'transparent'
                        e.currentTarget.style.color = 'var(--cool-text-muted, #a0a0c0)'
                        e.currentTarget.style.borderColor = 'var(--cool-border-strong, #2c2c52)'
                      }}
                    >
                      <span style={{ color: 'var(--cool-accent, #7c7cff)', fontWeight: 600 }}>
                        ＋
                      </span>
                      {s.word}
                      <span style={{ color: 'var(--cool-text-faint, #5a5a8a)', fontSize: 9 }}>
                        {s.count}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>

          {visits.length > 0 && (
            <section>
              <SectionLabel>Recent visits ({visits.length})</SectionLabel>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 }}>
                {visits.slice(0, 12).map((v) => (
                  <div
                    key={v.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      padding: '4px 8px',
                      background: 'var(--cool-surface, #141422)',
                      borderRadius: 4,
                      fontSize: 11,
                      color: 'var(--cool-text-muted, #a0a0c0)',
                    }}
                  >
                    <span>{new Date(v.opened_at).toLocaleString()}</span>
                    <span>{v.closed_at == null ? '◉ active' : formatDuration(v.dwell_ms)}</span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </aside>
  )
}

function Thumbnail({ api, pageId }: { api: ApiClient; pageId: string }) {
  // Use a direct <img src=URL+token> like the graph view does — the browser
  // image loader handles network + caching, no fetch/blob dance.
  const src = `${api.base}/pages/${pageId}/thumbnail/latest?token=${encodeURIComponent(
    api.token,
  )}&t=${pageId}`
  const [error, setError] = useState(false)
  useEffect(() => {
    setError(false)
  }, [pageId])
  if (error) {
    return (
      <div
        style={{
          width: '100%',
          aspectRatio: '16 / 9',
          background: 'var(--cool-surface, #141422)',
          border: '1px solid var(--cool-border, #20203a)',
          borderRadius: 6,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--cool-text-faint, #5a5a8a)',
          fontSize: 11,
        }}
      >
        no thumbnail yet
      </div>
    )
  }
  return (
    <img
      src={src}
      alt=""
      onError={() => setError(true)}
      style={{
        width: '100%',
        borderRadius: 6,
        border: '1px solid var(--cool-border, #20203a)',
        display: 'block',
        background: 'var(--cool-surface, #141422)',
      }}
    />
  )
}

function Stats({ detail }: { detail: ApiPageDetail }) {
  return (
    <section
      style={{
        background: 'var(--cool-surface, #141422)',
        border: '1px solid var(--cool-border, #20203a)',
        borderRadius: 6,
        padding: 10,
        display: 'grid',
        gridTemplateColumns: '1fr 1fr',
        gap: 8,
      }}
    >
      <Stat label="Visits" value={String(detail.visit_count)} />
      <Stat label="Total time" value={formatDuration(detail.total_dwell_ms)} />
      <Stat label="First seen" value={new Date(detail.first_seen_at).toLocaleDateString()} />
      <Stat label="Last seen" value={new Date(detail.last_seen_at).toLocaleDateString()} />
    </section>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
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
      <div style={{ fontSize: 13, color: 'var(--cool-text, #d8d8e6)', marginTop: 2 }}>{value}</div>
    </div>
  )
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        fontSize: 10,
        fontWeight: 600,
        color: 'var(--cool-text-dim, #7a7a99)',
        textTransform: 'uppercase',
        letterSpacing: 0.6,
      }}
    >
      {children}
    </div>
  )
}

function TagChip({ name, onRemove }: { name: string; onRemove: () => void }) {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: '3px 4px 3px 8px',
        background: 'var(--cool-active, #26264d)',
        borderRadius: 999,
        fontSize: 11,
      }}
    >
      {name}
      <button
        onClick={onRemove}
        title="Remove tag"
        style={{
          background: 'transparent',
          border: 'none',
          color: 'var(--cool-text-muted, #a0a0c0)',
          cursor: 'pointer',
          fontSize: 12,
          width: 16,
          height: 16,
          borderRadius: 8,
          lineHeight: 1,
        }}
      >
        ×
      </button>
    </span>
  )
}

const primaryBtn: React.CSSProperties = {
  flex: 1,
  padding: '6px 10px',
  background: 'var(--cool-accent, #7c7cff)',
  color: '#fff',
  border: 'none',
  borderRadius: 6,
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
}

const primaryBtnGold: React.CSSProperties = {
  ...primaryBtn,
  background: '#ffd166',
  color: 'var(--cool-bg, #0d0d14)',
}

const secondaryBtn: React.CSSProperties = {
  padding: '6px 10px',
  background: 'var(--cool-active, #26264d)',
  color: 'var(--cool-text, #d8d8e6)',
  border: '1px solid var(--cool-border-strong, #2c2c52)',
  borderRadius: 6,
  fontSize: 12,
  cursor: 'pointer',
}

const inputStyle: React.CSSProperties = {
  flex: 1,
  padding: '6px 8px',
  background: 'var(--cool-bg, #0d0d14)',
  color: 'var(--cool-text, #d8d8e6)',
  border: '1px solid var(--cool-border-strong, #2c2c52)',
  borderRadius: 6,
  fontSize: 12,
  outline: 'none',
}

/** Render the tag name with the matched substring bolded. Case-insensitive. */
function highlightMatch(name: string, query: string) {
  const q = query.trim()
  if (!q) return name
  const idx = name.toLowerCase().indexOf(q.toLowerCase())
  if (idx < 0) return name
  const before = name.slice(0, idx)
  const hit = name.slice(idx, idx + q.length)
  const after = name.slice(idx + q.length)
  return (
    <>
      {before}
      <span style={{ color: 'var(--cool-accent, #7c7cff)', fontWeight: 600 }}>{hit}</span>
      {after}
    </>
  )
}

function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname
  } catch {
    return null
  }
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`
  return `${(ms / 3_600_000).toFixed(1)}h`
}
