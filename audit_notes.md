# Code Audit — cool_browser

Automated review 2026-06-10. Items for the dev to address when time permits.

Scope: uncommitted local changes since 2026-05-27 (audio-state broadcast + speaker glyphs, Picture-in-Picture trigger, cool.exe dev rebrand, electron-forge packaging work). Files: `packages/shell/browser/main.js`, `packages/shell/preload.ts`, `packages/shell/forge.config.js`, `packages/core/src/events/bus.ts`, `packages/ui-graph/src/api/useAudiblePageIds.ts`, `packages/ui-graph/src/graph/GraphView.tsx`, `packages/ui-chrome/src/chrome/ActiveVisitsBubble.tsx`, `scripts/brand-electron-binary.js`.

---

## 1. WebSocket reconnect only works once — Medium

**File:** `packages/ui-graph/src/api/useAudiblePageIds.ts`, lines 45–48

```js
ws.onclose = () => {
  if (cancelled) return
  if (!retry) retry = setTimeout(connect, 2000)
}
```

`retry` is never reset to `null` after the timer fires. Sequence: first disconnect → `retry = timer#1` → 2s later `connect()` runs, but `retry` still holds the stale (already-fired) timer id. On the _second_ disconnect, `if (!retry)` is false, so no reconnect is ever scheduled again. After two API-server restarts (or two network blips), the audible set silently freezes for the lifetime of the graph view — speaker glyphs stop updating with no error.

**Fix:** clear the flag when the timer fires:

```js
if (!retry)
  retry = setTimeout(() => {
    retry = null
    connect()
  }, 2000)
```

Note: the identical latent bug exists in the pre-existing `useApiEvents.ts` (line 47), which this file was copied from — worth fixing both while you're in there.

---

## 2. `audio.changed` reports "playing", not "audible", and entries can get stuck — Medium

**File:** `packages/shell/browser/main.js`, lines 824–831

```js
tab.webContents.on('media-started-playing', () => emitAudio(true))
tab.webContents.on('media-paused', () => emitAudio(false))
```

Two problems:

1. **Muted media is reported as audible.** `media-started-playing` fires for muted/zero-volume playback. The comment claims the event means "volume > 0, not muted, actually emitting samples" — that is not what Electron guarantees. Meanwhile the chrome-bubble path gets `audible` from `electron-chrome-extensions` (`packages/electron-chrome-extensions/src/browser/api/tabs.ts:106`), which uses `webContents.isCurrentlyAudible()`. So a muted YouTube tab shows a speaker glyph in the graph but not in the bubble — the two surfaces disagree.

2. **Stale `audible: true` entries.** No `audible: false` is ever emitted when a tab is closed mid-playback or navigates away (and `emitAudio` resolves `pageId` _at event time_, so a `media-paused` fired during/after navigation can resolve to the _new_ page's id, leaving the old pageId permanently in every client's `Set`). `useAudiblePageIds` accumulates these forever; revisiting that page later shows a phantom speaker glyph on its node.

**Fix:** wire the `'audio-state-changed'` event instead (it carries `event.audible` and reflects the true audible state, including mute), capture the pageId when audio _starts_ and emit `false` for that same pageId, and emit `audible: false` from the tab-close/`destroyed` path. Alternatively, have `useAudiblePageIds` drop pageIds on `visit.closed` events as a backstop.

---

## 3. Unpacked-extension auto-load is now gated only by directory existence — Medium

**File:** `packages/shell/browser/main.js`, lines 1171–1175 (and `PATHS.LOCAL_EXTENSIONS`, line 238)

Previously: `if (!app.isPackaged) { await loadAllExtensions(...) }`. Now:

```js
if (fsBoot.existsSync(PATHS.LOCAL_EXTENSIONS)) {
  await loadAllExtensions(this.session, PATHS.LOCAL_EXTENSIONS, { allowUnpacked: true })
```

The rebrand workaround removed the dev-only gate entirely. In a packaged build, `ROOT_DIR` (`path.join(__dirname, '../../../../')` from inside `app.asar/.webpack/x64/main`) resolves to the install's `resources/` directory, so `PATHS.LOCAL_EXTENSIONS` = `<install>/resources/extensions`. If that folder ever exists — created by an installer mistake, or dropped there by any local process (per-user installs under `%LocalAppData%` are user-writable) — every extension in it is silently loaded with full extension privileges on every launch, with `allowUnpacked: true`. The old `!app.isPackaged` gate made packaged builds categorically refuse this; the structural check turns it into a quiet persistence vector and removes defense-in-depth.

**Fix:** keep a structural _dev_ check rather than a path-exists check, e.g. require that the repo markers exist too (`fsBoot.existsSync(path.join(ROOT_DIR, 'package.json')) && fsBoot.existsSync(PATHS.LOCAL_EXTENSIONS)`), or gate on an explicit env var (`COOL_DEV=1`) set by the forge start script — the same approach should back `pickPath` so all "am I dev?" decisions share one predicate.

---

## 4. PiP injection force-disables sites' `disablePictureInPicture` opt-out — Low

**File:** `packages/shell/browser/main.js`, lines 2818–2822 (inside `PIP_JS`)

```js
if (v.disablePictureInPicture) v.disablePictureInPicture = false
v.removeAttribute && v.removeAttribute('disablepictureinpicture')
```

This permanently mutates page DOM state to override an explicit site opt-out. It's user-initiated (so not a security hole per se), but: (a) some players (DRM video, conferencing apps) set this for functional reasons and may break or fight the change; (b) the mutation isn't restored afterward, so the page's own logic that reads the property sees a value it never set. Also note the IPC result (`{ ok, reason }`) is page-controlled — currently only `console.warn`ed in the chrome UI, which is fine; keep it that way (never interpolate `reason` into chrome DOM/HTML).

**Fix:** consider only clearing the attribute transiently (restore after `requestPictureInPicture()` resolves), or respecting the opt-out and returning `{ ok: false, reason: 'pip-disabled' }` so the chrome can tell the user.

---

## 5. `copyDepTree` flattens all transitive deps into one node_modules — Low

**File:** `packages/shell/forge.config.js`, lines 38–59

`copyDepTree` copies every transitive dependency into a single flat `node_modules`, with `seen.add(name)` keyed by package _name_ only. If two externals depend on different major versions of the same package (common for `debug`, `semver`, `node-fetch`, etc.), whichever is resolved first wins and the other package gets a version it was never tested with — a class of bug that only appears in packaged builds and manifests as confusing runtime errors. It also silently skips copying when `dest` already exists (`if (!fs.existsSync(dest))`), so a stale copy from a previous build survives version bumps.

**Fix:** prefer letting the packager handle this (e.g. `@electron-forge/plugin-fuses` + externals via `forge`'s `packageAfterCopy` with `npm install --omit=dev` into the build dir, or `electron-builder`-style two-package layout). Short of that, at minimum compare versions before skipping the copy, and warn when two requesters want conflicting versions.

---

## 6. Speaker/PiP control is a non-focusable interactive element nested inside a button — Low

**File:** `packages/ui-chrome/src/chrome/ActiveVisitsBubble.tsx`, lines ~170–180

The PiP trigger is a `<span role="button" onClick={...}>` rendered _inside_ the bubble's `<button>`. Interactive content inside a `<button>` is invalid HTML, and the span has no `tabIndex` or keyboard handler, so the control is unreachable by keyboard (Enter/Space on the outer button fires `toggle`, never PiP). Click-wise it works today only because of `stopPropagation()`.

**Fix:** render the speaker/PiP control as a sibling element absolutely positioned over the pill (or convert the pill from `<button>` to a `div` with two real `<button>`s inside), and give the PiP control `tabIndex={0}` + Enter/Space handling.

---

## 7. `brand-electron-binary.js`: locked-binary copy can fail the whole install; size-only staleness check — Low

**File:** `scripts/brand-electron-binary.js`, lines 61–73, wired as root `postinstall` (`package.json:34`)

- If `cool.exe` is currently running (the dev left the browser open) when `yarn install` runs, `fs.copyFileSync` throws `EBUSY`/`EPERM` and the **entire install fails** via the postinstall hook. Wrap the copy in try/catch and exit 0 with a "close cool.exe and re-run yarn brand-electron" warning instead.
- Staleness is detected by file _size_ equality only. Two different Electron builds of identical size (or a partially-written previous copy that happens to match) would be kept. Compare mtime as well, or hash a fixed-size prefix — cheap and far more reliable.
