import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import type { Database } from 'better-sqlite3'
import type { EventBus } from '../../events/bus'
import { SyncEngine } from '../../sync/engine'
import type { ChangeRow } from '../../sync/changes'
import { getDeviceId, getDeviceName, setDeviceName } from '../../sync/device'
import type { PeerStore } from '../../sync/peers'
import { verifySigned, SIG_HEADER, SITE_HEADER, TS_HEADER } from '../../sync/hmac'

/**
 * Peer-to-peer sync endpoints.
 *  - /sync/status is local (bearer-authed) — used by the UI.
 *  - /sync/hello, /sync/changes, /sync/apply are remote — called by paired
 *    peers across the LAN and authenticated by per-pair HMAC (NOT the bearer
 *    token, which peers don't have). The server's bearer hook exempts these.
 */
export async function registerSyncRoutes(
  fastify: FastifyInstance,
  ctx: {
    db: Database
    bus: EventBus
    peers: PeerStore
    /** Shell-provided trigger for an immediate sync pass against all peers. */
    onSyncNow?: () => Promise<unknown>
  },
): Promise<void> {
  const engine = new SyncEngine(ctx.db, { bus: ctx.bus })
  const deviceId = getDeviceId(ctx.db)

  // Verify a peer's HMAC signature; on failure sends 401 and returns false.
  const authedPeer = (req: FastifyRequest, reply: FastifyReply): boolean => {
    const site = req.headers[SITE_HEADER]
    const ts = req.headers[TS_HEADER]
    const sig = req.headers[SIG_HEADER]
    if (typeof site !== 'string' || typeof ts !== 'string' || typeof sig !== 'string') {
      reply.code(401).send({ error: 'missing sync signature' })
      return false
    }
    const peer = ctx.peers.get(site)
    if (!peer) {
      reply.code(401).send({ error: 'unknown peer' })
      return false
    }
    const path = new URL(req.url, 'http://x').pathname
    if (!verifySigned(peer.secret, req.method, path, ts, site, sig)) {
      reply.code(401).send({ error: 'bad signature' })
      return false
    }
    ctx.peers.touch(site)
    return true
  }

  // Local status for the UI.
  fastify.get('/sync/status', async () => ({
    deviceId,
    deviceName: getDeviceName(ctx.db),
    siteId: engine.siteId,
    schemaVersion: engine.schemaVersion,
    dbVersion: engine.dbVersion,
    peers: ctx.peers.listPublic(),
  }))

  // Local: rename this device (shown to peers).
  fastify.put<{ Body: { name?: string } }>('/sync/device', async (req, reply) => {
    const name = String(req.body?.name ?? '').trim()
    if (!name) return reply.code(400).send({ error: 'name required' })
    setDeviceName(ctx.db, name)
    return { ok: true, name }
  })

  // Local: trigger an immediate sync pass (UI "Sync now" button).
  fastify.post('/sync/now', async (_req, reply) => {
    if (!ctx.onSyncNow) return reply.code(503).send({ error: 'sync not running' })
    try {
      await ctx.onSyncNow()
      return { ok: true }
    } catch (err) {
      return reply.code(500).send({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  fastify.get('/sync/hello', async (req, reply) => {
    if (!authedPeer(req, reply)) return
    return engine.hello(deviceId)
  })

  fastify.post<{ Body: { since?: number; excludeSiteId?: string } }>(
    '/sync/changes',
    async (req, reply) => {
      if (!authedPeer(req, reply)) return
      const since = Number(req.body?.since ?? 0) || 0
      const excludeSiteId = String(req.body?.excludeSiteId ?? '')
      return engine.serveChanges(since, excludeSiteId)
    },
  )

  fastify.post<{ Body: { rows?: ChangeRow[] } }>('/sync/apply', async (req, reply) => {
    if (!authedPeer(req, reply)) return
    const rows = req.body?.rows ?? []
    return { ok: true, applied: engine.applyRemote(rows) }
  })
}
