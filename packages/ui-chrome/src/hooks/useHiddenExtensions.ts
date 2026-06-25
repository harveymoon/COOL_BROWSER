import { useEffect, useState } from 'react'
import { apiFetch, config } from '../config'

/**
 * Fetches `hidden_extensions` (a comma-separated id list) on boot and
 * subscribes to the WS `settings.updated` event for live changes. Whenever
 * the set changes, walks the chrome's `<browser-action-list>` shadow DOM
 * and toggles `display:none` on the action button whose `id` matches each
 * hidden extension. Other extension icons stay visible.
 */
export function useHiddenExtensions(): {
  hidden: Set<string>
  setHidden: (next: Set<string>) => Promise<void>
} {
  const [hidden, setLocalHidden] = useState<Set<string>>(new Set())

  function parse(csv: string): Set<string> {
    return new Set(
      csv
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    )
  }

  // Initial fetch + WS subscription.
  useEffect(() => {
    if (!config.apiBase) return
    let cancelled = false
    apiFetch('/settings')
      .then((r) => r.json())
      .then((s: { hidden_extensions?: string }) => {
        if (cancelled) return
        setLocalHidden(parse(s.hidden_extensions ?? ''))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!config.apiBase || !config.apiToken) return
    const url =
      config.apiBase.replace(/^http/, 'ws') + '/events?token=' + encodeURIComponent(config.apiToken)
    let ws: WebSocket | null = null
    let retry: ReturnType<typeof setTimeout> | null = null
    let cancelled = false

    const connect = () => {
      try {
        ws = new WebSocket(url)
      } catch {
        return
      }
      ws.onmessage = (e) => {
        try {
          const evt = JSON.parse(e.data)
          if (evt?.type === 'settings.updated') {
            apiFetch('/settings')
              .then((r) => r.json())
              .then((s: { hidden_extensions?: string }) => {
                setLocalHidden(parse(s.hidden_extensions ?? ''))
              })
              .catch(() => {})
          }
        } catch {
          /* malformed */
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
    }
    connect()

    return () => {
      cancelled = true
      try {
        ws?.close()
      } catch {
        /* ignore */
      }
      if (retry) clearTimeout(retry)
    }
  }, [])

  // Apply visibility to the browser-action-list shadow DOM. The list has
  // `mode: 'open'` shadow root with action <button> children whose `id`
  // attribute is the extension id. We toggle inline display on each match.
  useEffect(() => {
    function apply() {
      const list = document.querySelector('browser-action-list')
      const shadow = (list as Element | null)?.shadowRoot
      if (!shadow) return
      shadow.querySelectorAll('[id]').forEach((el) => {
        const id = (el as HTMLElement).id
        if (!id) return
        ;(el as HTMLElement).style.display = hidden.has(id) ? 'none' : ''
      })
    }
    apply()
    // The list re-creates child nodes when extensions/tabs change — watch
    // for mutations so newly-added items immediately reflect hidden state.
    const list = document.querySelector('browser-action-list')
    const shadow = (list as Element | null)?.shadowRoot
    if (!shadow) return
    const obs = new MutationObserver(() => apply())
    obs.observe(shadow, { childList: true, subtree: true })
    return () => obs.disconnect()
  }, [hidden])

  async function setHidden(next: Set<string>): Promise<void> {
    setLocalHidden(next)
    try {
      await apiFetch('/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hidden_extensions: Array.from(next).join(','),
        }),
      })
    } catch {
      /* will re-sync from WS on next settings.updated */
    }
  }

  return { hidden, setHidden }
}
