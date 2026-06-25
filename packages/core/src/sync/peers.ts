import { existsSync, readFileSync, writeFileSync } from 'node:fs'

/** A paired device we trust to sync with. */
export interface PeerRecord {
  deviceId: string
  /** cr-sqlite site id — the stable key we look peers up by. */
  siteId: string
  name: string
  /** Per-pair shared secret (hex) for HMAC-authenticating /sync requests. */
  secret: string
  addedAt: number
  /** Last successful contact (ms), if any. */
  lastSeen?: number
  /** Last known address from mDNS discovery, e.g. "192.168.1.5:17745". */
  address?: string
}

/** Persisted list of paired peers (JSON file in the user-data dir). */
export class PeerStore {
  private peers: PeerRecord[]

  constructor(private file: string) {
    this.peers = this.read()
  }

  private read(): PeerRecord[] {
    if (!existsSync(this.file)) return []
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8'))
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }

  private write(): void {
    writeFileSync(this.file, JSON.stringify(this.peers, null, 2), { mode: 0o600 })
  }

  list(): PeerRecord[] {
    return this.peers.map((p) => ({ ...p }))
  }

  /** Public view — never leak the shared secret to the UI/API. */
  listPublic(): Array<Omit<PeerRecord, 'secret'>> {
    return this.peers.map(({ secret: _secret, ...rest }) => rest)
  }

  get(siteId: string): PeerRecord | undefined {
    return this.peers.find((p) => p.siteId === siteId)
  }

  upsert(rec: PeerRecord): void {
    const i = this.peers.findIndex((p) => p.siteId === rec.siteId)
    if (i >= 0) this.peers[i] = { ...this.peers[i], ...rec }
    else this.peers.push(rec)
    this.write()
  }

  remove(siteId: string): boolean {
    const before = this.peers.length
    this.peers = this.peers.filter((p) => p.siteId !== siteId)
    if (this.peers.length === before) return false
    this.write()
    return true
  }

  touch(siteId: string, address?: string): void {
    const p = this.get(siteId)
    if (!p) return
    p.lastSeen = Date.now()
    if (address) p.address = address
    this.write()
  }
}
