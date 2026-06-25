#!/usr/bin/env node
/*
 * Dev-time rebrand of node_modules/electron/dist/electron.exe -> cool.exe.
 *
 * Electron's npm wrapper reads `node_modules/electron/path.txt` to decide
 * which file under `dist/` to spawn. Default is "electron.exe". By writing
 * a COPY at `dist/cool.exe` and updating `path.txt` to point at it, every
 * `yarn start` (which routes through electron-forge -> the `electron`
 * package) launches a process named cool.exe -- so Win32 callers
 * (Task Manager, winri, desk_deck, Streamdeck-style apps) see
 * `cool.exe` via GetModuleFileName instead of `electron.exe`.
 *
 * Why a copy, not a rename: some tooling (electron-rebuild, certain
 * native module postinstalls, scripts grepping for "electron.exe")
 * expects the original filename to exist. Cost is ~250 MB of disk
 * for the duplicate.
 *
 * Idempotent: re-running with cool.exe already present and path.txt
 * pointing at it is a no-op. Re-run after `yarn install` (the root
 * postinstall hook does this automatically) since yarn restores the
 * default electron.exe / path.txt.
 */
const fs = require('fs')
const path = require('path')

const TARGET_NAME = 'cool.exe'
const REPO_ROOT = path.resolve(__dirname, '..')
const ELECTRON_PKG = path.join(REPO_ROOT, 'node_modules', 'electron')
const DIST_DIR = path.join(ELECTRON_PKG, 'dist')
const PATH_TXT = path.join(ELECTRON_PKG, 'path.txt')

function log(msg) {
  console.log(`[brand-electron] ${msg}`)
}

function bailQuiet(msg) {
  // Quiet exit so a missing/un-installed electron package doesn't
  // break the postinstall pipeline for non-shell workspaces.
  log(msg)
  process.exit(0)
}

if (process.platform !== 'win32') {
  bailQuiet('not win32 -- skipping (other platforms have different binary layouts)')
}

if (!fs.existsSync(DIST_DIR)) {
  bailQuiet(`no electron dist at ${DIST_DIR} (electron not installed yet?) -- skipping`)
}

const electronExe = path.join(DIST_DIR, 'electron.exe')
const coolExe = path.join(DIST_DIR, TARGET_NAME)

if (!fs.existsSync(electronExe)) {
  bailQuiet(`electron.exe missing at ${electronExe} -- nothing to brand`)
}

// Re-copy only when the source has changed (size mismatch is enough --
// electron version bumps land here). Saves ~250 MB of needless IO on
// repeat installs.
let needsCopy = true
if (fs.existsSync(coolExe)) {
  const a = fs.statSync(electronExe).size
  const b = fs.statSync(coolExe).size
  if (a === b) needsCopy = false
}

if (needsCopy) {
  log(`copying ${electronExe} -> ${coolExe}`)
  fs.copyFileSync(electronExe, coolExe)
} else {
  log(`${coolExe} already matches electron.exe size, skipping copy`)
}

const currentPathTxt = fs.existsSync(PATH_TXT) ? fs.readFileSync(PATH_TXT, 'utf8').trim() : ''
if (currentPathTxt !== TARGET_NAME) {
  log(`updating path.txt: ${currentPathTxt || '(empty)'} -> ${TARGET_NAME}`)
  fs.writeFileSync(PATH_TXT, TARGET_NAME)
} else {
  log(`path.txt already points to ${TARGET_NAME}`)
}

log('done -- next `yarn start` will launch as cool.exe')
