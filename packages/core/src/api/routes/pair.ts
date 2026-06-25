import type { FastifyInstance } from 'fastify'
import type { Database } from 'better-sqlite3'
import type { PairingManager } from '../../sync/pairing'
import type { PeerStore } from '../../sync/peers'
import { siteId as getSiteId } from '../../sync/changes'
import { getDeviceId, getDeviceName } from '../../sync/device'

/** A cool device the local SyncManager has heard via mDNS, with paired status
 * folded in. Used by the pair-by-picker UI. */
export interface DiscoveredPeer {
  siteId: string
  deviceId: string
  name: string
  host: string
  port: number
  schema: string
  paired: boolean
}

export interface PairCtx {
  db: Database
  pairing: PairingManager
  peers: PeerStore
  /** Shell-provided. Returns mDNS-discovered devices on the LAN. */
  getDiscovered?: () => DiscoveredPeer[]
}

interface DeviceIdentity {
  deviceId: string
  siteId: string
  name: string
}

/**
 * Device pairing. Flow:
 *  - Device A: POST /pair/start -> shows a 6-digit code (local, bearer-authed).
 *  - Device B: POST /pair/join {host,port,code} -> B calls A's /pair/claim.
 *  - Device A: POST /pair/claim {code,device} (remote, authed by the code) ->
 *    validates the code, stores B as a peer, returns the per-pair secret + A's
 *    identity. Both sides now share a secret for HMAC-authing /sync.
 */
export async function registerPairRoutes(fastify: FastifyInstance, ctx: PairCtx): Promise<void> {
  const self = (): DeviceIdentity => ({
    deviceId: getDeviceId(ctx.db),
    siteId: getSiteId(ctx.db),
    name: getDeviceName(ctx.db),
  })

  // --- local control endpoints (bearer-authed) ---

  fastify.post('/pair/start', async () => ctx.pairing.start())
  fastify.get('/pair/status', async () => ctx.pairing.status())
  fastify.post('/pair/cancel', async () => {
    ctx.pairing.cancel()
    return { ok: true }
  })
  fastify.get('/pair/peers', async () => ({ peers: ctx.peers.listPublic() }))

  // mDNS-discovered cool devices on the LAN. The picker UI calls this to let
  // users pair without typing IPs. Returns [] if the shell didn't wire up the
  // discoverer (tests, headless contexts).
  fastify.get('/pair/discover', async () => ({
    devices: ctx.getDiscovered?.() ?? [],
  }))
  fastify.delete<{ Params: { siteId: string } }>('/pair/peers/:siteId', async (req) => ({
    ok: ctx.peers.remove(req.params.siteId),
  }))

  fastify.post<{ Body: { host?: string; port?: number; code?: string } }>(
    '/pair/join',
    async (req, reply) => {
      const host = String(req.body?.host ?? '').trim()
      const port = Number(req.body?.port ?? 0)
      const code = String(req.body?.code ?? '').trim()
      if (!host || !port || !code)
        return reply.code(400).send({ error: 'host, port, code required' })

      let data: { secret: string; device: DeviceIdentity }
      try {
        const res = await fetch(`http://${host}:${port}/pair/claim`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code, device: self() }),
        })
        if (!res.ok) {
          return reply.code(400).send({ error: `peer rejected pairing (${res.status})` })
        }
        data = (await res.json()) as { secret: string; device: DeviceIdentity }
      } catch (err) {
        return reply
          .code(502)
          .send({ error: `could not reach peer: ${err instanceof Error ? err.message : err}` })
      }

      ctx.peers.upsert({
        deviceId: data.device.deviceId,
        siteId: data.device.siteId,
        name: data.device.name || 'device',
        secret: data.secret,
        addedAt: Date.now(),
        address: `${host}:${port}`,
      })
      return { ok: true, peer: data.device }
    },
  )

  // --- remote endpoint (no bearer; authed by the one-time code) ---

  fastify.post<{ Body: { code?: string; device?: DeviceIdentity } }>(
    '/pair/claim',
    async (req, reply) => {
      const code = String(req.body?.code ?? '')
      const device = req.body?.device
      const secret = ctx.pairing.claim(code)
      if (!secret) return reply.code(401).send({ error: 'invalid or expired pairing code' })
      if (!device?.siteId || !device?.deviceId) {
        return reply.code(400).send({ error: 'missing device identity' })
      }
      ctx.peers.upsert({
        deviceId: device.deviceId,
        siteId: device.siteId,
        name: device.name || 'device',
        secret,
        addedAt: Date.now(),
      })
      return { secret, device: self() }
    },
  )
}
