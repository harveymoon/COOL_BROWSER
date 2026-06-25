import { useCallback, useEffect, useState } from 'react'
import { apiFetch, config } from '../config'
import {
  DEFAULT_TOOLBAR_LAYOUT,
  parseToolbarLayout,
  type ToolbarEntry,
} from '../utils/toolbarLayout'

/**
 * Live toolbar layout: fetches /settings on mount, then subscribes to
 * settings.updated WS events so a save in the Settings overlay
 * re-renders the chrome immediately without a manual reload.
 */
export function useToolbarLayout(): ToolbarEntry[] {
  const [layout, setLayout] = useState<ToolbarEntry[]>(DEFAULT_TOOLBAR_LAYOUT)

  const refresh = useCallback(async () => {
    if (!config.apiBase) return
    try {
      const r = await apiFetch('/settings')
      if (!r.ok) return
      const data = (await r.json()) as { toolbar_layout?: string }
      setLayout(parseToolbarLayout(data.toolbar_layout))
    } catch (err) {
      console.warn('[useToolbarLayout] fetch failed', err)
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
            if (evt.type === 'settings.updated' && Array.isArray(evt.keys)) {
              if (evt.keys.includes('toolbar_layout')) void refresh()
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
        console.warn('[useToolbarLayout] ws failed', err)
      }
    }
    connect()
    return () => {
      ws?.close()
      if (retry) clearTimeout(retry)
    }
  }, [refresh])

  return layout
}
