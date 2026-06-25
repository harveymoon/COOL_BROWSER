import { useEffect, useState } from 'react'
import type { ApiClient } from './useApi'

/**
 * Subscribes to the API's WebSocket and tracks which page ids are
 * currently emitting audio. Updates in place via setState — does NOT
 * trigger a visits refetch the way `useApiEvents` does, because audio
 * state flips frequently (every YouTube pause / play) and the visits
 * payload is unchanged.
 *
 * Returns a Set<pageId>; GraphView reads it inside render-time to
 * decorate active nodes with a speaker glyph.
 */
export function useAudiblePageIds(api: ApiClient): Set<string> {
  const [audible, setAudible] = useState<Set<string>>(() => new Set())

  useEffect(() => {
    if (!api.base) return
    const url =
      api.base.replace(/^http/, 'ws') + '/events?token=' + encodeURIComponent(api.token || '')
    let ws: WebSocket | null = null
    let retry: ReturnType<typeof setTimeout> | null = null
    let cancelled = false

    const connect = () => {
      try {
        ws = new WebSocket(url)
        ws.onmessage = (e) => {
          try {
            const evt = JSON.parse(e.data as string)
            if (evt.type !== 'audio.changed') return
            setAudible((prev) => {
              const has = prev.has(evt.pageId)
              if (evt.audible && has) return prev
              if (!evt.audible && !has) return prev
              const next = new Set(prev)
              if (evt.audible) next.add(evt.pageId)
              else next.delete(evt.pageId)
              return next
            })
          } catch {
            /* ignore */
          }
        }
        ws.onclose = () => {
          if (cancelled) return
          if (!retry)
            retry = setTimeout(() => {
              retry = null
              connect()
            }, 2000)
        }
      } catch (err) {
        console.warn('[useAudiblePageIds] ws connect failed', err)
      }
    }
    connect()

    return () => {
      cancelled = true
      ws?.close()
      if (retry) clearTimeout(retry)
    }
  }, [api])

  return audible
}
