import { randomUUID } from 'node:crypto'

const nanoid = () => randomUUID()
import type { EventBus } from '../events/bus'
import type { ExclusionSet } from '../db/exclusions'
import type { VisitRepo } from './repo'
import type { SessionSegmenter } from '../sessions/segmenter'
import { canonicalize, isTrackable } from './canonical'
import type { VisitTrigger } from '../db/types'

/** Subset of Electron.WebContents we touch. Avoids requiring electron types in core. */
export interface TrackableWebContents {
  id: number
  getURL(): string
  getTitle(): string
  on(event: 'did-navigate', listener: (event: unknown, url: string) => void): unknown
  on(
    event: 'did-navigate-in-page',
    listener: (event: unknown, url: string, isMainFrame: boolean) => void,
  ): unknown
  on(event: 'page-title-updated', listener: (event: unknown, title: string) => void): unknown
  on(event: 'destroyed', listener: () => void): unknown
  off(event: string, listener: (...args: unknown[]) => void): unknown
}

export interface AttachTabOptions {
  parentVisitId?: string | null
  /** Relationship kind for the spawn-style parent (default 'spawn'). */
  parentKind?: 'spawn' | 'search'
  isIncognito?: boolean
  /** trigger for the first visit on this tab (spawn vs typed vs other). */
  initialTrigger?: VisitTrigger
  /** Electron BrowserWindow id; surfaced on visit.opened events. */
  windowId?: number
}

interface TabState {
  tabSessionId: string
  currentVisitId: string | null
  currentPageId: string | null
  focusedSince: number | null
  isIncognito: boolean
  parentForFirstVisit: string | null
  parentKindForFirstVisit: 'spawn' | 'search'
  windowId: number
}

/**
 * Hooks into Electron WebContents lifecycle to record visits + page activity.
 *
 * Usage from main process:
 *   const tracker = new VisitTracker({ repo, bus, exclusions, sessions })
 *   tabs.on('tab-created', (tab) => tracker.attachTab(tab.webContents, { isIncognito }))
 *   tabs.on('tab-selected', (tab) => tracker.focusTab(tab.webContents.id))
 *   tabs.on('tab-destroyed', (tab) => tracker.detachTab(tab.webContents.id))
 */
export class VisitTracker {
  private tabs = new Map<number, TabState>()

  constructor(
    private deps: {
      repo: VisitRepo
      bus: EventBus
      exclusions: ExclusionSet
      sessions: SessionSegmenter
    },
  ) {}

  attachTab(wc: TrackableWebContents, opts: AttachTabOptions = {}): void {
    if (this.tabs.has(wc.id)) return
    const state: TabState = {
      tabSessionId: nanoid(),
      currentVisitId: null,
      currentPageId: null,
      focusedSince: null,
      isIncognito: !!opts.isIncognito,
      parentForFirstVisit: opts.parentVisitId ?? null,
      parentKindForFirstVisit: opts.parentKind ?? 'spawn',
      windowId: opts.windowId ?? -1,
    }
    this.tabs.set(wc.id, state)

    const handleNavigate = (_e: unknown, url: string) => {
      this.onLanding(wc.id, url, wc.getTitle?.() ?? null, opts.initialTrigger ?? 'other')
    }
    const handleNavigateInPage = (_e: unknown, url: string, isMainFrame: boolean) => {
      if (!isMainFrame) return
      this.onLanding(wc.id, url, wc.getTitle?.() ?? null, 'in_page')
    }
    const handleTitle = (_e: unknown, title: string) => {
      this.onTitleUpdate(wc.id, title)
    }
    const handleDestroyed = () => {
      this.detachTab(wc.id)
    }

    wc.on('did-navigate', handleNavigate)
    wc.on('did-navigate-in-page', handleNavigateInPage)
    wc.on('page-title-updated', handleTitle)
    wc.on('destroyed', handleDestroyed)
  }

  detachTab(webContentsId: number): void {
    const state = this.tabs.get(webContentsId)
    if (!state) return
    if (state.currentVisitId) {
      const dwell = state.focusedSince ? Math.max(0, Date.now() - state.focusedSince) : 0
      this.deps.repo.closeVisit(state.currentVisitId, dwell)
      this.deps.bus.emit({
        type: 'visit.closed',
        visitId: state.currentVisitId,
        dwellMs: dwell,
        at: Date.now(),
      })
    }
    this.tabs.delete(webContentsId)
  }

  /** Tab gained focus (became the selected/visible tab). */
  focusTab(webContentsId: number): void {
    const state = this.tabs.get(webContentsId)
    if (!state) return
    if (state.focusedSince != null) return
    state.focusedSince = Date.now()
    if (state.currentVisitId) {
      this.deps.bus.emit({
        type: 'visit.focused',
        visitId: state.currentVisitId,
        at: state.focusedSince,
      })
    }
  }

  /** Tab lost focus. Flush dwell. */
  blurTab(webContentsId: number): void {
    const state = this.tabs.get(webContentsId)
    if (!state || state.focusedSince == null) return
    const dwell = Math.max(0, Date.now() - state.focusedSince)
    if (state.currentVisitId && dwell > 0) {
      this.deps.repo.flushDwell(state.currentVisitId, dwell)
    }
    state.focusedSince = null
  }

  private onLanding(
    webContentsId: number,
    url: string,
    title: string | null,
    trigger: VisitTrigger,
  ): void {
    const state = this.tabs.get(webContentsId)
    if (!state) return
    if (!isTrackable(url)) return

    let canonical
    try {
      canonical = canonicalize(url)
    } catch {
      return
    }
    if (this.deps.exclusions.isExcluded(canonical.canonicalUrl, canonical.domain)) return
    if (state.isIncognito) return

    // Upsert the page first so we can compare its id to the tab's current page.
    // Electron emits did-navigate / did-navigate-in-page multiple times per
    // logical navigation (HTTP redirects, history.replaceState used for
    // analytics, SPA route mutations that don't change the URL). If the
    // canonical URL hasn't changed we keep the existing visit alive instead
    // of churning out a new visit per event.
    const page = this.deps.repo.upsertPage({ url, title })
    if (!page) return

    if (state.currentPageId === page.pageId) {
      // Same logical page — title may have refined, but no new visit needed.
      return
    }

    // Close prior visit on this tab if any (flush focused dwell first).
    const now = Date.now()
    let priorVisitId: string | null = null
    if (state.currentVisitId) {
      const dwell = state.focusedSince ? Math.max(0, now - state.focusedSince) : 0
      this.deps.repo.closeVisit(state.currentVisitId, dwell, now)
      this.deps.bus.emit({
        type: 'visit.closed',
        visitId: state.currentVisitId,
        dwellMs: dwell,
        at: now,
      })
      priorVisitId = state.currentVisitId
      if (state.focusedSince != null) state.focusedSince = now // re-anchor for new visit
    }

    const sessionId = this.deps.sessions.noteActivity(now)

    let parentVisitId: string | null
    let parentKind: 'nav' | 'spawn' | 'search' | null
    if (priorVisitId) {
      parentVisitId = priorVisitId
      parentKind = 'nav'
    } else if (state.parentForFirstVisit) {
      parentVisitId = state.parentForFirstVisit
      parentKind = state.parentKindForFirstVisit
      state.parentForFirstVisit = null
      state.parentKindForFirstVisit = 'spawn'
    } else {
      parentVisitId = null
      parentKind = null
    }

    const visit = this.deps.repo.openVisit({
      pageId: page.pageId,
      tabSessionId: state.tabSessionId,
      parentVisitId,
      parentKind,
      sessionId,
      trigger,
      wasIncognito: state.isIncognito,
      at: now,
    })

    state.currentVisitId = visit.id
    state.currentPageId = page.pageId

    this.deps.bus.emit({
      type: 'visit.opened',
      visitId: visit.id,
      pageId: page.pageId,
      canonicalUrl: page.canonicalUrl,
      windowId: state.windowId,
      webContentsId,
      parentVisitId,
      at: now,
    })
  }

  private onTitleUpdate(webContentsId: number, title: string): void {
    const state = this.tabs.get(webContentsId)
    if (!state || !state.currentPageId) return
    this.deps.repo.updatePageMeta(state.currentPageId, { title })
    this.deps.bus.emit({
      type: 'page.updated',
      pageId: state.currentPageId,
      fields: ['title'],
    })
  }

  /** Look up the visit currently active on a webContents (for spawn parent tracking). */
  currentVisitId(webContentsId: number): string | null {
    return this.tabs.get(webContentsId)?.currentVisitId ?? null
  }

  /** Look up the tracked tab_session_id for a webContents. Used by callers
   * that need to match a tab against a stored visit's tab_session_id (e.g.
   * resolving a stale visit id from the popover back to its live tab). */
  tabSessionId(webContentsId: number): string | null {
    return this.tabs.get(webContentsId)?.tabSessionId ?? null
  }

  /** Look up the page id currently visible on a webContents (for thumbnailer). */
  currentPageId(webContentsId: number): string | null {
    return this.tabs.get(webContentsId)?.currentPageId ?? null
  }

  /**
   * Set the spawn-parent for the next visit on a webContents BEFORE its first
   * navigation lands. Useful when a tab is already created (so attachTab has
   * been called with no parent) but we know it was opened from a link in
   * another visit — e.g. right-click → "Visit site". Must be called before
   * the first `did-navigate` for the tab.
   */
  setNextSpawnParent(
    webContentsId: number,
    parentVisitId: string,
    kind: 'spawn' | 'search' = 'spawn',
  ): void {
    const state = this.tabs.get(webContentsId)
    if (!state) return
    if (state.currentVisitId) return // already past first navigation; no-op
    state.parentForFirstVisit = parentVisitId
    state.parentKindForFirstVisit = kind
  }
}
