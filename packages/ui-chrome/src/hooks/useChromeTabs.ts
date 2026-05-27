import { useEffect, useRef, useState, useCallback } from 'react'

// Minimal slice of the chrome.tabs.Tab shape we care about.
export interface ChromeTab {
  id: number
  windowId: number
  active: boolean
  title?: string
  url?: string
  favIconUrl?: string
  audible?: boolean
}

declare const chrome: any

/**
 * Wraps the `chrome.tabs.*` extension APIs surfaced by electron-chrome-extensions
 * as a React state slice. Tab create/select/close go through chrome.* so the
 * underlying Electron browser is the single source of truth for tab lifecycle.
 */
export function useChromeTabs() {
  const [tabs, setTabs] = useState<ChromeTab[]>([])
  const [activeTabId, setActiveTabId] = useState<number | null>(null)
  const windowIdRef = useRef<number | null>(null)

  useEffect(() => {
    let cancelled = false
    chrome.tabs.query({ windowId: -2 }, (initial: ChromeTab[]) => {
      if (cancelled) return
      setTabs(initial)
      const active = initial.find((t) => t.active)
      if (active) {
        setActiveTabId(active.id)
        windowIdRef.current = active.windowId
      }
    })

    const onCreated = (tab: ChromeTab) => {
      if (windowIdRef.current != null && tab.windowId !== windowIdRef.current) return
      setTabs((prev) => (prev.some((t) => t.id === tab.id) ? prev : [...prev, tab]))
    }
    const onActivated = (info: { tabId: number; windowId: number }) => {
      if (windowIdRef.current != null && info.windowId !== windowIdRef.current) return
      setActiveTabId(info.tabId)
      setTabs((prev) => prev.map((t) => ({ ...t, active: t.id === info.tabId })))
    }
    const onUpdated = (tabId: number, _changes: unknown, details: Partial<ChromeTab>) => {
      setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, ...details } : t)))
    }
    const onRemoved = (tabId: number) => {
      setTabs((prev) => prev.filter((t) => t.id !== tabId))
    }

    chrome.tabs.onCreated.addListener(onCreated)
    chrome.tabs.onActivated.addListener(onActivated)
    chrome.tabs.onUpdated.addListener(onUpdated)
    chrome.tabs.onRemoved.addListener(onRemoved)
    return () => {
      cancelled = true
      chrome.tabs.onCreated.removeListener(onCreated)
      chrome.tabs.onActivated.removeListener(onActivated)
      chrome.tabs.onUpdated.removeListener(onUpdated)
      chrome.tabs.onRemoved.removeListener(onRemoved)
    }
  }, [])

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null

  const createVisit = useCallback((url?: string) => {
    chrome.tabs.create(url ? { url } : {})
  }, [])
  const selectVisit = useCallback((id: number) => {
    chrome.tabs.update(id, { active: true })
  }, [])
  const closeVisit = useCallback((id: number) => {
    chrome.tabs.remove(id)
  }, [])
  const navigateActive = useCallback(
    (url: string) => {
      if (activeTabId == null) return
      chrome.tabs.update(activeTabId, { url })
    },
    [activeTabId],
  )
  const goBack = useCallback(() => chrome.tabs.goBack?.(), [])
  const goForward = useCallback(() => chrome.tabs.goForward?.(), [])
  const reload = useCallback(() => chrome.tabs.reload?.(), [])

  return {
    tabs,
    activeTab,
    activeTabId,
    createVisit,
    selectVisit,
    closeVisit,
    navigateActive,
    goBack,
    goForward,
    reload,
  }
}
