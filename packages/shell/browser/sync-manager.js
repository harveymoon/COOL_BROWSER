const { Bonjour } = require('bonjour-service')
const { SyncEngine, createHttpPeer } = require('@cool/core')

// Bonjour appends `_<type>._tcp` — this advertises `_coolsync._tcp`.
const SERVICE_TYPE = 'coolsync'
const SYNC_INTERVAL_MS = 30_000
const INITIAL_SYNC_DELAY_MS = 3_000

/**
 * LAN sync driver for the Electron main process. Advertises this device over
 * mDNS, discovers paired peers on the network, and periodically pulls their
 * changes via the core SyncEngine over the authenticated /sync HTTP routes.
 * Pull-only per direction; both devices run it, so the result is bidirectional
 * and converges across any number of devices.
 */
class SyncManager {
  constructor({ dbHandle, bus, peers, port, deviceId, deviceName }) {
    this.bus = bus
    this.peers = peers
    this.port = port
    this.engine = new SyncEngine(dbHandle, { bus })
    this.deviceId = deviceId
    this.deviceName = deviceName
    this.siteId = this.engine.siteId
    this.bonjour = null
    this.service = null
    this.browser = null
    this.timer = null
    this.syncing = false
    // siteId -> { host, port } learned from mDNS this session.
    this.discovered = new Map()
  }

  start() {
    try {
      this.bonjour = new Bonjour()
      this.service = this.bonjour.publish({
        name: `cool-${this.deviceId.slice(0, 8)}`,
        type: SERVICE_TYPE,
        port: this.port,
        txt: {
          deviceId: this.deviceId,
          siteId: this.siteId,
          name: this.deviceName,
          schema: this.engine.schemaVersion,
        },
      })
      this.browser = this.bonjour.find({ type: SERVICE_TYPE })
      this.browser.on('up', (svc) => this.onPeerFound(svc))
      console.log(`[cool/sync] advertising _${SERVICE_TYPE}._tcp on :${this.port}`)
    } catch (e) {
      console.error('[cool/sync] mDNS init failed (sync still works via stored addresses):', e)
    }

    this.timer = setInterval(() => {
      this.syncAll().catch(() => {})
    }, SYNC_INTERVAL_MS)
    setTimeout(() => {
      this.syncAll().catch(() => {})
    }, INITIAL_SYNC_DELAY_MS)
  }

  onPeerFound(svc) {
    try {
      const txt = svc.txt || {}
      const siteId = txt.siteId
      if (!siteId || siteId === this.siteId) return // ignore self / untagged
      const host = pickAddress(svc)
      if (!host) return
      this.discovered.set(siteId, {
        host,
        port: svc.port,
        deviceId: txt.deviceId ?? '',
        name: txt.name ?? '',
        schema: txt.schema ?? '',
      })
      const peer = this.peers.get(siteId)
      if (peer) {
        // Known peer just appeared on the LAN — record address and sync now.
        this.peers.touch(siteId, `${host}:${svc.port}`)
        this.syncOne(peer).catch(() => {})
      }
    } catch (e) {
      console.error('[cool/sync] peer discovery error', e)
    }
  }

  resolveBase(peer) {
    const d = this.discovered.get(peer.siteId)
    if (d) return `http://${d.host}:${d.port}`
    if (peer.address) return `http://${peer.address}`
    return null
  }

  async syncOne(peer) {
    const base = this.resolveBase(peer)
    if (!base) return 0
    const httpPeer = createHttpPeer({
      base,
      secret: peer.secret,
      mySiteId: this.siteId,
      label: peer.name || peer.siteId.slice(0, 8),
    })
    return this.engine.pull(httpPeer)
  }

  async syncAll() {
    if (this.syncing) return
    this.syncing = true
    try {
      for (const peer of this.peers.list()) {
        try {
          await this.syncOne(peer)
        } catch (_e) {
          /* errors are emitted as sync.error events by the engine */
        }
      }
    } finally {
      this.syncing = false
    }
  }

  async syncNow() {
    await this.syncAll()
  }

  /**
   * mDNS-discovered cool devices on the LAN, minus self. The pair UI lists
   * these so users don't have to know peer IPs. Paired peers also appear here
   * (they're advertising too); the UI hides those since they're already in the
   * "Paired devices" section.
   */
  getDiscovered() {
    const out = []
    for (const [siteId, addr] of this.discovered) {
      const peer = this.peers.get(siteId)
      out.push({
        siteId,
        deviceId: addr.deviceId ?? '',
        name: addr.name ?? siteId.slice(0, 8),
        host: addr.host,
        port: addr.port,
        schema: addr.schema ?? '',
        paired: !!peer,
      })
    }
    return out
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    try {
      this.browser?.stop?.()
    } catch (_e) {
      /* ignore */
    }
    try {
      this.service?.stop?.()
    } catch (_e) {
      /* ignore */
    }
    try {
      this.bonjour?.destroy?.()
    } catch (_e) {
      /* ignore */
    }
  }
}

/** Prefer an IPv4 address; fall back to the first address or hostname. */
function pickAddress(svc) {
  const addrs = svc.addresses || []
  const v4 = addrs.find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a))
  return v4 || addrs[0] || svc.host || null
}

module.exports = { SyncManager }
