/**
 * Lightweight per-page scraper.
 *
 * On did-finish-load (debounced), runs a small JS snippet in the page that
 * pulls:
 *   - <meta name="description"> + a fallback ladder
 *   - <meta property="og:*"> family as a JSON blob
 *   - first ~2KB of cleaned innerText (drop common chrome like nav, footer)
 *
 * Saves via VisitRepo.updatePageMeta. Skipped: already scraped within
 * RESCRAPE_GUARD_MS, untrackable URLs, pages whose tab is destroyed before
 * the debounce fires.
 *
 * Not full Mozilla Readability — that's a heavier dep to inject. This
 * version covers ~95% of pages with meta tags + body excerpt, and the
 * Inspector renders it usefully today. Upgrade path: bundle Readability
 * and run it here instead.
 */

const SCRAPE_DELAY_MS = 2500
const RESCRAPE_GUARD_MS = 24 * 60 * 60 * 1000 // re-scrape only once per day
const TEXT_LIMIT = 2000

const EXTRACT_SCRIPT = `
(function() {
  function metaContent(sel) {
    const el = document.querySelector(sel)
    return el ? (el.getAttribute('content') || '').trim() : null
  }
  const meta_description =
    metaContent('meta[name="description"]') ||
    metaContent('meta[property="og:description"]') ||
    metaContent('meta[name="twitter:description"]') ||
    null

  const og = {}
  for (const el of document.querySelectorAll('meta[property^="og:"], meta[name^="twitter:"]')) {
    const key = el.getAttribute('property') || el.getAttribute('name')
    const val = (el.getAttribute('content') || '').trim()
    if (key && val) og[key] = val
  }

  // Body text with chrome-y noise pruned (heuristic: drop nav/footer/aside).
  const clone = document.body ? document.body.cloneNode(true) : null
  if (clone) {
    for (const tag of ['nav', 'footer', 'aside', 'script', 'style', 'noscript']) {
      for (const el of clone.querySelectorAll(tag)) el.remove()
    }
  }
  const raw = (clone && clone.innerText) || ''
  const text = raw.replace(/\\s+/g, ' ').trim().slice(0, ${TEXT_LIMIT})

  return {
    meta_description,
    og_data_json: Object.keys(og).length ? JSON.stringify(og) : null,
    scraped_text: text || null,
  }
})()
`

class Scraper {
  constructor({ tracker, repo, db }) {
    this.tracker = tracker
    this.repo = repo
    this.db = db
    // webContentsId → timeout handle
    this.pending = new Map()
  }

  attachTab(webContents) {
    if (!webContents || webContents.isDestroyed?.()) return
    const wcId = webContents.id

    const onLoad = () => this.scheduleScrape(webContents)
    webContents.on('did-finish-load', onLoad)
    webContents.on('did-navigate-in-page', onLoad)
    webContents.on('destroyed', () => {
      this.cancelPending(wcId)
      try {
        webContents.off?.('did-finish-load', onLoad)
        webContents.off?.('did-navigate-in-page', onLoad)
      } catch (_e) {
        /* ignore */
      }
    })
  }

  cancelPending(wcId) {
    const h = this.pending.get(wcId)
    if (h) {
      clearTimeout(h)
      this.pending.delete(wcId)
    }
  }

  scheduleScrape(webContents) {
    const wcId = webContents.id
    this.cancelPending(wcId)
    const handle = setTimeout(() => {
      this.pending.delete(wcId)
      this.runScrape(webContents).catch((err) =>
        console.warn('[cool/scrape] failed', err?.message || err),
      )
    }, SCRAPE_DELAY_MS)
    this.pending.set(wcId, handle)
  }

  async runScrape(webContents) {
    if (!webContents || webContents.isDestroyed?.()) return
    if (webContents.isLoading?.()) return
    const pageId = this.tracker.currentPageId?.(webContents.id)
    if (!pageId) return

    // Honor RESCRAPE_GUARD_MS so we don't pound on a page the user is
    // refreshing repeatedly.
    try {
      const row = this.db.prepare('SELECT scraped_at FROM pages WHERE id = ?').get(pageId)
      if (row?.scraped_at && Date.now() - row.scraped_at < RESCRAPE_GUARD_MS) {
        return
      }
    } catch (e) {
      /* db may be closed at shutdown; just bail */
      return
    }

    let extracted
    try {
      extracted = await webContents.executeJavaScript(EXTRACT_SCRIPT, true)
    } catch (err) {
      if (process.env.SHELL_DEBUG) {
        console.log('[cool/scrape] eval failed', err?.message || err)
      }
      return
    }
    if (!extracted) return

    this.repo.updatePageMeta(pageId, {
      scraped_at: Date.now(),
      meta_description: extracted.meta_description ?? null,
      og_data_json: extracted.og_data_json ?? null,
      scraped_text: extracted.scraped_text ?? null,
    })

    if (process.env.SHELL_DEBUG) {
      const len = extracted.scraped_text ? extracted.scraped_text.length : 0
      console.log(
        `[cool/scrape] ${webContents.getURL?.()} — desc:${
          extracted.meta_description ? 'y' : 'n'
        } text:${len}c`,
      )
    }
  }
}

module.exports = { Scraper }
