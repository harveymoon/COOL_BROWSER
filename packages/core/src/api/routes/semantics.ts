import type { FastifyInstance } from 'fastify'
import type { Database } from 'better-sqlite3'
import type { SemanticIndexer } from '../../semantics/indexer'

/**
 * Semantic layer routes. Registered only when an indexer is supplied to
 * ApiServer (which it always is once the shell wires it up). All routes
 * are no-ops or empty when the user hasn't enabled semantics — we don't
 * gate access; we just return empty data.
 */
export async function registerSemanticsRoutes(
  fastify: FastifyInstance,
  ctx: { db: Database; indexer: SemanticIndexer },
): Promise<void> {
  const { indexer } = ctx
  const repo = indexer.getRepo()

  fastify.get('/semantics/status', async () => {
    const base = indexer.status()
    const topics = repo.listTopics().map((t) => ({
      id: t.id,
      label: t.label,
      count: t.pageCount,
    }))
    return {
      ...base,
      topicCount: indexer.getTopicCount(),
      topics,
    }
  })

  fastify.put<{ Body: { enabled?: boolean } }>('/semantics/enabled', async (req, reply) => {
    if (typeof req.body?.enabled !== 'boolean') {
      return reply.code(400).send({ error: 'body.enabled (bool) required' })
    }
    indexer.setEnabled(req.body.enabled)
    return { enabled: indexer.isEnabled() }
  })

  fastify.post('/semantics/reindex', async () => {
    indexer.clearAll()
    indexer.queueBackfill()
    return { queued: indexer.status().queueDepth }
  })

  fastify.post<{ Body: { k?: number } }>('/semantics/recluster', async (req) => {
    if (typeof req.body?.k === 'number') indexer.setTopicCount(req.body.k)
    indexer.recluster()
    const topics = repo.listTopics().map((t) => ({
      id: t.id,
      label: t.label,
      count: t.pageCount,
    }))
    return { topics }
  })

  fastify.delete('/semantics/index', async () => {
    indexer.clearAll()
    return { cleared: true }
  })

  // Bulk page→topic assignments. The graph reads this once on load to
  // color/cluster nodes; we keep it small (3 fields per row) so the
  // response stays tiny even at tens of thousands of pages.
  fastify.get('/semantics/assignments', async () => {
    const rows = repo.listPageTopics()
    return {
      assignments: rows.map((r) => ({
        page_id: r.pageId,
        topic_id: r.topicId,
        score: r.score,
      })),
    }
  })

  // Server-computed similarity edges for the graph's topic-edges /
  // topic-lens modes. Doing the cosine sweep here keeps the renderer
  // simple — N×N cosine over a few hundred pages is sub-50ms in node.
  // topK caps fan-out per page; threshold drops weak ties so the
  // canvas isn't choked with low-signal edges.
  fastify.get<{ Querystring: { threshold?: string; topK?: string } }>(
    '/semantics/edges',
    async (req) => {
      const threshold = Math.max(0, Math.min(1, Number(req.query.threshold) || 0.65))
      const topK = Math.max(1, Math.min(20, Number(req.query.topK) || 3))
      const all = repo.listEmbeddings()
      if (all.length === 0) return { edges: [] }
      // N×N×384 cosine sweep on the main process. Sub-50ms at ~few
      // hundred pages, but at N≈5000 it's ~10¹⁰ multiplies, freezing the
      // Electron event loop for many seconds. Bail out with an empty
      // edge list (and a `skipped` flag the client can surface) when
      // the cost would be unreasonable. Real fix: move to a worker.
      if (all.length > 1500) {
        return { edges: [], skipped: true, reason: 'too-many-pages', count: all.length }
      }
      // Pre-extract the typed arrays so the inner dot-product loop
      // doesn't repeatedly hit object lookups.
      const ids = all.map((r) => r.pageId)
      const vecs = all.map((r) => r.vector)
      const dim = vecs[0]?.length ?? 0
      // Deduplicate undirected pairs via lexicographic id ordering —
      // we emit each (a,b) once regardless of which side's top-K it
      // showed up in.
      const seen = new Set<string>()
      const edges: Array<{ from: string; to: string; score: number }> = []
      for (let i = 0; i < vecs.length; i++) {
        // Score every other page against vecs[i], take topK above threshold.
        const cand: Array<{ j: number; s: number }> = []
        for (let j = 0; j < vecs.length; j++) {
          if (j === i) continue
          const a = vecs[i]
          const b = vecs[j]
          let s = 0
          for (let k = 0; k < dim; k++) s += a[k] * b[k]
          if (s >= threshold) cand.push({ j, s })
        }
        cand.sort((x, y) => y.s - x.s)
        for (let k = 0; k < Math.min(topK, cand.length); k++) {
          const j = cand[k].j
          const key = ids[i] < ids[j] ? `${ids[i]}|${ids[j]}` : `${ids[j]}|${ids[i]}`
          if (seen.has(key)) continue
          seen.add(key)
          edges.push({ from: ids[i], to: ids[j], score: cand[k].s })
        }
      }
      return { edges }
    },
  )

  // Per-page neighborhood. `n` capped at 50 so the worst case stays
  // bounded.
  fastify.get<{ Params: { id: string }; Querystring: { n?: string; minScore?: string } }>(
    '/pages/:id/similar',
    async (req) => {
      const n = Math.max(1, Math.min(50, Number(req.query.n) || 10))
      const minScore = Number(req.query.minScore) || 0
      const items = indexer.similar(req.params.id, n, minScore)
      // Decorate with page metadata so the UI can render rows without a
      // second round-trip per item.
      if (items.length === 0) return { items: [] }
      const ids = items.map((i) => i.pageId)
      const placeholders = ids.map(() => '?').join(',')
      const rows = ctx.db
        .prepare(`SELECT id, canonical_url, domain, title FROM pages WHERE id IN (${placeholders})`)
        .all(...ids) as Array<{
        id: string
        canonical_url: string
        domain: string
        title: string | null
      }>
      const byId = new Map(rows.map((r) => [r.id, r]))
      return {
        items: items
          .map((it) => {
            const r = byId.get(it.pageId)
            if (!r) return null
            return {
              page_id: it.pageId,
              score: it.score,
              canonical_url: r.canonical_url,
              domain: r.domain,
              title: r.title,
            }
          })
          .filter((x): x is NonNullable<typeof x> => x != null),
      }
    },
  )

  // Tag suggestions sourced from the page's own scraped_text AND from
  // the top semantic neighbors. The UI surfaces these in the tag input
  // — never auto-applies.
  fastify.get<{ Params: { id: string } }>('/pages/:id/topic-candidates', async (req) => {
    const pageId = req.params.id
    const neighbors = indexer.similar(pageId, 8, 0.3)
    // Gather scraped_text from self + neighbors, then frequency-rank
    // the combined corpus.
    const ids = [pageId, ...neighbors.map((n) => n.pageId)]
    const placeholders = ids.map(() => '?').join(',')
    const rows = ctx.db
      .prepare(
        `SELECT id, scraped_text, title, meta_description FROM pages WHERE id IN (${placeholders})`,
      )
      .all(...ids) as Array<{
      id: string
      scraped_text: string | null
      title: string | null
      meta_description: string | null
    }>
    const counts = new Map<string, { count: number; fromNeighbor: boolean }>()
    const STOP = new Set<string>(STOPWORDS)
    for (const r of rows) {
      const isSelf = r.id === pageId
      const text = [r.title, r.meta_description, r.scraped_text?.slice(0, 1200)]
        .filter(Boolean)
        .join(' ')
      const tokens = text.toLowerCase().match(/[a-z][a-z0-9'-]{2,}/g) ?? []
      for (const t of tokens) {
        if (STOP.has(t)) continue
        if (t.length < 4) continue
        const prev = counts.get(t) ?? { count: 0, fromNeighbor: false }
        counts.set(t, {
          count: prev.count + 1,
          fromNeighbor: prev.fromNeighbor || !isSelf,
        })
      }
    }
    const candidates = Array.from(counts.entries())
      .filter(([, v]) => v.count >= 2)
      .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
      .slice(0, 8)
      .map(([term, v]) => ({
        term,
        score: v.count,
        source: v.fromNeighbor ? ('neighbor' as const) : ('self' as const),
      }))
    return { candidates }
  })
}

// Local copy of the stopword set so this file has no cross-package dep.
const STOPWORDS: string[] = [
  'about',
  'after',
  'again',
  'against',
  'all',
  'also',
  'and',
  'any',
  'are',
  'because',
  'been',
  'before',
  'being',
  'between',
  'both',
  'but',
  'can',
  'could',
  'did',
  'does',
  'doing',
  'during',
  'each',
  'few',
  'for',
  'from',
  'further',
  'had',
  'has',
  'have',
  'having',
  'here',
  'how',
  'its',
  'just',
  'may',
  'might',
  'more',
  'most',
  'must',
  'not',
  'now',
  'off',
  'once',
  'only',
  'other',
  'our',
  'out',
  'over',
  'own',
  'same',
  'should',
  'some',
  'such',
  'than',
  'that',
  'the',
  'their',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'through',
  'too',
  'under',
  'until',
  'very',
  'was',
  'were',
  'what',
  'when',
  'where',
  'which',
  'while',
  'who',
  'whom',
  'why',
  'will',
  'with',
  'would',
  'you',
  'your',
  'yours',
  'yourself',
  'yourselves',
]
