import { useEffect, useState } from 'react'
import { apiFetch, config } from '../config'

export interface Suggestion {
  page_id: string
  canonical_url: string
  domain: string
  title: string | null
  visit_count: number
  starred: 0 | 1
  last_seen_at: number
}

/**
 * URL-bar autocomplete: debounced query against /visits/previous with a small
 * limit. Returns up to ~8 best matches by recency + frequency. Empty query
 * returns starred + most-recent.
 */
export function useUrlSuggestions(query: string, max = 8): Suggestion[] {
  const [results, setResults] = useState<Suggestion[]>([])
  useEffect(() => {
    if (!config.apiBase) return
    let cancelled = false
    const handle = setTimeout(async () => {
      try {
        // Use /visits/previous?q= for searching titles + URLs. For the empty
        // case, just fetch most-recent (no q param).
        const params = new URLSearchParams()
        if (query.trim()) params.set('q', query.trim())
        params.set('limit', String(max * 4)) // overfetch then de-dupe by page
        const res = await apiFetch('/visits/previous?' + params.toString())
        const data = (await res.json()) as { visits: Suggestion[] }
        if (cancelled) return
        const seen = new Set<string>()
        const out: Suggestion[] = []
        for (const v of data.visits) {
          if (seen.has(v.canonical_url)) continue
          seen.add(v.canonical_url)
          out.push(v)
          if (out.length >= max) break
        }
        setResults(out)
      } catch (err) {
        if (!cancelled) console.warn('[useUrlSuggestions]', err)
      }
    }, 80)
    return () => {
      cancelled = true
      clearTimeout(handle)
    }
  }, [query, max])
  return results
}
