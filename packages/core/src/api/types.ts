/**
 * Interface the shell implements so the API can drive browser state without
 * depending directly on Electron. Keeps @cool/core electron-agnostic.
 */
export interface BrowserController {
  /** Open a new active visit. By default dedupes to an existing tab with the
   * same canonical URL (focuses it instead of opening a duplicate); pass
   * `forceNew: true` to always create a fresh tab. */
  openVisit(
    url: string,
    options?: { inNewWindow?: boolean; isIncognito?: boolean; forceNew?: boolean },
  ): Promise<{
    visitId: string | null
    webContentsId: number
  }>

  /**
   * Create a queued visit (link the user wants to read later, no tab opened).
   * If a queued row already exists for the canonical URL, returns its id with
   * `deduped: true`. Returns null if the URL is untrackable (chrome://, etc.).
   */
  queueVisit(
    url: string,
    options?: { parentVisitId?: string | null },
  ): Promise<{ visitId: string | null; deduped: boolean }>

  /**
   * Promote a queued visit into an active visit: opens its URL as a new tab
   * and soft-deletes the queue marker. Returns the new active visit's id, or
   * null if the queued row doesn't exist / wasn't queued.
   */
  promoteQueuedVisit(
    queuedVisitId: string,
  ): Promise<{ visitId: string | null; webContentsId: number | null }>

  /** Soft-delete a queued visit without opening it. */
  dequeueVisit(queuedVisitId: string): Promise<boolean>

  /** Close the active visit identified by visit id (closes the underlying tab). */
  closeVisit(visitId: string): Promise<boolean>

  /** Bring an active visit to the front (focus its tab + raise its window). */
  focusVisit(visitId: string): Promise<boolean>

  /** Navigate an existing active visit to a new URL. */
  navigateVisit(visitId: string, url: string): Promise<boolean>

  /** Lookup the active visit's webContents id (for CDP-backed operations). */
  resolveWebContentsId(visitId: string): number | null

  /** Visit id of the currently-selected tab on the focused window. Used by
   * the bubble popover so it can sort + highlight the active row the user
   * is currently looking at. Returns null when no window has a focused tab
   * with a tracked visit. */
  getCurrentVisitId(): string | null

  // ----- Page-driving primitives (used by agent endpoints) -----

  /** Scroll to absolute pixel coords; behavior 'smooth' or 'auto'. */
  scrollVisit(
    visitId: string,
    opts: { x?: number; y: number; behavior?: 'auto' | 'smooth' },
  ): Promise<boolean>

  /** Click an element matched by CSS selector. */
  clickVisit(visitId: string, opts: { selector: string }): Promise<{ clicked: boolean }>

  /** Type text into an input matched by selector (fires input + change events). */
  typeVisit(visitId: string, opts: { selector: string; text: string }): Promise<{ typed: boolean }>

  /** Evaluate an arbitrary script in the page's main world. Returns the value
   * the script's last expression resolves to (Promise unwrapped). */
  extractVisit(visitId: string, opts: { script: string }): Promise<{ result: unknown }>

  // ----- Chrome UI surfaces (overlays the user sees, not page content) -----

  /**
   * Show / hide / toggle the graph overlay on the chrome's focused window.
   * Same surface Ctrl+G drives. Use this instead of POST /visits with the
   * graph URL — opening the graph as a tab is a different (and wrong) UX.
   */
  setGraphPanel(action: boolean | 'toggle'): Promise<{ showing: boolean }>

  /** Read whether the graph overlay is currently visible. Best-effort. */
  getGraphPanel(): Promise<{ showing: boolean }>

  /**
   * Show / hide / toggle the Active Views overlay (grid of open tabs as
   * thumbnails). Same surface Ctrl+E drives.
   */
  setActiveViewsPanel(action: boolean | 'toggle'): Promise<{ showing: boolean }>

  /** Read whether the Active Views overlay is currently visible. */
  getActiveViewsPanel(): Promise<{ showing: boolean }>

  /** Enumerate Chrome extensions currently loaded in the default session. */
  listExtensions(): Promise<ExtensionInfo[]>

  /**
   * Show an OS folder picker on the focused window. Returns the absolute
   * path the user selected, or null if cancelled. Used by Settings to let
   * the user choose the userscripts directory.
   */
  pickFolder(opts?: { title?: string; defaultPath?: string }): Promise<{ path: string | null }>

  /** Enable or disable a loaded extension. Persists to disabled_extensions. */
  setExtensionEnabled(id: string, enabled: boolean): Promise<{ id: string; enabled: boolean }>

  /**
   * Permanently uninstall an extension: removes from session, deletes its
   * files from disk, and clears it from disabled_extensions / hidden_extensions.
   * The user would have to re-install from the Web Store to get it back.
   */
  removeExtension(id: string): Promise<{ id: string; removed: boolean }>

  /**
   * Diagnostic snapshot of every window + tab + popover + bound, intended
   * for "what is currently layered on screen?" debugging. Cheap; no
   * heavyweight introspection (DOM, screenshots) here.
   */
  getDebugSnapshot(): Promise<DebugSnapshot>

  /** Live ad-blocker stats for the Settings → Ad block panel. */
  getAdBlockStats?(): Promise<AdBlockStats>
}

export interface AdBlockStats {
  enabled: boolean
  lifetimeBlocked: number
  sessionBlocked: number
  /** Epoch ms when the user first enabled the blocker. 0 = never. */
  since: number
  topDomains: Array<{ host: string; count: number }>
}

export interface DebugSnapshot {
  windows: DebugWindow[]
  bubblePopover: DebugBubblePopover | null
}

export interface DebugWindow {
  id: number
  focused: boolean
  bounds: { x: number; y: number; width: number; height: number }
  contentBounds: { x: number; y: number; width: number; height: number }
  extraTopOffset: number
  extraRightInset: number
  tabs: DebugTab[]
  selectedTabId: number | null
}

export interface DebugTab {
  id: number
  url: string
  title: string
  visible: boolean
  isDestroyed: boolean
  /** WebContentsView bounds in window content coords. */
  bounds: { x: number; y: number; width: number; height: number } | null
}

export interface DebugBubblePopover {
  parentWindowId: number
  bounds: { x: number; y: number; width: number; height: number }
  destroyed: boolean
}

export interface ExtensionInfo {
  id: string
  name: string
  version: string
  description: string
  /**
   * data:image/...;base64 of the largest available icon, OR null if the
   * manifest didn't declare one. We return a data URL (not a
   * chrome-extension://... URL) so the Settings iframe at 127.0.0.1 can
   * actually render it — chrome-extension:// is blocked cross-origin.
   */
  iconUrl: string | null
  /** URL of the extension's Options page, or null if it has none. */
  optionsUrl: string | null
  /** True if a browser action / page action is registered (icon would appear in toolbar). */
  hasBrowserAction: boolean
  /** False when the extension is loaded-but-disabled by the user. */
  enabled: boolean
}
