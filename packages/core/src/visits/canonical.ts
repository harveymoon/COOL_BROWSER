const TRACKING_PARAMS = new Set([
  // utm family
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_id',
  // ad / click id
  'gclid',
  'fbclid',
  'msclkid',
  'mc_eid',
  'mc_cid',
  'igshid',
  'yclid',
  '_ga',
  'ref',
  'ref_src',
  // google session / cache-bust / experiment params
  'zx',
  'ei',
  'ved',
  'sca_esv',
  'sclient',
  'source',
  'uact',
  'iflsig',
  'oq',
  'gs_lp',
  'gs_lcrp',
  'sourceid',
  'biw',
  'bih',
  'dpr',
  'sxsrf',
  // youtube tracking
  'feature',
  'pp',
  'si',
  // twitter / X
  's',
  't',
  // steam (store page referrer/session)
  'snr',
  'curator_clanid',
])

export interface Canonical {
  /** Stable identity for a "page" — used as the join key for revisits. */
  canonicalUrl: string
  /** eTLD+1 style domain (without scheme/port). */
  domain: string
}

/**
 * Reduce a URL to a stable canonical form so revisits hash to the same page.
 * - Lowercases scheme + host, drops default ports.
 * - Drops fragment (unless it's the only query-equivalent on a SPA — handled by caller).
 * - Drops well-known tracking params, keeps the rest in sorted order.
 * - Leaves path untouched (case-sensitive on the web).
 * Throws on inputs that aren't http(s).
 */
export function canonicalize(input: string): Canonical {
  const u = new URL(input)
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(`unsupported scheme: ${u.protocol}`)
  }

  u.hostname = u.hostname.toLowerCase()
  if (
    (u.protocol === 'http:' && u.port === '80') ||
    (u.protocol === 'https:' && u.port === '443')
  ) {
    u.port = ''
  }
  u.hash = ''

  // Normalize trailing slash on non-root paths so /foo and /foo/ collapse.
  if (u.pathname.length > 1 && u.pathname.endsWith('/')) {
    u.pathname = u.pathname.replace(/\/+$/, '')
  }

  const keep: [string, string][] = []
  for (const [k, v] of u.searchParams) {
    if (!TRACKING_PARAMS.has(k.toLowerCase())) keep.push([k, v])
  }
  keep.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  u.search = ''
  for (const [k, v] of keep) u.searchParams.append(k, v)

  return { canonicalUrl: u.toString(), domain: u.hostname }
}

/**
 * Returns true if a URL should never be persisted as a page.
 * Internal Electron/Chrome URLs, blank pages, data: URIs, etc.
 */
export function isTrackable(input: string): boolean {
  if (!input) return false
  if (input === 'about:blank') return false
  try {
    const u = new URL(input)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}
