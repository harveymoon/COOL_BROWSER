import { useCallback, useEffect, useState } from 'react'

declare global {
  interface Window {
    coolDownloads?: {
      list: () => Promise<DownloadEntry[]>
      cancel: (id: string) => void
      open: (id: string) => void
      showInFolder: (id: string) => void
      clearCompleted: () => void
      onToggle: (cb: () => void) => () => void
      onUpdate: (cb: () => void) => () => void
    }
  }
}

export interface DownloadEntry {
  id: string
  filename: string
  savePath: string
  url: string
  sourceUrl: string | null
  totalBytes: number
  receivedBytes: number
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted'
  startedAt: number
  endedAt: number | null
}

/**
 * Subscribes to the DownloadManager in main. Re-fetches the full list on
 * every update push (the list is small — recent + active only). Exposes
 * action wrappers so consumers don't need to reach into window.coolDownloads.
 */
export function useDownloads() {
  const [items, setItems] = useState<DownloadEntry[]>([])

  const refresh = useCallback(async () => {
    if (!window.coolDownloads) return
    try {
      const list = await window.coolDownloads.list()
      setItems(list)
    } catch (err) {
      console.warn('[useDownloads] list failed', err)
    }
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  useEffect(() => {
    if (!window.coolDownloads?.onUpdate) return
    return window.coolDownloads.onUpdate(() => void refresh())
  }, [refresh])

  return {
    items,
    refresh,
    cancel: (id: string) => window.coolDownloads?.cancel(id),
    open: (id: string) => window.coolDownloads?.open(id),
    showInFolder: (id: string) => window.coolDownloads?.showInFolder(id),
    clearCompleted: () => window.coolDownloads?.clearCompleted(),
  }
}
