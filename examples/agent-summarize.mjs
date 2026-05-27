#!/usr/bin/env node
// Tiny example agent: connects to a running cool_browser, lists active visits,
// and for each one extracts a short content summary from the page.
//
// Run:
//   node examples/agent-summarize.mjs
//
// Token is read from %APPDATA%/cool/api_token.txt (Windows) or
// $XDG_DATA_HOME/cool/api_token.txt (Linux/macOS — adjust path).

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, platform } from 'node:os'

const API = process.env.COOL_API || 'http://127.0.0.1:17745'

function defaultTokenPath() {
  const env = process.env
  if (platform() === 'win32') return join(env.APPDATA || join(homedir(), 'AppData/Roaming'), 'cool', 'api_token.txt')
  if (platform() === 'darwin') return join(homedir(), 'Library/Application Support/cool/api_token.txt')
  return join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'cool/api_token.txt')
}

const TOKEN = process.env.COOL_TOKEN || readFileSync(defaultTokenPath(), 'utf8').trim()

const headers = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }

async function get(path) {
  const r = await fetch(API + path, { headers })
  if (!r.ok) throw new Error(`${r.status} on ${path}`)
  return r.json()
}
async function post(path, body) {
  const r = await fetch(API + path, { method: 'POST', headers, body: JSON.stringify(body) })
  if (!r.ok) throw new Error(`${r.status} on ${path}: ${await r.text()}`)
  return r.json()
}

const { visits } = await get('/visits/active')
console.log(`${visits.length} active visit(s)\n`)

for (const v of visits) {
  console.log(`— ${v.title || v.canonical_url}`)
  console.log(`  ${v.canonical_url}`)
  try {
    // Extract a 240-char excerpt of the readable text on the page.
    const { result } = await post(`/visits/${v.id}/extract`, {
      script: `
        const txt = document.body.innerText
          .replace(/\\s+/g, ' ')
          .trim()
        return txt.slice(0, 240)
      `,
    })
    console.log(`  ${result}\n`)
  } catch (err) {
    console.log(`  (extract failed: ${err.message})\n`)
  }
}
