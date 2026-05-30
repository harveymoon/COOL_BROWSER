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

/**
 * Per-host tracking params — keys that are tracking on SOME sites but
 * not others. E.g. `p` is a referrer-source marker on Resident Advisor
 * (`?p=DISCORD`, `?p=SPOTIFY`) but a legitimate page-number / post-id
 * param on most other sites. Match is by hostname suffix so `ra.co`
 * also covers `www.ra.co`.
 */
const DOMAIN_TRACKING_PARAMS: Array<{ host: string; params: ReadonlySet<string> }> = [
  { host: 'ra.co', params: new Set(['p']) },
]

function paramsForHost(hostname: string): ReadonlySet<string> | null {
  const h = hostname.toLowerCase()
  for (const entry of DOMAIN_TRACKING_PARAMS) {
    if (h === entry.host || h.endsWith('.' + entry.host)) return entry.params
  }
  return null
}

/**
 * Hosts where every URL should collapse into one canonical node — the path
 * and query are stripped, only `https://<host>/` survives. Use this for
 * single-page web apps where path variation is internal navigation, not
 * meaningfully distinct pages worth tracking separately (Google Calendar,
 * OAuth signin flows, Notion workspace roots, etc.). Match is hostname
 * suffix so `calendar.google.com` also collapses `mail-calendar.google.com`
 * style subdomains under it.
 *
 * `accounts.google.com` covers the OAuth consent / sign-in flows that
 * generate ridiculous URLs (1.5 KB query strings full of
 * single-use tokens) on every login attempt — each one currently lands as
 * its own page in the graph despite being functionally identical.
 */
export const BUILTIN_COLLAPSE_HOSTS: ReadonlyArray<string> = [
  'calendar.google.com',
  'accounts.google.com',
]

/**
 * User-defined collapse hosts loaded from settings at boot. The shell
 * pumps the parsed list in here via `setUserCollapseHosts` and re-pumps
 * whenever the setting changes, so canonicalize() sees fresh rules
 * without a process restart.
 */
let userCollapseHosts: ReadonlySet<string> = new Set()

export function setUserCollapseHosts(hosts: Iterable<string>): void {
  const next = new Set<string>()
  for (const h of hosts) {
    const trimmed = h.trim().toLowerCase()
    if (trimmed) next.add(trimmed)
  }
  userCollapseHosts = next
}

export function getActiveCollapseHosts(): { builtin: string[]; user: string[] } {
  return { builtin: [...BUILTIN_COLLAPSE_HOSTS], user: [...userCollapseHosts] }
}

function shouldCollapseToOrigin(hostname: string): boolean {
  const h = hostname.toLowerCase()
  for (const host of BUILTIN_COLLAPSE_HOSTS) {
    if (h === host || h.endsWith('.' + host)) return true
  }
  for (const host of userCollapseHosts) {
    if (h === host || h.endsWith('.' + host)) return true
  }
  return false
}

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

  // Whole-host collapse: for single-page apps where path variation is just
  // internal navigation, throw away path + query so every visit hashes to
  // the same canonical row.
  if (shouldCollapseToOrigin(u.hostname)) {
    return { canonicalUrl: `${u.protocol}//${u.host}/`, domain: u.hostname }
  }

  // Normalize trailing slash on non-root paths so /foo and /foo/ collapse.
  if (u.pathname.length > 1 && u.pathname.endsWith('/')) {
    u.pathname = u.pathname.replace(/\/+$/, '')
  }

  const hostScoped = paramsForHost(u.hostname)
  const keep: [string, string][] = []
  for (const [k, v] of u.searchParams) {
    const lower = k.toLowerCase()
    if (TRACKING_PARAMS.has(lower)) continue
    if (hostScoped && hostScoped.has(lower)) continue
    keep.push([k, v])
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
