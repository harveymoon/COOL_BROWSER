// Minimal Electron + Mocha runner for @cool/core.
//
// Core's native deps (better-sqlite3, cr-sqlite) are built/loaded against
// Electron's ABI, so tests must run inside the Electron binary rather than
// plain node. Specs are plain JS that require the compiled `dist/` output
// (run `yarn build` first; the `test` script does this for you).
const path = require('path')
const { app } = require('electron')

process.on('uncaughtException', (err) => {
  console.error('Unhandled exception in core spec runner:', err)
  process.exit(1)
})

app.on('window-all-closed', () => null)

app.whenReady().then(async () => {
  const Mocha = require('mocha')
  const mocha = new Mocha({ ui: 'bdd', reporter: 'spec', timeout: 20000 })

  const specDir = __dirname
  const fs = require('fs')
  for (const f of fs.readdirSync(specDir)) {
    if (f.endsWith('.spec.js')) mocha.addFile(path.join(specDir, f))
  }

  mocha.run((failures) => {
    process.exit(failures ? 1 : 0)
  })
})
