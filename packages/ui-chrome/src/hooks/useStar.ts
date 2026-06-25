import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch, config } from '../config'

interface SavedPage {
  id: string
  canonical_url: string
}

interface ActiveVisit {
  page_id: string
  canonical_url: string
}

/**
 * Tracks which pages are starred so the toolbar star button can render filled
 * vs outline state. Source of truth is the DB via the local API; we mirror
 * into a Set for O(1) lookups and listen for page.updated WebSocket events to
 * stay in sync with stars added from elsewhere (Ctrl+D handled in main, API
 * calls from agents, etc.).
 */
export function useStar(currentUrl: string | undefined) {
  // Canonical URL → page_id. Tells us BOTH whether something is starred AND
  // how to address it for unstarring.
  const [starredById, setStarredById] = useState<Map<string, string>>(new Map())
  const starredRef = useRef(starredById)
  starredRef.current = starredById

  // Initial load: pull current saved pages.
  useEffect(() => {
    let cancelled = false
    if (!config.apiBase) return
    apiFetch('/visits/saved')
      .then((r) => r.json())
      .then((data: { pages: SavedPage[] }) => {
        if (cancelled) return
        const next = new Map<string, string>()
        for (const p of data.pages) next.set(p.canonical_url, p.id)
        setStarredById(next)
      })
      .catch((err) => console.warn('[useStar] initial load failed', err))
    return () => {
      cancelled = true
    }
  }, [])

  // WebSocket subscription — react to stars from anywhere (Ctrl+D in main, API).
  useEffect(() => {
    if (!config.apiBase || !config.apiToken) return
    // Browsers can't set Authorization headers on WebSocket — pass token in query.
    const wsUrl =
      config.apiBase.replace(/^http/, 'ws') + '/events?token=' + encodeURIComponent(config.apiToken)
    let ws: WebSocket | null = null
    let retry: ReturnType<typeof setTimeout> | null = null

    const connect = () => {
      try {
        ws = new WebSocket(wsUrl)
        ws.onmessage = async (e) => {
          try {
            const evt = JSON.parse(e.data as string)
            if (evt.type === 'page.updated' && evt.fields?.includes('starred')) {
              // Refresh just the starred set (cheap; <100 entries typical).
              const r = await apiFetch('/visits/saved')
              const data = (await r.json()) as { pages: SavedPage[] }
              const canonical = new Map<string, string>()
              for (const p of data.pages) canonical.set(p.canonical_url, p.id)
              const stillStarredIds = new Set(canonical.values())
              setStarredById((prev) => {
                const next = new Map(canonical)
                // Preserve raw-URL aliases (set by toggle's optimistic update
                // or the currentUrl effect) whose pageId is still starred.
                // Without this, the toolbar star resets to hollow right after
                // a successful click.
                for (const [key, id] of prev) {
                  if (next.has(key)) continue
                  if (stillStarredIds.has(id)) next.set(key, id)
                }
                return next
              })
            }
          } catch {
            /* ignore parse errors */
          }
        }
        ws.onclose = () => {
          if (!retry)
            retry = setTimeout(() => {
              retry = null
              connect()
            }, 2000)
        }
      } catch (err) {
        console.warn('[useStar] ws connect failed', err)
      }
    }
    connect()
    return () => {
      ws?.close()
      if (retry) clearTimeout(retry)
    }
  }, [])

  const isStarred = useCallback(
    (url: string | undefined): boolean => (url ? starredById.has(url) : false),
    [starredById],
  )

  // When the active tab changes, the raw URL may not match any canonical
  // URL in the starred Map (server canonicalizes; chrome tab API gives raw).
  // If the canonical version IS starred, add a raw-URL → pageId alias so
  // the toolbar button reads as starred without waiting for a click.
  useEffect(() => {
    if (!currentUrl) return
    if (starredRef.current.has(currentUrl)) return
    let cancelled = false
    apiFetch('/visits/active')
      .then((r) => r.json())
      .then((data: { visits: ActiveVisit[] }) => {
        if (cancelled) return
        const match =
          data.visits.find((v) => v.canonical_url === currentUrl) ??
          data.visits.find(
            (v) => v.canonical_url && currentUrl.startsWith(v.canonical_url.split('?')[0]),
          )
        if (!match) return
        const cached = starredRef.current
        if (cached.has(match.canonical_url) && !cached.has(currentUrl)) {
          setStarredById((prev) => {
            const next = new Map(prev)
            next.set(currentUrl, match.page_id)
            return next
          })
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [currentUrl])

  const resolveActiveVisit = useCallback(
    async (url: string): Promise<{ pageId: string; canonicalUrl: string } | null> => {
      try {
        const r = await apiFetch('/visits/active')
        const data = (await r.json()) as { visits: ActiveVisit[] }
        const match =
          data.visits.find((v) => v.canonical_url === url) ?? data.visits[data.visits.length - 1]
        if (!match) return null
        return { pageId: match.page_id, canonicalUrl: match.canonical_url }
      } catch (err) {
        console.warn('[useStar] resolveActiveVisit failed', err)
        return null
      }
    },
    [],
  )

  const toggle = useCallback(
    async (url: string | undefined): Promise<{ ok: boolean; nowStarred: boolean }> => {
      if (!url) return { ok: false, nowStarred: false }
      const resolved = await resolveActiveVisit(url)
      if (!resolved) return { ok: false, nowStarred: false }
      const { pageId, canonicalUrl } = resolved
      // The Map is keyed by canonical URL (server's authority). The active
      // tab's raw URL may differ — check both so the optimistic flip aligns
      // with what the WS refresh writes back.
      const wasStarred = starredRef.current.has(canonicalUrl) || starredRef.current.has(url)
      const path = wasStarred ? `/pages/${pageId}/unstar` : `/pages/${pageId}/star`
      try {
        await apiFetch(path, { method: 'POST' })
        // Optimistic update using BOTH keys so isStarred(activeTab.url) is
        // true immediately; the WS refresh then settles on canonical only.
        setStarredById((prev) => {
          const next = new Map(prev)
          if (wasStarred) {
            next.delete(canonicalUrl)
            next.delete(url)
          } else {
            next.set(canonicalUrl, pageId)
            next.set(url, pageId)
          }
          return next
        })
        return { ok: true, nowStarred: !wasStarred }
      } catch (err) {
        console.warn('[useStar] toggle failed', err)
        return { ok: false, nowStarred: wasStarred }
      }
    },
    [resolveActiveVisit],
  )

  void currentUrl // referenced for hook callsite contract
  return { isStarred, toggle }
}
