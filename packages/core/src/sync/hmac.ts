import { createHmac, timingSafeEqual } from 'node:crypto'

// HMAC authentication for cross-device /sync requests. Each request carries the
// caller's site id, a timestamp, and a signature over a canonical string keyed
// by the per-pair shared secret established during pairing. This proves the
// caller is a paired device without exposing the secret.
//
// Threat model is a home/studio LAN: the signature authenticates the peer and
// the timestamp bounds replay. The request body is not signed (avoids raw-body
// plumbing); replaying a captured request only re-applies idempotent CRDT
// changes, so this is harmless. Body integrity would be the hardening step if
// syncing over an untrusted network were ever wanted.

export const SIG_HEADER = 'x-cool-sig'
export const SITE_HEADER = 'x-cool-site'
export const TS_HEADER = 'x-cool-ts'

/** Max clock skew tolerated between peers (ms). */
export const MAX_SKEW_MS = 5 * 60 * 1000

function payload(method: string, path: string, ts: string, siteId: string): string {
  return `${method.toUpperCase()}\n${path}\n${ts}\n${siteId}`
}

export function sign(
  secret: string,
  method: string,
  path: string,
  ts: string,
  siteId: string,
): string {
  return createHmac('sha256', secret)
    .update(payload(method, path, ts, siteId))
    .digest('hex')
}

/** Headers to attach to an outgoing signed request to a peer. */
export function signedHeaders(
  secret: string,
  method: string,
  path: string,
  siteId: string,
): Record<string, string> {
  const ts = String(Date.now())
  return {
    [SITE_HEADER]: siteId,
    [TS_HEADER]: ts,
    [SIG_HEADER]: sign(secret, method, path, ts, siteId),
  }
}

/** Verify an incoming signed request given the per-pair secret. */
export function verifySigned(
  secret: string,
  method: string,
  path: string,
  ts: string,
  siteId: string,
  sig: string,
): boolean {
  const tsNum = Number(ts)
  if (!Number.isFinite(tsNum) || Math.abs(Date.now() - tsNum) > MAX_SKEW_MS) return false
  const expected = sign(secret, method, path, ts, siteId)
  try {
    return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(sig, 'hex'))
  } catch {
    return false
  }
}
