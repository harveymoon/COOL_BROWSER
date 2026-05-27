/**
 * Chrome match-pattern matcher.
 *
 * Implements a subset of https://developer.chrome.com/docs/extensions/develop/concepts/match-patterns
 * that's sufficient for userscript `@match` directives:
 *   <scheme>://<host>/<path>
 *   scheme    : http | https | * (matches http or https)
 *   host      : <subdomain.host> | *.host | * (matches any host on the scheme)
 *   path      : starts with /; * matches any character including /
 *   Special   : `<all_urls>` matches everything on http/https/ftp/file.
 *
 * Returns a predicate `(url: string) => boolean`. Invalid patterns compile
 * to "never match" rather than throwing — userscripts with malformed
 * `@match` lines silently don't run, matching Tampermonkey's behavior.
 */

const SPECIAL_ALL = '<all_urls>'

export function compileMatchPattern(pattern: string): (url: string) => boolean {
  if (pattern === SPECIAL_ALL) {
    return (url) =>
      url.startsWith('http://') ||
      url.startsWith('https://') ||
      url.startsWith('ftp://') ||
      url.startsWith('file://')
  }
  // Split scheme://rest
  const schemeEnd = pattern.indexOf('://')
  if (schemeEnd < 0) return () => false
  const scheme = pattern.slice(0, schemeEnd)
  const rest = pattern.slice(schemeEnd + 3)
  if (!['http', 'https', '*'].includes(scheme) && scheme !== 'file' && scheme !== 'ftp') {
    return () => false
  }
  // Split host and path. file:// has no host, so the rest IS the path (starts with /).
  let host = ''
  let path = ''
  if (scheme === 'file') {
    host = ''
    path = rest.startsWith('/') ? rest : '/' + rest
  } else {
    const slash = rest.indexOf('/')
    if (slash < 0) return () => false
    host = rest.slice(0, slash)
    path = rest.slice(slash)
  }
  // Host pattern: '*', '*.example.com', 'example.com'. Compile to regex.
  let hostRegex: RegExp
  if (host === '*') {
    hostRegex = /^[^/]+$/
  } else if (host.startsWith('*.')) {
    const tail = host.slice(2)
    hostRegex = new RegExp('^(?:[^/]+\\.)?' + escapeRe(tail) + '$')
  } else if (host.includes('*')) {
    // Other wildcards inside host aren't allowed by spec.
    return () => false
  } else {
    hostRegex = new RegExp('^' + escapeRe(host) + '$')
  }
  // Path pattern: `*` matches any chars including `/`. Escape the rest.
  const pathRegex = new RegExp('^' + path.split('*').map(escapeRe).join('.*') + '$')
  return (url: string) => {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return false
    }
    const urlScheme = parsed.protocol.replace(':', '')
    if (scheme === '*') {
      if (urlScheme !== 'http' && urlScheme !== 'https') return false
    } else if (urlScheme !== scheme) {
      return false
    }
    if (scheme !== 'file' && !hostRegex.test(parsed.host)) return false
    const urlPath = parsed.pathname + parsed.search
    return pathRegex.test(urlPath)
  }
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Convenience: compile a list of patterns and OR them together. */
export function compileMatchList(patterns: string[]): (url: string) => boolean {
  if (patterns.length === 0) return () => false
  const compiled = patterns.map(compileMatchPattern)
  return (url) => compiled.some((p) => p(url))
}
