import type { FastifyInstance } from 'fastify'
import type { Database } from 'better-sqlite3'
import type { EventBus } from '../../events/bus'
import { randomUUID } from 'node:crypto'

export async function registerPageRoutes(
  fastify: FastifyInstance,
  ctx: { db: Database; bus: EventBus },
): Promise<void> {
  fastify.get<{ Params: { id: string } }>('/pages/:id', async (req, reply) => {
    const row = ctx.db
      .prepare('SELECT * FROM pages WHERE id = ? AND deleted_at IS NULL')
      .get(req.params.id) as Record<string, unknown> | undefined
    if (!row) return reply.code(404).send({ error: 'page not found' })
    // favicon_blob is a Buffer; surface as base64 for JSON.
    if (row.favicon_blob && Buffer.isBuffer(row.favicon_blob)) {
      row.favicon_blob = (row.favicon_blob as Buffer).toString('base64')
    }
    // Attach tags inline so the inspector doesn't need a second round-trip.
    const tags = ctx.db
      .prepare(
        `SELECT t.id, t.name, t.color
         FROM tags t
         JOIN page_tags pt ON pt.tag_id = t.id
         WHERE pt.page_id = ? AND t.deleted_at IS NULL
         ORDER BY t.name`,
      )
      .all(req.params.id)
    // scraped_text is included — the inspector uses it for suggested-tag
    // mining. ~2KB cap per page from the scraper keeps payload reasonable.
    return { ...row, tags }
  })

  fastify.get<{ Params: { id: string } }>('/pages/:id/thumbnails', async (req) => {
    const rows = ctx.db
      .prepare(
        'SELECT id, captured_at FROM thumbnails WHERE page_id = ? ORDER BY captured_at DESC LIMIT 20',
      )
      .all(req.params.id) as Array<{ id: string; captured_at: number }>
    return { thumbnails: rows }
  })

  fastify.get<{ Params: { id: string } }>('/pages/:id/thumbnail/latest', async (req, reply) => {
    const row = ctx.db
      .prepare(
        'SELECT captured_at, webp_blob FROM thumbnails WHERE page_id = ? ORDER BY captured_at DESC LIMIT 1',
      )
      .get(req.params.id) as { captured_at: number; webp_blob: Buffer } | undefined
    if (!row) return reply.code(404).send({ error: 'no thumbnail' })
    // Column is historically named webp_blob but the bytes are actually JPEG
    // (Electron's NativeImage has no toWebP). Serve with the honest MIME type
    // — browsers sniff anyway but proper Content-Type avoids caching weirdness.
    reply.header('Content-Type', 'image/jpeg')
    reply.header('Cache-Control', 'no-cache')
    return reply.send(row.webp_blob)
  })

  fastify.get<{ Params: { id: string } }>('/pages/:id/visits', async (req) => {
    const rows = ctx.db
      .prepare(
        'SELECT id, opened_at, closed_at, dwell_ms, trigger FROM visits WHERE page_id = ? AND deleted_at IS NULL ORDER BY opened_at DESC LIMIT 200',
      )
      .all(req.params.id)
    return { visits: rows }
  })

  fastify.get('/visits/saved', async () => {
    const rows = ctx.db
      .prepare(
        `SELECT p.id, p.canonical_url, p.domain, p.title, p.visit_count, p.last_seen_at
         FROM pages p WHERE p.starred = 1 AND p.deleted_at IS NULL
         ORDER BY p.last_seen_at DESC`,
      )
      .all()
    return { pages: rows }
  })

  fastify.post<{ Params: { id: string } }>('/pages/:id/star', async (req, reply) => {
    const result = ctx.db
      .prepare('UPDATE pages SET starred = 1, updated_at = ? WHERE id = ?')
      .run(Date.now(), req.params.id)
    if (result.changes === 0) return reply.code(404).send({ error: 'page not found' })
    ctx.bus.emit({ type: 'page.updated', pageId: req.params.id, fields: ['starred'] })
    return { starred: true }
  })

  fastify.post<{ Params: { id: string } }>('/pages/:id/unstar', async (req, reply) => {
    const result = ctx.db
      .prepare('UPDATE pages SET starred = 0, updated_at = ? WHERE id = ?')
      .run(Date.now(), req.params.id)
    if (result.changes === 0) return reply.code(404).send({ error: 'page not found' })
    ctx.bus.emit({ type: 'page.updated', pageId: req.params.id, fields: ['starred'] })
    return { starred: false }
  })

  fastify.post<{ Params: { id: string }; Body: { add?: string[]; remove?: string[] } }>(
    '/pages/:id/tags',
    async (req, reply) => {
      const pageExists = ctx.db.prepare('SELECT 1 FROM pages WHERE id = ?').get(req.params.id)
      if (!pageExists) return reply.code(404).send({ error: 'page not found' })

      const now = Date.now()
      const ensureTag = ctx.db.prepare(
        'INSERT OR IGNORE INTO tags(id, name, updated_at) VALUES (?, ?, ?)',
      )
      const lookupTag = ctx.db.prepare('SELECT id FROM tags WHERE name = ?')
      const addTag = ctx.db.prepare(
        'INSERT OR IGNORE INTO page_tags(page_id, tag_id, added_at) VALUES (?, ?, ?)',
      )
      const removeTag = ctx.db.prepare(
        `DELETE FROM page_tags WHERE page_id = ?
         AND tag_id IN (SELECT id FROM tags WHERE name = ?)`,
      )

      const tx = ctx.db.transaction(() => {
        for (const name of req.body?.add ?? []) {
          ensureTag.run(randomUUID(), name, now)
          const tag = lookupTag.get(name) as { id: string }
          addTag.run(req.params.id, tag.id, now)
        }
        for (const name of req.body?.remove ?? []) {
          removeTag.run(req.params.id, name)
        }
      })
      tx()

      ctx.bus.emit({ type: 'page.updated', pageId: req.params.id, fields: ['tags'] })
      return { ok: true }
    },
  )
}
