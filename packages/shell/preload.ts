import { contextBridge, ipcRenderer } from 'electron'
import { injectBrowserAction } from 'electron-chrome-extensions/browser-action'

// ----- Anti-automation-detection (runs on EVERY page incl. google.com) -----
// Google's "supported browser" check looks for several giveaways that an
// Electron embedding leaks. Patch them in main-world so login flows accept
// us as a regular Chrome instance. NOTE: the shell's webpack preload loader
// is JS-only — no TS annotations or casts allowed here.
;(function stealth() {
  if (location.protocol === 'chrome-extension:') return // chrome UI exempt
  try {
    // Electron sets navigator.webdriver = true. Real Chrome leaves it
    // undefined unless headless. Override on the prototype.
    Object.defineProperty(Navigator.prototype, 'webdriver', {
      get: () => undefined,
      configurable: true,
    })
  } catch (_e) {
    /* property may already be non-configurable */
  }
  try {
    // Make window.chrome.runtime / chrome.loadTimes / chrome.csi exist.
    // Google's detection probes these as a signal of "real Chrome".
    const w = window
    if (!w.chrome) w.chrome = {}
    const c = w.chrome
    if (!c.runtime) c.runtime = { id: undefined, sendMessage: () => {}, connect: () => {} }
    if (!c.loadTimes) c.loadTimes = () => ({})
    if (!c.csi) c.csi = () => ({})
  } catch (_e) {
    /* sandbox / iframe context — best effort */
  }
})()

// ----- Userscript GM_* bridge (every page incl. chrome UI for symmetry) ----
// Exposes window.__coolGM. The injected userscript wrapper calls these
// methods synchronously via ipcRenderer.sendSync so GM_getValue / GM_setValue
// behave like the Tampermonkey/Greasemonkey sync semantics that scripts
// expect. We back the storage with the existing kv table; main keys are
// `userscript:<scriptId>:<userKey>`.
;(function userscriptBridge() {
  if (location.protocol === 'chrome-extension:') return
  try {
    contextBridge.exposeInMainWorld('__coolGM', {
      getValueSync: (scriptId, key) => ipcRenderer.sendSync('cool:us-get', { scriptId, key }),
      setValueSync: (scriptId, key, value) =>
        ipcRenderer.sendSync('cool:us-set', { scriptId, key, value }),
      deleteValueSync: (scriptId, key) => ipcRenderer.sendSync('cool:us-del', { scriptId, key }),
      listValuesSync: (scriptId) => ipcRenderer.sendSync('cool:us-list', { scriptId }),
      // GM_xmlhttpRequest — async with onload / onerror callbacks. We
      // generate a request id per call and listen for ONE reply on a
      // dedicated channel. main does the actual net.request.
      xhr: (scriptId, opts, cb) => {
        const requestId = Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)
        const channel = 'cool:us-xhr-resp:' + requestId
        ipcRenderer.once(channel, (_e, payload) => {
          try {
            cb(payload.event, payload.response)
          } catch (err) {
            console.error('[__coolGM] xhr callback threw', err)
          }
        })
        ipcRenderer.send('cool:us-xhr', { scriptId, requestId, opts })
      },
      openInTab: (url, opts) => ipcRenderer.send('cool:us-open', { url, opts }),
      setClipboard: (text) => ipcRenderer.send('cool:us-clip', { text: String(text) }),
      notify: (opts) => ipcRenderer.send('cool:us-notify', opts),
    })
  } catch (_e) {
    /* contextBridge fails if context isolation off; ignore */
  }
})()

// ----- Ctrl/Cmd+click on a link → queue for later (instead of new tab) -----
// cool_browser has no traditional tabs, so Ctrl+click's "open in new tab"
// muscle memory is repurposed as "queue this for later." We catch it on
// document capture so page handlers can't preventDefault first. Plain clicks
// (no modifier) fall through to the page. Skip the chrome UI itself.
;(function queueOnCtrlClick() {
  if (location.protocol === 'chrome-extension:') return
  document.addEventListener(
    'click',
    (e) => {
      if (e.button !== 0) return
      if (!(e.ctrlKey || e.metaKey)) return
      if (e.shiftKey || e.altKey) return
      const target = e.target
      if (!target || !target.closest) return
      const a = target.closest('a[href]')
      if (!a) return
      const href = a.href
      if (!href) return
      if (href.startsWith('javascript:')) return
      if (href.startsWith('#') || href.startsWith(location.href + '#')) return
      e.preventDefault()
      e.stopImmediatePropagation()
      // Capture the anchor's visible text as a hint title — useful for
      // YouTube / SPA links where the page hasn't loaded yet and the
      // queue would otherwise show only the URL. textContent gets
      // trimmed and capped; if empty (image-only links), fall through
      // and the main process will keep title=null.
      const rawText = (a.textContent || '').replace(/\s+/g, ' ').trim()
      const text = rawText.slice(0, 200) || null
      ipcRenderer.send('cool:queue-link', { url: href, text })
    },
    true,
  )
})()

// Chrome UI extension page — wire extension APIs + cool-specific bridges.
if (
  location.protocol === 'chrome-extension:' &&
  (location.pathname === '/index.html' || location.pathname === '/webui.html')
) {
  injectBrowserAction()

  // Bridge so the chrome UI can ask main to reserve vertical space for
  // overlays (URL-bar dropdown). Without this, the page WebContentsView
  // layered above the chrome UI HTML occludes anything that extends below
  // the URL bar — see feedback memory on the layering model.
  const closeListeners = new Set()
  ipcRenderer.on('cool:close-dropdowns', () => {
    for (const cb of closeListeners) {
      try {
        cb()
      } catch (_e) {
        /* ignore listener errors */
      }
    }
  })

  contextBridge.exposeInMainWorld('coolUrlbar', {
    requestSpace: (height) => ipcRenderer.send('cool:urlbar-space', { height: Math.round(height) }),
    releaseSpace: () => ipcRenderer.send('cool:urlbar-space', { height: 0 }),
    // Dropdowns / popovers in the chrome UI subscribe to a global "close"
    // signal that main fires whenever the page WebContentsView gains focus
    // (clicked into) or Esc is pressed in the page. Without this, clicks /
    // Esc in the page are invisible to the chrome UI's own listeners.
    onCloseRequest: (cb) => {
      closeListeners.add(cb)
      return () => closeListeners.delete(cb)
    },
  })

  // Bridge for the corner-bubble pill in the chrome host. Opens/closes the
  // floating popover BrowserWindow and surfaces its open/closed lifecycle
  // back so the pill's highlight state stays in sync.
  const bubbleOpenedListeners = new Set()
  const bubbleClosedListeners = new Set()
  ipcRenderer.on('cool:bubble-popover-opened', () => {
    for (const cb of bubbleOpenedListeners) {
      try {
        cb()
      } catch (_e) {
        /* ignore */
      }
    }
  })
  ipcRenderer.on('cool:bubble-popover-closed', () => {
    for (const cb of bubbleClosedListeners) {
      try {
        cb()
      } catch (_e) {
        /* ignore */
      }
    }
  })
  contextBridge.exposeInMainWorld('coolBubble', {
    open: (rect) => ipcRenderer.send('cool:bubble-popover-open', rect),
    close: () => ipcRenderer.send('cool:bubble-popover-close'),
    onOpened: (cb) => {
      bubbleOpenedListeners.add(cb)
      return () => bubbleOpenedListeners.delete(cb)
    },
    onClosed: (cb) => {
      bubbleClosedListeners.add(cb)
      return () => bubbleClosedListeners.delete(cb)
    },
  })

  // Picture-in-Picture trigger. Click the speaker glyph in the active-
  // visits bubble → this IPC fires → main injects requestPictureInPicture()
  // into the active tab's webContents. Chromium supplies the floating
  // window UI (including the back-to-tab arrow). Returns { ok, reason? }
  // so the chrome can flash an error toast if no video was found.
  contextBridge.exposeInMainWorld('coolPip', {
    openActive: () => ipcRenderer.invoke('cool:pip-open'),
  })

  // Ctrl+F find-in-page panel bridge. Search returns the full match list
  // synchronously over IPC; jump scrolls + highlights the Nth match.
  const toggleFindListeners = new Set()
  ipcRenderer.on('cool:toggle-find', () => {
    for (const cb of toggleFindListeners) {
      try {
        cb()
      } catch (_e) {
        /* ignore */
      }
    }
  })
  contextBridge.exposeInMainWorld('coolFind', {
    search: (query) => ipcRenderer.invoke('cool:find-search', { query }),
    jump: (query, idx) => ipcRenderer.send('cool:find-jump', { query, idx }),
    clear: () => ipcRenderer.send('cool:find-clear'),
    setPanelWidth: (width) =>
      ipcRenderer.send('cool:find-panel-width', { width: Math.round(width) }),
    onToggle: (cb) => {
      toggleFindListeners.add(cb)
      return () => toggleFindListeners.delete(cb)
    },
  })

  // Command palette bridge — Ctrl+Shift+P intercepted in main, fired
  // here as `cool:toggle-command-palette`. Tiny surface, no actions
  // (those live entirely in the chrome side).
  const toggleCommandPaletteListeners = new Set()
  ipcRenderer.on('cool:toggle-command-palette', () => {
    for (const cb of toggleCommandPaletteListeners) {
      try {
        cb()
      } catch (_e) {
        /* ignore */
      }
    }
  })
  contextBridge.exposeInMainWorld('coolCommandPalette', {
    onToggle: (cb) => {
      toggleCommandPaletteListeners.add(cb)
      return () => toggleCommandPaletteListeners.delete(cb)
    },
  })

  // Downloads pane bridge. The DownloadManager in main owns the canonical
  // state; we listen for change pushes and re-fetch the full list on each
  // (the list is tiny — recent + active only, no historical archive).
  const toggleDownloadsListeners = new Set()
  const downloadsUpdateListeners = new Set()
  ipcRenderer.on('cool:toggle-downloads', () => {
    for (const cb of toggleDownloadsListeners) {
      try {
        cb()
      } catch (_e) {
        /* ignore */
      }
    }
  })
  ipcRenderer.on('cool:downloads-update', () => {
    for (const cb of downloadsUpdateListeners) {
      try {
        cb()
      } catch (_e) {
        /* ignore */
      }
    }
  })
  contextBridge.exposeInMainWorld('coolDownloads', {
    list: () => ipcRenderer.invoke('cool:downloads-list'),
    cancel: (id) => ipcRenderer.send('cool:downloads-cancel', { id }),
    open: (id) => ipcRenderer.send('cool:downloads-open', { id }),
    showInFolder: (id) => ipcRenderer.send('cool:downloads-show', { id }),
    clearCompleted: () => ipcRenderer.send('cool:downloads-clear'),
    onToggle: (cb) => {
      toggleDownloadsListeners.add(cb)
      return () => toggleDownloadsListeners.delete(cb)
    },
    onUpdate: (cb) => {
      downloadsUpdateListeners.add(cb)
      return () => downloadsUpdateListeners.delete(cb)
    },
  })
}

// The floating popover BrowserWindow loads the same chrome-extension URL
// with ?mode=popover; expose a tiny self-close bridge it can use.
if (
  location.protocol === 'chrome-extension:' &&
  new URLSearchParams(location.search).get('mode') === 'popover'
) {
  contextBridge.exposeInMainWorld('coolBubblePopover', {
    close: () => ipcRenderer.send('cool:bubble-popover-close'),
  })
}
