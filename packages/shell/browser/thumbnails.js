/**
 * Periodic page-thumbnail capture for visits.
 *
 * For each attached tab, ticks every CAPTURE_INTERVAL_MS while the tab is
 * focused AND main has rendered at least once (i.e. there's pixels to grab).
 * Captures via webContents.capturePage(), resizes to THUMB_WIDTH px, encodes
 * as webp at THUMB_QUALITY, stores via the VisitRepo with old ones pruned.
 *
 * Skipped: pages still loading, untrackable URLs (chrome://, about:blank),
 * cool's own UI URLs (already excluded from tracking), and tabs without a
 * resolved current page id.
 */

const CAPTURE_INTERVAL_MS = 15_000 // seconds while focused
const FIRST_CAPTURE_DELAY_MS = 4_000 // wait a moment after navigation to settle
const THUMB_WIDTH = 320
const THUMB_QUALITY = 70

class Thumbnailer {
  constructor({ tracker, repo }) {
    this.tracker = tracker
    this.repo = repo
    // webContentsId → { timer, lastCaptureAt }
    this.bookkeeping = new Map()
  }

  attachTab(webContents) {
    if (!webContents || webContents.isDestroyed?.()) return
    const wcId = webContents.id
    if (this.bookkeeping.has(wcId)) return

    const state = { timer: null, lastCaptureAt: 0, firstAfter: 0 }
    this.bookkeeping.set(wcId, state)

    // (Re-)start the capture clock when navigation finishes — gives the page
    // a beat to render before we snap.
    const onLoad = () => {
      state.firstAfter = Date.now() + FIRST_CAPTURE_DELAY_MS
      this.ensureTimer(webContents)
    }
    webContents.on('did-finish-load', onLoad)
    webContents.on('destroyed', () => {
      this.detachTab(wcId)
      webContents.off?.('did-finish-load', onLoad)
    })
  }

  detachTab(wcId) {
    const state = this.bookkeeping.get(wcId)
    if (!state) return
    if (state.timer) clearInterval(state.timer)
    this.bookkeeping.delete(wcId)
  }

  /** Called when this tab becomes the focused/selected one. */
  onFocus(webContents) {
    this.ensureTimer(webContents)
  }

  /** Called when this tab loses focus. We pause capture (page may be hidden). */
  onBlur(webContents) {
    const state = this.bookkeeping.get(webContents.id)
    if (!state) return
    if (state.timer) {
      clearInterval(state.timer)
      state.timer = null
    }
  }

  ensureTimer(webContents) {
    const wcId = webContents.id
    const state = this.bookkeeping.get(wcId)
    if (!state || state.timer) return
    state.timer = setInterval(() => this.tick(webContents), CAPTURE_INTERVAL_MS)
    // Schedule a near-immediate first capture too (respecting firstAfter delay).
    setTimeout(() => this.tick(webContents), Math.max(0, state.firstAfter - Date.now()))
  }

  async tick(webContents) {
    if (!webContents || webContents.isDestroyed?.()) return
    if (webContents.isLoading?.()) return
    const pageId = this.tracker.currentPageId?.(webContents.id)
    if (!pageId) {
      if (process.env.SHELL_DEBUG) {
        console.log('[cool/thumbs] skip — no current pageId for', webContents.getURL?.())
      }
      return
    }
    try {
      const image = await webContents.capturePage()
      if (image.isEmpty()) {
        if (process.env.SHELL_DEBUG) console.log('[cool/thumbs] skip — empty image')
        return
      }
      const resized = image.resize({ width: THUMB_WIDTH })
      // Electron NativeImage has no toWebP; JPEG keeps thumbnails small
      // (~5-15KB at 320 wide). Column is named webp_blob for legacy reasons
      // — the bytes inside are JPEG and the API serves them as image/jpeg.
      const jpegBuffer = resized.toJPEG(THUMB_QUALITY)
      this.repo.insertThumbnail(pageId, jpegBuffer)
      if (process.env.SHELL_DEBUG) {
        console.log(`[cool/thumbs] captured ${webContents.getURL?.()} (${jpegBuffer.length}b)`)
      }
    } catch (err) {
      console.warn('[cool/thumbs] capture failed', err?.message || err)
    }
  }
}

module.exports = { Thumbnailer }
