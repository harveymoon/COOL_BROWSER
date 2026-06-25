import type { FastifyInstance } from 'fastify'
import type { Database } from 'better-sqlite3'
import type { ExclusionSet } from '../../db/exclusions'
import { randomUUID } from 'node:crypto'

export interface MetaCtx {
  db: Database
  exclusions: ExclusionSet
  /** Shell-provided. App semver from packages/shell/package.json. */
  appVersion?: string
  /** Shell-provided. Git commit short hash + ISO date for the running code. */
  commit?: { hash: string; date: string } | null
}

export async function registerMetaRoutes(fastify: FastifyInstance, ctx: MetaCtx): Promise<void> {
  fastify.get<{ Querystring: { since?: string } }>('/sessions', async (req) => {
    const since = req.query?.since ? Number(req.query.since) : 0
    const rows = ctx.db
      .prepare('SELECT * FROM sessions WHERE started_at >= ? ORDER BY started_at DESC LIMIT 100')
      .all(since)
    return { sessions: rows }
  })

  fastify.get('/tags', async () => {
    const rows = ctx.db
      .prepare(
        `SELECT t.id, t.name, t.color,
                COUNT(pt.page_id) AS page_count
         FROM tags t
         LEFT JOIN page_tags pt ON pt.tag_id = t.id
         WHERE t.deleted_at IS NULL
         GROUP BY t.id`,
      )
      .all()
    return { tags: rows }
  })

  fastify.get('/exclusions', async () => {
    const rows = ctx.db
      .prepare('SELECT * FROM exclusions WHERE deleted_at IS NULL ORDER BY pattern')
      .all()
    return { exclusions: rows }
  })

  fastify.post<{ Body: { pattern: string; kind?: 'domain' | 'regex'; reason?: string } }>(
    '/exclusions',
    async (req, reply) => {
      if (!req.body?.pattern) return reply.code(400).send({ error: 'pattern required' })
      const id = randomUUID()
      ctx.db
        .prepare(
          'INSERT INTO exclusions(id, pattern, kind, reason, updated_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run(id, req.body.pattern, req.body.kind ?? 'domain', req.body.reason ?? null, Date.now())
      ctx.exclusions.reload()
      return reply.code(201).send({ id })
    },
  )

  fastify.delete<{ Params: { id: string } }>('/exclusions/:id', async (req, reply) => {
    const result = ctx.db
      .prepare('UPDATE exclusions SET deleted_at = ?, updated_at = ? WHERE id = ?')
      .run(Date.now(), Date.now(), req.params.id)
    if (result.changes === 0) return reply.code(404).send({ error: 'exclusion not found' })
    ctx.exclusions.reload()
    return { deleted: true }
  })

  // Stamp the moment this module was loaded — effectively the build/run
  // boundary. Clients (agents, Desk_Deck, etc.) can diff this across
  // requests to detect "did the shell restart with my new build?".
  const BUILD_TIME = new Date().toISOString()

  fastify.get('/status', async () => ({
    ok: true,
    build_time: BUILD_TIME,
    app_version: ctx.appVersion ?? null,
    commit_hash: ctx.commit?.hash ?? null,
    commit_date: ctx.commit?.date ?? null,
    schema_version: (
      ctx.db.prepare("SELECT value FROM kv WHERE key = 'schema_version'").get() as
        | { value: string }
        | undefined
    )?.value,
    canonicalization_version: (
      ctx.db.prepare("SELECT value FROM kv WHERE key = 'canonicalization_version'").get() as
        | { value: string }
        | undefined
    )?.value,
    counts: {
      pages: (
        ctx.db.prepare('SELECT COUNT(*) AS n FROM pages WHERE deleted_at IS NULL').get() as {
          n: number
        }
      ).n,
      visits: (
        ctx.db.prepare('SELECT COUNT(*) AS n FROM visits WHERE deleted_at IS NULL').get() as {
          n: number
        }
      ).n,
      sessions: (ctx.db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n,
      thumbnails: (ctx.db.prepare('SELECT COUNT(*) AS n FROM thumbnails').get() as { n: number }).n,
      tags: (
        ctx.db.prepare('SELECT COUNT(*) AS n FROM tags WHERE deleted_at IS NULL').get() as {
          n: number
        }
      ).n,
      starred: (
        ctx.db
          .prepare('SELECT COUNT(*) AS n FROM pages WHERE starred = 1 AND deleted_at IS NULL')
          .get() as { n: number }
      ).n,
    },
    totals: {
      total_dwell_ms: (
        ctx.db
          .prepare(
            'SELECT COALESCE(SUM(total_dwell_ms),0) AS s FROM pages WHERE deleted_at IS NULL',
          )
          .get() as { s: number }
      ).s,
    },
  }))
}
