import type { FastifyInstance } from 'fastify'
import type { BrowserController } from '../types'

/**
 * /chrome/* — control overlays the user sees (not page content). Distinct
 * from /visits which manages page tabs. Opening the graph as a /visits URL
 * creates a tab; the right surface is this endpoint, which toggles the same
 * full-window overlay Ctrl+G drives.
 */
export async function registerChromeRoutes(
  fastify: FastifyInstance,
  ctx: { controller: BrowserController },
): Promise<void> {
  fastify.get('/chrome/graph', async () => {
    return ctx.controller.getGraphPanel()
  })

  fastify.post<{ Body: { show?: boolean | 'toggle' } }>('/chrome/graph', async (req, reply) => {
    const show = req.body?.show
    if (show !== true && show !== false && show !== 'toggle') {
      return reply.code(400).send({ error: 'body.show must be true, false, or "toggle"' })
    }
    return ctx.controller.setGraphPanel(show)
  })

  fastify.get('/chrome/active-views', async () => {
    return ctx.controller.getActiveViewsPanel()
  })

  fastify.post<{ Body: { show?: boolean | 'toggle' } }>(
    '/chrome/active-views',
    async (req, reply) => {
      const show = req.body?.show
      if (show !== true && show !== false && show !== 'toggle') {
        return reply.code(400).send({ error: 'body.show must be true, false, or "toggle"' })
      }
      return ctx.controller.setActiveViewsPanel(show)
    },
  )

  fastify.get('/extensions', async () => {
    return { extensions: await ctx.controller.listExtensions() }
  })

  fastify.post<{ Body: { title?: string; defaultPath?: string } }>(
    '/chrome/pick-folder',
    async (req) => {
      return ctx.controller.pickFolder({
        title: req.body?.title,
        defaultPath: req.body?.defaultPath,
      })
    },
  )

  fastify.put<{ Params: { id: string }; Body: { enabled?: boolean } }>(
    '/extensions/:id',
    async (req, reply) => {
      if (typeof req.body?.enabled !== 'boolean') {
        return reply.code(400).send({ error: 'body.enabled (bool) required' })
      }
      return ctx.controller.setExtensionEnabled(req.params.id, req.body.enabled)
    },
  )

  fastify.delete<{ Params: { id: string } }>('/extensions/:id', async (req) => {
    return ctx.controller.removeExtension(req.params.id)
  })

  // Diagnostic: dump current windows / tabs / popover state. Use to debug
  // layering issues (page WebContentsView visible when it shouldn't be,
  // extra top offset not applied after a tab swap, etc).
  fastify.get('/debug/views', async () => {
    return ctx.controller.getDebugSnapshot()
  })

  // Ad blocker live stats for the Settings panel. The persistent
  // lifetime counter is also in kv (`ad_block_total`) but this route
  // adds in-memory session counts + top blocked tracker domains
  // since the last app launch.
  fastify.get('/adblock/stats', async () => {
    return (
      ctx.controller.getAdBlockStats?.() ?? {
        enabled: false,
        lifetimeBlocked: 0,
        sessionBlocked: 0,
        since: 0,
        topDomains: [],
      }
    )
  })
}
