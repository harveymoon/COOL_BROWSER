import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { tokens } from './styles/tokens'
import { useChromeTabs } from './hooks/useChromeTabs'
import { useKeybindings } from './hooks/useKeybindings'
import { useStar } from './hooks/useStar'
import { useActivePageSuggestions } from './hooks/useActivePageSuggestions'
import { useAccent } from './hooks/useAccent'
import { ActiveVisitsBubble } from './chrome/ActiveVisitsBubble'
import { FindPanel } from './chrome/FindPanel'
import { DownloadsPanel } from './chrome/DownloadsPanel'
import { CommandPalette, type Command } from './chrome/CommandPalette'
import { useDownloads } from './hooks/useDownloads'
import { useToolbarLayout } from './hooks/useToolbarLayout'
import { type ToolbarItemId } from './utils/toolbarLayout'
import { DebugOverlay } from './chrome/DebugOverlay'
import { Urlbar } from './chrome/Urlbar'
import { NavButtons, ToolbarAction } from './chrome/NavButtons'
import { WindowControls } from './chrome/WindowControls'
import { GraphLensPicker, type GraphLens } from './chrome/GraphLensPicker'
import { ActiveViewsOverlay } from './chrome/ActiveViewsOverlay'
import { ExtensionsPopover } from './chrome/ExtensionsPopover'
import { UserscriptIndicator } from './chrome/UserscriptIndicator'
import { useHiddenExtensions } from './hooks/useHiddenExtensions'
import { apiFetch, buildGraphUrl, config } from './config'

export function App() {
  // Wires accent color from /settings → --cool-accent CSS var. Tokens
  // resolve through that var so every chrome surface picks it up live.
  useAccent()
  const { hidden: hiddenExtIds, setHidden: setHiddenExtIds } = useHiddenExtensions()
  const [extPopoverOpen, setExtPopoverOpen] = useState(false)
  const [userscriptsPopoverOpen, setUserscriptsPopoverOpen] = useState(false)
  const [overflowOpen, setOverflowOpen] = useState(false)
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const [installedExtensions, setInstalledExtensions] = useState<
    Array<{ id: string; name: string; iconUrl: string | null; enabled: boolean }>
  >([])
  useEffect(() => {
    apiFetch('/extensions')
      .then((r) => r.json())
      .then((d: { extensions: typeof installedExtensions }) =>
        setInstalledExtensions(d.extensions.filter((e) => e.enabled)),
      )
      .catch(() => {})
  }, [])
  const {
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
  } = useChromeTabs()
  const urlbarRef = useRef<HTMLInputElement | null>(null)
  void urlbarRef
  const [flash, setFlash] = useState<string | null>(null)
  const star = useStar(activeTab?.url)
  const currentStarred = star.isStarred(activeTab?.url)
  const pageSuggestions = useActivePageSuggestions(activeTab?.url)
  // Full-window graph overlay (triggered by the constellation toolbar button
  // OR Ctrl+G). Reuses the same space-reservation IPC the URL bar uses, so
  // the WebContentsView is pushed entirely off-screen.
  // Graph + Settings + ActiveViews are three INDEPENDENT chrome overlays.
  // Each has its own iframe (or component) + visibility state. Settings
  // renders ON TOP of the graph at a higher z-index so it can sit over a
  // running graph without unmounting it.
  const [graphPanelOpen, setGraphPanelOpen] = useState(false)
  const [activeViewsOpen, setActiveViewsOpen] = useState(false)
  const [settingsPanelOpen, setSettingsPanelOpen] = useState(false)
  const [findPanelOpen, setFindPanelOpen] = useState(false)
  const [downloadsPanelOpen, setDownloadsPanelOpen] = useState(false)
  const downloads = useDownloads()
  const downloadActiveCount = downloads.items.filter((d) => d.state === 'progressing').length
  const toolbarLayout = useToolbarLayout()
  const [debugOpen, setDebugOpen] = useState(false)
  // URL bar focus lifted from Urlbar component so the coalesced
  // requestSpace effect knows about it. Two separate space-reservation
  // effects fight and cause the page WebContentsView's bounds to thrash.
  const [urlbarFocused, setUrlbarFocused] = useState(false)
  // All known tag names, fetched on mount + refreshed when a tag is
  // applied. Powers fuzzy-autocomplete in the suggestion bar's input.
  const [allTags, setAllTags] = useState<string[]>([])
  const refreshTags = useCallback(async () => {
    try {
      const r = await apiFetch('/tags')
      if (!r.ok) return
      const data = (await r.json()) as { tags: Array<{ name: string }> }
      setAllTags(data.tags.map((t) => t.name))
    } catch (_e) {
      /* ignore */
    }
  }, [])
  useEffect(() => {
    refreshTags()
  }, [refreshTags])
  // Optional initial tab for the settings overlay — passed as a URL param
  // so the SettingsView mounts straight into that section (e.g. clicking
  // the userscript indicator opens directly on Userscripts).
  const [settingsInitialTab, setSettingsInitialTab] = useState<string | null>(null)
  // Kept in a ref so the imperative event listeners (Ctrl+G / Ctrl+E
  // dispatched from main.js) can read the current value without us
  // re-binding the listener on every toggle.
  const settingsOpenRef = useRef(settingsPanelOpen)
  settingsOpenRef.current = settingsPanelOpen
  const [graphLens, setGraphLens] = useState<GraphLens>('constellation')
  const graphIframeRef = useRef<HTMLIFrameElement | null>(null)
  // Graph iframe URL: frozen per-open (re-keyed on graphPanelOpen) so live
  // lens / heatmap changes use postMessage instead of reloading.
  const graphIframeSrc = useMemo(
    () => buildGraphUrl({ embedded: true, lens: graphLens }) + '&t=' + Date.now(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [graphPanelOpen],
  )
  // Settings iframe URL: loaded with the #/settings hash. Re-keyed on
  // settingsPanelOpen so reopening always shows a fresh settings page.
  const settingsIframeSrc = useMemo(
    () => {
      const base = buildGraphUrl({ embedded: true })
      const tab = settingsInitialTab ? '&tab=' + settingsInitialTab : ''
      return base + tab + '&t=' + Date.now() + '#/settings'
    },
    // Re-key on settingsPanelOpen so reopening rebuilds with whatever the
    // intended initial tab is at click time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settingsPanelOpen],
  )

  const showFlash = (msg: string) => {
    setFlash(msg)
    setTimeout(() => setFlash(null), 1600)
  }

  // The main process dispatches `cool:flash` after a star (Ctrl+D from any
  // focus state) so we can show feedback even when the chrome UI didn't
  // initiate the action itself.
  useEffect(() => {
    const onFlash = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail
      if (typeof detail === 'string') showFlash(detail)
    }
    // Ctrl+G / Ctrl+E come through these listeners. When Settings is on
    // top, both are no-ops so the user can't sneak past Settings via
    // keyboard. The API-driven `cool:set-*-panel` events stay unconditional
    // — those are explicit agent calls, not stray user input.
    const onToggleGraph = () => {
      if (settingsOpenRef.current) return
      setGraphPanelOpen((v) => !v)
    }
    const onToggleActiveViews = () => {
      if (settingsOpenRef.current) return
      setActiveViewsOpen((v) => !v)
    }
    // External-controlled show/hide/toggle from the local API
    // (POST /chrome/graph). detail is `{ action: true | false | 'toggle' }`.
    const onSetGraph = (e: Event) => {
      const detail = (e as CustomEvent<{ action: boolean | 'toggle' }>).detail
      if (!detail) return
      const w = window as unknown as { __coolGraphPanelOpen?: boolean }
      const current = !!w.__coolGraphPanelOpen
      const next = detail.action === true ? true : detail.action === false ? false : !current
      // Update the global SYNCHRONOUSLY so the shell's executeJavaScript
      // readback (which fires right after this dispatch) sees the new value
      // even before React's commit phase updates it via the useEffect below.
      w.__coolGraphPanelOpen = next
      setGraphPanelOpen(next)
    }
    const onSetActiveViews = (e: Event) => {
      const detail = (e as CustomEvent<{ action: boolean | 'toggle' }>).detail
      if (!detail) return
      const w = window as unknown as { __coolActiveViewsPanelOpen?: boolean }
      const current = !!w.__coolActiveViewsPanelOpen
      const next = detail.action === true ? true : detail.action === false ? false : !current
      w.__coolActiveViewsPanelOpen = next
      setActiveViewsOpen(next)
    }
    window.addEventListener('cool:flash', onFlash as EventListener)
    window.addEventListener('cool:toggle-graph', onToggleGraph as EventListener)
    window.addEventListener('cool:toggle-active-views', onToggleActiveViews as EventListener)
    window.addEventListener('cool:set-graph-panel', onSetGraph as EventListener)
    window.addEventListener('cool:set-active-views-panel', onSetActiveViews as EventListener)
    return () => {
      window.removeEventListener('cool:flash', onFlash as EventListener)
      window.removeEventListener('cool:toggle-graph', onToggleGraph as EventListener)
      window.removeEventListener('cool:toggle-active-views', onToggleActiveViews as EventListener)
      window.removeEventListener('cool:set-graph-panel', onSetGraph as EventListener)
      window.removeEventListener('cool:set-active-views-panel', onSetActiveViews as EventListener)
    }
  }, [])

  // Ctrl+F → toggle the find-in-page side panel. Subscribes to the IPC
  // event main fires when the chord is intercepted. Settings/Graph/etc
  // overlays don't block Find since you might want to search those too,
  // but the JS injection targets the active TAB only (not iframes).
  useEffect(() => {
    if (!window.coolFind?.onToggle) return
    return window.coolFind.onToggle(() => {
      setDownloadsPanelOpen(false) // only one right-pane at a time
      setFindPanelOpen((v) => !v)
    })
  }, [])

  // Ctrl+J → downloads panel. Mutually exclusive with Find since both
  // share the right-edge page-width reservation slot.
  useEffect(() => {
    if (!window.coolDownloads?.onToggle) return
    return window.coolDownloads.onToggle(() => {
      setFindPanelOpen(false)
      setDownloadsPanelOpen((v) => !v)
    })
  }, [])

  // Ctrl+Shift+P → command palette toggle.
  useEffect(() => {
    if (!window.coolCommandPalette?.onToggle) return
    return window.coolCommandPalette.onToggle(() => {
      setCommandPaletteOpen((v) => !v)
    })
  }, [])

  // Auto-close the find panel when the active page navigates or the
  // user switches to a different visit — the panel's match indexes
  // refer to the old DOM and would be wrong against the new page.
  // Snapshot the URL the panel opened against so the very first effect
  // run (which has the *current* URL as a dep) doesn't close it.
  const findOpenUrlRef = useRef<string | null>(null)
  useEffect(() => {
    if (!findPanelOpen) {
      findOpenUrlRef.current = null
      return
    }
    if (findOpenUrlRef.current === null) {
      findOpenUrlRef.current = activeTab?.url ?? ''
      return
    }
    if (findOpenUrlRef.current !== (activeTab?.url ?? '')) {
      setFindPanelOpen(false)
    }
  }, [findPanelOpen, activeTab?.url])

  // Ctrl+Shift+D toggles the debug overlay. Main intercepts the chord
  // and sends cool:toggle-debug back to chrome.
  useEffect(() => {
    const onToggleDebug = () => setDebugOpen((v) => !v)
    window.addEventListener('cool:toggle-debug', onToggleDebug as EventListener)
    return () => window.removeEventListener('cool:toggle-debug', onToggleDebug as EventListener)
  }, [])

  // Expose the panel state to the shell so `GET /chrome/graph` (and any
  // future overlay query) can read authoritative current value via
  // executeJavaScript('window.__coolGraphPanelOpen').
  useEffect(() => {
    ;(window as unknown as { __coolGraphPanelOpen: boolean }).__coolGraphPanelOpen = graphPanelOpen
  }, [graphPanelOpen])
  useEffect(() => {
    ;(window as unknown as { __coolActiveViewsPanelOpen: boolean }).__coolActiveViewsPanelOpen =
      activeViewsOpen
  }, [activeViewsOpen])

  // The graph iframe posts `cool:close-overlay` right before navigating to
  // a clicked node, or from the Settings sidebar's "back to graph" link.
  // We need to know which iframe sent it — `source` is the iframe's window.
  // Match against our two iframes; otherwise close everything as a safe
  // default (matches the prior single-panel behavior).
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (!e.data || typeof e.data !== 'object') return
      if (e.data.type !== 'cool:close-overlay') return
      if (settingsPanelOpen && e.source === undefined) {
        // No source data — close settings as it's the topmost overlay.
        setSettingsPanelOpen(false)
        return
      }
      // Settings iframe is mounted via a separate <iframe> element; its
      // contentWindow won't equal graphIframeRef.current.contentWindow.
      // We can therefore distinguish by ref.
      const fromGraph = graphIframeRef.current && e.source === graphIframeRef.current.contentWindow
      if (fromGraph) {
        setGraphPanelOpen(false)
      } else {
        // Settings iframe (or unknown): close settings only.
        setSettingsPanelOpen(false)
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [settingsPanelOpen])

  useKeybindings({
    newPrivateWindow: () => {
      // Hooked to BrowserController once main.js exposes an incognito window factory.
      showFlash('private window: pending')
    },
  })

  // Single source of truth for the page-view extra-top-offset. The
  // WebContentsView sits at toolbarHeight + extra; if anything in the
  // chrome HTML below the toolbar needs to be visible (full-window
  // overlay OR a thin bar like the tag suggestions), it has to come
  // through this reservation — CSS z-index can't paint over the page
  // view. We take the MAX of every contributor so multiple sources
  // compose cleanly.
  // The bar appears only after the user stars the page — starring is
  // the explicit "I want to organize this" gate. Otherwise it's noise
  // on every site you visit. Dismissal still hides it for the URL even
  // while starred.
  const suggestionsVisible =
    !graphPanelOpen && !pageSuggestions.dismissed && !!pageSuggestions.pageId && currentStarred
  useEffect(() => {
    if (!window.coolUrlbar) return
    const fullOverlay =
      graphPanelOpen || activeViewsOpen || settingsPanelOpen || urlbarFocused || commandPaletteOpen
    const overlayPx = fullOverlay ? Math.max(360, window.innerHeight - 64) : 0
    const suggestionsPx = suggestionsVisible ? 32 : 0
    // Toolbar dropdown popovers (userscripts indicator, extensions
    // puzzle-piece) render below the chrome bar and would be occluded
    // by the page's WebContentsView without reserving space for them.
    // Both top out near 340px tall; 360 gives a small buffer.
    const toolbarPopoverPx = userscriptsPopoverOpen || extPopoverOpen || overflowOpen ? 360 : 0
    const px = Math.max(overlayPx, suggestionsPx, toolbarPopoverPx)
    if (px > 0) window.coolUrlbar.requestSpace(px)
    else window.coolUrlbar.releaseSpace()
    // No cleanup-then-rerun release — cleanup-time releaseSpace causes the
    // page view to flash visible between effect runs when any dep changes
    // even though the EFFECTIVE px is the same. Releases happen on the
    // effect's next run via the px=0 branch.
  }, [
    graphPanelOpen,
    activeViewsOpen,
    settingsPanelOpen,
    suggestionsVisible,
    urlbarFocused,
    userscriptsPopoverOpen,
    extPopoverOpen,
    overflowOpen,
    commandPaletteOpen,
  ])
  useEffect(() => {
    if (!window.coolUrlbar?.onCloseRequest) return
    return window.coolUrlbar.onCloseRequest(() => {
      setGraphPanelOpen(false)
      setActiveViewsOpen(false)
      setSettingsPanelOpen(false)
    })
  }, [])

  // Push lens + heatmap changes into the embedded graph iframe. The iframe
  // listens for `cool:lens` / `cool:heatmap` messages and updates its state
  // without reloading. Skipped when the panel is closed (no iframe mounted).
  useEffect(() => {
    if (!graphPanelOpen) return
    const w = graphIframeRef.current?.contentWindow
    if (!w) return
    w.postMessage({ type: 'cool:lens', lens: graphLens }, '*')
  }, [graphPanelOpen, graphLens])

  // Ctrl+G also toggles the panel. Main process listens for the chord and
  // already opens a new tab today — for now keep both paths; the toolbar
  // button is the canonical entry. (We can flip main's handler later.)
  const toggleGraphPanel = () => setGraphPanelOpen((v) => !v)
  const toggleSettings = () => {
    setSettingsInitialTab(null)
    setSettingsPanelOpen((v) => !v)
  }
  const openSettingsTab = (tab: string) => {
    setSettingsInitialTab(tab)
    setSettingsPanelOpen(true)
  }

  // Any chrome overlay covering the page area — hides the URL bar, nav
  // buttons, star, extensions, and the visits strip (the panel itself shows
  // the relevant info).
  const anyOverlay = graphPanelOpen || activeViewsOpen || settingsPanelOpen

  return (
    <>
      <ActiveVisitsBubble
        tabs={tabs}
        activeTabId={activeTabId}
        onSelect={selectVisit}
        onClose={closeVisit}
        onSpawn={() => createVisit()}
      />
      {config.isIncognito && (
        <div
          style={{
            position: 'fixed',
            top: 'calc(env(titlebar-area-y, 0px) + 4px)',
            right: 'calc(100% - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100%) + 8px)',
            background: tokens.surface,
            border: `1px solid ${tokens.accent}`,
            color: tokens.accent,
            padding: '2px 8px',
            borderRadius: 999,
            fontSize: 10,
            fontWeight: 700,
            letterSpacing: 0.5,
            textTransform: 'uppercase',
            zIndex: 200,
            pointerEvents: 'none',
          }}
        >
          ◐ Private
        </div>
      )}
      <div
        style={{
          height: '1.875rem',
          background: tokens.surface,
          borderBottom: `1px solid ${tokens.border}`,
          display: 'flex',
          alignItems: 'center',
          padding: '0 0.5rem',
          marginTop: 'calc(env(titlebar-area-height, 31px) + 1px)',
          gap: 6,
        }}
      >
        {/* URL bar + page-specific actions hide while the graph overlay is
            open — they can't act on an invisible page. The graph button
            stays so the user can toggle the overlay closed. */}
        {!anyOverlay && (
          <>
            <NavButtons onBack={goBack} onForward={goForward} onReload={reload} />
            <Urlbar
              ref={urlbarRef}
              url={activeTab?.url ?? ''}
              onSubmit={(u) => navigateActive(u)}
              onFocusChange={setUrlbarFocused}
            />
          </>
        )}
        {/* In graph-overlay mode, the iframe drops its internal header and the
            chrome toolbar owns the brand + lens picker. In settings mode,
            swap the lens picker for a "Settings" label + back link. */}
        {graphPanelOpen && (
          <>
            <span style={{ fontWeight: 600, color: tokens.text, fontSize: 13, marginLeft: 2 }}>
              cool
            </span>
            <GraphLensPicker active={graphLens} onChange={setGraphLens} />
            <span style={{ flex: 1 }} />
          </>
        )}
        {/* Settings mode: brand + a Settings label, then a flex spacer so
            the gear toggle stays pinned to the right and the button feels
            like a stationary on/off control rather than jumping across
            the bar when Settings opens. */}
        {settingsPanelOpen && !graphPanelOpen && (
          <>
            <span style={{ fontWeight: 600, color: tokens.text, fontSize: 13, marginLeft: 2 }}>
              cool
            </span>
            <span
              style={{
                color: tokens.textMuted,
                fontSize: 12,
                marginLeft: 2,
              }}
            >
              · Settings
            </span>
            <span style={{ flex: 1 }} />
          </>
        )}
        {/* Right-side icon strip — rendered from the user's saved layout.
            Each item still owns its overlay-gating (active-views/graph
            hide when Settings is open; star/userscripts/extensions hide
            for any overlay) so user customization composes with the
            structural rules instead of overriding them. */}
        {toolbarLayout.map((entry, i) => {
          if (entry.kind === 'divider') {
            return (
              <span
                key={`div-${i}`}
                style={{
                  width: 1,
                  height: 16,
                  background: tokens.border,
                  margin: '0 4px',
                  flexShrink: 0,
                }}
              />
            )
          }
          if (!entry.visible) return null
          return (
            <ToolbarItem
              key={entry.id}
              id={entry.id}
              settingsPanelOpen={settingsPanelOpen}
              anyOverlay={anyOverlay}
              activeViewsOpen={activeViewsOpen}
              graphPanelOpen={graphPanelOpen}
              downloadsPanelOpen={downloadsPanelOpen}
              extPopoverOpen={extPopoverOpen}
              userscriptsPopoverOpen={userscriptsPopoverOpen}
              currentStarred={currentStarred}
              downloadActiveCount={downloadActiveCount}
              activeTabUrl={activeTab?.url}
              hiddenExtIds={hiddenExtIds}
              setActiveViewsOpen={setActiveViewsOpen}
              toggleGraphPanel={toggleGraphPanel}
              toggleSettings={toggleSettings}
              setExtPopoverOpen={setExtPopoverOpen}
              setHiddenExtIds={setHiddenExtIds}
              setFindPanelOpen={setFindPanelOpen}
              setDownloadsPanelOpen={setDownloadsPanelOpen}
              setUserscriptsPopoverOpen={setUserscriptsPopoverOpen}
              openSettingsTab={openSettingsTab}
              starToggle={star.toggle}
              showFlash={showFlash}
            />
          )
        })}
        {/* Mandatory overflow (kebab) — always at the rightmost edge of
            the icon strip. Items the user hid from the bar live here so
            nothing ever truly disappears. */}
        <div style={{ position: 'relative' }}>
          <ToolbarAction
            title={overflowOpen ? 'Close overflow' : 'More items (⋮)'}
            highlight={overflowOpen}
            onClick={() => setOverflowOpen((v) => !v)}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="currentColor"
              stroke="none"
              aria-label="More items"
            >
              <circle cx="12" cy="5" r="1.6" />
              <circle cx="12" cy="12" r="1.6" />
              <circle cx="12" cy="19" r="1.6" />
            </svg>
          </ToolbarAction>
          {overflowOpen && (
            <OverflowMenu
              entries={toolbarLayout.filter(
                (e): e is { kind: 'item'; id: ToolbarItemId; visible: boolean } =>
                  e.kind === 'item' && !e.visible,
              )}
              onClose={() => setOverflowOpen(false)}
              onActivate={(id) => {
                setOverflowOpen(false)
                // Same handlers as the strip — keep parity so a user
                // doesn't get surprised that the same icon does
                // different things based on where they click it.
                if (id === 'active-views') setActiveViewsOpen((v) => !v)
                else if (id === 'graph') toggleGraphPanel()
                else if (id === 'star') {
                  star.toggle(activeTab?.url).then((r) => {
                    if (!r.ok) showFlash('not tracked yet')
                    else showFlash(r.nowStarred ? '★ saved' : '☆ unsaved')
                  })
                } else if (id === 'userscripts') openSettingsTab('userscripts')
                else if (id === 'extensions-list') openSettingsTab('extensions')
                else if (id === 'extensions-menu') setExtPopoverOpen((v) => !v)
                else if (id === 'downloads') {
                  setFindPanelOpen(false)
                  setDownloadsPanelOpen((v) => !v)
                } else if (id === 'settings') toggleSettings()
              }}
            />
          )}
        </div>
        <WindowControls />
      </div>
      {graphPanelOpen && (
        <div
          style={{
            position: 'fixed',
            top: 'calc(env(titlebar-area-height, 31px) + 32px)',
            left: 0,
            right: 0,
            bottom: 0,
            background: tokens.bg,
            borderTop: `1px solid ${tokens.accent}`,
            zIndex: 200,
            boxShadow: '0 12px 32px rgba(0,0,0,0.6)',
            animation: 'cool-fade-in 140ms ease-out',
          }}
        >
          <iframe
            ref={graphIframeRef}
            src={graphIframeSrc}
            title="Graph overlay"
            style={{
              width: '100%',
              height: '100%',
              border: 'none',
              display: 'block',
              background: tokens.bg,
            }}
          />
        </div>
      )}
      {settingsPanelOpen && (
        <div
          style={{
            position: 'fixed',
            top: 'calc(env(titlebar-area-height, 31px) + 32px)',
            left: 0,
            right: 0,
            bottom: 0,
            background: tokens.bg,
            borderTop: `1px solid ${tokens.accent}`,
            // Higher than the graph panel (200) so Settings renders ON TOP
            // when both are open. Closing Settings reveals the graph
            // unchanged underneath.
            zIndex: 220,
            boxShadow: '0 12px 32px rgba(0,0,0,0.6)',
            animation: 'cool-fade-in 140ms ease-out',
          }}
        >
          <iframe
            src={settingsIframeSrc}
            title="Settings overlay"
            style={{
              width: '100%',
              height: '100%',
              border: 'none',
              display: 'block',
              background: tokens.bg,
            }}
          />
        </div>
      )}
      {activeViewsOpen && <ActiveViewsOverlay onClose={() => setActiveViewsOpen(false)} />}
      {findPanelOpen && <FindPanel onClose={() => setFindPanelOpen(false)} />}
      {downloadsPanelOpen && <DownloadsPanel onClose={() => setDownloadsPanelOpen(false)} />}
      {debugOpen && <DebugOverlay onClose={() => setDebugOpen(false)} />}
      {commandPaletteOpen && (
        <CommandPalette
          commands={buildCommandList({
            activeTabUrl: activeTab?.url,
            graphPanelOpen,
            activeViewsOpen,
            downloadsPanelOpen,
            findPanelOpen,
            settingsPanelOpen,
            currentStarred,
            extensions: installedExtensions,
            setGraphPanelOpen,
            setActiveViewsOpen,
            setDownloadsPanelOpen,
            setFindPanelOpen,
            toggleSettings,
            toggleGraphPanel,
            openSettingsTab,
            setGraphLens,
            reload,
            star,
            showFlash,
            syncNow: () => {
              apiFetch('/sync/now', { method: 'POST' })
                .then((r) => showFlash(r.ok ? 'Syncing…' : 'Sync unavailable'))
                .catch(() => showFlash('Sync failed'))
            },
          })}
          onClose={() => setCommandPaletteOpen(false)}
        />
      )}
      {suggestionsVisible && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '4px 0.75rem',
            background: tokens.surfaceMuted,
            borderBottom: `1px solid ${tokens.border}`,
            fontSize: 11,
            color: tokens.textMuted,
            overflowX: 'auto',
          }}
        >
          {/* Current tags on this page — render first so the user sees
              what's already applied. Click × to remove. */}
          {pageSuggestions.currentTags.length > 0 && (
            <>
              <span style={{ flexShrink: 0, color: tokens.textDim, fontWeight: 600 }}>Tags:</span>
              {pageSuggestions.currentTags.map((t) => (
                <span
                  key={`current-${t}`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '2px 4px 2px 8px',
                    background: tokens.active,
                    border: `1px solid ${tokens.accent}`,
                    borderRadius: 999,
                    color: tokens.text,
                    fontSize: 11,
                    flexShrink: 0,
                  }}
                >
                  {t}
                  <button
                    onClick={async () => {
                      await pageSuggestions.removeOne(t)
                      showFlash(`untagged "${t}"`)
                    }}
                    title="Remove tag"
                    style={{
                      width: 14,
                      height: 14,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: 'transparent',
                      border: 'none',
                      color: tokens.textMuted,
                      cursor: 'pointer',
                      fontSize: 12,
                      lineHeight: 1,
                      padding: 0,
                      borderRadius: 999,
                    }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.color = tokens.danger
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.color = tokens.textMuted
                    }}
                  >
                    ×
                  </button>
                </span>
              ))}
            </>
          )}
          <span style={{ flexShrink: 0, color: tokens.textDim, fontWeight: 600 }}>Suggest:</span>
          {pageSuggestions.suggestions.map((s) => (
            <button
              key={s.word}
              onClick={async () => {
                await pageSuggestions.addOne(s.word)
                showFlash(`tagged "${s.word}"`)
                refreshTags()
              }}
              title={`${s.count}× on this page — click to tag`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '2px 7px 2px 4px',
                background: 'transparent',
                border: `1px dashed ${tokens.border}`,
                borderRadius: 999,
                color: tokens.textMuted,
                fontSize: 11,
                cursor: 'pointer',
                flexShrink: 0,
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = tokens.hover
                e.currentTarget.style.color = tokens.text
                e.currentTarget.style.borderColor = tokens.accent
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = 'transparent'
                e.currentTarget.style.color = tokens.textMuted
                e.currentTarget.style.borderColor = tokens.border
              }}
            >
              <span style={{ color: tokens.accent, fontWeight: 700 }}>＋</span>
              {s.word}
              <span style={{ color: tokens.textDim, fontSize: 9 }}>{s.count}</span>
            </button>
          ))}
          <TagAddInput
            allTags={allTags}
            disabled={!pageSuggestions.pageId}
            onAdd={async (word) => {
              if (!pageSuggestions.pageId) return
              await apiFetch(`/pages/${pageSuggestions.pageId}/tags`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ add: [word] }),
              })
              showFlash(`tagged "${word}"`)
              pageSuggestions.refresh()
              refreshTags()
            }}
          />
          <span style={{ flex: 1 }} />
          <button
            onClick={pageSuggestions.dismiss}
            title="Dismiss suggestions for this page"
            style={{
              background: 'transparent',
              border: 'none',
              color: tokens.textDim,
              cursor: 'pointer',
              fontSize: 12,
              padding: '2px 6px',
              flexShrink: 0,
            }}
          >
            ×
          </button>
        </div>
      )}
      {flash && (
        <div
          style={{
            position: 'fixed',
            bottom: 12,
            left: '50%',
            transform: 'translateX(-50%)',
            background: tokens.surface,
            border: `1px solid ${tokens.border}`,
            color: tokens.text,
            padding: '6px 14px',
            borderRadius: 999,
            fontSize: 12,
            pointerEvents: 'none',
            boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
          }}
        >
          {flash}
        </div>
      )}
    </>
  )
}

/**
 * Construct the full command list for Ctrl+Shift+P. Builders that
 * need handler functions take them in as args so we don't capture
 * stale closures or duplicate logic.
 */
function buildCommandList(ctx: {
  activeTabUrl: string | undefined
  graphPanelOpen: boolean
  activeViewsOpen: boolean
  downloadsPanelOpen: boolean
  findPanelOpen: boolean
  settingsPanelOpen: boolean
  currentStarred: boolean
  extensions: Array<{ id: string; name: string; iconUrl: string | null; enabled: boolean }>
  setGraphPanelOpen: React.Dispatch<React.SetStateAction<boolean>>
  setActiveViewsOpen: React.Dispatch<React.SetStateAction<boolean>>
  setDownloadsPanelOpen: React.Dispatch<React.SetStateAction<boolean>>
  setFindPanelOpen: React.Dispatch<React.SetStateAction<boolean>>
  toggleSettings: () => void
  toggleGraphPanel: () => void
  openSettingsTab: (tab: string) => void
  setGraphLens: (lens: GraphLens) => void
  reload: () => void
  star: ReturnType<typeof useStar>
  showFlash: (msg: string) => void
  syncNow: () => void
}): Command[] {
  const cmds: Command[] = []
  const dot = '·'

  // ---- Top-bar / overlay actions ----
  cmds.push(
    {
      id: 'panel.graph',
      label: ctx.graphPanelOpen ? 'Close graph view' : 'Open graph view',
      category: 'View',
      hotkey: 'Ctrl+G',
      keywords: 'constellation visits visualization',
      action: () => ctx.toggleGraphPanel(),
    },
    {
      id: 'panel.active-views',
      label: ctx.activeViewsOpen ? 'Close active visits' : 'Open active visits',
      category: 'View',
      hotkey: 'Ctrl+E',
      keywords: 'tabs grid open list',
      action: () => ctx.setActiveViewsOpen((v) => !v),
    },
    {
      id: 'panel.downloads',
      label: ctx.downloadsPanelOpen ? 'Close downloads' : 'Open downloads',
      category: 'View',
      hotkey: 'Ctrl+J',
      keywords: 'files saved',
      action: () => {
        ctx.setFindPanelOpen(false)
        ctx.setDownloadsPanelOpen((v) => !v)
      },
    },
    {
      id: 'panel.find',
      label: ctx.findPanelOpen ? 'Close find in page' : 'Find in page',
      category: 'View',
      hotkey: 'Ctrl+F',
      keywords: 'search page text',
      action: () => {
        ctx.setDownloadsPanelOpen(false)
        ctx.setFindPanelOpen((v) => !v)
      },
    },
    {
      id: 'panel.settings',
      label: ctx.settingsPanelOpen ? 'Close settings' : 'Open settings',
      category: 'View',
      keywords: 'preferences configuration',
      action: () => ctx.toggleSettings(),
    },
  )

  // ---- Page actions ----
  cmds.push(
    {
      id: 'page.star',
      label: ctx.currentStarred ? 'Unstar this page' : 'Star this page',
      category: 'Page',
      hotkey: 'Ctrl+D',
      keywords: 'favorite save bookmark',
      action: async () => {
        const r = await ctx.star.toggle(ctx.activeTabUrl)
        if (!r.ok) ctx.showFlash('not tracked yet')
        else ctx.showFlash(r.nowStarred ? '★ saved' : '☆ unsaved')
      },
    },
    {
      id: 'page.reload',
      label: 'Reload current page',
      category: 'Page',
      keywords: 'refresh',
      action: () => ctx.reload(),
    },
  )

  // ---- Graph lens switching ----
  const lenses: Array<{ id: GraphLens; label: string }> = [
    { id: 'constellation', label: 'Constellation' },
    { id: 'session-path', label: 'Session Path' },
    { id: 'tag', label: 'Tag' },
    { id: 'live', label: 'Live' },
  ]
  for (const l of lenses) {
    cmds.push({
      id: `lens.${l.id}`,
      label: `Switch to ${l.label} lens`,
      category: 'Graph',
      keywords: 'lens view',
      action: () => {
        ctx.setGraphLens(l.id)
        ctx.setGraphPanelOpen(true)
      },
    })
  }

  // ---- Settings tabs ----
  const settingsTabs = [
    { id: 'appearance', label: 'Appearance' },
    { id: 'toolbar', label: 'Toolbar' },
    { id: 'extensions', label: 'Extensions' },
    { id: 'userscripts', label: 'Userscripts' },
    { id: 'semantics', label: 'Semantics' },
    { id: 'downloads', label: 'Downloads' },
    { id: 'single-instance', label: 'Single-instance' },
    { id: 'ad-block', label: 'Ad block' },
    { id: 'exclusions', label: 'Exclusions' },
    { id: 'sync', label: 'Sync' },
    { id: 'database', label: 'Database' },
    { id: 'api', label: 'Local API' },
    { id: 'about', label: 'About' },
  ]
  for (const t of settingsTabs) {
    cmds.push({
      id: `settings.${t.id}`,
      label: `Settings ${dot} ${t.label}`,
      category: 'Settings',
      keywords: 'preferences open jump',
      action: () => ctx.openSettingsTab(t.id),
    })
  }

  // ---- Sync actions ----
  cmds.push(
    {
      id: 'sync.pair',
      label: 'Pair a device',
      category: 'Sync',
      keywords: 'device connect pairing sync lan',
      action: () => ctx.openSettingsTab('sync'),
    },
    {
      id: 'sync.now',
      label: 'Sync now',
      category: 'Sync',
      keywords: 'synchronize merge update devices lan',
      action: () => {
        ctx.syncNow()
      },
    },
  )

  // ---- Quick toggles for big settings (so the user doesn't have to
  //      open the Settings panel for everyday toggles) ----
  const quickToggles = [
    {
      key: 'ad_block_enabled',
      label: 'Toggle ad blocker',
      keywords: 'ads tracking easylist',
    },
    {
      key: 'cookie_banner_killer',
      label: 'Toggle cookie banner killer',
      keywords: 'consent gdpr banner',
    },
    {
      key: 'single_instance_views',
      label: 'Toggle single-instance views',
      keywords: 'dedupe domain duplicate',
    },
  ]
  for (const t of quickToggles) {
    cmds.push({
      id: `toggle.${t.key}`,
      label: t.label,
      category: 'Settings',
      keywords: t.keywords,
      action: async () => {
        const r = await apiFetch('/settings')
        const data = (await r.json()) as Record<string, string>
        const next = data[t.key] === '1' ? '0' : '1'
        await apiFetch('/settings', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ [t.key]: next }),
        })
        ctx.showFlash(`${t.label.replace(/^Toggle /, '')} → ${next === '1' ? 'on' : 'off'}`)
      },
    })
  }

  // ---- Extension launchers ----
  // Each installed extension gets a row. Clicking calls click() on
  // the corresponding shadow DOM <button> inside <browser-action-list>
  // which fires chrome.browserAction.onClicked / opens the popup, the
  // same way the toolbar icon does.
  for (const ext of ctx.extensions) {
    cmds.push({
      id: `ext.${ext.id}`,
      label: `Open ${ext.name}`,
      category: 'Extension',
      keywords: `extension plugin ${ext.id}`,
      icon: ext.iconUrl ? (
        <img src={ext.iconUrl} alt="" style={{ width: 14, height: 14, borderRadius: 2 }} />
      ) : undefined,
      action: () => {
        const list = document.querySelector('browser-action-list')
        const shadow = (list as Element | null)?.shadowRoot
        if (!shadow) return
        const btn = shadow.querySelector(`[id="${CSS.escape(ext.id)}"]`) as HTMLElement | null
        btn?.click()
      },
    })
  }

  return cmds
}

// Popover anchored under the kebab — lists every item the user moved
// off the bar, in the order they appear in the toolbar_layout array.
// Clicking a row triggers the same action the icon would in the bar.
function OverflowMenu({
  entries,
  onActivate,
  onClose,
}: {
  entries: Array<{ kind: 'item'; id: ToolbarItemId; visible: boolean }>
  onActivate: (id: ToolbarItemId) => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement | null>(null)
  // Click outside dismisses — but ignore clicks on the kebab button
  // itself (let its toggle handler close us instead).
  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        // The kebab button is the parent's previous sibling. We don't
        // have a direct ref to it, but the popover's parent is the
        // wrapper div — peek at it to see if click lands on the
        // toggle. Simpler: just close, and let the click-event on the
        // kebab re-open if needed (it won't because setOverflowOpen
        // is the toggle).
        onClose()
      }
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [onClose])

  return (
    <div
      ref={ref}
      style={{
        position: 'absolute',
        top: 'calc(100% + 6px)',
        right: 0,
        zIndex: 260,
        width: 240,
        maxHeight: 360,
        overflowY: 'auto',
        background: tokens.surface,
        border: `1px solid ${tokens.borderStrong}`,
        borderRadius: 8,
        boxShadow: '0 12px 32px rgba(0,0,0,0.55)',
        padding: 6,
      }}
    >
      <div
        style={{
          fontSize: 10,
          color: tokens.textDim,
          textTransform: 'uppercase',
          letterSpacing: 0.6,
          padding: '6px 8px 4px',
          fontWeight: 600,
        }}
      >
        Overflow · {entries.length} item{entries.length === 1 ? '' : 's'}
      </div>
      {entries.length === 0 ? (
        <div style={{ padding: 10, color: tokens.textDim, fontSize: 11.5 }}>
          Nothing in the overflow. Drag items off the bar in Settings → Toolbar.
        </div>
      ) : (
        entries.map((e) => (
          <button
            key={e.id}
            onClick={() => onActivate(e.id)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              width: '100%',
              padding: '7px 8px',
              background: 'transparent',
              border: 'none',
              borderRadius: 5,
              color: tokens.text,
              cursor: 'pointer',
              textAlign: 'left',
              fontSize: 12,
            }}
            onMouseEnter={(ev) => {
              ev.currentTarget.style.background = tokens.hover
            }}
            onMouseLeave={(ev) => {
              ev.currentTarget.style.background = 'transparent'
            }}
          >
            <span
              style={{
                width: 18,
                height: 18,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: tokens.textMuted,
              }}
            >
              <OverflowIcon id={e.id} />
            </span>
            <span>{TOOLBAR_OVERFLOW_LABELS[e.id]}</span>
          </button>
        ))
      )}
    </div>
  )
}

const TOOLBAR_OVERFLOW_LABELS: Record<ToolbarItemId, string> = {
  'active-views': 'Active visits',
  graph: 'Open graph',
  star: 'Star this page',
  userscripts: 'Userscripts',
  'extensions-list': 'Manage extensions',
  'extensions-menu': 'Extensions menu',
  downloads: 'Downloads',
  settings: 'Settings',
}

function OverflowIcon({ id }: { id: ToolbarItemId }) {
  const common = {
    width: 14,
    height: 14,
    viewBox: '0 0 24 24',
    fill: 'none' as const,
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  }
  switch (id) {
    case 'active-views':
      return (
        <svg {...common} strokeWidth={2.2}>
          <rect x="3" y="3" width="7" height="7" />
          <rect x="14" y="3" width="7" height="7" />
          <rect x="3" y="14" width="7" height="7" />
          <rect x="14" y="14" width="7" height="7" />
        </svg>
      )
    case 'graph':
      return (
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="currentColor"
          stroke="currentColor"
          strokeWidth={1}
        >
          <circle cx="6" cy="7" r="2" />
          <circle cx="18" cy="6" r="1.7" />
          <circle cx="20" cy="14" r="1.5" />
          <circle cx="13" cy="18" r="2" />
          <circle cx="5" cy="16" r="1.7" />
        </svg>
      )
    case 'star':
      return (
        <svg {...common} strokeWidth={1.8}>
          <path d="M12 2l3 7h7l-5.5 4.5L18 22l-6-4-6 4 1.5-8.5L2 9h7z" />
        </svg>
      )
    case 'userscripts':
      return (
        <svg {...common}>
          <polyline points="16 18 22 12 16 6" />
          <polyline points="8 6 2 12 8 18" />
        </svg>
      )
    case 'extensions-list':
      return (
        <svg {...common}>
          <rect x="3" y="5" width="6" height="6" rx="1" />
          <rect x="11" y="5" width="6" height="6" rx="1" />
          <rect x="3" y="13" width="6" height="6" rx="1" />
        </svg>
      )
    case 'extensions-menu':
      return (
        <svg {...common}>
          <path d="M19 11h-1V8a3 3 0 0 0-3-3h-3V4a2 2 0 1 0-4 0v1H5a2 2 0 0 0-2 2v3h1a2 2 0 1 1 0 4H3v3a2 2 0 0 0 2 2h3v-1a2 2 0 1 1 4 0v1h3a3 3 0 0 0 3-3v-3h1a2 2 0 1 0 0-4z" />
        </svg>
      )
    case 'downloads':
      return (
        <svg {...common}>
          <path d="M12 3v12" />
          <path d="M7 10l5 5 5-5" />
          <path d="M5 21h14" />
        </svg>
      )
    case 'settings':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="3" />
        </svg>
      )
  }
}

// Dispatcher for a single toolbar item — knows the JSX for each
// `ToolbarItemId` and applies the overlay-gating that USED to live
// inline. Pulled out so the customizable toolbar layout can iterate
// over saved entries without copy-pasting JSX for each one.
interface ToolbarItemProps {
  id: ToolbarItemId
  settingsPanelOpen: boolean
  anyOverlay: boolean
  activeViewsOpen: boolean
  graphPanelOpen: boolean
  downloadsPanelOpen: boolean
  extPopoverOpen: boolean
  userscriptsPopoverOpen: boolean
  currentStarred: boolean
  downloadActiveCount: number
  activeTabUrl: string | undefined
  hiddenExtIds: Set<string>
  setActiveViewsOpen: React.Dispatch<React.SetStateAction<boolean>>
  toggleGraphPanel: () => void
  toggleSettings: () => void
  setExtPopoverOpen: React.Dispatch<React.SetStateAction<boolean>>
  setHiddenExtIds: (ids: Set<string>) => void
  setFindPanelOpen: React.Dispatch<React.SetStateAction<boolean>>
  setDownloadsPanelOpen: React.Dispatch<React.SetStateAction<boolean>>
  setUserscriptsPopoverOpen: React.Dispatch<React.SetStateAction<boolean>>
  openSettingsTab: (tab: string) => void
  starToggle: (url: string | undefined) => Promise<{ ok: boolean; nowStarred: boolean }>
  showFlash: (msg: string) => void
}

function ToolbarItem(p: ToolbarItemProps) {
  switch (p.id) {
    case 'active-views':
      if (p.settingsPanelOpen) return null
      return (
        <ToolbarAction
          title={p.activeViewsOpen ? 'Close active views (Ctrl+E)' : 'Open active views (Ctrl+E)'}
          highlight={p.activeViewsOpen}
          onClick={() => p.setActiveViewsOpen((v) => !v)}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="3" y="3" width="7" height="7" />
            <rect x="14" y="3" width="7" height="7" />
            <rect x="3" y="14" width="7" height="7" />
            <rect x="14" y="14" width="7" height="7" />
          </svg>
        </ToolbarAction>
      )
    case 'graph':
      if (p.settingsPanelOpen) return null
      return (
        <ToolbarAction
          title={p.graphPanelOpen ? 'Close graph (Ctrl+G)' : 'Open graph view (Ctrl+G)'}
          highlight
          onClick={p.toggleGraphPanel}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="currentColor"
            stroke="currentColor"
            strokeWidth="1"
          >
            <circle cx="6" cy="7" r="2" />
            <circle cx="18" cy="6" r="1.7" />
            <circle cx="20" cy="14" r="1.5" />
            <circle cx="13" cy="18" r="2" />
            <circle cx="5" cy="16" r="1.7" />
            <line x1="6" y1="7" x2="18" y2="6" strokeWidth="1" opacity="0.55" />
            <line x1="18" y1="6" x2="20" y2="14" strokeWidth="1" opacity="0.55" />
            <line x1="20" y1="14" x2="13" y2="18" strokeWidth="1" opacity="0.55" />
            <line x1="13" y1="18" x2="5" y2="16" strokeWidth="1" opacity="0.55" />
            <line x1="5" y1="16" x2="6" y2="7" strokeWidth="1" opacity="0.55" />
          </svg>
        </ToolbarAction>
      )
    case 'star':
      if (p.anyOverlay) return null
      return (
        <ToolbarAction
          title={p.currentStarred ? 'Unstar (Ctrl+D)' : 'Star current page (Ctrl+D)'}
          highlight={p.currentStarred}
          onClick={async () => {
            const result = await p.starToggle(p.activeTabUrl)
            if (!result.ok) p.showFlash('not tracked yet')
            else p.showFlash(result.nowStarred ? '★ saved' : '☆ unsaved')
          }}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill={p.currentStarred ? 'currentColor' : 'none'}
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12 2l3 7h7l-5.5 4.5L18 22l-6-4-6 4 1.5-8.5L2 9h7z" />
          </svg>
        </ToolbarAction>
      )
    case 'userscripts':
      if (p.anyOverlay) return null
      return (
        <UserscriptIndicator
          url={p.activeTabUrl}
          onOpenUserscripts={() => p.openSettingsTab('userscripts')}
          open={p.userscriptsPopoverOpen}
          onOpenChange={p.setUserscriptsPopoverOpen}
        />
      )
    case 'extensions-list':
      if (p.anyOverlay) return null
      // @ts-expect-error - custom element from electron-chrome-extensions
      return <browser-action-list id="actions" alignment="bottom left"></browser-action-list>
    case 'extensions-menu':
      if (p.anyOverlay) return null
      return (
        <div style={{ position: 'relative' }}>
          <ToolbarAction
            title="Manage extensions"
            highlight={p.extPopoverOpen}
            onClick={() => p.setExtPopoverOpen((v) => !v)}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M19 11h-1V8a3 3 0 0 0-3-3h-3V4a2 2 0 1 0-4 0v1H5a2 2 0 0 0-2 2v3h1a2 2 0 1 1 0 4H3v3a2 2 0 0 0 2 2h3v-1a2 2 0 1 1 4 0v1h3a3 3 0 0 0 3-3v-3h1a2 2 0 1 0 0-4z" />
            </svg>
          </ToolbarAction>
          {p.extPopoverOpen && (
            <ExtensionsPopover
              hiddenIds={p.hiddenExtIds}
              onToggle={(id) => {
                const next = new Set(p.hiddenExtIds)
                if (next.has(id)) next.delete(id)
                else next.add(id)
                p.setHiddenExtIds(next)
              }}
              onClose={() => p.setExtPopoverOpen(false)}
            />
          )}
        </div>
      )
    case 'downloads':
      return (
        <ToolbarAction
          title={
            p.downloadsPanelOpen
              ? 'Close downloads (Ctrl+J)'
              : p.downloadActiveCount > 0
                ? `Downloads (Ctrl+J) — ${p.downloadActiveCount} in progress`
                : 'Downloads (Ctrl+J)'
          }
          highlight={p.downloadsPanelOpen}
          onClick={() => {
            p.setFindPanelOpen(false)
            p.setDownloadsPanelOpen((v) => !v)
          }}
        >
          <span style={{ position: 'relative', display: 'inline-flex' }}>
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 3v12" />
              <path d="M7 10l5 5 5-5" />
              <path d="M5 21h14" />
            </svg>
            {p.downloadActiveCount > 0 && (
              <span
                style={{
                  position: 'absolute',
                  top: -4,
                  right: -6,
                  minWidth: 12,
                  height: 12,
                  padding: '0 3px',
                  background: tokens.accent,
                  color: tokens.bg,
                  borderRadius: 999,
                  fontSize: 9,
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  lineHeight: 1,
                }}
              >
                {p.downloadActiveCount}
              </span>
            )}
          </span>
        </ToolbarAction>
      )
    case 'settings':
      return (
        <ToolbarAction
          title={p.settingsPanelOpen ? 'Close settings' : 'Settings'}
          highlight={p.settingsPanelOpen}
          onClick={p.toggleSettings}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </ToolbarAction>
      )
  }
}

// Small fuzzy-autocomplete input that lives inside the tag suggestion
// bar. The user can type to filter their existing tag library and
// apply with Enter, or type a brand-new name and Enter to create it.
// Substring match + usage-count ordering — fancy fuzzy ranking isn't
// worth it at <1000 tags.
function TagAddInput(props: {
  allTags: string[]
  disabled: boolean
  onAdd: (word: string) => void | Promise<void>
}) {
  const { allTags, disabled, onAdd } = props
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return allTags.slice(0, 8)
    return allTags.filter((t) => t.toLowerCase().includes(q)).slice(0, 8)
  }, [allTags, query])

  const exactMatch = useMemo(
    () => allTags.some((t) => t.toLowerCase() === query.trim().toLowerCase()),
    [allTags, query],
  )

  const apply = async (word: string) => {
    const clean = word.trim().toLowerCase()
    if (!clean) return
    await onAdd(clean)
    setQuery('')
    setOpen(false)
    setHighlight(0)
  }

  return (
    <div style={{ position: 'relative', flexShrink: 0 }}>
      <input
        ref={inputRef}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setOpen(true)
          setHighlight(0)
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          // Defer so a click on a suggestion fires before the menu closes.
          setTimeout(() => setOpen(false), 120)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setHighlight((h) => Math.min(matches.length - 1, h + 1))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setHighlight((h) => Math.max(0, h - 1))
          } else if (e.key === 'Enter') {
            e.preventDefault()
            const pick = matches[highlight] ?? query
            void apply(pick)
          } else if (e.key === 'Escape') {
            setQuery('')
            setOpen(false)
            inputRef.current?.blur()
          }
        }}
        placeholder={disabled ? '' : '+ tag…'}
        disabled={disabled}
        spellCheck={false}
        style={{
          width: 84,
          padding: '2px 7px',
          background: 'transparent',
          border: `1px dashed ${tokens.border}`,
          borderRadius: 999,
          color: tokens.text,
          fontSize: 11,
          outline: 'none',
          opacity: disabled ? 0.4 : 1,
        }}
      />
      {open && !disabled && (matches.length > 0 || query.trim().length > 0) && (
        <div
          style={{
            position: 'absolute',
            top: 'calc(100% + 4px)',
            left: 0,
            minWidth: 160,
            background: tokens.surface,
            border: `1px solid ${tokens.border}`,
            borderRadius: 6,
            boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
            zIndex: 50,
            padding: 4,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          {matches.map((name, idx) => (
            <button
              key={name}
              onMouseDown={(e) => {
                e.preventDefault()
                void apply(name)
              }}
              onMouseEnter={() => setHighlight(idx)}
              style={{
                textAlign: 'left',
                background: idx === highlight ? tokens.hover : 'transparent',
                border: 'none',
                color: tokens.text,
                padding: '4px 8px',
                borderRadius: 4,
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              {name}
            </button>
          ))}
          {query.trim().length > 0 && !exactMatch && (
            <button
              onMouseDown={(e) => {
                e.preventDefault()
                void apply(query)
              }}
              onMouseEnter={() => setHighlight(matches.length)}
              style={{
                textAlign: 'left',
                background: highlight === matches.length ? tokens.hover : 'transparent',
                border: 'none',
                color: tokens.accent,
                padding: '4px 8px',
                borderRadius: 4,
                fontSize: 11,
                cursor: 'pointer',
                borderTop: matches.length > 0 ? `1px solid ${tokens.border}` : undefined,
                marginTop: matches.length > 0 ? 2 : 0,
                paddingTop: matches.length > 0 ? 6 : 4,
              }}
            >
              ＋ create "{query.trim().toLowerCase()}"
            </button>
          )}
        </div>
      )}
    </div>
  )
}
