import { useMemo } from 'react'

export interface ApiVisit {
  id: string
  page_id: string
  tab_session_id: string
  parent_visit_id: string | null
  parent_kind: 'nav' | 'spawn' | 'search' | null
  session_id: string | null
  opened_at: number
  closed_at: number | null
  dwell_ms: number
  trigger: string | null
  was_incognito: number
  /** 1 = link the user queued for later (no tab opened, no scrape). */
  is_queued: number
  canonical_url: string
  domain: string
  title: string | null
  starred: number
  visit_count: number
  total_dwell_ms: number
  /** Pipe-separated tag names (server-side GROUP_CONCAT). null if no tags. */
  tag_names: string | null
}

export interface ApiStatus {
  ok: boolean
  schema_version: string
  canonicalization_version?: string
  counts: {
    pages: number
    visits: number
    sessions: number
    thumbnails: number
    tags: number
    starred: number
  }
  totals: { total_dwell_ms: number }
}

export interface ApiExclusion {
  id: string
  pattern: string
  kind: 'domain' | 'regex'
  reason: string | null
}

export interface ApiTag {
  id: string
  name: string
  color: string | null
}

export interface ApiPageDetail {
  id: string
  canonical_url: string
  domain: string
  title: string | null
  first_seen_at: number
  last_seen_at: number
  visit_count: number
  total_dwell_ms: number
  starred: 0 | 1
  scraped_at: number | null
  meta_description: string | null
  scraped_text: string | null
  tags: ApiTag[]
}

export interface ApiVisitForPage {
  id: string
  opened_at: number
  closed_at: number | null
  dwell_ms: number
  trigger: string | null
}

export interface ApiSettings {
  accent_color: string
  surface_hue: string
  /** Comma-separated extension ids whose toolbar icons are hidden. */
  hidden_extensions: string
  /** Absolute path of the directory cool watches for `.user.js` files. */
  userscripts_dir: string
}

export interface ApiExtension {
  id: string
  name: string
  version: string
  description: string
  iconUrl: string | null
  optionsUrl: string | null
  hasBrowserAction: boolean
  enabled: boolean
}

export interface ApiUserscript {
  id: string
  file_path: string | null
  source: string
  name: string | null
  namespace: string | null
  version: string | null
  description: string | null
  matches: string[]
  excludes: string[]
  run_at: 'document-start' | 'document-end' | 'document-idle'
  grants: string[]
  enabled: boolean
  created_at: number
  updated_at: number
}

export interface ApiClient {
  base: string
  token: string
  status(): Promise<ApiStatus>
  visitsActive(): Promise<ApiVisit[]>
  visitsPrevious(opts?: { since?: number; q?: string; limit?: number }): Promise<ApiVisit[]>
  visitsQueued(): Promise<ApiVisit[]>
  queueVisit(
    url: string,
    opts?: { parentVisitId?: string | null },
  ): Promise<{ visitId: string | null; deduped: boolean }>
  promoteVisit(
    queuedVisitId: string,
  ): Promise<{ visitId: string | null; webContentsId: number | null }>
  dequeueVisit(queuedVisitId: string): Promise<{ dequeued: boolean }>
  openVisit(url: string, opts?: { inNewWindow?: boolean }): Promise<{ visitId: string | null }>
  starPage(pageId: string): Promise<void>
  unstarPage(pageId: string): Promise<void>
  pageDetail(pageId: string): Promise<ApiPageDetail>
  pageVisits(pageId: string): Promise<ApiVisitForPage[]>
  addTags(pageId: string, names: string[]): Promise<void>
  removeTags(pageId: string, names: string[]): Promise<void>
  listExclusions(): Promise<ApiExclusion[]>
  addExclusion(pattern: string, kind?: 'domain' | 'regex', reason?: string): Promise<{ id: string }>
  deleteExclusion(id: string): Promise<void>
  getSettings(): Promise<ApiSettings>
  updateSettings(patch: Partial<ApiSettings>): Promise<ApiSettings>
  listExtensions(): Promise<ApiExtension[]>
  setExtensionEnabled(id: string, enabled: boolean): Promise<{ id: string; enabled: boolean }>
  removeExtension(id: string): Promise<{ id: string; removed: boolean }>
  listUserscripts(): Promise<ApiUserscript[]>
  getUserscript(id: string): Promise<ApiUserscript>
  createUserscript(source: string): Promise<ApiUserscript>
  updateUserscript(
    id: string,
    patch: { source?: string; enabled?: boolean },
  ): Promise<ApiUserscript>
  deleteUserscript(id: string): Promise<void>
  pickFolder(opts?: { title?: string; defaultPath?: string }): Promise<{ path: string | null }>
}

/**
 * Reads token + base URL from a small `<script>` tag the shell injects when
 * serving the UI, OR from query string for development. Falls back to a
 * localStorage-cached value so the dev server doesn't need the shell running.
 */
function resolveAuth(): { base: string; token: string } {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="cool-api"]')
  if (meta) {
    const base = meta.dataset.base || ''
    const token = meta.dataset.token || ''
    if (base && token) return { base, token }
  }
  const params = new URLSearchParams(location.search)
  const qBase = params.get('api') || localStorage.getItem('cool.api.base')
  const qToken = params.get('token') || localStorage.getItem('cool.api.token')
  if (qBase && qToken) {
    localStorage.setItem('cool.api.base', qBase)
    localStorage.setItem('cool.api.token', qToken)
    return { base: qBase, token: qToken }
  }
  return { base: 'http://127.0.0.1:17745', token: '' }
}

export function useApi(): ApiClient {
  return useMemo(() => {
    const { base, token } = resolveAuth()
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {}
    async function get<T>(path: string): Promise<T> {
      const res = await fetch(base + path, { headers })
      if (!res.ok) throw new Error(`${res.status} ${res.statusText} on ${path}`)
      return res.json() as Promise<T>
    }
    async function post<T>(path: string, body?: unknown): Promise<T> {
      // Only set Content-Type when there IS a body. Sending application/json
      // with no body makes Fastify try to parse "" as JSON → 400.
      const postHeaders: Record<string, string> = { ...headers }
      let bodyStr: string | undefined
      if (body != null) {
        postHeaders['Content-Type'] = 'application/json'
        bodyStr = JSON.stringify(body)
      }
      const res = await fetch(base + path, {
        method: 'POST',
        headers: postHeaders,
        body: bodyStr,
      })
      if (!res.ok) throw new Error(`${res.status} ${res.statusText} on ${path}`)
      if (res.status === 204) return null as T
      const text = await res.text()
      return (text ? JSON.parse(text) : null) as T
    }
    return {
      base,
      token,
      status: () => get<ApiStatus>('/status'),
      visitsActive: () => get<{ visits: ApiVisit[] }>('/visits/active').then((r) => r.visits),
      visitsPrevious: (opts = {}) => {
        const q = new URLSearchParams()
        if (opts.since != null) q.set('since', String(opts.since))
        if (opts.q) q.set('q', opts.q)
        if (opts.limit != null) q.set('limit', String(opts.limit))
        const tail = q.toString() ? '?' + q.toString() : ''
        return get<{ visits: ApiVisit[] }>('/visits/previous' + tail).then((r) => r.visits)
      },
      openVisit: (url, opts = {}) =>
        post<{ visitId: string | null }>('/visits', { url, in_new_window: opts.inNewWindow }),
      visitsQueued: () => get<{ visits: ApiVisit[] }>('/visits/queued').then((r) => r.visits),
      queueVisit: (url, opts = {}) =>
        post<{ visitId: string | null; deduped: boolean }>('/visits/queue', {
          url,
          parent_visit_id: opts.parentVisitId ?? null,
        }),
      promoteVisit: (id) =>
        post<{ visitId: string | null; webContentsId: number | null }>(`/visits/${id}/promote`),
      dequeueVisit: async (id) => {
        const res = await fetch(`${base}/visits/${id}/queue`, {
          method: 'DELETE',
          headers,
        })
        if (!res.ok) throw new Error(`${res.status} on DELETE /visits/${id}/queue`)
        return (await res.json()) as { dequeued: boolean }
      },
      starPage: (pageId) => post<void>(`/pages/${pageId}/star`),
      unstarPage: (pageId) => post<void>(`/pages/${pageId}/unstar`),
      pageDetail: (pageId) => get<ApiPageDetail>(`/pages/${pageId}`),
      pageVisits: (pageId) =>
        get<{ visits: ApiVisitForPage[] }>(`/pages/${pageId}/visits`).then((r) => r.visits),
      addTags: (pageId, names) => post<void>(`/pages/${pageId}/tags`, { add: names }),
      removeTags: (pageId, names) => post<void>(`/pages/${pageId}/tags`, { remove: names }),
      listExclusions: () =>
        get<{ exclusions: ApiExclusion[] }>('/exclusions').then((r) => r.exclusions),
      addExclusion: (pattern, kind = 'domain', reason) =>
        post<{ id: string }>('/exclusions', { pattern, kind, reason }),
      deleteExclusion: async (id) => {
        const res = await fetch(`${base}/exclusions/${id}`, {
          method: 'DELETE',
          headers,
        })
        if (!res.ok) throw new Error(`${res.status} on DELETE /exclusions/${id}`)
      },
      getSettings: () => get<ApiSettings>('/settings'),
      updateSettings: async (patch) => {
        const res = await fetch(base + '/settings', {
          method: 'PUT',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        })
        if (!res.ok) throw new Error(`${res.status} on PUT /settings`)
        return (await res.json()) as ApiSettings
      },
      listExtensions: () =>
        get<{ extensions: ApiExtension[] }>('/extensions').then((r) => r.extensions),
      setExtensionEnabled: async (id, enabled) => {
        const res = await fetch(base + `/extensions/${id}`, {
          method: 'PUT',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled }),
        })
        if (!res.ok) throw new Error(`${res.status} on PUT /extensions/${id}`)
        return (await res.json()) as { id: string; enabled: boolean }
      },
      removeExtension: async (id) => {
        const res = await fetch(base + `/extensions/${id}`, {
          method: 'DELETE',
          headers,
        })
        if (!res.ok) throw new Error(`${res.status} on DELETE /extensions/${id}`)
        return (await res.json()) as { id: string; removed: boolean }
      },
      listUserscripts: () =>
        get<{ scripts: ApiUserscript[] }>('/userscripts').then((r) => r.scripts),
      getUserscript: (id) => get<ApiUserscript>(`/userscripts/${id}`),
      createUserscript: (source) => post<ApiUserscript>('/userscripts', { source }),
      updateUserscript: async (id, patch) => {
        const res = await fetch(base + `/userscripts/${id}`, {
          method: 'PUT',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        })
        if (!res.ok) throw new Error(`${res.status} on PUT /userscripts/${id}`)
        return (await res.json()) as ApiUserscript
      },
      deleteUserscript: async (id) => {
        const res = await fetch(base + `/userscripts/${id}`, {
          method: 'DELETE',
          headers,
        })
        if (!res.ok) throw new Error(`${res.status} on DELETE /userscripts/${id}`)
      },
      pickFolder: (opts = {}) => post<{ path: string | null }>('/chrome/pick-folder', opts),
    }
  }, [])
}
