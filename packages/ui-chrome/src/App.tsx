import { useEffect, useMemo, useRef, useState } from 'react'
import { tokens } from './styles/tokens'
import { useChromeTabs } from './hooks/useChromeTabs'
import { useKeybindings } from './hooks/useKeybindings'
import { useStar } from './hooks/useStar'
import { useActivePageSuggestions } from './hooks/useActivePageSuggestions'
import { useAccent } from './hooks/useAccent'
import { ActiveVisitsBubble } from './chrome/ActiveVisitsBubble'
import { FindPanel } from './chrome/FindPanel'
import { DebugOverlay } from './chrome/DebugOverlay'
import { Urlbar } from './chrome/Urlbar'
import { NavButtons, ToolbarAction } from './chrome/NavButtons'
import { WindowControls } from './chrome/WindowControls'
import { GraphLensPicker, type GraphLens } from './chrome/GraphLensPicker'
import { ActiveViewsOverlay } from './chrome/ActiveViewsOverlay'
import { ExtensionsPopover } from './chrome/ExtensionsPopover'
import { UserscriptIndicator } from './chrome/UserscriptIndicator'
import { useHiddenExtensions } from './hooks/useHiddenExtensions'
import { buildGraphUrl, config } from './config'

export function App() {
  // Wires accent color from /settings → --cool-accent CSS var. Tokens
  // resolve through that var so every chrome surface picks it up live.
  useAccent()
  const { hidden: hiddenExtIds, setHidden: setHiddenExtIds } = useHiddenExtensions()
  const [extPopoverOpen, setExtPopoverOpen] = useState(false)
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
  const [debugOpen, setDebugOpen] = useState(false)
  // URL bar focus lifted from Urlbar component so the coalesced
  // requestSpace effect knows about it. Two separate space-reservation
  // effects fight and cause the page WebContentsView's bounds to thrash.
  const [urlbarFocused, setUrlbarFocused] = useState(false)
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
    return window.coolFind.onToggle(() => setFindPanelOpen((v) => !v))
  }, [])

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
  const suggestionsVisible =
    !graphPanelOpen && !pageSuggestions.dismissed && pageSuggestions.suggestions.length > 0
  useEffect(() => {
    if (!window.coolUrlbar) return
    const fullOverlay = graphPanelOpen || activeViewsOpen || settingsPanelOpen || urlbarFocused
    const overlayPx = fullOverlay ? Math.max(360, window.innerHeight - 64) : 0
    const suggestionsPx = suggestionsVisible ? 32 : 0
    const px = Math.max(overlayPx, suggestionsPx)
    if (px > 0) window.coolUrlbar.requestSpace(px)
    else window.coolUrlbar.releaseSpace()
    // No cleanup-then-rerun release — cleanup-time releaseSpace causes the
    // page view to flash visible between effect runs when any dep changes
    // even though the EFFECTIVE px is the same. Releases happen on the
    // effect's next run via the px=0 branch.
  }, [graphPanelOpen, activeViewsOpen, settingsPanelOpen, suggestionsVisible, urlbarFocused])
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
        {/* Other overlay buttons hide while Settings is open — Settings is a
            modal-ish full-window pane and you can't act on a tab/graph
            underneath it anyway. Re-appear when you close Settings. */}
        {!settingsPanelOpen && (
          <ToolbarAction
            title={activeViewsOpen ? 'Close active views (Ctrl+E)' : 'Open active views (Ctrl+E)'}
            highlight={activeViewsOpen}
            onClick={() => setActiveViewsOpen((v) => !v)}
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
        )}
        {!settingsPanelOpen && (
          <ToolbarAction
            title={graphPanelOpen ? 'Close graph (Ctrl+G)' : 'Open graph view (Ctrl+G)'}
            highlight
            onClick={toggleGraphPanel}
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
        )}
        {!anyOverlay && (
          <ToolbarAction
            title={currentStarred ? 'Unstar (Ctrl+D)' : 'Star current page (Ctrl+D)'}
            highlight={currentStarred}
            onClick={async () => {
              const result = await star.toggle(activeTab?.url)
              if (!result.ok) showFlash('not tracked yet')
              else showFlash(result.nowStarred ? '★ saved' : '☆ unsaved')
            }}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill={currentStarred ? 'currentColor' : 'none'}
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 2l3 7h7l-5.5 4.5L18 22l-6-4-6 4 1.5-8.5L2 9h7z" />
            </svg>
          </ToolbarAction>
        )}
        {!anyOverlay && (
          <>
            <UserscriptIndicator
              url={activeTab?.url}
              onOpenUserscripts={() => openSettingsTab('userscripts')}
            />
            {/* electron-chrome-extensions registers a <browser-action-list> custom element
                via the preload script. Render it inline; React passes through.
                useHiddenExtensions walks the shadow DOM and toggles display
                on individual action buttons by extension id. */}
            {/* @ts-expect-error - custom element from electron-chrome-extensions */}
            <browser-action-list id="actions" alignment="bottom left"></browser-action-list>
            <div style={{ position: 'relative' }}>
              <ToolbarAction
                title="Manage extensions"
                highlight={extPopoverOpen}
                onClick={() => setExtPopoverOpen((v) => !v)}
              >
                {/* puzzle-piece glyph */}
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
              {extPopoverOpen && (
                <ExtensionsPopover
                  hiddenIds={hiddenExtIds}
                  onToggle={(id) => {
                    const next = new Set(hiddenExtIds)
                    if (next.has(id)) next.delete(id)
                    else next.add(id)
                    setHiddenExtIds(next)
                  }}
                  onClose={() => setExtPopoverOpen(false)}
                />
              )}
            </div>
          </>
        )}
        <ToolbarAction
          title={settingsPanelOpen ? 'Close settings' : 'Settings'}
          highlight={settingsPanelOpen}
          onClick={toggleSettings}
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
      {debugOpen && <DebugOverlay onClose={() => setDebugOpen(false)} />}
      {!graphPanelOpen && !pageSuggestions.dismissed && pageSuggestions.suggestions.length > 0 && (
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
          <span style={{ flexShrink: 0, color: tokens.textDim, fontWeight: 600 }}>Suggest:</span>
          {pageSuggestions.suggestions.map((s) => (
            <button
              key={s.word}
              onClick={async () => {
                await pageSuggestions.addOne(s.word)
                showFlash(`tagged "${s.word}"`)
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
