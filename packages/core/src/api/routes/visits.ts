import type { FastifyInstance } from 'fastify'
import type { Database } from 'better-sqlite3'
import type { BrowserController } from '../types'

interface VisitRow {
  id: string
  page_id: string
  tab_session_id: string
  parent_visit_id: string | null
  parent_kind: string | null
  session_id: string | null
  opened_at: number
  closed_at: number | null
  dwell_ms: number
  trigger: string | null
  was_incognito: number
  is_queued: number
  canonical_url: string
  domain: string
  title: string | null
  starred: number
  visit_count: number
  total_dwell_ms: number
  tag_names: string | null
}

const VISIT_SELECT = `
  SELECT v.id, v.page_id, v.tab_session_id, v.parent_visit_id, v.parent_kind,
         v.session_id, v.opened_at, v.closed_at, v.dwell_ms, v.trigger, v.was_incognito,
         v.is_queued,
         p.canonical_url, p.domain, p.title, p.starred,
         p.visit_count, p.total_dwell_ms,
         (SELECT GROUP_CONCAT(t.name, '|')
          FROM page_tags pt JOIN tags t ON t.id = pt.tag_id
          WHERE pt.page_id = p.id AND t.deleted_at IS NULL) AS tag_names
  FROM visits v
  JOIN pages p ON p.id = v.page_id
  WHERE v.deleted_at IS NULL
`

export async function registerVisitRoutes(
  fastify: FastifyInstance,
  ctx: { db: Database; controller: BrowserController },
): Promise<void> {
  fastify.get('/visits/active', async () => {
    const rows = ctx.db
      .prepare(`${VISIT_SELECT} AND v.closed_at IS NULL AND v.is_queued = 0 ORDER BY v.opened_at`)
      .all() as VisitRow[]
    const currentVisitId = ctx.controller.getCurrentVisitId?.() ?? null
    return { visits: rows, currentVisitId }
  })

  fastify.get('/visits/queued', async () => {
    const rows = ctx.db
      .prepare(`${VISIT_SELECT} AND v.is_queued = 1 ORDER BY v.opened_at DESC`)
      .all() as VisitRow[]
    return { visits: rows }
  })

  fastify.post<{ Body: { url: string; parent_visit_id?: string | null } }>(
    '/visits/queue',
    async (req, reply) => {
      if (!req.body?.url) return reply.code(400).send({ error: 'url required' })
      const result = await ctx.controller.queueVisit(req.body.url, {
        parentVisitId: req.body.parent_visit_id ?? null,
      })
      if (!result.visitId) {
        return reply.code(400).send({ error: 'url not trackable' })
      }
      return reply.code(201).send(result)
    },
  )

  fastify.post<{ Params: { id: string } }>('/visits/:id/promote', async (req, reply) => {
    const result = await ctx.controller.promoteQueuedVisit(req.params.id)
    if (!result.visitId) {
      return reply.code(404).send({ error: 'queued visit not found' })
    }
    return result
  })

  fastify.delete<{ Params: { id: string } }>('/visits/:id/queue', async (req, reply) => {
    const ok = await ctx.controller.dequeueVisit(req.params.id)
    if (!ok) return reply.code(404).send({ error: 'queued visit not found' })
    return { dequeued: true }
  })

  fastify.get<{ Querystring: { since?: string; domain?: string; q?: string; limit?: string } }>(
    '/visits/previous',
    async (req) => {
      const sinceRaw = req.query.since ? Number(req.query.since) : 0
      const since = Number.isFinite(sinceRaw) ? sinceRaw : 0
      // Graph view + URL-bar overlay need to see the user's whole history;
      // default 5000 is enough for months of personal browsing. Max capped
      // at 10000 — high enough to satisfy power users on big DBs, low
      // enough that a runaway client can't request a 50k-row, multi-MB
      // JOIN that blocks the SQLite main thread for many seconds.
      const limitRaw = Number(req.query.limit ?? 5000)
      const limit = Math.min(Number.isFinite(limitRaw) ? limitRaw : 5000, 10000)
      const where: string[] = ['v.closed_at IS NOT NULL', 'v.is_queued = 0', 'v.opened_at >= ?']
      const params: unknown[] = [since]
      if (req.query.domain) {
        where.push('p.domain = ?')
        params.push(req.query.domain)
      }
      if (req.query.q) {
        where.push('(p.title LIKE ? OR p.canonical_url LIKE ?)')
        const like = `%${req.query.q}%`
        params.push(like, like)
      }
      const sql = `${VISIT_SELECT} AND ${where.join(' AND ')} ORDER BY v.opened_at DESC LIMIT ?`
      params.push(limit)
      const rows = ctx.db.prepare(sql).all(...params) as VisitRow[]
      return { visits: rows }
    },
  )

  fastify.get<{ Params: { id: string } }>('/visits/:id', async (req, reply) => {
    const row = ctx.db.prepare(`${VISIT_SELECT} AND v.id = ?`).get(req.params.id) as
      | VisitRow
      | undefined
    if (!row) return reply.code(404).send({ error: 'visit not found' })
    return row
  })

  fastify.post<{
    Body: {
      url: string
      in_new_window?: boolean
      is_incognito?: boolean
      force_new?: boolean
    }
  }>('/visits', async (req, reply) => {
    if (!req.body?.url) return reply.code(400).send({ error: 'url required' })
    const result = await ctx.controller.openVisit(req.body.url, {
      inNewWindow: req.body.in_new_window,
      isIncognito: req.body.is_incognito,
      forceNew: req.body.force_new,
    })
    return reply.code(201).send(result)
  })

  fastify.delete<{ Params: { id: string } }>('/visits/:id', async (req, reply) => {
    const ok = await ctx.controller.closeVisit(req.params.id)
    if (!ok) return reply.code(404).send({ error: 'visit not found or already closed' })
    return { closed: true }
  })

  fastify.post<{ Params: { id: string } }>('/visits/:id/focus', async (req, reply) => {
    const ok = await ctx.controller.focusVisit(req.params.id)
    if (!ok) return reply.code(404).send({ error: 'visit not found' })
    return { focused: true }
  })

  fastify.post<{ Params: { id: string }; Body: { url: string } }>(
    '/visits/:id/navigate',
    async (req, reply) => {
      if (!req.body?.url) return reply.code(400).send({ error: 'url required' })
      const ok = await ctx.controller.navigateVisit(req.params.id, req.body.url)
      if (!ok) return reply.code(404).send({ error: 'visit not found' })
      return { navigating: true }
    },
  )

  // ----- Agent control: scroll / click / type / extract -----
  // These give external agents (LangChain, OpenAI Agents SDK, etc.) enough
  // primitives to drive the page. See plan Section 3.

  fastify.post<{
    Params: { id: string }
    Body: { x?: number; y: number; behavior?: 'auto' | 'smooth' }
  }>('/visits/:id/scroll', async (req, reply) => {
    if (typeof req.body?.y !== 'number') {
      return reply.code(400).send({ error: 'y (number) required' })
    }
    const ok = await ctx.controller.scrollVisit(req.params.id, {
      x: req.body.x,
      y: req.body.y,
      behavior: req.body.behavior,
    })
    if (!ok) return reply.code(404).send({ error: 'visit not found' })
    return { scrolled: true }
  })

  fastify.post<{ Params: { id: string }; Body: { selector: string } }>(
    '/visits/:id/click',
    async (req, reply) => {
      if (!req.body?.selector) {
        return reply.code(400).send({ error: 'selector required' })
      }
      try {
        const r = await ctx.controller.clickVisit(req.params.id, {
          selector: req.body.selector,
        })
        return r
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  fastify.post<{ Params: { id: string }; Body: { selector: string; text: string } }>(
    '/visits/:id/type',
    async (req, reply) => {
      if (!req.body?.selector || typeof req.body.text !== 'string') {
        return reply.code(400).send({ error: 'selector + text (string) required' })
      }
      try {
        const r = await ctx.controller.typeVisit(req.params.id, {
          selector: req.body.selector,
          text: req.body.text,
        })
        return r
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  fastify.post<{ Params: { id: string }; Body: { script: string } }>(
    '/visits/:id/extract',
    async (req, reply) => {
      if (!req.body?.script) {
        return reply.code(400).send({ error: 'script (string) required' })
      }
      try {
        const r = await ctx.controller.extractVisit(req.params.id, {
          script: req.body.script,
        })
        return r
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) })
      }
    },
  )
}
