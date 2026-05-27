import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch, config } from '../config'
import { suggestTags, type Suggestion } from './suggestTags'

const DWELL_BEFORE_SUGGEST_MS = 5000

interface ActiveVisit {
  page_id: string
  canonical_url: string
}

interface PageDetail {
  id: string
  scraped_text: string | null
  tags: Array<{ name: string }>
}

/**
 * Surfaces suggested tags for the currently-active URL — but only after the
 * user has spent at least DWELL_BEFORE_SUGGEST_MS on the page, so transient
 * navigations don't pollute the toolbar with chip-row flicker.
 *
 * Dismissals are remembered per-URL for the session so the user can clear
 * suggestions on a page without seeing them re-appear immediately.
 */
export function useActivePageSuggestions(activeUrl: string | undefined): {
  pageId: string | null
  suggestions: Suggestion[]
  dismissed: boolean
  dismiss: () => void
  addOne: (word: string) => Promise<void>
  refresh: () => Promise<void>
} {
  const [pageId, setPageId] = useState<string | null>(null)
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [dismissedUrls, setDismissedUrls] = useState<Set<string>>(new Set())

  const inflightUrlRef = useRef<string | null>(null)

  const compute = useCallback(async (url: string) => {
    inflightUrlRef.current = url
    try {
      // Find this URL among active visits → grab its page_id.
      const r = await apiFetch('/visits/active')
      const data = (await r.json()) as { visits: ActiveVisit[] }
      const match = data.visits.find((v) => v.canonical_url === url)
      if (!match) {
        if (inflightUrlRef.current === url) {
          setPageId(null)
          setSuggestions([])
        }
        return
      }
      const pr = await apiFetch(`/pages/${match.page_id}`)
      const detail = (await pr.json()) as PageDetail
      const existing = new Set(detail.tags.map((t) => t.name.toLowerCase()))
      const next = suggestTags(detail.scraped_text, existing, { limit: 6 })
      if (inflightUrlRef.current === url) {
        setPageId(match.page_id)
        setSuggestions(next)
      }
    } catch (err) {
      console.warn('[useActivePageSuggestions]', err)
      if (inflightUrlRef.current === url) {
        setPageId(null)
        setSuggestions([])
      }
    }
  }, [])

  useEffect(() => {
    if (!config.apiBase || !activeUrl) {
      setPageId(null)
      setSuggestions([])
      return
    }
    setSuggestions([])
    setPageId(null)
    const timer = setTimeout(() => {
      compute(activeUrl).catch(console.warn)
    }, DWELL_BEFORE_SUGGEST_MS)
    return () => clearTimeout(timer)
  }, [activeUrl, compute])

  const dismissed = activeUrl ? dismissedUrls.has(activeUrl) : false
  const dismiss = useCallback(() => {
    if (!activeUrl) return
    setDismissedUrls((prev) => {
      const next = new Set(prev)
      next.add(activeUrl)
      return next
    })
  }, [activeUrl])

  const addOne = useCallback(
    async (word: string) => {
      if (!pageId) return
      try {
        await apiFetch(`/pages/${pageId}/tags`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ add: [word] }),
        })
        // Optimistically remove from suggestions.
        setSuggestions((prev) => prev.filter((s) => s.word !== word))
      } catch (err) {
        console.warn('[useActivePageSuggestions] add tag failed', err)
      }
    },
    [pageId],
  )

  const refresh = useCallback(async () => {
    if (activeUrl) await compute(activeUrl)
  }, [activeUrl, compute])

  return { pageId, suggestions, dismissed, dismiss, addOne, refresh }
}
