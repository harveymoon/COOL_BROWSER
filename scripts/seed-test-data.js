#!/usr/bin/env node
/* Seed a few active + queued visits via the local API so we can test
 * popover / bubble flows without manually building state every restart.
 *
 * Usage:
 *   node scripts/seed-test-data.js          # default counts (3 active, 5 queued)
 *   node scripts/seed-test-data.js 2 8      # 2 active, 8 queued
 *
 * Requires cool to be running. Reads the bearer token from the file
 * cool writes on boot (logged on startup).
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const API = 'http://127.0.0.1:17745'
const TOKEN_PATH = path.join(os.homedir(), 'AppData', 'Roaming', 'cool', 'api_token.txt')

const ACTIVE_URLS = [
  'https://news.ycombinator.com/',
  'https://hackaday.com/',
  'https://github.com/electron/electron',
  'https://duckduckgo.com/?q=cool+browser',
  'https://www.wikipedia.org/',
]

const QUEUED_URLS = [
  'https://en.wikipedia.org/wiki/Tiling_window_manager',
  'https://www.smashingmagazine.com/',
  'https://www.nytimes.com/',
  'https://github.com/sub07/winri',
  'https://en.wikipedia.org/wiki/Sigma.js',
  'https://www.google.com/search?q=graph+visualization',
  'https://en.wikipedia.org/wiki/Electron_(software_framework)',
  'https://nodejs.org/',
]

async function main() {
  const argv = process.argv.slice(2)
  const activeN = Math.max(0, Math.min(ACTIVE_URLS.length, Number(argv[0]) || 3))
  const queuedN = Math.max(0, Math.min(QUEUED_URLS.length, Number(argv[1]) || 5))

  let token
  try {
    token = fs.readFileSync(TOKEN_PATH, 'utf8').trim()
  } catch (e) {
    console.error(`Couldn't read token at ${TOKEN_PATH}: ${e.message}`)
    console.error('Start cool first (yarn start), then re-run this script.')
    process.exit(1)
  }

  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  }

  console.log(`Seeding ${activeN} active + ${queuedN} queued visits…`)

  for (let i = 0; i < queuedN; i++) {
    const url = QUEUED_URLS[i]
    try {
      const r = await fetch(`${API}/visits/queue`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ url }),
      })
      const body = await r.text()
      console.log(`  queued [${r.status}] ${url}`)
      if (!r.ok) console.log(`    ${body}`)
    } catch (e) {
      console.error(`  queue failed ${url}: ${e.message}`)
    }
  }

  for (let i = 0; i < activeN; i++) {
    const url = ACTIVE_URLS[i]
    try {
      const r = await fetch(`${API}/visits`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ url, force_new: true }),
      })
      const body = await r.text()
      console.log(`  active [${r.status}] ${url}`)
      if (!r.ok) console.log(`    ${body}`)
    } catch (e) {
      console.error(`  active open failed ${url}: ${e.message}`)
    }
    // Small gap so loadURL navigations don't overlap.
    await new Promise((r) => setTimeout(r, 250))
  }

  console.log('Done. Open the bubble — you should see populated active + queued sections.')
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
