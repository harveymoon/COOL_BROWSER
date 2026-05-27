# cool_browser Local API

A localhost HTTP + WebSocket API for reading and driving `cool_browser`. Designed for agents, automation scripts, and companion apps.

- **Host:** `127.0.0.1` only (never bound to LAN)
- **Default port:** `17745`
- **Auth:** bearer token, generated on first launch
- **CORS:** open (server is localhost-only and token-gated)
- **Format:** JSON in / JSON out, except where noted

## Vocabulary

cool_browser does not use the word "tab" anywhere. The API mirrors this:

| Concept               | Term used          | Notes                              |
| --------------------- | ------------------ | ---------------------------------- |
| Currently-open page   | **Active visit**   | A `Visit` with `closed_at IS NULL` |
| Past page view        | **Previous visit** | A `Visit` with `closed_at` set     |
| Bookmark / favorite   | **Saved visit**    | A `Page` with `starred = 1`        |
| New-tab from a link   | **Spawned visit**  | `parent_kind = 'spawn'`            |
| Within-tab navigation | **Nav visit**      | `parent_kind = 'nav'`              |

A **page** is canonical-URL identity (one row per unique URL after canonicalization).
A **visit** is one continuous landing on a page in a tab — every navigation closes the current visit and opens a new one.

## Authentication

Two equivalent forms — clients use whichever fits the transport:

### Header (preferred for HTTP)

```
Authorization: Bearer <token>
```

### Query param (required for browser WebSocket)

```
ws://127.0.0.1:17745/events?token=<token>
```

### Token location

The token is written on first launch to:

- **Windows:** `%APPDATA%\cool\api_token.txt`
- **macOS:** `~/Library/Application Support/cool/api_token.txt`
- **Linux:** `$XDG_CONFIG_HOME/cool/api_token.txt` (default `~/.config/cool/api_token.txt`)

It is also revealed in the settings page (graph view → ⚙).

### Unauthenticated routes

- `GET /status` — health probe so clients can detect the server before fetching the token.
- `GET /ui/*` — the graph + settings UI bundle (auth is enforced for the data calls the UI makes).

## REST endpoints

### Status

```
GET /status
```

Response:

```json
{
  "ok": true,
  "schema_version": "1",
  "canonicalization_version": "2",
  "counts": {
    "pages": 412,
    "visits": 1208,
    "sessions": 73,
    "thumbnails": 88,
    "tags": 6,
    "starred": 22
  },
  "totals": { "total_dwell_ms": 17840022 }
}
```

### Active visits

```
GET /visits/active
```

Returns visits with `closed_at IS NULL`, joined with their page.

```json
{
  "visits": [
    {
      "id": "uuid",
      "page_id": "uuid",
      "tab_session_id": "uuid",
      "parent_visit_id": "uuid|null",
      "parent_kind": "nav|spawn|null",
      "session_id": "uuid|null",
      "opened_at": 1779000000000,
      "closed_at": null,
      "dwell_ms": 12000,
      "trigger": "link|typed|back|forward|reload|in_page|spawn|other|null",
      "was_incognito": 0,
      "canonical_url": "https://...",
      "domain": "example.com",
      "title": "Page title",
      "starred": 0,
      "visit_count": 3,
      "total_dwell_ms": 47000,
      "tag_names": "work|reading|null"
    }
  ]
}
```

`tag_names` is pipe-separated for cheap parsing — `tag_names?.split('|').filter(Boolean)`.

### Previous visits (history search)

```
GET /visits/previous?since=<unix-ms>&domain=<host>&q=<text>&limit=<n>
```

All query params optional. `q` substring-matches title and URL. Default `limit=200`, max `1000`. Returns same shape as `/visits/active`.

### Saved visits (bookmarks)

```
GET /visits/saved?tag=<name>
```

Returns starred pages, optionally filtered by tag.

```json
{
  "pages": [
    {
      "id": "uuid",
      "canonical_url": "https://...",
      "domain": "...",
      "title": "...",
      "visit_count": 5,
      "last_seen_at": 1779000000000
    }
  ]
}
```

### Single visit

```
GET /visits/:id
```

Same shape as a row in `/visits/active`. 404 if not found.

### Open a visit

```
POST /visits
Content-Type: application/json

{ "url": "https://...", "in_new_window": false, "is_incognito": false }
```

Creates a new active visit. Response:

```json
{ "visitId": "uuid|null", "webContentsId": 7 }
```

`visitId` may be null briefly if tracking hasn't attached yet (about:blank, blocked domains).

### Close a visit

```
DELETE /visits/:id
```

Returns `{ "closed": true }` or 404.

### Focus a visit

```
POST /visits/:id/focus
```

Raises its window + selects its tab. `{ "focused": true }` or 404.

### Navigate a visit

```
POST /visits/:id/navigate
{ "url": "https://..." }
```

Same tab, new URL. `{ "navigating": true }` or 404.

### Scroll

```
POST /visits/:id/scroll
{ "y": 800, "x": 0, "behavior": "smooth" }
```

`x` defaults to 0, `behavior` defaults to `"auto"`. `{ "scrolled": true }`.

### Click

```
POST /visits/:id/click
{ "selector": "button.submit" }
```

Finds the first element matching the CSS selector, scrolls it into view, calls `.click()`.

```json
{ "clicked": true }
{ "clicked": false, "reason": "no match" }
```

### Type

```
POST /visits/:id/type
{ "selector": "input[name=q]", "text": "hello world" }
```

Sets `value` via the native setter (so React/Vue/Svelte see the change), then fires `input` + `change` events.

```json
{ "typed": true }
{ "typed": false, "reason": "no match" }
```

### Extract (arbitrary JS evaluation)

```
POST /visits/:id/extract
{ "script": "return { title: document.title, h1: document.querySelector('h1')?.innerText }" }
```

The script body is wrapped in `(async () => { <script> })()`. Use a `return` statement; you can `await` Promises.

```json
{ "result": { "title": "...", "h1": "..." } }
```

Result must be JSON-serializable. `undefined` becomes `null`.

### Pages

```
GET /pages/:id
```

Full page row + inline tags array:

```json
{
  "id": "uuid",
  "canonical_url": "https://...",
  "domain": "...",
  "title": "...",
  "favicon_blob": "<base64>",
  "first_seen_at": 1779000000000,
  "last_seen_at": 1779000000000,
  "visit_count": 5,
  "total_dwell_ms": 120000,
  "starred": 1,
  "scraped_at": null,
  "meta_description": null,
  "og_data_json": null,
  "scraped_text": null,
  "tags": [{ "id": "uuid", "name": "work", "color": null }]
}
```

```
GET /pages/:id/visits
```

Up to 200 most recent visits for this page.

```
GET /pages/:id/thumbnails
```

List of thumbnail metadata `[{ id, captured_at }]`.

```
GET /pages/:id/thumbnail/latest
```

Returns the latest captured thumbnail as `image/jpeg` binary. 404 if none yet.

```
POST /pages/:id/star
POST /pages/:id/unstar
```

Toggle starred state. Emits `page.updated` WebSocket event.

```
POST /pages/:id/tags
{ "add": ["work","reading"], "remove": ["draft"] }
```

Tags are created on first use. Returns `{ "ok": true }`.

### Sessions

```
GET /sessions?since=<unix-ms>
```

Sessions started after `since` (default 0). Up to 100, newest first.

```json
{ "sessions": [{ "id": "uuid", "started_at": ..., "ended_at": ... }] }
```

### Tags

```
GET /tags
```

All tags + their page counts.

```json
{ "tags": [{ "id": "uuid", "name": "work", "color": null, "page_count": 12 }] }
```

### Exclusions

URLs matching any exclusion are never tracked.

```
GET /exclusions
```

```json
{
  "exclusions": [
    { "id": "uuid", "pattern": "chase.com", "kind": "domain", "reason": "banking" },
    {
      "id": "uuid",
      "pattern": "^https?://127\\.0\\.0\\.1",
      "kind": "regex",
      "reason": "cool internal"
    }
  ]
}
```

```
POST /exclusions
{ "pattern": "example.com", "kind": "domain", "reason": "optional" }
```

`kind` defaults to `"domain"`. Returns `{ "id": "uuid" }`.

```
DELETE /exclusions/:id
```

Soft-delete. `{ "deleted": true }`.

## WebSocket events

```
ws://127.0.0.1:17745/events?token=<token>
```

Emits JSON messages whenever state changes:

| Event           | Shape                                                                                 |
| --------------- | ------------------------------------------------------------------------------------- |
| `visit.opened`  | `{ type, visitId, pageId, canonicalUrl, windowId, webContentsId, parentVisitId, at }` |
| `visit.closed`  | `{ type, visitId, dwellMs, at }`                                                      |
| `visit.focused` | `{ type, visitId, at }`                                                               |
| `navigation`    | (reserved; not currently emitted)                                                     |
| `page.updated`  | `{ type, pageId, fields: ['title'\|'favicon'\|'scraped'\|'starred'\|'tags'] }`        |

Clients should debounce (~150ms) before re-querying — events fire rapidly during quick browsing.

## Example: minimal agent

```javascript
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const TOKEN = readFileSync(join(process.env.APPDATA, 'cool', 'api_token.txt'), 'utf8').trim()
const API = 'http://127.0.0.1:17745'
const headers = {
  Authorization: `Bearer ${TOKEN}`,
  'Content-Type': 'application/json',
}

// 1. Open a new visit
const { visitId } = await fetch(`${API}/visits`, {
  method: 'POST',
  headers,
  body: JSON.stringify({ url: 'https://news.ycombinator.com' }),
}).then((r) => r.json())

// 2. Wait for it to load (poll, or watch WebSocket for visit.opened on it)
await new Promise((r) => setTimeout(r, 1500))

// 3. Extract top stories
const { result } = await fetch(`${API}/visits/${visitId}/extract`, {
  method: 'POST',
  headers,
  body: JSON.stringify({
    script: `
      return Array.from(document.querySelectorAll('.titleline > a'))
        .slice(0, 5)
        .map((a) => ({ title: a.innerText, url: a.href }))
    `,
  }),
}).then((r) => r.json())

console.log(result)
```

A more complete example is in [`examples/agent-summarize.mjs`](../examples/agent-summarize.mjs).

## Errors

All errors return JSON:

```json
{ "error": "missing token" }
{ "error": "visit not found" }
{ "error": "selector required" }
```

Status codes:

- `200` — success
- `201` — created (e.g. new visit, new exclusion)
- `400` — missing/invalid input
- `401` — missing or invalid token
- `404` — referenced visit / page / exclusion not found
- `500` — internal error (rare; check the browser terminal)

## Safety notes

- **The server is localhost-only.** It will not bind to other interfaces. Don't try to expose it via a tunnel without adding TLS + rotating credentials.
- **The token is plaintext on disk** at the user data path. Treat it like an ssh key.
- **`extract` runs arbitrary JS in the page.** Same trust level as DevTools. Don't proxy untrusted input into the `script` field.
- **No rate limiting.** Agents should self-throttle for sites that care about traffic.
