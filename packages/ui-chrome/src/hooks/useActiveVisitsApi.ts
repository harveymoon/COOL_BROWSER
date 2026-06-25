import { useCallback, useEffect, useState } from 'react'
import { apiFetch, config } from '../config'

export interface ActiveVisit {
  id: string
  page_id: string
  canonical_url: string
  domain: string
  title: string | null
  opened_at: number
  /** Server-side per-page recent thumbnail count — used to build the thumb URL. */
  starred: number
}

/**
 * Active visits via the local API + WebSocket for liveness. Mirrors
 * useChromeTabs but works from any window/extension page (not just the
 * chrome host), since the floating popover lives in a separate BrowserWindow
 * that doesn't share chrome.tabs context.
 */
export function useActiveVisitsApi() {
  const [visits, setVisits] = useState<ActiveVisit[]>([])
  // Visit id of the currently-selected tab in the chrome window. The
  // popover pins this row to the top of the Active list and highlights
  // it as "you are here".
  const [currentVisitId, setCurrentVisitId] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    if (!config.apiBase) return
    try {
      const r = await apiFetch('/visits/active')
      if (!r.ok) throw new Error(String(r.status))
      const data = (await r.json()) as {
        visits: ActiveVisit[]
        currentVisitId?: string | null
      }
      setVisits(data.visits)
      setCurrentVisitId(data.currentVisitId ?? null)
    } catch (err) {
      console.warn('[useActiveVisitsApi] load failed', err)
    }
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  useEffect(() => {
    if (!config.apiBase || !config.apiToken) return
    const wsUrl =
      config.apiBase.replace(/^http/, 'ws') + '/events?token=' + encodeURIComponent(config.apiToken)
    let ws: WebSocket | null = null
    let retry: ReturnType<typeof setTimeout> | null = null

    const connect = () => {
      try {
        ws = new WebSocket(wsUrl)
        ws.onmessage = (e) => {
          try {
            const evt = JSON.parse(e.data as string)
            if (
              evt.type === 'visit.opened' ||
              evt.type === 'visit.closed' ||
              evt.type === 'visit.focused' ||
              evt.type === 'visit.promoted' ||
              evt.type === 'navigation' ||
              evt.type === 'page.updated'
            ) {
              void refresh()
            }
          } catch {
            /* ignore */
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
        console.warn('[useActiveVisitsApi] ws failed', err)
      }
    }
    connect()
    return () => {
      ws?.close()
      if (retry) clearTimeout(retry)
    }
  }, [refresh])

  const focus = useCallback(async (id: string) => {
    try {
      await apiFetch(`/visits/${id}/focus`, { method: 'POST' })
    } catch (err) {
      console.warn('[useActiveVisitsApi] focus failed', err)
    }
  }, [])

  const close = useCallback(async (id: string) => {
    try {
      await apiFetch(`/visits/${id}`, { method: 'DELETE' })
    } catch (err) {
      console.warn('[useActiveVisitsApi] close failed', err)
    }
  }, [])

  return { visits, currentVisitId, focus, close, refresh }
}
