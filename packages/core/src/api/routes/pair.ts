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
  /** The port this device's API is listening on. Sent to peers during
   * pairing so they can store our address (joiner IP comes from req.ip;
   * their advertised API port comes from this field). */
  myPort: number
}

interface DeviceIdentity {
  deviceId: string
  siteId: string
  name: string
  /** API port this device is listening on. Used by the receiving side of
   * /pair/claim to construct the joiner's address from req.ip + this port. */
  port?: number
}

/** Normalize Fastify's req.ip: Windows often returns IPv4-mapped IPv6 like
 * `::ffff:192.168.1.5` — strip the prefix so it's a plain dotted-quad we can
 * hand to fetch() later. */
function normalizeIp(ip: string): string {
  if (ip.startsWith('::ffff:')) return ip.slice('::ffff:'.length)
  return ip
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
    port: ctx.myPort,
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
  fastify.delete<{ Params: { siteId: string } }>('/pair/peers/:siteId', async (req) => {
    const ok = ctx.peers.remove(req.params.siteId)
    // Wipe the sync watermark for this peer too. Watermarks are keyed by
    // siteId, which is stable per-device -- without clearing it, unpair +
    // re-pair would still start "caught up" from the prior session, blocking
    // a fresh re-pull. Cheap to do here so re-pair = true reset.
    ctx.db.prepare('DELETE FROM kv WHERE key = ?').run(`sync:watermark:${req.params.siteId}`)
    return { ok }
  })

  // Explicit "re-fetch everything from this peer" reset that doesn't require
  // unpairing. Used by the Sync UI when the user knows the peer has data but
  // it hasn't materialized locally.
  fastify.post<{ Params: { siteId: string } }>('/pair/peers/:siteId/reset', async (req) => {
    ctx.db.prepare('DELETE FROM kv WHERE key = ?').run(`sync:watermark:${req.params.siteId}`)
    return { ok: true, reset: req.params.siteId }
  })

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
      // Capture the joiner's address from the request: their IP from the
      // socket, their API port from the body. Without this the host has no
      // address for the joiner and can't sync until mDNS rediscovers them
      // (which doesn't re-fire for already-known services).
      const peerIp = normalizeIp(req.ip)
      const peerPort = Number(device.port) || ctx.myPort
      const address = peerIp ? `${peerIp}:${peerPort}` : undefined

      ctx.peers.upsert({
        deviceId: device.deviceId,
        siteId: device.siteId,
        name: device.name || 'device',
        secret,
        addedAt: Date.now(),
        address,
      })
      return { secret, device: self() }
    },
  )
}
