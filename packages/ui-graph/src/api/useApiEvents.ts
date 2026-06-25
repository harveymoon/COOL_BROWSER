import { useEffect, useRef } from 'react'
import type { ApiClient } from './useApi'

/**
 * Subscribes to the API's WebSocket event stream and invokes `onChange`
 * (debounced) whenever data the graph cares about has mutated. Reconnects
 * automatically on close.
 */
export function useApiEvents(api: ApiClient, onChange: () => void, debounceMs = 150): void {
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  useEffect(() => {
    if (!api.base) return
    // Browsers can't set Authorization headers on WebSocket — pass token in query.
    const url =
      api.base.replace(/^http/, 'ws') + '/events?token=' + encodeURIComponent(api.token || '')
    let ws: WebSocket | null = null
    let retry: ReturnType<typeof setTimeout> | null = null
    let debounce: ReturnType<typeof setTimeout> | null = null

    const fire = () => {
      if (debounce) clearTimeout(debounce)
      debounce = setTimeout(() => onChangeRef.current(), debounceMs)
    }

    const connect = () => {
      try {
        ws = new WebSocket(url)
        ws.onmessage = (e) => {
          try {
            const evt = JSON.parse(e.data as string)
            if (
              evt.type === 'visit.opened' ||
              evt.type === 'visit.closed' ||
              evt.type === 'visit.focused' ||
              evt.type === 'page.updated' ||
              evt.type === 'navigation'
            ) {
              fire()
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
        console.warn('[useApiEvents] ws connect failed', err)
      }
    }
    connect()

    return () => {
      ws?.close()
      if (retry) clearTimeout(retry)
      if (debounce) clearTimeout(debounce)
    }
  }, [api, debounceMs])
}
