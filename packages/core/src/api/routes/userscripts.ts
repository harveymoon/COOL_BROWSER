import type { FastifyInstance } from 'fastify'
import type { EventBus } from '../../events/bus'
import type { UserscriptRepo, UserscriptRecord } from '../../userscripts/repo'
import { compileMatchList } from '../../userscripts/match-pattern'

interface Ctx {
  repo: UserscriptRepo
  bus: EventBus
}

interface UserscriptDto {
  id: string
  file_path: string | null
  source: string
  name: string | null
  namespace: string | null
  version: string | null
  description: string | null
  matches: string[]
  excludes: string[]
  run_at: string
  grants: string[]
  enabled: boolean
  created_at: number
  updated_at: number
}

function toDto(r: UserscriptRecord): UserscriptDto {
  return {
    id: r.id,
    file_path: r.filePath,
    source: r.source,
    name: r.name,
    namespace: r.namespace,
    version: r.version,
    description: r.description,
    matches: r.matches,
    excludes: r.excludes,
    run_at: r.runAt,
    grants: r.grants,
    enabled: r.enabled,
    created_at: r.createdAt,
    updated_at: r.updatedAt,
  }
}

export async function registerUserscriptRoutes(fastify: FastifyInstance, ctx: Ctx): Promise<void> {
  fastify.get('/userscripts', async () => ({
    scripts: ctx.repo.list().map(toDto),
  }))

  // Which enabled scripts would run on a given URL? Used by the chrome
  // UI's toolbar indicator. Returns a compact subset (no full source) for
  // speed; the popover only needs id + name + matches + run_at.
  fastify.get<{ Querystring: { url?: string } }>('/userscripts/matches', async (req, reply) => {
    const url = req.query.url
    if (!url) return reply.code(400).send({ error: 'url query required' })
    const all = ctx.repo.list().filter((s) => s.enabled && s.matches.length > 0)
    const hits: Array<{
      id: string
      name: string | null
      matches: string[]
      run_at: string
    }> = []
    for (const s of all) {
      const matcher = compileMatchList(s.matches)
      if (!matcher(url)) continue
      // Excludes block matches.
      if (s.excludes.length > 0) {
        const ex = compileMatchList(s.excludes)
        if (ex(url)) continue
      }
      hits.push({
        id: s.id,
        name: s.name,
        matches: s.matches,
        run_at: s.runAt,
      })
    }
    return { matches: hits }
  })

  fastify.get<{ Params: { id: string } }>('/userscripts/:id', async (req, reply) => {
    const r = ctx.repo.get(req.params.id)
    if (!r) return reply.code(404).send({ error: 'not found' })
    return toDto(r)
  })

  fastify.post<{ Body: { source?: string; file_path?: string | null } }>(
    '/userscripts',
    async (req, reply) => {
      const source = req.body?.source
      if (typeof source !== 'string' || !source.trim()) {
        return reply.code(400).send({ error: 'source required' })
      }
      const created = ctx.repo.create({ source, filePath: req.body.file_path ?? null })
      ctx.bus.emit({ type: 'userscript.updated', ids: [created.id] })
      return reply.code(201).send(toDto(created))
    },
  )

  fastify.put<{
    Params: { id: string }
    Body: { source?: string; enabled?: boolean; file_path?: string | null }
  }>('/userscripts/:id', async (req, reply) => {
    const patch: { source?: string; enabled?: boolean; filePath?: string | null } = {}
    if (req.body?.source != null) patch.source = req.body.source
    if (req.body?.enabled != null) patch.enabled = !!req.body.enabled
    if (req.body?.file_path !== undefined) patch.filePath = req.body.file_path
    const r = ctx.repo.update(req.params.id, patch)
    if (!r) return reply.code(404).send({ error: 'not found' })
    ctx.bus.emit({ type: 'userscript.updated', ids: [r.id] })
    return toDto(r)
  })

  fastify.delete<{ Params: { id: string } }>('/userscripts/:id', async (req, reply) => {
    const ok = ctx.repo.remove(req.params.id)
    if (!ok) return reply.code(404).send({ error: 'not found' })
    ctx.bus.emit({ type: 'userscript.updated', ids: [req.params.id] })
    return { deleted: true }
  })
}
