import { useCallback, useEffect, useState } from 'react'
import { apiFetch, config } from '../config'

export interface QueuedVisit {
  id: string
  page_id: string
  canonical_url: string
  domain: string
  title: string | null
  opened_at: number
  parent_visit_id: string | null
}

/**
 * Subscribes to the queue. Initial fetch + WS for live updates (queued /
 * promoted / dequeued). Mirrors the useStar pattern so behaviour matches
 * elsewhere in the chrome UI.
 */
export function useQueuedVisits() {
  const [queued, setQueued] = useState<QueuedVisit[]>([])

  const refresh = useCallback(async () => {
    if (!config.apiBase) return
    try {
      const r = await apiFetch('/visits/queued')
      if (!r.ok) throw new Error(String(r.status))
      const data = (await r.json()) as { visits: QueuedVisit[] }
      setQueued(data.visits)
    } catch (err) {
      console.warn('[useQueuedVisits] load failed', err)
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
              evt.type === 'visit.queued' ||
              evt.type === 'visit.promoted' ||
              evt.type === 'visit.dequeued'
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
        console.warn('[useQueuedVisits] ws failed', err)
      }
    }
    connect()
    return () => {
      ws?.close()
      if (retry) clearTimeout(retry)
    }
  }, [refresh])

  const promote = useCallback(async (id: string) => {
    try {
      await apiFetch(`/visits/${id}/promote`, { method: 'POST' })
    } catch (err) {
      console.warn('[useQueuedVisits] promote failed', err)
    }
  }, [])

  const dequeue = useCallback(async (id: string) => {
    try {
      await apiFetch(`/visits/${id}/queue`, { method: 'DELETE' })
    } catch (err) {
      console.warn('[useQueuedVisits] dequeue failed', err)
    }
  }, [])

  return { queued, promote, dequeue, refresh }
}
