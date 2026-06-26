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
  /** ISO timestamp captured when meta.ts was imported — effectively the
   * launch time of THIS server process, not the build artifact's mtime. */
  build_time?: string
  /** Semver from packages/shell/package.json. Null in environments without
   * a package.json (shouldn't happen in practice). */
  app_version?: string | null
  /** Short git hash of the running code (dev mode only). */
  commit_hash?: string | null
  /** ISO date of the commit (dev mode only). */
  commit_date?: string | null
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
  /** Default download destination (absolute path). Empty = ask each time. */
  downloads_dir: string
  /** '1' to skip the save-as dialog and auto-save to downloads_dir. */
  downloads_skip_dialog: string
  /** JSON-encoded ToolbarLayout array. Empty string = use default. */
  toolbar_layout: string
  /** Comma-separated extension IDs in their toolbar display order. */
  extensions_order: string
  /** '1' to focus an existing tab when opening a URL whose domain
   * already has an active visit. */
  single_instance_views: string
  /** Comma-separated hostnames that are exempt from the rule above. */
  single_instance_exempt: string
  /** '1' to enable the built-in EasyList ad blocker. */
  ad_block_enabled: string
  /** Comma-separated hostnames where ad blocking is suppressed. */
  ad_block_allowlist: string
  /** '1' to additionally load cookie banner filter lists. */
  cookie_banner_killer: string
  /** Lifetime count of blocked requests (string of integer). */
  ad_block_total: string
  /** Epoch ms when the user first enabled the blocker. */
  ad_block_since: string
  /** Comma-separated hostnames where every URL collapses to origin.
   * Layered ON TOP of the built-in BUILTIN_COLLAPSE_HOSTS list in
   * core/canonical.ts (calendar.google.com, accounts.google.com). */
  canonical_collapse_hosts: string
}

export interface ApiSemanticsTopic {
  id: string
  label: string | null
  count: number
}

export interface ApiSemanticsStatus {
  enabled: boolean
  modelReady: boolean
  indexed: number
  total: number
  queueDepth: number
  lastBuiltAt: number
  topicCount: number
  topics: ApiSemanticsTopic[]
}

export interface ApiSimilarPage {
  page_id: string
  score: number
  canonical_url: string
  domain: string
  title: string | null
}

export interface ApiTopicCandidate {
  term: string
  score: number
  source: 'self' | 'neighbor'
}

export interface ApiAdBlockStats {
  enabled: boolean
  lifetimeBlocked: number
  sessionBlocked: number
  since: number
  topDomains: Array<{ host: string; count: number }>
}

export interface ApiSemanticsAssignment {
  page_id: string
  topic_id: string
  score: number
}

export interface ApiSemanticsEdge {
  from: string
  to: string
  score: number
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
  adBlockStats(): Promise<ApiAdBlockStats>
  semanticsStatus(): Promise<ApiSemanticsStatus>
  setSemanticsEnabled(enabled: boolean): Promise<{ enabled: boolean }>
  semanticsReindex(): Promise<{ queued: number }>
  semanticsRecluster(k?: number): Promise<{ topics: ApiSemanticsTopic[] }>
  semanticsClear(): Promise<{ cleared: boolean }>
  /** Bulk page → topic mappings. Empty array when semantics is off or
   * recluster hasn't run yet. */
  semanticsAssignments(): Promise<ApiSemanticsAssignment[]>
  /** Server-computed top-K similarity edges above `threshold`. */
  semanticsEdges(opts?: { threshold?: number; topK?: number }): Promise<ApiSemanticsEdge[]>
  pageSimilar(pageId: string, opts?: { n?: number; minScore?: number }): Promise<ApiSimilarPage[]>
  pageTopicCandidates(pageId: string): Promise<ApiTopicCandidate[]>
  // --- LAN sync ---
  syncStatus(): Promise<ApiSyncStatus>
  syncNow(): Promise<{ ok: boolean }>
  setDeviceName(name: string): Promise<{ ok: boolean; name: string }>
  pairStart(): Promise<{ code: string; expiresAt: number }>
  pairCancel(): Promise<{ ok: boolean }>
  pairJoin(host: string, port: number, code: string): Promise<{ ok: boolean; peer: ApiSyncPeer }>
  pairDiscover(): Promise<ApiDiscoveredPeer[]>
  removePeer(siteId: string): Promise<{ ok: boolean }>
  /** Wipe the sync watermark for this peer so the next sync re-pulls from
   * dbVersion 0. Use when the peer has data but it didn't materialize. */
  resetPeerSync(siteId: string): Promise<{ ok: boolean; reset: string }>
}

export interface ApiSyncPeer {
  deviceId: string
  siteId: string
  name: string
  addedAt?: number
  lastSeen?: number
  address?: string
}

/** A cool device discovered via mDNS — surfaced by /pair/discover so the
 * picker UI doesn't need IP entry. `paired: true` means it's already in the
 * PeerStore and shouldn't appear in the pair picker. */
export interface ApiDiscoveredPeer {
  siteId: string
  deviceId: string
  name: string
  host: string
  port: number
  schema: string
  paired: boolean
}

export interface ApiSyncStatus {
  deviceId: string
  deviceName: string
  siteId: string
  schemaVersion: string
  dbVersion: number
  peers: ApiSyncPeer[]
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
      adBlockStats: () => get<ApiAdBlockStats>('/adblock/stats'),
      semanticsStatus: () => get<ApiSemanticsStatus>('/semantics/status'),
      setSemanticsEnabled: async (enabled) => {
        const res = await fetch(base + '/semantics/enabled', {
          method: 'PUT',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled }),
        })
        if (!res.ok) throw new Error(`${res.status} on PUT /semantics/enabled`)
        return (await res.json()) as { enabled: boolean }
      },
      semanticsReindex: () => post<{ queued: number }>('/semantics/reindex'),
      semanticsRecluster: (k) =>
        post<{ topics: ApiSemanticsTopic[] }>(
          '/semantics/recluster',
          typeof k === 'number' ? { k } : undefined,
        ),
      semanticsAssignments: async () => {
        const res = await get<{ assignments: ApiSemanticsAssignment[] }>('/semantics/assignments')
        return res.assignments
      },
      semanticsEdges: async (opts = {}) => {
        const qs = new URLSearchParams()
        if (typeof opts.threshold === 'number') qs.set('threshold', String(opts.threshold))
        if (typeof opts.topK === 'number') qs.set('topK', String(opts.topK))
        const path = '/semantics/edges' + (qs.size > 0 ? '?' + qs.toString() : '')
        const res = await get<{ edges: ApiSemanticsEdge[] }>(path)
        return res.edges
      },
      semanticsClear: async () => {
        const res = await fetch(base + '/semantics/index', {
          method: 'DELETE',
          headers,
        })
        if (!res.ok) throw new Error(`${res.status} on DELETE /semantics/index`)
        return (await res.json()) as { cleared: boolean }
      },
      pageSimilar: (pageId, opts = {}) => {
        const q = new URLSearchParams()
        if (opts.n != null) q.set('n', String(opts.n))
        if (opts.minScore != null) q.set('minScore', String(opts.minScore))
        const tail = q.toString() ? '?' + q.toString() : ''
        return get<{ items: ApiSimilarPage[] }>(`/pages/${pageId}/similar${tail}`).then(
          (r) => r.items,
        )
      },
      pageTopicCandidates: (pageId) =>
        get<{ candidates: ApiTopicCandidate[] }>(`/pages/${pageId}/topic-candidates`).then(
          (r) => r.candidates,
        ),
      syncStatus: () => get<ApiSyncStatus>('/sync/status'),
      syncNow: () => post<{ ok: boolean }>('/sync/now'),
      setDeviceName: async (name) => {
        const res = await fetch(base + '/sync/device', {
          method: 'PUT',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        })
        if (!res.ok) throw new Error(`${res.status} on PUT /sync/device`)
        return (await res.json()) as { ok: boolean; name: string }
      },
      pairStart: () => post<{ code: string; expiresAt: number }>('/pair/start'),
      pairCancel: () => post<{ ok: boolean }>('/pair/cancel'),
      pairJoin: (host, port, code) =>
        post<{ ok: boolean; peer: ApiSyncPeer }>('/pair/join', { host, port, code }),
      pairDiscover: () =>
        get<{ devices: ApiDiscoveredPeer[] }>('/pair/discover').then((r) => r.devices),
      resetPeerSync: (siteId) =>
        post<{ ok: boolean; reset: string }>(`/pair/peers/${encodeURIComponent(siteId)}/reset`),
      removePeer: async (siteId) => {
        const res = await fetch(base + `/pair/peers/${encodeURIComponent(siteId)}`, {
          method: 'DELETE',
          headers,
        })
        if (!res.ok) throw new Error(`${res.status} on DELETE /pair/peers`)
        return (await res.json()) as { ok: boolean }
      },
    }
  }, [])
}
