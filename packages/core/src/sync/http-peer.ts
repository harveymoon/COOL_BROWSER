import type { SyncPeer, PeerHello, ChangesResponse } from './engine'
import { signedHeaders } from './hmac'

export interface HttpPeerOptions {
  /** Peer base URL, e.g. http://192.168.1.5:17745 */
  base: string
  /** Per-pair shared secret for HMAC auth. */
  secret: string
  /** Our own site id, sent so the peer excludes our changes from its reply. */
  mySiteId: string
  /** Display label for events/logs. */
  label: string
}

/**
 * A SyncPeer that talks to a remote device over the /sync HTTP routes, signing
 * each request with the per-pair HMAC. Used by the shell's SyncManager to drive
 * `SyncEngine.pull`.
 */
export function createHttpPeer(opts: HttpPeerOptions): SyncPeer {
  const { base, secret, mySiteId, label } = opts

  async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = signedHeaders(secret, method, path, mySiteId)
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const res = await fetch(base + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    if (!res.ok) throw new Error(`${path} -> ${res.status} ${res.statusText}`)
    return (await res.json()) as T
  }

  return {
    label,
    hello: () => call<PeerHello>('GET', '/sync/hello'),
    changes: (since, excludeSiteId) =>
      call<ChangesResponse>('POST', '/sync/changes', { since, excludeSiteId }),
  }
}
