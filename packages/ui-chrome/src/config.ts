// Config injected by main.js as query params on the chrome-extension URL.
// See packages/shell/browser/main.js — TabbedBrowserWindow constructor.
// We read once at module load, cache in a frozen object, and expose to hooks.

interface CoolConfig {
  apiBase: string | null
  apiToken: string | null
  graphBase: string | null
  isIncognito: boolean
}

function readConfig(): CoolConfig {
  const params = new URLSearchParams(location.search)
  return Object.freeze({
    apiBase: params.get('api'),
    apiToken: params.get('token'),
    graphBase: params.get('graph'),
    isIncognito: params.get('incognito') === '1',
  })
}

export const config: CoolConfig = readConfig()

/**
 * Build the URL to open the graph view, with credentials passed through.
 *
 * `embedded`: tells the graph app it's rendering inside the chrome's overlay
 * panel (not as a standalone tab), so it hides its internal header — chrome
 * supplies the brand / lens picker / close button from the surrounding bar.
 *
 * `lens`: initial lens to render. Chrome can change it later via a
 * `{type: 'cool:lens', lens}` postMessage.
 */
export function buildGraphUrl(opts?: { embedded?: boolean; lens?: string; hash?: string }): string {
  const base = config.graphBase ?? 'about:blank'
  if (!config.apiBase || !config.apiToken) return base
  const parts: string[] = [
    `api=${encodeURIComponent(config.apiBase)}`,
    `token=${encodeURIComponent(config.apiToken)}`,
  ]
  if (opts?.embedded) parts.push('embedded=1')
  if (opts?.lens) parts.push('lens=' + encodeURIComponent(opts.lens))
  const sep = base.includes('?') ? '&' : '?'
  const url = base + sep + parts.join('&')
  return opts?.hash ? url + opts.hash : url
}

/** Authenticated fetch helper for chrome-side API calls (Ctrl+D, etc.). */
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  if (!config.apiBase) throw new Error('cool config: apiBase missing')
  const headers = new Headers(init.headers)
  if (config.apiToken) headers.set('Authorization', `Bearer ${config.apiToken}`)
  return fetch(config.apiBase + path, { ...init, headers })
}
