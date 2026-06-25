const path = require('path')
const fs = require('fs')
const {
  app,
  session,
  BrowserWindow,
  Menu,
  MenuItem,
  dialog,
  ipcMain,
  net,
  clipboard,
  Notification,
} = require('electron')

const { Tabs } = require('./tabs')
const { Thumbnailer } = require('./thumbnails')
const { Scraper } = require('./scraper')
const { ElectronChromeExtensions } = require('electron-chrome-extensions')
const { setupMenu } = require('./menu')
const { buildChromeContextMenu } = require('electron-chrome-context-menu')
const { installChromeWebStore, loadAllExtensions } = require('electron-chrome-web-store')
const {
  Db,
  EventBus,
  ExclusionSet,
  DEFAULT_EXCLUSION_SEEDS,
  VisitRepo,
  VisitTracker,
  SessionSegmenter,
  ApiServer,
  maybeRecanonicalize,
  canonicalize,
  setUserCollapseHosts,
  UserscriptRepo,
  startUserscriptWatcher,
  buildRunListForUrl,
  wrapForExecution,
  SemanticIndexer,
  PeerStore,
  PairingManager,
  getDeviceId,
  getDeviceName,
  materializeUserscripts,
} = require('@cool/core')
const { SyncManager } = require('./sync-manager')
const { randomUUID } = require('node:crypto')

// ---- Theme color math (mirror of ui-chrome/src/hooks/useAccent.ts) ----
// Title bar overlay (OS-rendered minimize/max/close buttons on Windows)
// and the new-tab page live outside the React renderer that owns CSS
// vars — so the shell has to derive the same color ladder itself.
function _hexToRgb(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex || '')
  if (!m) return null
  const v = parseInt(m[1], 16)
  return { r: (v >> 16) & 0xff, g: (v >> 8) & 0xff, b: v & 0xff }
}
function _rgbToHsl(r, g, b) {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  let h = 0
  let s = 0
  const l = (max + min) / 2
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0)
    else if (max === gn) h = (bn - rn) / d + 2
    else h = (rn - gn) / d + 4
    h /= 6
  }
  return { h: h * 360, s: s * 100, l: l * 100 }
}
function _hslToHex(h, s, l) {
  const sn = Math.max(0, Math.min(100, s)) / 100
  const ln = Math.max(0, Math.min(100, l)) / 100
  const c = (1 - Math.abs(2 * ln - 1)) * sn
  const hp = (h % 360) / 60
  const x = c * (1 - Math.abs((hp % 2) - 1))
  let r = 0
  let g = 0
  let b = 0
  if (hp < 1) [r, g, b] = [c, x, 0]
  else if (hp < 2) [r, g, b] = [x, c, 0]
  else if (hp < 3) [r, g, b] = [0, c, x]
  else if (hp < 4) [r, g, b] = [0, x, c]
  else if (hp < 5) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  const m = ln - c / 2
  const to = (v) =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, '0')
  return '#' + to(r) + to(g) + to(b)
}

/** Inject a <style> tag into a webContents that maps cool's CSS
 *  variables to the current theme. Used for the new-tab placeholder
 *  page which is its own chrome-extension origin and doesn't share
 *  the main chrome's :root vars. */
function injectNewTabTheme(wc, colors) {
  const css = `
    :root {
      --cool-bg: ${colors.bg};
      --cool-surface: ${colors.surface};
      --cool-border: ${colors.border};
      --cool-border-strong: ${colors.borderStrong};
      --cool-hover: ${colors.hover};
      --cool-active: ${colors.active};
      --cool-text: ${colors.text};
      --cool-text-muted: ${colors.textMuted};
      --cool-text-dim: ${colors.textDim};
      --cool-text-faint: ${colors.textFaint};
    }
    html, body { background: ${colors.bg}; color: ${colors.textFaint}; }
  `
  try {
    wc.insertCSS(css)
  } catch (_e) {
    /* webContents may be torn down */
  }
}

/** Resolve the full color ladder from the user's stored surface_hue.
 *  Mirrors useAccent.applyTheme so the OS title bar + new-tab page
 *  use the same palette as the React chrome. */
function deriveThemeColors(surfaceHue) {
  const rgb = _hexToRgb(surfaceHue || '#20203a')
  if (!rgb) {
    return {
      bg: '#0d0d14',
      surface: '#141422',
      border: '#20203a',
      borderStrong: '#2c2c52',
      hover: '#1c1c33',
      active: '#26264d',
      text: '#d8d8e6',
      textMuted: '#a0a0c0',
      textDim: '#7a7a99',
      textFaint: '#5a5a8a',
    }
  }
  const { h, s, l } = _rgbToHsl(rgb.r, rgb.g, rgb.b)
  const sat = 12
  return {
    bg: _hslToHex(h, s, Math.max(3, l - 13)),
    surface: _hslToHex(h, s, Math.max(4, l - 7)),
    border: surfaceHue || '#20203a',
    borderStrong: _hslToHex(h, s, l + 6),
    hover: _hslToHex(h, s, Math.max(4, l - 3)),
    active: _hslToHex(h, s, l + 10),
    text: _hslToHex(h, sat, 88),
    textMuted: _hslToHex(h, sat, 70),
    textDim: _hslToHex(h, sat, 54),
    textFaint: _hslToHex(h, sat, 45),
  }
}

// Drop the "AutomationControlled" Blink feature so Chromium's bot-detection
// signal isn't set in navigator.webdriver / etc. Must be applied BEFORE the
// app's ready event, hence the module-top placement. Google's sign-in flow
// otherwise blocks us with "Sign in with a supported browser".
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled')

// Identify the app as "cool" rather than the default "Electron". Affects:
//   - app.getName() everywhere
//   - userData directory name (%APPDATA%/cool/)
//   - taskbar grouping on Windows (via setAppUserModelId below)
//   - notifications "from" name
// Must run before the first BrowserWindow is created so the userData path
// is locked in correctly.
app.setName('cool')
if (process.platform === 'win32') {
  // Windows taskbar uses this to decide which icon to show and which entries
  // to group together. Without it, dev runs of electron.exe inherit the
  // atom-logo grouping with any other Electron app on the machine.
  app.setAppUserModelId('com.cool.browser')
}

function truncateForLabel(s, max) {
  if (s.length <= max) return s
  return s.slice(0, max).trim() + '…'
}

// cool_browser uses "visit" vocabulary everywhere; never "tab". This labels
// object replaces electron-chrome-context-menu's defaults wholesale (it does
// NOT deep-merge), so every key must be present.
const COOL_CONTEXT_LABELS = {
  openInNewTab: (type) => (type === 'link' ? 'Visit site' : `Visit ${type}`),
  openInNewWindow: (type) =>
    type === 'link' ? 'Visit site in new window' : `Visit ${type} in new window`,
  copyAddress: (type) => (type === 'link' ? 'Copy link' : `Copy ${type} address`),
  undo: 'Undo',
  redo: 'Redo',
  cut: 'Cut',
  copy: 'Copy',
  delete: 'Delete',
  paste: 'Paste',
  selectAll: 'Select all',
  back: 'Back',
  forward: 'Forward',
  reload: 'Reload',
  inspect: 'Inspect element',
  addToDictionary: 'Add to dictionary',
  exitFullScreen: 'Exit full screen',
  emoji: 'Emoji',
}

// https://www.electronforge.io/config/plugins/webpack#main-process-code
const SHELL_ROOT_DIR = path.join(__dirname, '../../')
const ROOT_DIR = path.join(__dirname, '../../../../')

// Surfaced via /status -> About page so the user can verify Mac and Windows
// are running the same build. App version is the shell's semver; commit is
// the live git head (dev only — packaged builds have no .git, value stays
// null and About shows "unknown").
const APP_VERSION = (() => {
  try {
    return require('../../package.json').version
  } catch {
    return null
  }
})()
const APP_COMMIT = (() => {
  try {
    const { execSync } = require('node:child_process')
    const opts = { cwd: ROOT_DIR, stdio: ['ignore', 'pipe', 'ignore'], timeout: 1500 }
    const hash = execSync('git rev-parse --short HEAD', opts).toString().trim()
    const date = execSync('git log -1 --format=%cI', opts).toString().trim()
    return hash && date ? { hash, date } : null
  } catch {
    return null
  }
})()
// Windows handles .ico better in taskbar/alt-tab/title bar — .png renders
// at one size and gets blurry when scaled. Prefer .ico on Win32, fall back
// to .png on other platforms (macOS/Linux).
const ICON_EXT = process.platform === 'win32' ? 'ico' : 'png'

// app.isPackaged is computed by Electron as `!process.defaultApp`, and
// `defaultApp` is only set when the launcher binary basename matches
// "electron". We rebrand the dev binary as cool.exe so external apps
// (Task Manager, winri, desk_deck) see a friendly name -- which has the
// side effect of making app.isPackaged return TRUE in dev. Fall back
// to a structural check: in dev, the source tree at
// SHELL_ROOT_DIR/browser/ui exists with an index.html; packaged builds
// don't have that path. Cheaper than trusting Electron's heuristic and
// survives any future binary renames.
const fsBoot = require('node:fs')
function pickPath(devPath, packagedPath) {
  try {
    return fsBoot.existsSync(devPath) ? devPath : packagedPath
  } catch {
    return packagedPath
  }
}
const PATHS = {
  WEBUI: pickPath(
    path.resolve(SHELL_ROOT_DIR, 'browser', 'ui'),
    path.resolve(process.resourcesPath, 'ui'),
  ),
  PRELOAD: path.join(__dirname, '../renderer/browser/preload.js'),
  LOCAL_EXTENSIONS: path.join(ROOT_DIR, 'extensions'),
  ICON: pickPath(
    path.resolve(ROOT_DIR, 'build', `icon.${ICON_EXT}`),
    path.resolve(process.resourcesPath, `icon.${ICON_EXT}`),
  ),
}

let webuiExtensionId

const getParentWindowOfTab = (tab) => {
  switch (tab.getType()) {
    case 'window':
      return BrowserWindow.fromWebContents(tab)
    case 'browserView':
    case 'webview':
      return tab.getOwnerBrowserWindow()
    case 'backgroundPage':
      return BrowserWindow.getFocusedWindow()
    default:
      throw new Error(`Unable to find parent window of '${tab.getType()}'`)
  }
}

// Session-only download tracker. Subscribes to the default session's
// will-download event, keeps an in-memory map of active + recently
// completed downloads, and pushes change notifications over IPC so the
// chrome's DownloadsPanel can re-fetch. No DB; clears on app restart.
/**
 * Built-in EasyList+EasyPrivacy ad blocker wrapping
 * @ghostery/adblocker-electron. Caches the parsed filter engine to
 * disk so subsequent launches don't refetch ~10MB of lists. Supports
 * a runtime allowlist (host substring match), maintains aggregate
 * block counts in kv, and tracks top blocked tracker domains in
 * memory for the Settings stats panel.
 */
/**
 * Filter list URLs. The cookie banner ones are gated on the
 * `cookie_banner_killer` setting; flipping it rebuilds the engine
 * with a different set so the user gets exactly what they asked for.
 */
const ADBLOCK_LISTS_CORE = [
  'https://easylist.to/easylist/easylist.txt',
  'https://easylist.to/easylist/easyprivacy.txt',
]
const ADBLOCK_LISTS_COOKIES = [
  'https://www.i-dont-care-about-cookies.eu/abp/',
  'https://secure.fanboy.co.nz/fanboy-cookiemonster.txt',
]

class AdBlocker {
  constructor({ db, cacheDir }) {
    this.db = db
    this.cacheDir = cacheDir
    this.blocker = null
    this.session = null
    this.enabled = false
    this.includeCookies = true
    this.allowlist = new Set()
    // In-memory counters; flushed to kv periodically.
    this.sessionBlocked = 0
    this.lifetimeBlocked = this._readKvInt('ad_block_total')
    this.topDomains = new Map() // host → count
    this._flushTimer = null
  }

  _readKvInt(key) {
    try {
      const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get('settings:' + key)
      const n = row ? Number(row.value) : 0
      return Number.isFinite(n) ? n : 0
    } catch {
      return 0
    }
  }

  _writeKv(key, value) {
    try {
      this.db
        .prepare(
          `INSERT INTO kv (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        )
        .run('settings:' + key, String(value))
    } catch (e) {
      console.warn('[cool/adblock] kv write failed', e)
    }
  }

  async ensureEngine(includeCookies) {
    if (this.blocker && this.includeCookies === includeCookies) return this.blocker
    // Dynamic require so a fresh launch doesn't pay the parse cost
    // before we know the user has the blocker enabled.
    const { ElectronBlocker } = require('@ghostery/adblocker-electron')
    const lists = [...ADBLOCK_LISTS_CORE]
    if (includeCookies) lists.push(...ADBLOCK_LISTS_COOKIES)
    // Cache key differs per list set so toggling cookie killer
    // doesn't serve a stale engine. Reusing the same on-disk file
    // would re-load whatever was cached last regardless of config.
    const cachePath = path.join(
      this.cacheDir,
      includeCookies ? 'adblock-engine-cookies.bin' : 'adblock-engine.bin',
    )
    console.log(
      '[cool/adblock] loading engine (lists:',
      lists.length,
      includeCookies ? '+cookies' : '',
      'cache:',
      cachePath,
      ')',
    )
    this.blocker = await ElectronBlocker.fromLists(
      // Electron 37 ships node 20 → global fetch is available.
      // The library accepts any fetch-compatible function.
      (url, options) => fetch(url, options),
      lists,
      {},
      {
        path: cachePath,
        read: async (p) => {
          try {
            return await fs.promises.readFile(p)
          } catch {
            return null
          }
        },
        write: async (p, buf) => fs.promises.writeFile(p, buf),
      },
    )
    this.includeCookies = includeCookies
    // Wrap onBeforeRequest to count blocks + apply allowlist.
    const baseBefore = this.blocker.onBeforeRequest.bind(this.blocker)
    this.blocker.onBeforeRequest = (details, callback) => {
      // Allowlist short-circuit: if any host substring is in allowlist,
      // skip blocking entirely. We compare against both initiator and
      // the destination so allowlisting youtube.com also frees its
      // ad subdomains.
      if (this.allowlist.size > 0 && this._isAllowlisted(details)) {
        callback({})
        return
      }
      baseBefore(details, (result) => {
        if (result && (result.cancel || result.redirectURL)) {
          this._recordBlock(details.url)
        }
        callback(result)
      })
    }
    return this.blocker
  }

  _isAllowlisted(details) {
    try {
      const initiator = details.initiator || details.referrer || ''
      const target = details.url || ''
      const initHost = initiator ? new URL(initiator).hostname.toLowerCase() : ''
      const targetHost = target ? new URL(target).hostname.toLowerCase() : ''
      for (const host of this.allowlist) {
        if (initHost.endsWith(host) || targetHost.endsWith(host)) return true
      }
    } catch {
      /* malformed URL */
    }
    return false
  }

  _recordBlock(url) {
    this.sessionBlocked++
    this.lifetimeBlocked++
    try {
      const host = new URL(url).hostname.toLowerCase()
      this.topDomains.set(host, (this.topDomains.get(host) ?? 0) + 1)
    } catch {
      /* ignore */
    }
    // Debounced kv flush so we don't write on every request.
    if (!this._flushTimer) {
      this._flushTimer = setTimeout(() => {
        this._flushTimer = null
        this._writeKv('ad_block_total', this.lifetimeBlocked)
      }, 5000)
    }
  }

  async enable(session, includeCookies) {
    this.session = session
    // Already enabled with the same config — no-op.
    if (this.enabled && this.blocker && this.includeCookies === includeCookies) return
    // Already enabled but the cookie toggle flipped — tear down before
    // rebuilding so we don't end up with two webRequest hooks.
    if (this.enabled && this.blocker && this.session) {
      this.blocker.disableBlockingInSession(this.session)
      this.enabled = false
      this.blocker = null
    }
    await this.ensureEngine(includeCookies)
    this.blocker.enableBlockingInSession(session)
    this.enabled = true
    if (this._readKvInt('ad_block_since') === 0) {
      this._writeKv('ad_block_since', Date.now())
    }
    console.log('[cool/adblock] enabled')
  }

  disable() {
    if (!this.enabled || !this.blocker || !this.session) return
    this.blocker.disableBlockingInSession(this.session)
    this.enabled = false
    console.log('[cool/adblock] disabled')
  }

  setAllowlist(hosts) {
    this.allowlist = new Set(hosts.map((h) => h.trim().toLowerCase()).filter(Boolean))
  }

  getStats() {
    // Top 10 by count.
    const top = Array.from(this.topDomains.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([host, count]) => ({ host, count }))
    return {
      enabled: this.enabled,
      lifetimeBlocked: this.lifetimeBlocked,
      sessionBlocked: this.sessionBlocked,
      since: this._readKvInt('ad_block_since'),
      topDomains: top,
    }
  }
}

class DownloadManager {
  constructor() {
    this.entries = new Map() // id -> entry
    this.items = new Map() // id -> Electron DownloadItem (for cancel/etc)
    this._nextId = 1
    this._lastBroadcast = 0
    this._broadcastTimer = null
    this._saveDir = '' // when non-empty + skipDialog, auto-save here
    this._skipDialog = false
  }

  setSavePolicy({ dir, skipDialog }) {
    this._saveDir = typeof dir === 'string' ? dir : ''
    this._skipDialog = !!skipDialog
  }

  // Pick a destination path inside saveDir that doesn't already exist,
  // adding " (1)", " (2)" suffixes if needed. Keeps the extension intact.
  _uniqueSavePath(saveDir, filename) {
    const p = path.join(saveDir, filename)
    if (!fs.existsSync(p)) return p
    const ext = path.extname(filename)
    const base = path.basename(filename, ext)
    for (let i = 1; i < 1000; i++) {
      const candidate = path.join(saveDir, `${base} (${i})${ext}`)
      if (!fs.existsSync(candidate)) return candidate
    }
    return p // give up uniquification; Electron will overwrite
  }

  attach(electronSession) {
    electronSession.on('will-download', (_event, item, webContents) => {
      const id = String(this._nextId++)

      // Auto-save mode: set the save path BEFORE Electron checks whether
      // to prompt. Once setSavePath is called with a non-empty value, no
      // dialog appears. We also ensure the target dir exists and avoid
      // overwriting existing files with the same name.
      if (this._skipDialog && this._saveDir) {
        try {
          if (!fs.existsSync(this._saveDir)) {
            fs.mkdirSync(this._saveDir, { recursive: true })
          }
          const target = this._uniqueSavePath(this._saveDir, item.getFilename())
          item.setSavePath(target)
        } catch (e) {
          console.warn('[cool/downloads] auto-save setup failed; falling back to dialog', e)
        }
      }
      const entry = {
        id,
        filename: item.getFilename(),
        savePath: item.getSavePath() || '',
        url: item.getURL(),
        sourceUrl: webContents?.getURL?.() || null,
        totalBytes: item.getTotalBytes(),
        receivedBytes: item.getReceivedBytes(),
        state: 'progressing', // progressing | completed | cancelled | interrupted
        startedAt: Date.now(),
        endedAt: null,
      }
      this.entries.set(id, entry)
      this.items.set(id, item)
      this.broadcast(true)

      item.on('updated', (_e, state) => {
        const e2 = this.entries.get(id)
        if (!e2) return
        e2.receivedBytes = item.getReceivedBytes()
        e2.totalBytes = item.getTotalBytes()
        // savePath isn't known until after the user accepts the prompt
        // (or Electron picks one) — refresh it on every update.
        if (!e2.savePath) e2.savePath = item.getSavePath() || ''
        e2.state = state === 'interrupted' ? 'interrupted' : 'progressing'
        this.broadcast(false)
      })
      item.once('done', (_e, state) => {
        const e2 = this.entries.get(id)
        if (!e2) return
        e2.state = state // 'completed' | 'cancelled' | 'interrupted'
        e2.endedAt = Date.now()
        e2.savePath = item.getSavePath() || e2.savePath
        e2.receivedBytes = item.getReceivedBytes()
        e2.totalBytes = item.getTotalBytes() || e2.receivedBytes
        this.items.delete(id) // can't act on it anymore
        this.broadcast(true)
      })
    })
  }

  list() {
    // Newest first; active sorted above completed by callers if desired.
    return Array.from(this.entries.values()).sort((a, b) => b.startedAt - a.startedAt)
  }

  cancel(id) {
    const item = this.items.get(id)
    if (item) {
      try {
        item.cancel()
      } catch (_e) {
        /* already done */
      }
    }
  }

  openFile(id) {
    const e = this.entries.get(id)
    if (!e || e.state !== 'completed' || !e.savePath) return
    try {
      require('electron').shell.openPath(e.savePath)
    } catch (_e) {
      /* ignore */
    }
  }

  showInFolder(id) {
    const e = this.entries.get(id)
    if (!e || !e.savePath) return
    try {
      require('electron').shell.showItemInFolder(e.savePath)
    } catch (_e) {
      /* ignore */
    }
  }

  clearCompleted() {
    for (const [id, e] of this.entries) {
      if (e.state !== 'progressing') this.entries.delete(id)
    }
    this.broadcast(true)
  }

  // Coalesce progress chatter — flush at most every 250ms. `immediate`
  // forces a same-tick broadcast for state changes (start / done /
  // clear) so the UI updates without lag.
  broadcast(immediate) {
    const now = Date.now()
    const send = () => {
      this._lastBroadcast = Date.now()
      this._broadcastTimer = null
      for (const w of BrowserWindow.getAllWindows()) {
        try {
          w.webContents.send('cool:downloads-update')
        } catch (_e) {
          /* window gone */
        }
      }
    }
    if (immediate) {
      if (this._broadcastTimer) {
        clearTimeout(this._broadcastTimer)
        this._broadcastTimer = null
      }
      send()
      return
    }
    if (this._broadcastTimer) return
    const wait = Math.max(0, 250 - (now - this._lastBroadcast))
    this._broadcastTimer = setTimeout(send, wait)
  }
}

class TabbedBrowserWindow {
  constructor(options) {
    this.session = options.session || session.defaultSession
    this.extensions = options.extensions
    this.tracker = options.tracker
    this.thumbnailer = options.thumbnailer
    this.scraper = options.scraper
    this.bus = options.bus
    this.pendingSpawnParents = options.pendingSpawnParents
    this.isIncognito = !!options.isIncognito

    // Can't inheret BrowserWindow
    // https://github.com/electron/electron/issues/23#issuecomment-19613241
    this.window = new BrowserWindow(options.window)
    this.id = this.window.id
    this.webContents = this.window.webContents

    // Inject the API base + token into the chrome UI via URL query string so
    // ui-chrome can authenticate calls and construct the graph URL on Ctrl+G
    // without a separate IPC handshake.
    const params = new URLSearchParams()
    if (options.apiBase) params.set('api', options.apiBase)
    if (options.apiToken) params.set('token', options.apiToken)
    if (options.graphBase) params.set('graph', options.graphBase)
    if (this.isIncognito) params.set('incognito', '1')
    const qs = params.toString()
    const webuiUrl = `chrome-extension://${webuiExtensionId}/index.html${qs ? '?' + qs : ''}`
    // Stash on the BrowserWindow so spawned popups (e.g. the bubble popover)
    // can read the same credentials without re-parsing the chrome URL.
    this.window.coolApiBase = options.apiBase || null
    this.window.coolApiToken = options.apiToken || null
    this.webContents.loadURL(webuiUrl)

    this.tabs = new Tabs(this.window)

    // Defensive: upstream Tabs.select runs `this.selected.hide()` which
    // calls `this.window.off(...)` on the previously-selected Tab. If
    // some code path leaves `this.selected` pointing at a Tab whose
    // .window was already nulled by Tab.destroy(), that hide() throws
    // "Cannot read properties of undefined (reading 'off')". The throw
    // propagates out of tabs.create() and openVisit never reaches its
    // own loadURL — leaving the new tab stuck on the placeholder
    // newtab. Clear the stale selected before delegating.
    const origSelect = this.tabs.select.bind(this.tabs)
    this.tabs.select = (tabId) => {
      const sel = this.tabs.selected
      if (sel && (sel.destroyed || !sel.window)) {
        this.tabs.selected = undefined
      }
      return origSelect(tabId)
    }

    // Defensive: upstream Tabs.remove splices the tab out of tabList
    // BEFORE calling tab.destroy() and BEFORE emitting 'tab-destroyed'.
    // If tab.destroy() throws (e.g. hide() on a destroyed view), the
    // tabList is permanently mutated but the 'tab-destroyed' event
    // never fires — so the tracker never closes the visit and the
    // popover keeps showing a phantom row. Synthesise the event so
    // downstream cleanup runs even when the destroy path explodes.
    const origRemove = this.tabs.remove.bind(this.tabs)
    this.tabs.remove = (tabId) => {
      try {
        return origRemove(tabId)
      } catch (e) {
        console.warn(
          '[cool/dbg] tabs.remove threw — synthesising tab-destroyed for id=',
          tabId,
          e?.message || e,
        )
        // Best-effort cleanup. Sanitise tabList of any destroyed-but-
        // stuck zombies the throw might have left behind.
        this.tabs.tabList = this.tabs.tabList.filter((t) => !t.destroyed && t.window)
        if (this.tabs.selected && (this.tabs.selected.destroyed || !this.tabs.selected.window)) {
          this.tabs.selected = undefined
        }
        // Promote any remaining tab to selected so we don't end up with
        // no visible tab; if none, the destroy-window branch in upstream
        // would have fired, but we skipped that. Spawn a placeholder.
        if (!this.tabs.selected && this.tabs.tabList.length > 0) {
          try {
            origSelect(this.tabs.tabList[0].id)
          } catch (_e) {
            /* ignore */
          }
        }
        // Synthetic event so the tracker closes the visit and listeners
        // (popover) refresh. Pass a minimal tab shape — handlers should
        // tolerate missing webContents.
        this.tabs.emit('tab-destroyed', { id: tabId, destroyed: true })
      }
    }

    const self = this
    let lastFocusedWcId = null

    this.tabs.on('tab-created', function onTabCreated(tab) {
      const callerStack = new Error('').stack
        ?.split('\n')
        .slice(2, 7)
        .map((s) => s.trim())
        .filter((s) => !s.includes('node:internal'))
        .join(' <- ')
      console.log(
        '[cool/dbg] tab-created id=',
        tab.id,
        'tabList.length=',
        self.tabs.tabList.length,
        'from:',
        callerStack,
      )
      // Wrap tab.loadURL synchronously so any explicit loadURL after this
      // point is observable.
      const origLoadURL = tab.loadURL.bind(tab)
      tab.loadURL = function (url) {
        tab._coolHasExplicitLoad = true
        console.log('[cool/dbg] tab.loadURL called id=', tab.id, 'url=', url)
        return origLoadURL(url)
      }
      setImmediate(() => {
        if (tab.destroyed) return
        if (tab._coolHasExplicitLoad) {
          console.log('[cool/dbg] tab-created setImmediate id=', tab.id, 'SKIP (explicit load)')
          return
        }
        const wc = tab.webContents
        if (!wc || wc.isDestroyed()) return
        console.log('[cool/dbg] tab-created setImmediate id=', tab.id, 'loading newtab placeholder')
        origLoadURL(options.urls.newtab)
      })

      // Each attach is wrapped — if any of them throws, the EventEmitter
      // synchronously rethrows out of `.emit('tab-created', tab)` and the
      // rest of Tabs.create (including `this.select(tab.id)`) never runs.
      // That manifests as the tab being created but never selected and
      // never having its caller's loadURL called.
      try {
        self.extensions.addTab(tab.webContents, tab.window)
      } catch (e) {
        console.warn('[cool/dbg] extensions.addTab threw for id=', tab.id, e?.message || e)
      }

      // Theme-paint the new-tab placeholder. The page is its own
      // chrome-extension origin and doesn't share the main chrome's
      // CSS vars, so the shell injects them on every load.
      try {
        const repaint = () => {
          const url = tab.webContents.getURL?.() || ''
          if (!url.includes('/new-tab.html')) return
          injectNewTabTheme(tab.webContents, Browser.instance._currentThemeColors())
        }
        tab.webContents.on('did-finish-load', repaint)
        tab.webContents.on('did-navigate', repaint)
      } catch (e) {
        console.warn('[cool/theme] new-tab inject wire failed', e?.message || e)
      }

      if (self.tracker) {
        try {
          const wcId = tab.webContents.id
          const pending = self.pendingSpawnParents.get(wcId) ?? null
          self.pendingSpawnParents.delete(wcId)
          const parentVisitId = typeof pending === 'string' ? pending : (pending?.visitId ?? null)
          const parentKind = typeof pending === 'object' && pending ? pending.kind : 'spawn'
          self.tracker.attachTab(tab.webContents, {
            parentVisitId,
            parentKind,
            isIncognito: self.isIncognito,
            initialTrigger: parentVisitId ? parentKind : 'other',
            windowId: self.id,
          })
        } catch (e) {
          console.warn('[cool/dbg] tracker.attachTab threw for id=', tab.id, e?.message || e)
        }
      }
      try {
        self.thumbnailer?.attachTab(tab.webContents)
      } catch (e) {
        console.warn('[cool/dbg] thumbnailer.attachTab threw for id=', tab.id, e?.message || e)
      }
      try {
        self.scraper?.attachTab(tab.webContents)
      } catch (e) {
        console.warn('[cool/dbg] scraper.attachTab threw for id=', tab.id, e?.message || e)
      }

      // Audio-state broadcast. Electron fires media-started-playing /
      // media-paused on the webContents whenever an <audio>/<video>
      // element transitions to/from currently-audible (volume > 0,
      // not muted, actually emitting samples). We map back to pageId
      // via the tracker and emit on the bus so any UI surface — graph
      // overlay, chrome corner bubble, future agents — can render an
      // indicator without having to plumb chrome.tabs into its world.
      // No teardown needed: listeners die with webContents.
      try {
        const emitAudio = (audible) => {
          if (!self.tracker || !self.bus) return
          const pageId = self.tracker.currentPageId(tab.webContents.id)
          if (!pageId) return
          self.bus.emit({ type: 'audio.changed', pageId, audible, at: Date.now() })
        }
        tab.webContents.on('media-started-playing', () => emitAudio(true))
        tab.webContents.on('media-paused', () => emitAudio(false))
      } catch (e) {
        console.warn('[cool/audio] wire failed for id=', tab.id, e?.message || e)
      }
    })

    // Helper used here and on page-title-updated below: stamps the
    // BrowserWindow's OS title with "<page title> — cool" so the
    // window's titlebar / taskbar entry shows what the user is
    // actually looking at instead of just "cool". Empty page titles
    // fall back to hostname / URL.
    //
    // When `coolTitleSuppressed` is true (set by the urlbar-space IPC
    // while the graph overlay is open), we collapse the title down to
    // just "cool" so the user's window chrome doesn't keep advertising
    // the page they navigated AWAY from while they're browsing the
    // graph. The page-title-updated listener still fires; we just
    // ignore the page title until the overlay closes.
    const updateWindowTitle = (tab) => {
      try {
        if (self.window.coolTitleSuppressed) {
          self.window.setTitle('cool')
          return
        }
        if (!tab || !tab.webContents || tab.webContents.isDestroyed?.()) return
        const pageTitle = (tab.webContents.getTitle() || '').trim()
        const url = tab.webContents.getURL() || ''
        let fallback = ''
        try {
          fallback = new URL(url).hostname || url
        } catch {
          fallback = url
        }
        const display = pageTitle || fallback || 'cool'
        self.window.setTitle(display === 'cool' ? 'cool' : `${display} — cool`)
      } catch (e) {
        console.warn('[cool/title] setTitle failed', e?.message || e)
      }
    }
    // Expose so Browser.initIpc can re-stamp the title when the graph
    // overlay opens / closes without re-implementing the lookup logic.
    self._restampWindowTitle = () => updateWindowTitle(self.tabs.selected)

    this.tabs.on('tab-selected', function onTabSelected(tab) {
      console.log(
        '[cool/dbg] tab-selected id=',
        tab.id,
        'extra=',
        self.window.coolExtraTopOffset || 0,
      )
      self.extensions.selectTab(tab.webContents)
      updateWindowTitle(tab)
      // Wire page-title-updated on this tab so a delayed title (SPAs,
      // YouTube, etc.) keeps the window title in sync. attachOnce
      // guard prevents duplicate listeners across re-selects.
      if (!tab._coolTitleWired) {
        tab._coolTitleWired = true
        tab.webContents.on('page-title-updated', () => {
          if (self.tabs.selected === tab) updateWindowTitle(tab)
        })
        tab.webContents.on('did-navigate', () => {
          if (self.tabs.selected === tab) updateWindowTitle(tab)
        })
      }

      if (self.tracker) {
        if (lastFocusedWcId != null && lastFocusedWcId !== tab.webContents.id) {
          self.tracker.blurTab(lastFocusedWcId)
        }
        self.tracker.focusTab(tab.webContents.id)
        lastFocusedWcId = tab.webContents.id
      }
      if (self.thumbnailer) {
        // Pause capture on previously-selected tab, resume on the new one.
        self.thumbnailer.onFocus(tab.webContents)
      }
      // Re-apply this window's currently-reserved extra offsets to the new
      // tab. Without this, a tab swap while the graph overlay (or find
      // panel) is open would let the new tab paint OVER the chrome HTML,
      // because setExtraTopOffset only ever wrote to the previously-
      // selected tab.
      if (typeof tab.setExtraTopOffset === 'function') {
        tab.setExtraTopOffset(self.window.coolExtraTopOffset || 0)
      }
      if (typeof tab.setExtraRightInset === 'function') {
        tab.setExtraRightInset(self.window.coolExtraRightInset || 0)
      }
    })

    this.tabs.on('tab-destroyed', function onTabDestroyedDbg(tab) {
      console.log(
        '[cool/dbg] tab-destroyed id=',
        tab.id,
        'tabList.length=',
        self.tabs.tabList.length,
      )
    })
    this.tabs.on('tab-destroyed', function onTabDestroyed(tab) {
      // Upstream Tabs.remove calls tab.destroy() BEFORE emitting
      // 'tab-destroyed', and Tab.destroy() nulls out tab.webContents. So
      // by the time we get here, tab.webContents is undefined. We MUST
      // detach by the stable tab.id (the wcId is captured into tab.id in
      // the Tab constructor and never cleared). Without this, the tracker
      // never closes the visit row — /visits/active keeps returning it as
      // active, findVisitTab fails for any later close, the popover stays
      // stale, and clicks 404 silently.
      if (self.tracker && typeof tab.id === 'number') {
        self.tracker.detachTab(tab.id)
      }
    })

    this.window.on('blur', () => {
      if (self.tracker && self.tabs.selected) {
        self.tracker.blurTab(self.tabs.selected.webContents.id)
      }
    })
    this.window.on('focus', () => {
      if (self.tracker && self.tabs.selected) {
        self.tracker.focusTab(self.tabs.selected.webContents.id)
      }
    })

    queueMicrotask(() => {
      // Create initial tab
      const tab = this.tabs.create()

      if (options.initialUrl) {
        tab.loadURL(options.initialUrl)
      }
    })
  }

  destroy() {
    this.tabs.destroy()
    this.window.destroy()
  }

  getFocusedTab() {
    return this.tabs.selected
  }
}

class Browser {
  windows = []

  urls = {
    newtab: 'about:blank',
  }

  // webContents.id (of a yet-to-be-tracked spawned tab) -> parent visit id
  pendingSpawnParents = new Map()

  // Cached metadata for every extension ever loaded this session.
  // We use it to re-enable a disabled extension (we need the disk path) AND
  // to keep disabled-but-known extensions visible in Settings → Extensions.
  // Shape: { id: { path, manifest, url } }
  extensionRegistry = new Map()

  constructor() {
    this.ready = new Promise((resolve) => {
      this.resolveReady = resolve
    })
    // Singleton-ish reference so subcomponents (TabbedBrowserWindow's
    // tab-created handler, anything else that doesn't get the
    // instance passed explicitly) can read theme state without a
    // refactor. Re-assignment per fresh launch is fine.
    Browser.instance = this

    app.whenReady().then(this.init.bind(this))

    app.on('window-all-closed', () => {
      if (process.platform !== 'darwin') {
        this.destroy()
      }
    })

    app.on('activate', () => {
      // On macOS it's common to re-create a window in the app when the
      // dock icon is clicked and there are no other windows open.
      if (BrowserWindow.getAllWindows().length === 0) this.createInitialWindow()
    })

    app.on('web-contents-created', this.onWebContentsCreated.bind(this))
  }

  destroy() {
    app.quit()
  }

  getFocusedWindow() {
    return this.windows.find((w) => w.window.isFocused()) || this.windows[0]
  }

  /** Read the user's surface_hue from kv (if available) and derive the
   *  full color ladder. Falls back to defaults when the DB isn't open
   *  yet (early window creation during boot). */
  _currentThemeColors() {
    try {
      const row = this.db?.handle
        ?.prepare('SELECT value FROM kv WHERE key = ?')
        .get('settings:surface_hue')
      return deriveThemeColors(row?.value || '#20203a')
    } catch (_e) {
      return deriveThemeColors('#20203a')
    }
  }

  getWindowFromBrowserWindow(window) {
    return !window.isDestroyed() ? this.windows.find((win) => win.id === window.id) : null
  }

  getWindowFromWebContents(webContents) {
    let window

    if (this.popup && webContents === this.popup.browserWindow?.webContents) {
      window = this.popup.parent
    } else {
      // getParentWindowOfTab throws for webContents types it doesn't know
      // (e.g. 'remote'). For our new listeners (focus, before-input-event)
      // attached in onWebContentsCreated, these unknown types are fine to
      // skip — they're not tab-bound webContents.
      try {
        window = getParentWindowOfTab(webContents)
      } catch (_e) {
        return null
      }
    }

    return window ? this.getWindowFromBrowserWindow(window) : null
  }

  async init() {
    this.initSession()
    this.initCool()
    this.initIpc()
    setupMenu(this)

    if ('registerPreloadScript' in this.session) {
      this.session.registerPreloadScript({
        id: 'shell-preload',
        type: 'frame',
        filePath: PATHS.PRELOAD,
      })
    } else {
      // TODO(mv3): remove
      this.session.setPreloads([PATHS.PRELOAD])
    }

    this.extensions = new ElectronChromeExtensions({
      license: 'internal-license-do-not-use',
      session: this.session,

      createTab: async (details) => {
        await this.ready

        const win =
          typeof details.windowId === 'number' &&
          this.windows.find((w) => w.id === details.windowId)

        if (!win) {
          throw new Error(`Unable to find windowId=${details.windowId}`)
        }

        const tab = win.tabs.create()

        if (details.url) tab.loadURL(details.url)
        if (typeof details.active === 'boolean' ? details.active : true) win.tabs.select(tab.id)

        return [tab.webContents, tab.window]
      },
      selectTab: (tab, browserWindow) => {
        const win = this.getWindowFromBrowserWindow(browserWindow)
        win?.tabs.select(tab.id)
      },
      removeTab: (tab, browserWindow) => {
        const win = this.getWindowFromBrowserWindow(browserWindow)
        win?.tabs.remove(tab.id)
      },

      createWindow: async (details) => {
        await this.ready

        const win = this.createWindow({
          initialUrl: details.url,
        })
        // if (details.active) tabs.select(tab.id)
        return win.window
      },
      removeWindow: (browserWindow) => {
        const win = this.getWindowFromBrowserWindow(browserWindow)
        win?.destroy()
      },
    })

    // Display <browser-action-list> extension icons.
    ElectronChromeExtensions.handleCRXProtocol(this.session)

    this.extensions.on('browser-action-popup-created', (popup) => {
      this.popup = popup
    })

    // Allow extensions to override new tab page
    this.extensions.on('url-overrides-updated', (urlOverrides) => {
      if (urlOverrides.newtab) {
        this.urls.newtab = urlOverrides.newtab
      }
    })

    const webuiExtension = await this.session.extensions.loadExtension(PATHS.WEBUI)
    webuiExtensionId = webuiExtension.id

    // Wait for web store extensions to finish loading as they may change the
    // newtab URL.
    await installChromeWebStore({
      session: this.session,
      async beforeInstall(details) {
        if (!details.browserWindow || details.browserWindow.isDestroyed()) return

        const title = `Add “${details.localizedName}”?`

        let message = `${title}`
        if (details.manifest.permissions) {
          const permissions = (details.manifest.permissions || []).join(', ')
          message += `\n\nPermissions: ${permissions}`
        }

        const returnValue = await dialog.showMessageBox(details.browserWindow, {
          title,
          message,
          icon: details.icon,
          buttons: ['Cancel', 'Add Extension'],
        })

        return { action: returnValue.response === 0 ? 'deny' : 'allow' }
      },
    })

    // Local-extensions directory exists in dev only. Structural check
    // (not app.isPackaged) since rebranded cool.exe makes Electron think
    // it's packaged -- see PATHS comment above.
    if (fsBoot.existsSync(PATHS.LOCAL_EXTENSIONS)) {
      await loadAllExtensions(this.session, PATHS.LOCAL_EXTENSIONS, {
        allowUnpacked: true,
      })
    }

    await Promise.all(
      this.session.extensions.getAllExtensions().map(async (extension) => {
        const manifest = extension.manifest
        if (manifest.manifest_version === 3 && manifest?.background?.service_worker) {
          await this.session.serviceWorkers.startWorkerForScope(extension.url).catch((error) => {
            console.error(error)
          })
        }
      }),
    )

    // Snapshot loaded extensions into our own registry. We need the path
    // to re-load any extension the user later disables and re-enables.
    for (const ext of this.session.extensions.getAllExtensions()) {
      this.extensionRegistry.set(ext.id, {
        id: ext.id,
        path: ext.path,
        url: ext.url,
        manifest: ext.manifest,
      })
    }
    // Keep the registry in sync as the user installs new extensions from
    // the Web Store mid-session. extension-loaded fires from Electron's
    // session whenever loadExtension succeeds (including our own enable
    // path), so we don't need a separate hook on toggle.
    this.session.on('extension-loaded', (_event, ext) => {
      if (!ext || ext.id === webuiExtensionId) return
      this.extensionRegistry.set(ext.id, {
        id: ext.id,
        path: ext.path,
        url: ext.url,
        manifest: ext.manifest,
      })
    })

    // Honor disabled_extensions: anything the user toggled off in a prior
    // session should not be active now. removeExtension unloads it but the
    // files stay on disk, so re-enabling later just loadExtension's again.
    try {
      const disabledRow = this.db.handle
        .prepare('SELECT value FROM kv WHERE key = ?')
        .get('settings:disabled_extensions')
      const disabledCsv = (disabledRow && disabledRow.value) || ''
      for (const id of disabledCsv
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)) {
        try {
          this.session.removeExtension(id)
        } catch (e) {
          console.warn('[cool/ext] startup-disable failed', id, e?.message)
        }
      }
    } catch (e) {
      console.warn('[cool/ext] disabled list lookup failed', e)
    }

    // New-tab page is the minimal "stay cool" placeholder from the webui
    // extension (chrome_url_overrides → new-tab.html). The graph is reached
    // via the constellation toolbar button or Ctrl+G overlay — no longer
    // forced as the default new-tab page.

    this.createInitialWindow()
    this.resolveReady()
  }

  initCool() {
    const dbPath = path.join(app.getPath('userData'), 'cool.db')
    this.db = new Db({ file: dbPath, verbose: !!process.env.SHELL_DEBUG })

    // Idempotently ensure every default seed pattern exists. This keeps older
    // installs in sync when we add new seeds (e.g. cool's own internal URLs).
    // Patterns the user has explicitly deleted (deleted_at IS NOT NULL) stay
    // deleted — we only insert if a row with that pattern doesn't exist at all.
    {
      const existing = new Set(
        this.db.handle
          .prepare('SELECT pattern FROM exclusions')
          .all()
          .map((r) => r.pattern),
      )
      const insert = this.db.handle.prepare(
        'INSERT INTO exclusions(id, pattern, kind, reason, updated_at) VALUES (?, ?, ?, ?, ?)',
      )
      // One-time migration: an older seed used `127.0.0.1:\d+` /
      // `localhost:\d+` which matched ANY port and silently blocked
      // every local-dev URL. Soft-delete those if found; the narrower
      // :17745-only patterns get added below as part of the normal
      // seed loop.
      const stalePatterns = ['^https?://127\\.0\\.0\\.1:\\d+/', '^https?://localhost:\\d+/']
      const softDeleteStale = this.db.handle.prepare(
        'UPDATE exclusions SET deleted_at = ? WHERE pattern = ? AND deleted_at IS NULL',
      )
      const now = Date.now()
      const tx = this.db.handle.transaction(() => {
        for (const p of stalePatterns) {
          softDeleteStale.run(now, p)
        }
        for (const seed of DEFAULT_EXCLUSION_SEEDS) {
          if (!existing.has(seed.pattern)) {
            insert.run(randomUUID(), seed.pattern, seed.kind, seed.reason, now)
          }
        }
      })
      tx()
    }

    this.bus = new EventBus()
    this.exclusions = new ExclusionSet(this.db.handle)
    this.visitRepo = new VisitRepo(this.db.handle)
    this.sessions = new SessionSegmenter(this.db.handle)
    this.visitTracker = new VisitTracker({
      repo: this.visitRepo,
      bus: this.bus,
      exclusions: this.exclusions,
      sessions: this.sessions,
    })
    this.thumbnailer = new Thumbnailer({ tracker: this.visitTracker, repo: this.visitRepo })
    this.scraper = new Scraper({
      tracker: this.visitTracker,
      repo: this.visitRepo,
      db: this.db.handle,
    })

    // Re-canonicalize pages if our canonicalizer has evolved since this DB
    // was last touched. Merges duplicates (e.g. /foo and /foo/ collapse).
    {
      const r = maybeRecanonicalize(this.db.handle)
      if (r.ran) {
        console.log(
          `[cool/db] recanonicalize: scanned ${r.scanned}, renamed ${r.renamed}, merged ${r.merged}`,
        )
      }
    }

    // Close any visits left "active" from a crash or abrupt shutdown so they
    // don't masquerade as open tabs in the graph view on relaunch.
    {
      const now = Date.now()
      const r = this.db.handle
        .prepare(
          `UPDATE visits
           SET closed_at = COALESCE(closed_at, opened_at + dwell_ms),
               updated_at = ?
           WHERE closed_at IS NULL`,
        )
        .run(now)
      if (r.changes > 0) {
        console.log(`[cool/db] closed ${r.changes} stale active visit(s) from prior session`)
      }
    }

    if (process.env.SHELL_DEBUG) {
      this.bus.on((evt) => console.log('[cool/event]', evt))
    }

    // Userscripts: repo + watched directory. The directory is configurable
    // via the userscripts_dir setting; default lives under userData so a
    // fresh install gets a sensible folder created on first launch.
    this.userscriptRepo = new UserscriptRepo(this.db.handle)
    const dirRow = this.db.handle
      .prepare('SELECT value FROM kv WHERE key = ?')
      .get('settings:userscripts_dir')
    const userscriptsDir =
      (dirRow && dirRow.value) || path.join(app.getPath('userData'), 'userscripts')
    // Tracked so post-sync materialization always targets the current folder.
    this.userscriptsDir = userscriptsDir
    const startWatcher = (dir) => {
      startUserscriptWatcher({
        dir,
        repo: this.userscriptRepo,
        bus: this.bus,
      })
        .then((handle) => {
          this.userscriptWatcher = handle
          console.log('[cool/userscripts] watching', dir)
        })
        .catch((err) => console.error('[cool/userscripts] watcher start failed', err))
    }
    startWatcher(userscriptsDir)

    // Restart the watcher whenever the user changes userscripts_dir in
    // Settings — settings.updated carries the changed keys so we know if
    // ours moved.
    this.bus.on(async (evt) => {
      if (evt.type !== 'settings.updated') return
      if (!evt.keys.includes('userscripts_dir')) return
      const row = this.db.handle
        .prepare('SELECT value FROM kv WHERE key = ?')
        .get('settings:userscripts_dir')
      const newDir = (row && row.value) || path.join(app.getPath('userData'), 'userscripts')
      this.userscriptsDir = newDir
      if (this.userscriptWatcher) {
        try {
          await this.userscriptWatcher.stop()
        } catch (e) {
          console.warn('[cool/userscripts] stop on dir-change error', e)
        }
        this.userscriptWatcher = null
      }
      startWatcher(newDir)
    })

    // After a sync merges in changes, write any newly-synced userscripts to the
    // watched folder so they actually run on this device. The watcher links the
    // materialized `cool-<id>.user.js` files back to their rows (no duplicates).
    this.bus.onType('sync.completed', (evt) => {
      if (evt.applied <= 0) return
      materializeUserscripts(this.userscriptsDir, this.userscriptRepo)
        .then((n) => {
          if (n > 0) console.log(`[cool/userscripts] materialized ${n} synced script(s)`)
        })
        .catch((err) => console.error('[cool/userscripts] materialize error', err))
    })

    // Downloads save policy. Read once at startup so the first
    // will-download has the right config; re-read whenever the user
    // edits Settings → Downloads. Pushed into DownloadManager which
    // applies it at will-download time (must be set BEFORE the OS
    // prompt would otherwise show).
    const applyDownloadsPolicy = () => {
      if (!this.downloads) return
      const dirRow = this.db.handle
        .prepare('SELECT value FROM kv WHERE key = ?')
        .get('settings:downloads_dir')
      const skipRow = this.db.handle
        .prepare('SELECT value FROM kv WHERE key = ?')
        .get('settings:downloads_skip_dialog')
      this.downloads.setSavePolicy({
        dir: (dirRow && dirRow.value) || '',
        skipDialog: !!(skipRow && skipRow.value === '1'),
      })
    }
    // Defer to next tick — DownloadManager is created later in initSession().
    setImmediate(applyDownloadsPolicy)
    this.bus.on((evt) => {
      if (evt.type !== 'settings.updated') return
      if (!evt.keys.some((k) => k === 'downloads_dir' || k === 'downloads_skip_dialog')) return
      applyDownloadsPolicy()
    })

    // Single-instance views policy. Read once + cache; refresh on
    // settings.updated. openVisit consults this cache to decide
    // whether to focus an existing same-domain tab.
    this.singleInstancePolicy = { enabled: true, exempt: new Set() }
    const applySingleInstancePolicy = () => {
      const onRow = this.db.handle
        .prepare('SELECT value FROM kv WHERE key = ?')
        .get('settings:single_instance_views')
      const exemptRow = this.db.handle
        .prepare('SELECT value FROM kv WHERE key = ?')
        .get('settings:single_instance_exempt')
      this.singleInstancePolicy = {
        enabled: !onRow || onRow.value !== '0', // default ON
        exempt: new Set(
          ((exemptRow && exemptRow.value) || '')
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean),
        ),
      }
    }
    applySingleInstancePolicy()
    this.bus.on((evt) => {
      if (evt.type !== 'settings.updated') return
      if (!evt.keys.some((k) => k === 'single_instance_views' || k === 'single_instance_exempt'))
        return
      applySingleInstancePolicy()
    })

    // Pump user-defined URL canonicalization collapse hosts into core
    // so canonicalize() applies them alongside the builtin list. Read
    // on boot and re-read whenever the user edits the setting. Pages
    // already in the DB won't re-collapse without a CANONICALIZATION_VERSION
    // bump — by design, since we don't want every settings tweak to
    // rewrite the whole pages table.
    const applyCanonicalCollapseHosts = () => {
      try {
        const row = this.db.handle
          .prepare('SELECT value FROM kv WHERE key = ?')
          .get('settings:canonical_collapse_hosts')
        const csv = (row && row.value) || ''
        const hosts = csv
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
        setUserCollapseHosts(hosts)
      } catch (e) {
        console.warn('[cool/canonical] applyCanonicalCollapseHosts failed', e?.message || e)
      }
    }
    applyCanonicalCollapseHosts()
    this.bus.on((evt) => {
      if (evt.type !== 'settings.updated') return
      if (!evt.keys.some((k) => k === 'canonical_collapse_hosts')) return
      applyCanonicalCollapseHosts()
    })

    // Theme propagation to OS-rendered surfaces (title bar overlay)
    // and the new-tab page. Both live outside the React renderer that
    // owns CSS vars; we re-apply on settings.updated so a color
    // change from Settings → Appearance is reflected without a
    // restart. Initial application happens at window-creation time
    // via `_currentThemeColors()`.
    const applyThemeToShell = () => {
      const colors = this._currentThemeColors()
      for (const win of this.windows) {
        const bw = win.window
        if (!bw || bw.isDestroyed()) continue
        if (typeof bw.setTitleBarOverlay === 'function') {
          try {
            bw.setTitleBarOverlay({ color: colors.bg, symbolColor: colors.text, height: 31 })
          } catch (_e) {
            /* unsupported platform */
          }
        }
        if (typeof bw.setBackgroundColor === 'function') {
          try {
            bw.setBackgroundColor(colors.bg)
          } catch (_e) {
            /* ignore */
          }
        }
        // Re-inject the new-tab theme CSS into every tab currently on
        // the new-tab placeholder. Same code path the per-tab listener
        // uses on first load.
        for (const tab of win.tabs?.tabList ?? []) {
          const wc = tab?.webContents
          if (!wc || wc.isDestroyed?.()) continue
          const url = wc.getURL() || ''
          if (url.includes('/new-tab.html')) injectNewTabTheme(wc, colors)
        }
      }
    }
    this.bus.on((evt) => {
      if (evt.type !== 'settings.updated') return
      if (!evt.keys.some((k) => k === 'surface_hue' || k === 'accent_color')) return
      applyThemeToShell()
    })

    // Serve the built graph UI from the API host so Ctrl+G opens a single
    // origin (no separate Vite dev server). Uses pickPath because app.isPackaged
    // is unreliable with the cool.exe rebrand (see PATHS comment above).
    const graphUiDir = pickPath(
      path.resolve(ROOT_DIR, 'packages', 'ui-graph', 'dist'),
      path.resolve(process.resourcesPath, 'ui-graph'),
    )

    // Semantic indexer. Stays dormant (no model load, no work) until
    // the user flips on `semantics.enabled` in Settings. Listening to
    // page.updated here means every fresh scrape triggers a single
    // embed → store cycle in the background. Indexer is exposed to
    // the API so /semantics/* routes can drive it. Cache dir under
    // userData so the ~22MB MiniLM weights survive restarts and don't
    // try to land inside the webpack-bundled node_modules (unwritable).
    this.semanticIndexer = new SemanticIndexer({
      db: this.db.handle,
      bus: this.bus,
      cacheDir: path.join(app.getPath('userData'), 'transformers-cache'),
    })
    this.bus.onType('page.updated', (evt) => {
      if (evt.fields?.includes('scraped')) {
        this.semanticIndexer.enqueue(evt.pageId)
      }
    })
    // Re-enqueue any pages that were never indexed (or were indexed by
    // an older model) so a restart picks up where a prior session left
    // off — without this, the queue stays at 0 and the model never
    // loads, so the indexer appears wedged at "loading…" forever.
    if (this.semanticIndexer.isEnabled()) {
      console.log('[cool/semantics] startup backfill')
      this.semanticIndexer.queueBackfill()
    }

    // Shared sync state — the API (pairing + serving) and the SyncManager
    // (discovery + pulling) must use the same peer store.
    this.syncPeers = new PeerStore(path.join(app.getPath('userData'), 'sync-peers.json'))
    this.syncPairing = new PairingManager()
    this.syncManager = null

    this.api = new ApiServer({
      tokenDir: app.getPath('userData'),
      db: this.db.handle,
      bus: this.bus,
      exclusions: this.exclusions,
      controller: this.buildController(),
      graphUiDir,
      indexer: this.semanticIndexer,
      peers: this.syncPeers,
      pairing: this.syncPairing,
      appVersion: APP_VERSION,
      commit: APP_COMMIT,
      // Bind on all interfaces so paired devices on the LAN can reach the
      // /sync + /pair/claim endpoints. Everything else stays protected: data
      // routes require the bearer token (peers don't have it), /sync is
      // HMAC-authed to paired devices, /pair/claim needs the active code, and
      // /status + /ui are deliberately public. First launch will trigger the OS
      // firewall "allow incoming connections?" prompt — accept it for sync.
      host: '0.0.0.0',
      // Late-bound: syncManager is created once the API port is known.
      onSyncNow: () => this.syncManager?.syncNow() ?? Promise.resolve(),
      getDiscovered: () => this.syncManager?.getDiscovered() ?? [],
    })
    this.apiToken = this.api.token
    this.apiBase = null
    this.api
      .start()
      .then(({ port }) => {
        this.apiBase = `http://127.0.0.1:${port}`
        this.syncManager = new SyncManager({
          dbHandle: this.db.handle,
          bus: this.bus,
          peers: this.syncPeers,
          port,
          deviceId: getDeviceId(this.db.handle),
          deviceName: getDeviceName(this.db.handle),
        })
        this.syncManager.start()
      })
      .catch((err) => console.error('[cool/api] start failed', err))

    // Stop the API early so external clients see a clean disconnect, but DEFER
    // db.close() until 'will-quit' — by then all WebContents have been torn down,
    // so the tracker's detachTab → closeVisit writes have already drained. Closing
    // the db here would race the destroyed events and throw mid-shutdown.
    app.on('before-quit', () => {
      try {
        this.syncManager?.stop()
      } catch (e) {
        console.error('[cool/sync] stop error', e)
      }
      this.api?.stop().catch((e) => console.error('[cool/api] stop error', e))
      // Belt-and-suspenders: explicitly close visits for every open tab now,
      // while the DB is still open. Avoids relying solely on the cascade of
      // webContents 'destroyed' events that fire after will-quit.
      for (const win of this.windows) {
        for (const tab of win.tabs?.tabList ?? []) {
          if (tab?.webContents && !tab.webContents.isDestroyed?.()) {
            try {
              this.visitTracker?.detachTab(tab.webContents.id)
            } catch (e) {
              console.error('[cool] detachTab on quit error', e)
            }
          }
        }
      }
    })
    app.on('will-quit', () => {
      try {
        this.db?.close()
      } catch (e) {
        console.error('[cool/db] close error', e)
      }
    })
  }

  // Map visit id → { window, tab } by walking the open tabs and asking the tracker
  // which visit is currently active on each webContents. O(n) over open visits.
  findVisitTab(visitId) {
    // Fast path: visit id matches the tab's CURRENT (latest) visit.
    for (const win of this.windows) {
      for (const tab of win.tabs.tabList) {
        if (tab.webContents && this.visitTracker.currentVisitId(tab.webContents.id) === visitId) {
          return { window: win, tab }
        }
      }
    }
    // Fallback: the popover may hold a slightly stale visit id (the tab
    // navigated to a new page since /visits/active was last fetched, so the
    // current visit has changed). Resolve via the visit's tab_session_id
    // and find the live tab carrying that session. Without this fallback,
    // closing an active row 404s silently after any navigation.
    try {
      const row = this.db?.handle
        ?.prepare('SELECT tab_session_id FROM visits WHERE id = ?')
        .get(visitId)
      const tabSessionId = row?.tab_session_id
      if (!tabSessionId) return null
      for (const win of this.windows) {
        for (const tab of win.tabs.tabList) {
          if (!tab.webContents) continue
          if (this.visitTracker.tabSessionId(tab.webContents.id) === tabSessionId) {
            return { window: win, tab }
          }
        }
      }
    } catch (_e) {
      /* ignore */
    }
    return null
  }

  /**
   * Find an open tab whose current URL canonicalizes to the same page as
   * `url`. Used for dedupe-if-active behavior so right-click "Visit site"
   * focuses an existing tab instead of opening a duplicate.
   */
  findTabByUrl(url) {
    let targetCanon
    try {
      targetCanon = canonicalize(url).canonicalUrl
    } catch {
      return null
    }
    for (const win of this.windows) {
      for (const tab of win.tabs?.tabList ?? []) {
        if (!tab?.webContents || tab.webContents.isDestroyed?.()) continue
        try {
          const tabCanon = canonicalize(tab.webContents.getURL()).canonicalUrl
          if (tabCanon === targetCanon) return { window: win, tab }
        } catch {
          /* tab URL not trackable, skip */
        }
      }
    }
    return null
  }

  /** Single-instance policy lookup: return the first tab whose domain
   * matches `targetDomain`. Used to dedupe across the WHOLE domain
   * instead of just identical URLs — opening github.com/anthropics
   * while github.com/foo is already open should focus the existing
   * one. Exempt domains skip this and allow multiple instances. */
  findTabByDomain(targetDomain) {
    if (!targetDomain) return null
    const target = targetDomain.toLowerCase()
    for (const win of this.windows) {
      for (const tab of win.tabs?.tabList ?? []) {
        if (!tab?.webContents || tab.webContents.isDestroyed?.()) continue
        try {
          const tabDomain = canonicalize(tab.webContents.getURL()).domain
          if (tabDomain && tabDomain.toLowerCase() === target) {
            return { window: win, tab }
          }
        } catch {
          /* tab URL not trackable, skip */
        }
      }
    }
    return null
  }

  /** Focus an existing tab + raise its window. */
  focusTab(window, tab) {
    if (!window.window.isFocused()) window.window.focus()
    window.tabs.select(tab.id)
  }

  openGraphView(win) {
    // Toggle the chrome UI's full-window graph overlay instead of opening
    // another tab. Click again (or Esc / page focus) closes.
    try {
      win.webContents.executeJavaScript(
        `window.dispatchEvent(new CustomEvent('cool:toggle-graph'))`,
        true,
      )
    } catch (e) {
      console.error('[cool] toggle-graph dispatch failed', e)
    }
  }

  openActiveViewsPanel(win) {
    try {
      win.webContents.executeJavaScript(
        `window.dispatchEvent(new CustomEvent('cool:toggle-active-views'))`,
        true,
      )
    } catch (e) {
      console.error('[cool] toggle-active-views dispatch failed', e)
    }
  }

  starCurrentPage(win) {
    const sel = win.tabs.selected
    if (!sel) return
    const visitId = this.visitTracker.currentVisitId(sel.webContents.id)
    if (!visitId) return
    const visit = this.visitRepo.getVisit(visitId)
    if (!visit) return
    try {
      this.db.handle
        .prepare('UPDATE pages SET starred = 1, updated_at = ? WHERE id = ?')
        .run(Date.now(), visit.page_id)
      this.bus.emit({ type: 'page.updated', pageId: visit.page_id, fields: ['starred'] })
      // Fire a window-level event the chrome UI can listen for to show a toast.
      win.webContents.executeJavaScript(
        `window.dispatchEvent(new CustomEvent('cool:flash', { detail: '★ saved' }))`,
        true,
      )
    } catch (err) {
      console.error('[cool] star failed', err)
    }
  }

  buildController() {
    const self = this
    const ctrl = {
      openVisit: async (url, options = {}) => {
        await this.ready
        // Dedupe-if-active (default ON): focus an existing tab rather than
        // open a second copy of the same page. Agents can opt out via
        // `force_new: true` on POST /visits.
        if (!options.inNewWindow && !options.forceNew) {
          const existing = this.findTabByUrl(url)
          if (existing) {
            this.focusTab(existing.window, existing.tab)
            const wcId = existing.tab.webContents.id
            const visitId = this.visitTracker.currentVisitId(wcId) ?? null
            return { visitId, webContentsId: wcId }
          }
          // Same-domain dedupe (single-instance views) — when on and
          // the target domain isn't exempt, focus the existing
          // same-domain tab rather than opening a second one. Falls
          // through to the spawn path if no same-domain tab exists.
          if (this.singleInstancePolicy?.enabled) {
            let domain
            try {
              domain = canonicalize(url).domain
            } catch {
              domain = null
            }
            if (domain && !this.singleInstancePolicy.exempt.has(domain.toLowerCase())) {
              const existingDomain = this.findTabByDomain(domain)
              if (existingDomain) {
                this.focusTab(existingDomain.window, existingDomain.tab)
                const wcId = existingDomain.tab.webContents.id
                const visitId = this.visitTracker.currentVisitId(wcId) ?? null
                return { visitId, webContentsId: wcId }
              }
            }
          }
        }
        const win = options.inNewWindow
          ? this.createWindow({ initialUrl: url })
          : this.getFocusedWindow() || this.createWindow({ initialUrl: url })
        let tab
        if (options.inNewWindow) {
          // TabbedBrowserWindow defers `this.tabs.create()` into a
          // queueMicrotask so the BrowserWindow is fully shown before the
          // first tab attaches. That means win.tabs.selected is null at
          // the synchronous moment createWindow returns. Yield once so
          // the constructor's queued microtask runs first.
          await Promise.resolve()
          tab = win.tabs.selected
          if (!tab) {
            // Defensive: if the microtask still hasn't landed (e.g.
            // because something threw inside it), bail out cleanly.
            return { visitId: null, webContentsId: null }
          }
        } else {
          tab = win.tabs.create()
          // Carry an explicit parent-visit relationship through to the
          // new tab's first did-navigate. Used by promoteQueuedVisit so
          // the new active visit inherits the "spawned from page X"
          // link that the queue row stored.
          if (options.parentVisitId && tab?.webContents?.id != null) {
            this.visitTracker?.setNextSpawnParent(
              tab.webContents.id,
              options.parentVisitId,
              options.parentKind === 'search' ? 'search' : 'spawn',
            )
          }
          await tab.loadURL(url)
        }
        // The visit id is assigned asynchronously on did-navigate; poll briefly.
        const wcId = tab.webContents.id
        for (let i = 0; i < 50; i++) {
          const visitId = this.visitTracker.currentVisitId(wcId)
          if (visitId) return { visitId, webContentsId: wcId }
          await new Promise((r) => setTimeout(r, 100))
        }
        return { visitId: null, webContentsId: wcId }
      },
      closeVisit: async (visitId) => {
        const found = this.findVisitTab(visitId)
        if (!found) return false
        const win = found.window
        const tabList = win.tabs.tabList
        const isCurrentlySelected = win.tabs.selected === found.tab

        // Identify a "meaningful" sibling — any open tab other than the
        // closing one whose URL isn't the stay-cool newtab placeholder
        // or about:blank. If we're closing the currently-visible view
        // and no meaningful sibling exists, upstream `tabs.remove` would
        // either select an empty placeholder OR destroy the window. In
        // either case the user lands on something blank. Prefer to
        // auto-promote a queued item instead — that's a deliberate next
        // step rather than dead air.
        const meaningfulSibling = isCurrentlySelected
          ? tabList.find((t) => {
              if (t === found.tab) return false
              const wc = t?.webContents
              if (!wc || wc.isDestroyed?.()) return false
              const url = wc.getURL() || ''
              if (!url || url === 'about:blank') return false
              if (url.includes('new-tab.html')) return false
              return true
            })
          : null

        const needsReplacement = isCurrentlySelected && !meaningfulSibling
        let promoted = false

        if (needsReplacement) {
          try {
            const queuedRow = self.db.handle
              .prepare(
                `SELECT v.id AS queuedId, v.parent_visit_id, v.parent_kind, p.canonical_url
                 FROM visits v JOIN pages p ON p.id = v.page_id
                 WHERE v.is_queued = 1 AND v.deleted_at IS NULL
                 ORDER BY v.opened_at DESC
                 LIMIT 1`,
              )
              .get()
            if (queuedRow && queuedRow.canonical_url) {
              const newTab = win.tabs.create()
              // Forward the queue row's parent into the new active
              // visit so the "this came from page X" edge survives the
              // promote-on-close transition.
              if (queuedRow.parent_visit_id && newTab?.webContents?.id != null) {
                self.visitTracker?.setNextSpawnParent(
                  newTab.webContents.id,
                  queuedRow.parent_visit_id,
                  queuedRow.parent_kind === 'search' ? 'search' : 'spawn',
                )
              }
              try {
                newTab.loadURL(queuedRow.canonical_url)
              } catch (_e) {
                /* ignore */
              }
              self.visitRepo.dequeueVisit(queuedRow.queuedId)
              self.bus.emit({
                type: 'visit.promoted',
                queuedVisitId: queuedRow.queuedId,
                visitId: null,
                at: Date.now(),
              })
              promoted = true
            }
          } catch (e) {
            console.warn('[cool] auto-promote on close failed', e)
          }
          // If nothing in the queue AND this is the last tab, spawn a
          // bare newtab to keep the window alive. (Upstream would
          // destroy the BrowserWindow when tabList empties.)
          if (!promoted && tabList.length === 1) {
            try {
              win.tabs.create()
            } catch (_e) {
              /* ignore */
            }
          }
        }
        win.tabs.remove(found.tab.id)
        return true
      },
      focusVisit: async (visitId) => {
        const found = this.findVisitTab(visitId)
        if (!found) return false
        if (!found.window.window.isFocused()) found.window.window.focus()
        found.window.tabs.select(found.tab.id)
        return true
      },
      navigateVisit: async (visitId, url) => {
        const found = this.findVisitTab(visitId)
        if (!found) return false
        await found.tab.loadURL(url)
        return true
      },
      resolveWebContentsId: (visitId) => {
        const found = this.findVisitTab(visitId)
        return found ? found.tab.webContents.id : null
      },
      getCurrentVisitId: () => {
        const win = this.getFocusedWindow()
        const sel = win?.tabs?.selected
        if (!sel || !sel.webContents) return null
        return this.visitTracker?.currentVisitId(sel.webContents.id) ?? null
      },
      scrollVisit: async (visitId, opts) => {
        const found = this.findVisitTab(visitId)
        if (!found) return false
        const x = typeof opts.x === 'number' ? opts.x : 0
        const behavior = opts.behavior === 'smooth' ? 'smooth' : 'auto'
        await found.tab.webContents.executeJavaScript(
          `window.scrollTo({ left: ${Number(x)}, top: ${Number(opts.y)}, behavior: ${JSON.stringify(behavior)} })`,
          true,
        )
        return true
      },
      clickVisit: async (visitId, opts) => {
        const found = this.findVisitTab(visitId)
        if (!found) throw new Error('visit not found')
        const sel = JSON.stringify(opts.selector)
        const result = await found.tab.webContents.executeJavaScript(
          `(function() {
            const el = document.querySelector(${sel})
            if (!el) return { clicked: false, reason: 'no match' }
            el.scrollIntoView({ block: 'center' })
            el.click()
            return { clicked: true }
          })()`,
          true,
        )
        return result
      },
      typeVisit: async (visitId, opts) => {
        const found = this.findVisitTab(visitId)
        if (!found) throw new Error('visit not found')
        const sel = JSON.stringify(opts.selector)
        const text = JSON.stringify(opts.text)
        const result = await found.tab.webContents.executeJavaScript(
          `(function() {
            const el = document.querySelector(${sel})
            if (!el) return { typed: false, reason: 'no match' }
            el.focus()
            // Set value via the native setter so React/Vue see the change.
            const proto = Object.getPrototypeOf(el)
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
            if (setter) setter.call(el, ${text})
            else el.value = ${text}
            el.dispatchEvent(new Event('input', { bubbles: true }))
            el.dispatchEvent(new Event('change', { bubbles: true }))
            return { typed: true }
          })()`,
          true,
        )
        return result
      },
      extractVisit: async (visitId, opts) => {
        const found = this.findVisitTab(visitId)
        if (!found) throw new Error('visit not found')
        // Wrap so the agent can use top-level await OR return-statement bodies.
        const wrapped = `(async () => { ${opts.script} })()`
        const result = await found.tab.webContents.executeJavaScript(wrapped, true)
        return { result }
      },
      setGraphPanel: async (action) => {
        const win = this.getFocusedWindow()
        if (!win) return { showing: false }
        // Single event channel for explicit show/hide AND toggle — chrome UI
        // listens on `cool:set-graph-panel` and updates its state. After
        // dispatch, query the chrome's exposed `__coolGraphPanelOpen` global
        // so the response reflects the post-action state, not assumption.
        const payload = JSON.stringify({ action })
        try {
          await win.webContents.executeJavaScript(
            `window.dispatchEvent(new CustomEvent('cool:set-graph-panel', { detail: ${payload} }))`,
            true,
          )
        } catch (e) {
          console.error('[cool] setGraphPanel dispatch failed', e)
        }
        const showing = await this.readGraphPanelState(win)
        return { showing }
      },
      getGraphPanel: async () => {
        const win = this.getFocusedWindow()
        if (!win) return { showing: false }
        const showing = await this.readGraphPanelState(win)
        return { showing }
      },
      setActiveViewsPanel: async (action) => {
        const win = this.getFocusedWindow()
        if (!win) return { showing: false }
        const payload = JSON.stringify({ action })
        try {
          await win.webContents.executeJavaScript(
            `window.dispatchEvent(new CustomEvent('cool:set-active-views-panel', { detail: ${payload} }))`,
            true,
          )
        } catch (e) {
          console.error('[cool] setActiveViewsPanel dispatch failed', e)
        }
        const showing = await this.readActiveViewsPanelState(win)
        return { showing }
      },
      getActiveViewsPanel: async () => {
        const win = this.getFocusedWindow()
        if (!win) return { showing: false }
        const showing = await this.readActiveViewsPanelState(win)
        return { showing }
      },
      removeExtension: async (id) => {
        // Full uninstall: drop from the session AND delete on-disk files.
        // Done manually because electron-chrome-web-store's uninstall
        // helper calls session.extensions.removeExtension(id) — a
        // deprecated path that expects an Extension object, not an id, so
        // it silently no-ops on string input.
        const errors = []
        // 1) Unload from session (Electron-native, not the wrapper).
        try {
          this.session.removeExtension(id)
        } catch (e) {
          errors.push('session.removeExtension: ' + (e?.message || e))
        }
        // 2) Delete the extension's directory under userData/Extensions.
        // The web store loader uses that path; unpacked dev extensions
        // live elsewhere and stay untouched.
        const dir = path.join(app.getPath('userData'), 'Extensions', id)
        try {
          if (fs.existsSync(dir)) {
            await fs.promises.rm(dir, { recursive: true, force: true })
          }
        } catch (e) {
          errors.push('fs.rm(' + dir + '): ' + (e?.message || e))
        }
        if (errors.length > 0) {
          console.error('[cool/ext] removeExtension errors for', id, errors)
          return { id, removed: false }
        }
        // Forget it in our registry so listExtensions stops showing it.
        this.extensionRegistry.delete(id)
        // Also clean up disabled / hidden CSV settings so a future
        // reinstall starts with a clean slate.
        for (const key of ['disabled_extensions', 'hidden_extensions']) {
          try {
            const row = this.db.handle
              .prepare('SELECT value FROM kv WHERE key = ?')
              .get('settings:' + key)
            const csv = (row && row.value) || ''
            const arr = csv
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
            const next = arr.filter((x) => x !== id)
            if (next.length !== arr.length) {
              this.db.handle
                .prepare(
                  'INSERT INTO kv(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
                )
                .run('settings:' + key, next.join(','))
            }
          } catch (e) {
            console.warn('[cool/ext] settings cleanup failed', key, e)
          }
        }
        try {
          this.bus.emit({
            type: 'settings.updated',
            keys: ['disabled_extensions', 'hidden_extensions'],
          })
        } catch (_e) {
          /* ignore */
        }
        return { id, removed: true }
      },
      setExtensionEnabled: async (id, enabled) => {
        // Read current disabled set from kv.
        const row = this.db.handle
          .prepare('SELECT value FROM kv WHERE key = ?')
          .get('settings:disabled_extensions')
        const set = new Set(
          ((row && row.value) || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        )
        if (enabled) {
          set.delete(id)
          const rec = this.extensionRegistry.get(id)
          if (!rec) {
            throw new Error(`unknown extension: ${id}`)
          }
          try {
            await this.session.loadExtension(rec.path, { allowFileAccess: true })
          } catch (e) {
            console.error('[cool/ext] loadExtension on enable failed', id, e)
            throw e
          }
        } else {
          set.add(id)
          try {
            this.session.removeExtension(id)
          } catch (e) {
            console.warn('[cool/ext] removeExtension on disable failed', id, e)
          }
        }
        // Persist + broadcast.
        this.db.handle
          .prepare(
            'INSERT INTO kv(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
          )
          .run('settings:disabled_extensions', Array.from(set).join(','))
        try {
          this.bus.emit({ type: 'settings.updated', keys: ['disabled_extensions'] })
        } catch (_e) {
          /* ignore */
        }
        return { id, enabled }
      },
      pickFolder: async (opts) => {
        const win = this.getFocusedWindow()
        const parent = win?.window
        try {
          const result = await dialog.showOpenDialog(parent ?? null, {
            title: opts?.title || 'Choose folder',
            defaultPath: opts?.defaultPath || undefined,
            properties: ['openDirectory', 'createDirectory'],
          })
          if (result.canceled || !result.filePaths[0]) return { path: null }
          return { path: result.filePaths[0] }
        } catch (e) {
          console.error('[cool] pickFolder failed', e)
          return { path: null }
        }
      },
      listExtensions: async () => {
        // Union of session-loaded extensions + cached registry (which
        // includes anything currently disabled but previously loaded).
        // Each registry entry uses the same shape as live extensions so
        // the rest of the mapping logic is uniform.
        const liveIds = new Set()
        const live = (this.session?.extensions?.getAllExtensions?.() ?? []).filter(
          (ext) => ext && ext.manifest && ext.id !== webuiExtensionId,
        )
        for (const ext of live) liveIds.add(ext.id)
        const all = [
          ...live.map((ext) => ({ ext, enabled: true })),
          ...Array.from(this.extensionRegistry.values())
            .filter((rec) => !liveIds.has(rec.id) && rec.id !== webuiExtensionId)
            .map((rec) => ({ ext: rec, enabled: false })),
        ]
        return all.map(({ ext, enabled }) => {
          const m = ext.manifest || {}
          // Largest icon → data URL. We can't return chrome-extension://
          // URLs because the Settings iframe at 127.0.0.1 can't fetch them
          // cross-origin. Reading from disk lets us serve the bytes via
          // /extensions and bake them into a data: URL the iframe accepts.
          let iconUrl = null
          const icons = m.icons || {}
          const sizes = Object.keys(icons)
            .map((s) => parseInt(s, 10))
            .filter((n) => Number.isFinite(n))
            .sort((a, b) => b - a)
          if (sizes.length > 0 && ext.path) {
            const rel = String(icons[String(sizes[0])]).replace(/^\//, '')
            const abs = path.join(ext.path, rel)
            try {
              const bytes = fs.readFileSync(abs)
              const mime = rel.toLowerCase().endsWith('.svg')
                ? 'image/svg+xml'
                : rel.toLowerCase().endsWith('.jpg') || rel.toLowerCase().endsWith('.jpeg')
                  ? 'image/jpeg'
                  : 'image/png'
              iconUrl = `data:${mime};base64,${bytes.toString('base64')}`
            } catch (_e) {
              /* icon file missing — leave null */
            }
          }
          const optionsPath = (m.options_ui && m.options_ui.page) || m.options_page || null
          // Options URL only resolvable while the extension is loaded
          // (the chrome-extension:// scheme requires a registered ext).
          const optionsUrl =
            enabled && optionsPath ? `${ext.url}${String(optionsPath).replace(/^\//, '')}` : null
          const hasBrowserAction = !!(m.action || m.browser_action || m.page_action)
          return {
            id: ext.id,
            name: m.name || ext.id,
            version: m.version || '',
            description: m.description || '',
            iconUrl,
            optionsUrl,
            hasBrowserAction,
            enabled,
          }
        })
      },
    }

    // ----- Queued visits -----
    // queueVisit: stash a link for later without opening a tab. Dedupes on
    // canonical URL so right-clicking the same link twice doesn't pile up
    // duplicate rows. promoteQueuedVisit reuses openVisit so the user lands
    // on the same page they would have if they'd clicked the link normally,
    // then soft-deletes the queue marker.
    ctrl.queueVisit = async (url, options = {}) => {
      // hintTitle (from anchor text / linkText) seeds the page row when
      // we have no real title yet. upsertPage's COALESCE keeps a real
      // title once one shows up from page-title-updated, so passing a
      // hint never clobbers truth — but it does make the queue chip
      // show something more useful than the bare URL until then.
      const hintTitle =
        typeof options.hintTitle === 'string' && options.hintTitle.trim()
          ? options.hintTitle.trim().slice(0, 200)
          : null
      const page = self.visitRepo.upsertPage({ url, title: hintTitle })
      if (!page) return { visitId: null, deduped: false }
      const { visit, deduped } = self.visitRepo.queueVisit({
        pageId: page.pageId,
        parentVisitId: options.parentVisitId ?? null,
        parentKind: 'spawn',
        trigger: 'link',
      })
      self.bus.emit({
        type: 'visit.queued',
        visitId: visit.id,
        pageId: page.pageId,
        canonicalUrl: page.canonicalUrl,
        parentVisitId: options.parentVisitId ?? null,
        deduped,
        at: Date.now(),
      })
      return { visitId: visit.id, deduped }
    }

    ctrl.promoteQueuedVisit = async (queuedVisitId) => {
      const row = self.db.handle
        .prepare(
          `SELECT v.id, v.parent_visit_id, v.parent_kind, p.canonical_url
           FROM visits v JOIN pages p ON p.id = v.page_id
           WHERE v.id = ? AND v.is_queued = 1 AND v.deleted_at IS NULL`,
        )
        .get(queuedVisitId)
      if (!row) return { visitId: null, webContentsId: null }
      // Forward the queue row's parent so the new active visit row
      // gets `parent_visit_id` = original page — the graph edge from
      // "the page you queued this from" → "the active visit now" stays
      // intact across promote.
      //
      // `forceNew: true` is critical here. Without it, openVisit's
      // dedupe-by-URL + single-instance-by-domain logic would silently
      // FOCUS an existing tab on the same URL or domain — and we'd
      // then dequeue the queue marker on a tab the user never asked us
      // to surface. Net effect: queue item vanishes, no new view.
      // Promotion always means "open a fresh visit"; the user
      // explicitly deferred this page to look at later.
      const result = await ctrl.openVisit(row.canonical_url, {
        parentVisitId: row.parent_visit_id ?? null,
        parentKind: row.parent_kind ?? 'spawn',
        forceNew: true,
      })
      // Only mark the queue row dequeued if we actually opened
      // something. If openVisit failed (URL untrackable, tab creation
      // threw), preserve the queue marker so the user can retry.
      if (result.visitId) {
        self.visitRepo.dequeueVisit(queuedVisitId)
        self.bus.emit({
          type: 'visit.promoted',
          queuedVisitId,
          visitId: result.visitId,
          at: Date.now(),
        })
      }
      return result
    }

    ctrl.getAdBlockStats = async () => {
      return self.adBlocker
        ? self.adBlocker.getStats()
        : {
            enabled: false,
            lifetimeBlocked: 0,
            sessionBlocked: 0,
            since: 0,
            topDomains: [],
          }
    }

    ctrl.getDebugSnapshot = async () => {
      const windows = []
      for (const win of self.windows) {
        const bw = win.window
        if (!bw || bw.isDestroyed()) continue
        const tabs = []
        for (const tab of win.tabs.tabList) {
          const wc = tab.webContents
          let bounds = null
          try {
            bounds = tab.view?.getBounds?.() ?? null
          } catch (_e) {
            /* ignore */
          }
          tabs.push({
            id: wc?.id ?? -1,
            url: wc && !wc.isDestroyed() ? wc.getURL() : '',
            title: wc && !wc.isDestroyed() ? wc.getTitle() : '',
            visible: !tab.destroyed,
            isDestroyed: !!tab.destroyed,
            bounds,
          })
        }
        windows.push({
          id: bw.id,
          focused: bw.isFocused(),
          bounds: bw.getBounds(),
          contentBounds: bw.getContentBounds(),
          extraTopOffset: bw.coolExtraTopOffset || 0,
          extraRightInset: bw.coolExtraRightInset || 0,
          tabs,
          selectedTabId: win.tabs.selected?.webContents?.id ?? null,
        })
      }
      let bubblePopover = null
      const bp = self.bubblePopoverWindow
      if (bp && !bp.isDestroyed()) {
        const parent = bp.getParentWindow?.()
        bubblePopover = {
          parentWindowId: parent?.id ?? -1,
          bounds: bp.getBounds(),
          destroyed: false,
        }
      }
      return { windows, bubblePopover }
    }

    ctrl.dequeueVisit = async (queuedVisitId) => {
      const ok = self.visitRepo.dequeueVisit(queuedVisitId)
      if (ok) {
        self.bus.emit({
          type: 'visit.dequeued',
          visitId: queuedVisitId,
          at: Date.now(),
        })
      }
      return ok
    }

    return ctrl
  }

  /**
   * Read the chrome UI's `window.__coolGraphPanelOpen` global. The chrome
   * App.tsx writes this whenever its graphPanelOpen state changes, so the
   * shell can report authoritative panel state without holding its own cache.
   */
  async readGraphPanelState(win) {
    try {
      const v = await win.webContents.executeJavaScript(`!!window.__coolGraphPanelOpen`, true)
      return !!v
    } catch (e) {
      console.error('[cool] readGraphPanelState failed', e)
      return false
    }
  }

  async readActiveViewsPanelState(win) {
    try {
      const v = await win.webContents.executeJavaScript(`!!window.__coolActiveViewsPanelOpen`, true)
      return !!v
    } catch (e) {
      console.error('[cool] readActiveViewsPanelState failed', e)
      return false
    }
  }

  initIpc() {
    // Chrome UI asks main to push the active visit's WebContentsView down so
    // that URL-bar autocomplete and similar dropdowns aren't occluded by the
    // page content. `height` of 0 releases the offset.
    ipcMain.on('cool:urlbar-space', (event, payload) => {
      const senderWc = event.sender
      const win = this.windows.find((w) => w.webContents === senderWc)
      if (!win) return
      const height = Math.max(0, Math.min(4000, Number(payload?.height) || 0))
      // Dedupe — a noisy chrome side (multiple effects, render churn) can
      // hammer this IPC many times per second. Skip if the value didn't
      // change. Cuts the layout thrash that was rapidly resizing the page
      // WebContentsView and making the chrome overlay invisible.
      if (win.window.coolExtraTopOffset === height) return
      console.log(
        '[cool/dbg] urlbar-space height=',
        height,
        'prev=',
        win.window.coolExtraTopOffset || 0,
      )
      win.window.coolExtraTopOffset = height
      const sel = win.tabs.selected
      if (sel && typeof sel.setExtraTopOffset === 'function') {
        sel.setExtraTopOffset(height)
      }
      // Graph overlay open ↔ urlbar-space height > 0. While the user
      // is in the graph view we hide the underlying page's title so
      // the window chrome reads as "cool" instead of misleadingly
      // advertising a tab they navigated away from. On close we
      // re-stamp the title from the current tab.
      const nextSuppressed = height > 0
      if (win.window.coolTitleSuppressed !== nextSuppressed) {
        win.window.coolTitleSuppressed = nextSuppressed
        win._restampWindowTitle?.()
      }
    })

    // ----- Userscript GM_* sync storage (sendSync from preload) -----
    // Backed by the existing kv table with the namespace
    // `userscript:<scriptId>:<userKey>`. sendSync blocks the renderer but
    // matches the synchronous GM_getValue/GM_setValue semantics every
    // userscript expects. Calls are sub-millisecond against the sqlite db.
    const usKey = (scriptId, key) => `userscript:${scriptId}:${key}`
    ipcMain.on('cool:us-get', (event, payload) => {
      try {
        const row = this.db.handle
          .prepare('SELECT value FROM kv WHERE key = ?')
          .get(usKey(payload.scriptId, payload.key))
        event.returnValue = row ? row.value : null
      } catch (err) {
        console.error('[cool/us] get error', err)
        event.returnValue = null
      }
    })
    ipcMain.on('cool:us-set', (event, payload) => {
      try {
        this.db.handle
          .prepare(
            'INSERT INTO kv(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
          )
          .run(usKey(payload.scriptId, payload.key), String(payload.value))
        event.returnValue = true
      } catch (err) {
        console.error('[cool/us] set error', err)
        event.returnValue = false
      }
    })
    ipcMain.on('cool:us-del', (event, payload) => {
      try {
        this.db.handle
          .prepare('DELETE FROM kv WHERE key = ?')
          .run(usKey(payload.scriptId, payload.key))
        event.returnValue = true
      } catch (err) {
        console.error('[cool/us] del error', err)
        event.returnValue = false
      }
    })
    ipcMain.on('cool:us-list', (event, payload) => {
      try {
        const prefix = `userscript:${payload.scriptId}:`
        const rows = this.db.handle.prepare('SELECT key FROM kv WHERE key LIKE ?').all(prefix + '%')
        event.returnValue = rows.map((r) => r.key.slice(prefix.length))
      } catch (err) {
        console.error('[cool/us] list error', err)
        event.returnValue = []
      }
    })

    // ----- GM_xmlhttpRequest -----
    // Bypasses page CORS by issuing the request from the main process via
    // Electron's net.request. Reply lands on a per-request channel so the
    // preload can dispatch to the right callback. Only one event ('load'
    // or 'error') is sent per request for v1; progress is not surfaced.
    ipcMain.on('cool:us-xhr', (event, msg) => {
      const { requestId, opts } = msg
      const replyChan = 'cool:us-xhr-resp:' + requestId
      const reply = (eventName, response) => {
        try {
          if (!event.sender.isDestroyed()) {
            event.sender.send(replyChan, { event: eventName, response })
          }
        } catch (_e) {
          /* sender torn down */
        }
      }
      let req
      try {
        req = net.request({
          method: opts.method || 'GET',
          url: opts.url,
        })
      } catch (err) {
        reply('error', { status: 0, statusText: String(err?.message || err) })
        return
      }
      for (const [k, v] of Object.entries(opts.headers || {})) {
        try {
          req.setHeader(k, String(v))
        } catch (_e) {
          /* ignore invalid header */
        }
      }
      const chunks = []
      let timeoutId = null
      if (opts.timeout && Number.isFinite(opts.timeout)) {
        timeoutId = setTimeout(
          () => {
            try {
              req.abort()
            } catch {
              /* ignore */
            }
            reply('timeout', { status: 0, statusText: 'timeout' })
          },
          Math.min(60000, Number(opts.timeout)),
        )
      }
      req.on('response', (response) => {
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () => {
          if (timeoutId) clearTimeout(timeoutId)
          const body = Buffer.concat(chunks)
          const text = body.toString('utf-8')
          const headers = {}
          for (const [k, v] of Object.entries(response.headers || {})) {
            headers[k] = Array.isArray(v) ? v.join(', ') : v
          }
          reply('load', {
            status: response.statusCode,
            statusText: response.statusMessage,
            responseText: text,
            response: text,
            responseHeaders: headers,
            readyState: 4,
            finalUrl: opts.url,
          })
        })
      })
      req.on('error', (err) => {
        if (timeoutId) clearTimeout(timeoutId)
        reply('error', {
          status: 0,
          statusText: String(err?.message || 'request failed'),
          error: String(err?.message || err),
        })
      })
      if (opts.data != null) {
        try {
          req.write(typeof opts.data === 'string' ? opts.data : JSON.stringify(opts.data))
        } catch (_e) {
          /* ignore body write error */
        }
      }
      try {
        req.end()
      } catch (err) {
        if (timeoutId) clearTimeout(timeoutId)
        reply('error', { status: 0, statusText: String(err?.message || 'send failed') })
      }
    })

    // ----- GM_openInTab -----
    ipcMain.on('cool:us-open', async (_event, msg) => {
      try {
        if (typeof msg?.url !== 'string') return
        const inNewWindow = !!msg.opts?.newWindow
        await this.buildController().openVisit(msg.url, { inNewWindow })
      } catch (e) {
        console.warn('[cool/us] openInTab error', e)
      }
    })

    // ----- GM_setClipboard -----
    ipcMain.on('cool:us-clip', (_event, msg) => {
      try {
        clipboard.writeText(String(msg?.text ?? ''))
      } catch (e) {
        console.warn('[cool/us] clipboard error', e)
      }
    })

    // ----- GM_notification -----
    ipcMain.on('cool:us-notify', (_event, opts) => {
      try {
        if (!Notification || !Notification.isSupported()) return
        const n = new Notification({
          title: String(opts?.title || 'cool'),
          body: String(opts?.text || opts?.body || ''),
          silent: !!opts?.silent,
        })
        n.show()
      } catch (e) {
        console.warn('[cool/us] notify error', e)
      }
    })

    // ----- Ctrl+click on a page link → queue for later -----
    // Preload's capture-phase click listener forwards Ctrl/Cmd+click on
    // <a href> here instead of letting the browser open a new tab. We map
    // the sender's webContents id back to its current visit so the queued
    // row gets the right parent (so the graph shows where the thread came
    // from). Errors are swallowed — queueing must not surface a dialog.
    ipcMain.on('cool:queue-link', async (event, msg) => {
      try {
        const url = typeof msg?.url === 'string' ? msg.url : null
        if (!url) return
        const wcId = event.sender.id
        const parentVisitId = this.visitTracker?.currentVisitId(wcId) ?? null
        const hintTitle = typeof msg?.text === 'string' ? msg.text : null
        await this.buildController().queueVisit(url, { parentVisitId, hintTitle })
      } catch (e) {
        console.warn('[cool/queue] queue-link failed', e)
      }
    })

    // ----- Find-in-page (Ctrl+F → side panel in chrome host) -----
    // Chrome host owns the panel UI; we inject scan / jump scripts into
    // the active page's webContents. Scan returns a list of matches with
    // surrounding snippets; jump scrolls to + visually highlights the Nth
    // match by re-walking the DOM in document order.
    const FIND_CLEAR_JS = `(function () {
      const marks = document.querySelectorAll('mark[data-cool-find]')
      for (const m of marks) {
        const p = m.parentNode
        if (!p) continue
        p.replaceChild(document.createTextNode(m.textContent || ''), m)
        p.normalize()
      }
      return true
    })()`

    const findScanJs = (query) => `(function (q) {
      const marks = document.querySelectorAll('mark[data-cool-find]')
      for (const m of marks) {
        const p = m.parentNode
        if (!p) continue
        p.replaceChild(document.createTextNode(m.textContent || ''), m)
        p.normalize()
      }
      if (!q) return []
      const out = []
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
        acceptNode(n) {
          const t = n.parentNode && n.parentNode.tagName
          if (t === 'SCRIPT' || t === 'STYLE' || t === 'NOSCRIPT') return NodeFilter.FILTER_REJECT
          return n.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
        },
      })
      const needle = q.toLowerCase()
      let idx = 0
      let node
      while ((node = walker.nextNode())) {
        const text = node.nodeValue || ''
        const low = text.toLowerCase()
        let pos = 0
        while (true) {
          const hit = low.indexOf(needle, pos)
          if (hit < 0) break
          const s = Math.max(0, hit - 30)
          const e = Math.min(text.length, hit + needle.length + 30)
          const snippet = (s > 0 ? '\\u2026' : '') + text.slice(s, e) + (e < text.length ? '\\u2026' : '')
          out.push({ idx, snippet, hitOffset: hit - s + (s > 0 ? 1 : 0), hitLen: needle.length })
          idx++
          if (out.length >= 500) return out
          pos = hit + needle.length
        }
      }
      return out
    })(${JSON.stringify(query)})`

    const findJumpJs = (query, targetIdx) => `(function (q, target) {
      const marks = document.querySelectorAll('mark[data-cool-find]')
      for (const m of marks) {
        const p = m.parentNode
        if (!p) continue
        p.replaceChild(document.createTextNode(m.textContent || ''), m)
        p.normalize()
      }
      if (!q) return false
      const needle = q.toLowerCase()
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
        acceptNode(n) {
          const t = n.parentNode && n.parentNode.tagName
          if (t === 'SCRIPT' || t === 'STYLE' || t === 'NOSCRIPT') return NodeFilter.FILTER_REJECT
          return n.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
        },
      })
      let idx = 0
      let node
      while ((node = walker.nextNode())) {
        const text = node.nodeValue || ''
        const low = text.toLowerCase()
        let pos = 0
        while (true) {
          const hit = low.indexOf(needle, pos)
          if (hit < 0) break
          if (idx === target) {
            const parent = node.parentNode
            if (!parent) return false
            const before = text.slice(0, hit)
            const hitText = text.slice(hit, hit + needle.length)
            const after = text.slice(hit + needle.length)
            const frag = document.createDocumentFragment()
            if (before) frag.appendChild(document.createTextNode(before))
            const mark = document.createElement('mark')
            mark.dataset.coolFind = '1'
            mark.style.cssText = 'background:#ffd166;color:#0d0d14;outline:2px solid #ff8e5c;border-radius:2px;padding:0 1px;'
            mark.textContent = hitText
            frag.appendChild(mark)
            if (after) frag.appendChild(document.createTextNode(after))
            parent.replaceChild(frag, node)
            mark.scrollIntoView({ behavior: 'smooth', block: 'center' })
            return true
          }
          idx++
          pos = hit + needle.length
        }
      }
      return false
    })(${JSON.stringify(query)}, ${Number(targetIdx) | 0})`

    const findActiveTab = (event) => {
      const senderWin = BrowserWindow.fromWebContents(event.sender)
      if (!senderWin) return null
      const tabbed = this.windows.find((w) => w.window === senderWin)
      return tabbed?.tabs?.selected ?? null
    }

    ipcMain.handle('cool:find-search', async (event, payload) => {
      const tab = findActiveTab(event)
      if (!tab || !tab.webContents || tab.webContents.isDestroyed()) return []
      const q = typeof payload?.query === 'string' ? payload.query : ''
      try {
        return (await tab.webContents.executeJavaScript(findScanJs(q), true)) || []
      } catch (e) {
        console.warn('[cool/find] scan failed', e)
        return []
      }
    })

    ipcMain.on('cool:find-jump', async (event, payload) => {
      const tab = findActiveTab(event)
      if (!tab || !tab.webContents || tab.webContents.isDestroyed()) return
      const q = typeof payload?.query === 'string' ? payload.query : ''
      const target = Number(payload?.idx) | 0
      try {
        await tab.webContents.executeJavaScript(findJumpJs(q, target), true)
      } catch (e) {
        console.warn('[cool/find] jump failed', e)
      }
    })

    ipcMain.on('cool:find-clear', async (event) => {
      const tab = findActiveTab(event)
      if (!tab || !tab.webContents || tab.webContents.isDestroyed()) return
      try {
        await tab.webContents.executeJavaScript(FIND_CLEAR_JS, true)
      } catch (_e) {
        /* page may have navigated */
      }
    })

    ipcMain.on('cool:find-panel-width', (event, payload) => {
      const senderWin = BrowserWindow.fromWebContents(event.sender)
      if (!senderWin) return
      const tabbed = this.windows.find((w) => w.window === senderWin)
      if (!tabbed) return
      const width = Math.max(0, Math.min(800, Number(payload?.width) || 0))
      senderWin.coolExtraRightInset = width
      const tab = tabbed.tabs.selected
      if (tab && typeof tab.setExtraRightInset === 'function') {
        tab.setExtraRightInset(width)
      }
    })

    // ----- Downloads pane bridge -----
    // Chrome's DownloadsPanel calls list() on open + on every update push.
    // Cancel / open / show-in-folder / clear-completed go through here too.
    ipcMain.handle('cool:downloads-list', async () => {
      return this.downloads ? this.downloads.list() : []
    })
    ipcMain.on('cool:downloads-cancel', (_e, payload) => {
      if (!this.downloads) return
      const id = String(payload?.id ?? '')
      if (id) this.downloads.cancel(id)
    })
    ipcMain.on('cool:downloads-open', (_e, payload) => {
      if (!this.downloads) return
      const id = String(payload?.id ?? '')
      if (id) this.downloads.openFile(id)
    })
    ipcMain.on('cool:downloads-show', (_e, payload) => {
      if (!this.downloads) return
      const id = String(payload?.id ?? '')
      if (id) this.downloads.showInFolder(id)
    })
    ipcMain.on('cool:downloads-clear', () => {
      if (this.downloads) this.downloads.clearCompleted()
    })

    // ----- Floating bubble popover (chrome-extension `?mode=popover`) -----
    // The bubble pill in the chrome host posts its viewport rect; we open
    // a transparent frameless BrowserWindow positioned right below the
    // pill in screen coords. Going through a separate window is the only
    // way to render on top of the page tab's WebContentsView (which sits
    // above the chrome HTML and ignores CSS z-index).
    ipcMain.on('cool:bubble-popover-open', (event, rect) => {
      const senderWin = BrowserWindow.fromWebContents(event.sender)
      if (!senderWin) return
      this.openBubblePopover(senderWin, rect)
    })

    ipcMain.on('cool:bubble-popover-close', (_event) => {
      this.closeBubblePopover()
    })

    // ----- Picture-in-Picture trigger -----
    // Chromium's PiP API needs a user gesture and a target <video>. The
    // gesture comes from executeJavaScript's userGesture flag (true); we
    // scan the page for the most likely video (currently playing, then
    // largest visible), strip the rare `disablePictureInPicture` opt-out
    // so sites like older YouTube embeds still cooperate, and call
    // requestPictureInPicture(). The floating-window UI + back-to-tab
    // arrow are Chromium's, no work on our side. Returns { ok, reason }
    // so the chrome can surface "no video on this page" if applicable.
    const PIP_JS = `(async function () {
      try {
        const videos = Array.from(document.querySelectorAll('video'))
        if (!videos.length) return { ok: false, reason: 'no-video' }
        videos.sort((a, b) => {
          const pa = a.paused ? 0 : 1
          const pb = b.paused ? 0 : 1
          if (pa !== pb) return pb - pa
          return (b.clientWidth * b.clientHeight) - (a.clientWidth * a.clientHeight)
        })
        const v = videos[0]
        if (v.disablePictureInPicture) v.disablePictureInPicture = false
        v.removeAttribute && v.removeAttribute('disablepictureinpicture')
        await v.requestPictureInPicture()
        return { ok: true }
      } catch (e) {
        return { ok: false, reason: String((e && e.message) || e) }
      }
    })()`

    ipcMain.handle('cool:pip-open', async (event) => {
      const tab = findActiveTab(event)
      if (!tab?.webContents || tab.webContents.isDestroyed()) return { ok: false, reason: 'no-tab' }
      try {
        return await tab.webContents.executeJavaScript(PIP_JS, true)
      } catch (e) {
        return { ok: false, reason: String(e?.message || e) }
      }
    })
  }

  /** Spawn / reposition the floating popover above the active page tab. */
  openBubblePopover(parentWindow, rect) {
    // Single popover at a time. If one is still up (user clicked pill
    // twice), close it before creating a new one.
    this.closeBubblePopover()

    const cb = parentWindow.getContentBounds()
    const width = 320
    const height = 480
    const x = Math.round((cb.x ?? 0) + (rect?.x ?? 0))
    const y = Math.round((cb.y ?? 0) + (rect?.y ?? 0))

    // Solid (non-transparent) window: on Windows, `transparent: true` plus a
    // parent window often shows a white DWM fallback edge. Going opaque
    // makes the window itself the popover card — shadow comes from the OS.
    const popover = new BrowserWindow({
      parent: parentWindow,
      x,
      y,
      width,
      height,
      frame: false,
      hasShadow: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      show: false,
      backgroundColor: '#141422',
      webPreferences: {
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
      },
    })

    const params = new URLSearchParams()
    if (parentWindow.coolApiBase) params.set('api', parentWindow.coolApiBase)
    if (parentWindow.coolApiToken) params.set('token', parentWindow.coolApiToken)
    params.set('mode', 'popover')
    const url = `chrome-extension://${webuiExtensionId}/index.html?${params.toString()}`
    popover.loadURL(url)
    popover.setMenuBarVisibility(false)
    // winri (and several other Win11 tiling WMs) recognise a sentinel in the
    // window title as an opt-out. skipTaskbar already hides this from the
    // user; adding the marker keeps winri from yanking the popover into its
    // tiling layout. Set AFTER loadURL so the page can't immediately
    // overwrite document.title (popover mode shouldn't, but be defensive).
    popover.setTitle('[Winri Ignore Window] cool popover')
    popover.webContents.on('page-title-updated', (e) => {
      e.preventDefault()
      popover.setTitle('[Winri Ignore Window] cool popover')
    })

    // Auto-close on blur, but only AFTER the window has settled. On Windows
    // a freshly shown frameless+parented popover briefly flickers focus
    // during DWM composition handoff, which would otherwise fire blur
    // immediately and slam the popover shut.
    let blurArmed = false
    popover.once('ready-to-show', () => {
      popover.show()
      try {
        popover.focus()
      } catch (_e) {
        /* ignore */
      }
      try {
        parentWindow.webContents.send('cool:bubble-popover-opened')
      } catch (_e) {
        /* parent gone */
      }
      setTimeout(() => {
        blurArmed = true
      }, 250)
    })

    popover.on('blur', () => {
      if (!blurArmed) return
      // Defer the actual close so a brief OS-level focus excursion (e.g.
      // a Tab destruction below triggers Chromium to refocus the chrome
      // window for a frame) doesn't slam the popover. If the popover is
      // refocused within 100 ms, abort the close.
      setTimeout(() => {
        if (!popover || popover.isDestroyed()) return
        if (popover.isFocused()) return
        try {
          popover.close()
        } catch (_e) {
          /* already closing */
        }
      }, 100)
    })

    popover.on('closed', () => {
      if (this.bubblePopoverWindow === popover) {
        this.bubblePopoverWindow = null
      }
      try {
        parentWindow.webContents.send('cool:bubble-popover-closed')
      } catch (_e) {
        /* parent gone */
      }
    })

    this.bubblePopoverWindow = popover
  }

  closeBubblePopover() {
    const p = this.bubblePopoverWindow
    if (!p || p.isDestroyed()) {
      this.bubblePopoverWindow = null
      return
    }
    try {
      p.close()
    } catch (_e) {
      /* ignore */
    }
    this.bubblePopoverWindow = null
  }

  /**
   * Wire userscript injection to a page webContents. Three injection phases
   * (document-start / document-end / document-idle) map to the closest
   * Electron events. Skips chrome-extension:// and internal URLs — the
   * chrome UI + graph iframe shouldn't run user scripts.
   */
  attachUserscriptInjector(webContents) {
    const shouldSkip = (url) =>
      !url ||
      url.startsWith('chrome-extension://') ||
      url.startsWith('chrome://') ||
      url.startsWith('about:') ||
      url.startsWith('cool://') ||
      url.startsWith('devtools://')
    const inject = (runAt) => {
      if (!this.userscriptRepo) return
      const url = webContents.getURL()
      if (shouldSkip(url)) return
      let scripts = []
      try {
        scripts = buildRunListForUrl(this.userscriptRepo, url, runAt)
      } catch (e) {
        console.warn('[cool/us] match error', e)
        return
      }
      for (const s of scripts) {
        try {
          webContents
            .executeJavaScript(wrapForExecution(s), true)
            .catch((e) => console.warn('[cool/us] exec failed', s.id, e?.message))
        } catch (e) {
          console.warn('[cool/us] exec sync throw', s.id, e?.message)
        }
      }
    }
    webContents.on('did-frame-navigate', (_e, _url, _http, _frame, isMainFrame) => {
      if (!isMainFrame) return
      inject('document-start')
    })
    webContents.on('dom-ready', () => inject('document-end'))
    webContents.on('did-finish-load', () => {
      setTimeout(() => inject('document-idle'), 50)
    })
  }

  initSession() {
    this.session = session.defaultSession

    // Remove Electron and App details to closer emulate Chrome's UA
    const userAgent = this.session
      .getUserAgent()
      .replace(/\sElectron\/\S+/, '')
      .replace(new RegExp(`\\s${app.getName()}/\\S+`), '')
    this.session.setUserAgent(userAgent)

    // Permission policy. Electron defaults to DENY when no handler is set,
    // which breaks 1Password passkey creation (needs webauthn), Slack-style
    // notifications, etc. As a single-user daily-driver we default-allow
    // common page-initiated permissions and deny risky device APIs that
    // would warrant explicit consent (USB, serial, HID, midiSysex).
    const ALLOWED = new Set([
      'clipboard-read',
      'clipboard-sanitized-write',
      'fullscreen',
      'pointerLock',
      'keyboardLock',
      'notifications',
      'idle-detection',
      'storage-access',
      'top-level-storage-access',
      'display-capture',
      'window-management',
      'media', // camera/microphone — TODO: prompt UI
      'geolocation', // TODO: prompt UI
      'mediaKeySystem',
      'midi',
      'speaker-selection',
      'openExternal',
      // Web Serial — port-pick prompt below is the consent gate, so the
      // permission itself is allowed. Used for esptool-js / web flashers
      // talking to ESP devices over USB-serial.
      'serial',
      // PermissionCheckHandler-specific values for WebAuthn passkey flows:
      'webauthn-create',
      'webauthn-get',
    ])
    const DENIED = new Set(['usb', 'hid', 'midiSysex'])
    this.session.setPermissionRequestHandler((_wc, permission, callback) => {
      if (DENIED.has(permission)) return callback(false)
      if (ALLOWED.has(permission)) return callback(true)
      // Default-allow unknowns for now — easier to debug. Tighten later.
      callback(true)
    })
    this.session.setPermissionCheckHandler((_wc, permission /* , origin, details */) => {
      if (DENIED.has(permission)) return false
      if (ALLOWED.has(permission)) return true
      return true
    })

    // Web Serial port picker. Fires when a page calls
    // navigator.serial.requestPort(). We show a native menu at the cursor
    // with every available port; click one to grant access, dismiss to
    // cancel. The follow-up setDevicePermissionHandler greenlights any
    // serial port the user already picked so reloads don't re-prompt.
    this.session.on('select-serial-port', (event, portList, webContents, callback) => {
      event.preventDefault()
      if (!portList || portList.length === 0) {
        callback('')
        return
      }
      const win = this.getWindowFromWebContents(webContents)
      const items = portList.map((p) => {
        const vidPid =
          p.vendorId && p.productId
            ? ` (${String(p.vendorId).padStart(4, '0').toUpperCase()}:${String(p.productId)
                .padStart(4, '0')
                .toUpperCase()})`
            : ''
        const label = `${p.portName || p.displayName || p.portId}${
          p.displayName && p.displayName !== p.portName ? ' — ' + p.displayName : ''
        }${vidPid}`
        return new MenuItem({
          label,
          click: () => callback(p.portId),
        })
      })
      items.push(
        new MenuItem({ type: 'separator' }),
        new MenuItem({ label: 'Cancel', click: () => callback('') }),
      )
      const menu = Menu.buildFromTemplate(items)
      if (win) menu.popup({ window: win })
      else menu.popup()
    })
    // Persist the user's port pick: any subsequent permission check for
    // a serial port the page already obtained returns true so reloads
    // and re-opens don't re-prompt. Other device classes (usb/hid) stay
    // denied because they're not in our ALLOWED list.
    this.session.setDevicePermissionHandler((details) => {
      if (details.deviceType === 'serial') return true
      return false
    })

    // Downloads tracker — listens for will-download on the default
    // session, broadcasts state changes to the chrome's DownloadsPanel.
    this.downloads = new DownloadManager()
    this.downloads.attach(this.session)

    // Built-in ad blocker — wraps @ghostery/adblocker-electron with our
    // own counters + allowlist. Deferred to next tick because db + bus
    // are wired in initCool() which runs after initSession().
    setImmediate(() => {
      if (!this.db?.handle || !this.bus) {
        console.warn('[cool/adblock] db/bus not ready, skipping init')
        return
      }
      this.adBlocker = new AdBlocker({
        db: this.db.handle,
        cacheDir: app.getPath('userData'),
      })
      const applyAdBlockPolicy = async () => {
        const enabledRow = this.db.handle
          .prepare('SELECT value FROM kv WHERE key = ?')
          .get('settings:ad_block_enabled')
        const allowlistRow = this.db.handle
          .prepare('SELECT value FROM kv WHERE key = ?')
          .get('settings:ad_block_allowlist')
        const cookieRow = this.db.handle
          .prepare('SELECT value FROM kv WHERE key = ?')
          .get('settings:cookie_banner_killer')
        const wantEnabled = !enabledRow || enabledRow.value !== '0' // default ON
        const includeCookies = !cookieRow || cookieRow.value !== '0' // default ON
        const hosts = ((allowlistRow && allowlistRow.value) || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
        this.adBlocker.setAllowlist(hosts)
        if (wantEnabled) {
          try {
            await this.adBlocker.enable(this.session, includeCookies)
          } catch (e) {
            console.warn('[cool/adblock] enable failed', e)
          }
        } else if (!wantEnabled && this.adBlocker.enabled) {
          this.adBlocker.disable()
        }
      }
      applyAdBlockPolicy()
      this.bus.on((evt) => {
        if (evt.type !== 'settings.updated') return
        if (
          !evt.keys.some(
            (k) =>
              k === 'ad_block_enabled' ||
              k === 'ad_block_allowlist' ||
              k === 'cookie_banner_killer',
          )
        )
          return
        applyAdBlockPolicy()
      })
    })

    this.session.serviceWorkers.on('running-status-changed', (event) => {
      console.info(`service worker ${event.versionId} ${event.runningStatus}`)
    })

    if (process.env.SHELL_DEBUG) {
      this.session.serviceWorkers.once('running-status-changed', () => {
        const tab = this.windows[0]?.getFocusedTab()
        if (tab) {
          tab.webContents.inspectServiceWorker()
        }
      })
    }
  }

  createWindow(options) {
    const win = new TabbedBrowserWindow({
      ...options,
      urls: this.urls,
      extensions: this.extensions,
      tracker: this.visitTracker,
      thumbnailer: this.thumbnailer,
      scraper: this.scraper,
      bus: this.bus,
      pendingSpawnParents: this.pendingSpawnParents,
      isIncognito: !!options?.isIncognito,
      apiBase: this.apiBase,
      apiToken: this.apiToken,
      // Graph UI is served by the API host at /ui/. Override via env for dev.
      graphBase: process.env.COOL_GRAPH_URL || (this.apiBase ? `${this.apiBase}/ui/` : null),
      window: {
        title: 'cool',
        width: 1280,
        height: 720,
        frame: false,
        icon: PATHS.ICON,
        backgroundColor: this._currentThemeColors().bg,
        titleBarStyle: 'hidden',
        titleBarOverlay: {
          height: 31,
          color: this._currentThemeColors().bg,
          symbolColor: this._currentThemeColors().text,
        },
        webPreferences: {
          sandbox: true,
          nodeIntegration: false,
          enableRemoteModule: false,
          contextIsolation: true,
          worldSafeExecuteJavaScript: true,
        },
      },
    })
    this.windows.push(win)

    if (process.env.SHELL_DEBUG) {
      win.webContents.openDevTools({ mode: 'detach' })
    }

    return win
  }

  createInitialWindow() {
    this.createWindow()
  }

  async onWebContentsCreated(event, webContents) {
    const type = webContents.getType()
    const url = webContents.getURL()
    console.log(`'web-contents-created' event [type:${type}, url:${url}]`)

    if (process.env.SHELL_DEBUG && ['backgroundPage', 'remote'].includes(webContents.getType())) {
      webContents.openDevTools({ mode: 'detach', activate: true })
    }

    // Userscript injection on every page-type webContents. We only inject
    // into normal page tabs (not the chrome UI's host webContents). The
    // attach helper itself URL-filters on each event to also skip
    // chrome-extension URLs that page tabs occasionally land on.
    if (type !== 'backgroundPage' && type !== 'remote') {
      this.attachUserscriptInjector(webContents)
    }

    // When a page WebContentsView gains keyboard focus (user clicked into the
    // page), tell the chrome UI to close any open dropdowns/popovers — its own
    // click-outside listener can't see clicks that happen inside a different
    // WebContents.
    webContents.on('focus', () => {
      const win = this.getWindowFromWebContents(webContents)
      if (!win) return
      // Don't fire for the chrome UI host itself focusing.
      if (win.webContents === webContents) return
      try {
        win.webContents.send('cool:close-dropdowns')
      } catch (_e) {
        /* host gone */
      }
    })

    // Main-process keybinding interception. Window-level keydown listeners in
    // the React chrome UI only fire when the chrome WebContents itself is
    // focused — they never reach across to the active visit's page WebContents.
    // We catch the chord here and forward the action, so shortcuts work from
    // any focus state.
    webContents.on('before-input-event', (e, input) => {
      if (input.type !== 'keyDown') return

      // Esc in any webContents → ask chrome UI to close popovers. Don't
      // preventDefault — Esc has legit page-level uses (dismiss fullscreen,
      // close modals on the page).
      if (input.key === 'Escape' && !input.control && !input.meta && !input.shift && !input.alt) {
        const win = this.getWindowFromWebContents(webContents) || this.getFocusedWindow()
        if (win) {
          try {
            win.webContents.send('cool:close-dropdowns')
          } catch (_e) {
            /* host gone */
          }
        }
        // fall through; don't preventDefault
      }

      const mod = input.control || input.meta
      if (!mod) return
      const k = input.key?.toLowerCase()
      const shift = input.shift
      const win = this.getWindowFromWebContents(webContents) || this.getFocusedWindow()
      if (!win) return

      if (k === 'g' && !shift) {
        e.preventDefault()
        this.openGraphView(win)
      } else if (k === 'e' && !shift) {
        e.preventDefault()
        this.openActiveViewsPanel(win)
      } else if (k === 'f' && !shift) {
        e.preventDefault()
        try {
          // Shift keyboard focus from the page WebContentsView to the
          // chrome host so the FindPanel's input can immediately receive
          // keystrokes. Without this, the input mounts but typing still
          // goes to the page.
          win.webContents.focus()
          win.webContents.send('cool:toggle-find')
        } catch (_e) {
          /* host gone */
        }
      } else if (k === 'j' && !shift) {
        e.preventDefault()
        try {
          win.webContents.send('cool:toggle-downloads')
        } catch (_e) {
          /* host gone */
        }
      } else if (k === 'p' && shift) {
        e.preventDefault()
        try {
          win.webContents.focus()
          win.webContents.send('cool:toggle-command-palette')
        } catch (_e) {
          /* host gone */
        }
      } else if (k === 'd' && shift) {
        e.preventDefault()
        try {
          win.webContents.executeJavaScript(
            `window.dispatchEvent(new CustomEvent('cool:toggle-debug'))`,
            true,
          )
        } catch (_e) {
          /* host gone */
        }
      } else if (k === 't' && !shift) {
        e.preventDefault()
        win.tabs.create()
      } else if (k === 'w' && !shift) {
        e.preventDefault()
        const sel = win.tabs.selected
        if (sel) win.tabs.remove(sel.id)
      } else if (k === 'l' && !shift) {
        e.preventDefault()
        // The chrome UI's URL bar lives in the BrowserWindow's host webContents.
        // Focus it directly via executeJavaScript.
        win.webContents.focus()
        win.webContents.executeJavaScript(
          'document.getElementById("cool-urlbar")?.focus(); document.getElementById("cool-urlbar")?.select?.()',
          true,
        )
      } else if (k === 'd' && !shift) {
        e.preventDefault()
        this.starCurrentPage(win)
      } else if (k === 'n' && shift) {
        e.preventDefault()
        this.createWindow({ isIncognito: true })
      }
    })

    webContents.setWindowOpenHandler((details) => {
      switch (details.disposition) {
        case 'foreground-tab':
        case 'background-tab':
        case 'new-window': {
          return {
            action: 'allow',
            outlivesOpener: true,
            createWindow: ({ webContents: guest, webPreferences }) => {
              // Record spawn parent before tab creation so the tab-created
              // listener can attach the tracker with parent context.
              const parentVisitId = this.visitTracker?.currentVisitId(webContents.id) ?? null
              if (parentVisitId && guest?.id != null) {
                this.pendingSpawnParents.set(guest.id, parentVisitId)
              }
              const win = this.getWindowFromWebContents(webContents)
              const tab = win.tabs.create({ webContents: guest, webPreferences })
              tab.loadURL(details.url)
              return tab.webContents
            },
          }
        }
        default:
          return { action: 'allow' }
      }
    })

    webContents.on('context-menu', (event, params) => {
      const menu = buildChromeContextMenu({
        params,
        webContents,
        extensionMenuItems: this.extensions.getContextMenuItems(webContents, params),
        // cool_browser vocabulary: visits, not tabs. The override must supply
        // a full labels object — the package doesn't deep-merge.
        labels: COOL_CONTEXT_LABELS,
        openLink: (url, disposition) => {
          const win = this.getFocusedWindow()
          // Carry the spawn relationship: the right-clicked page is the
          // parent visit, the newly-opened tab is its spawned child. Without
          // this the new node looks orphaned in Rabbit-Hole / Discovery.
          const parentVisitId = this.visitTracker?.currentVisitId(webContents.id) ?? null

          switch (disposition) {
            case 'new-window': {
              // TODO: thread parent through TabbedBrowserWindow's initial tab
              // for full spawn-tracking in new-window case.
              this.createWindow({ initialUrl: url })
              break
            }
            default: {
              // Dedupe: if any tab already has this URL active, focus it
              // instead of opening a duplicate.
              const existing = this.findTabByUrl(url)
              if (existing) {
                this.focusTab(existing.window, existing.tab)
                return
              }
              const tab = win.tabs.create()
              if (parentVisitId && tab?.webContents?.id != null) {
                this.visitTracker?.setNextSpawnParent(tab.webContents.id, parentVisitId)
              }
              tab.loadURL(url)
            }
          }
        },
      })

      // Prefix items inserted above the package-built link items.
      // Order (top to bottom): [Queue for later] then [Search the web for X],
      // then a separator. Built once and inserted in order so the indexes
      // stay aligned no matter which combination of prefixes is present.
      const prefixItems = []

      // "Queue for later" — only when a link was actually right-clicked.
      const linkUrl = params.linkURL || ''
      if (linkUrl) {
        const parentVisitId = this.visitTracker?.currentVisitId(webContents.id) ?? null
        // params.linkText is the anchor's visible text — use as hint
        // title so the queue chip shows something meaningful before
        // the page actually loads.
        const rawText = (params.linkText || '').replace(/\s+/g, ' ').trim()
        const hintTitle = rawText.slice(0, 200) || null
        prefixItems.push(
          new MenuItem({
            label: 'Queue for later',
            click: () => {
              this.buildController()
                .queueVisit(linkUrl, { parentVisitId, hintTitle })
                .catch((err) => console.warn('[cool/queue] menu queue failed', err))
            },
          }),
        )
      }

      // Selected-text → "Search the web for …". The spawned visit is
      // parented to the current visit (kind=spawn) so it shows up as a
      // branch in the Rabbit-Hole lens.
      const selection = (params.selectionText || '').trim()
      if (selection.length > 0) {
        const query = selection.slice(0, 200)
        const label = `Search the web for "${truncateForLabel(query, 40)}"`
        const win = this.getWindowFromWebContents(webContents)
        const parentVisitId = this.visitTracker?.currentVisitId(webContents.id) ?? null
        prefixItems.push(
          new MenuItem({
            label,
            click: () => {
              if (!win) return
              const newTab = win.tabs.create()
              if (parentVisitId && newTab?.webContents?.id != null) {
                this.pendingSpawnParents.set(newTab.webContents.id, {
                  visitId: parentVisitId,
                  kind: 'search',
                })
              }
              newTab.loadURL(`https://duckduckgo.com/?q=${encodeURIComponent(query)}`)
            },
          }),
        )
      }

      prefixItems.forEach((item, i) => menu.insert(i, item))
      if (prefixItems.length > 0) {
        menu.insert(prefixItems.length, new MenuItem({ type: 'separator' }))
      }

      menu.popup()
    })
  }
}

module.exports = Browser
