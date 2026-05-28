# cool_browser

**NO TABS.** Just visits — every page you've opened lives in a graph you can navigate.

A graph-native personal browser built on Electron. Forked from
[electron-browser-shell](https://github.com/samuelmaddock/electron-browser-shell) and rebuilt
around the idea that a tab strip is the wrong primitive for how the web actually works.

---

## What's different

Most browsers treat your browsing as a linear strip of tabs that you eventually close and forget.
cool_browser treats it as a **graph** — every page is a node, every navigation is an edge, every
session is a thread you can walk back through later. The chrome was redesigned around three
concepts:

- **active visits** — what would be tabs in other browsers, except there's no tab strip. A small
  pill in the top-left shows the count; click it for a floating popover with the list.
- **queued visits** — Ctrl+click any link (or right-click → "Queue for later") to stash it. It
  shows up as a hollow node in the graph and a chip in the queue. Promote when you're ready.
- **saved visits** — star (Ctrl+D) to mark a page as worth keeping. Everything else fades to
  history automatically.

Everything you've ever visited is **searchable, browsable, and visualizable** — there's no
distinction between "open tabs", "history", and "bookmarks". They're the same data, sliced
different ways.

---

## Features

### Graph view (Ctrl+G)

A live force-directed graph of your entire browsing history. Drag nodes; layout persists across
sessions. Multiple **lenses** re-pose the same data:

- **Constellation** — the canonical map, organized by domain wheel + tag pulls.
- **Session Path** — one horizontal tree per browsing session, newest on top.
- **Tag** — clique-edges between pages sharing a tag; force-clustered.
- **Live** — only currently-open visits, rendered as live page thumbnails.

### Local semantic clustering

A built-in local-only sentence-transformer (`Xenova/all-MiniLM-L6-v2`, ~22 MB, runs in-process via
[Transformers.js](https://github.com/xenova/transformers.js)) embeds every page's scraped text.
Pages cluster by meaning across domains — a Hacker News post about Rust ends up next to a GitHub
repo about Rust ends up next to the docs site.

The new **Clusters panel** (top-right of graph view) gives you three independent strength sliders
(Domain / Tag / Topic), a "Color by" picker including **source-of-attraction** mode (each node
colored by which centroid is pulling it strongest), and a heatmap that reveals which factor is
organizing each region of your graph.

Off by default, opt-in via Settings → Semantics.

### Built-in ad block + cookie banner killer

[@ghostery/adblocker-electron](https://github.com/ghostery/adblocker) with EasyList + EasyPrivacy
running in the main process. Cookie banner killer adds "I don't care about cookies" + Fanboy
Cookiemonster. Stats panel shows lifetime blocks + top trackers. Per-domain allowlist for sites
that break without ads.

### Ctrl+Shift+P command palette

VS Code-style fuzzy palette. Every Settings tab, every toolbar action, every installed extension,
every quick toggle (ad block, cookie killer, single-instance views, etc.) is one keystroke away.

### Single-instance views

Opening a URL whose domain is already in your active visits focuses the existing one instead of
spawning a duplicate. Configurable allowlist for web apps that legitimately have multiple
instances (Google Docs, Notion, ChatGPT, etc.).

### Tab-bar customization

Settings → Toolbar shows a pixel-accurate WYSIWYG preview of the right-side icon strip. Drag
icons to reorder, drop in dividers, drag into "Overflow" (the kebab ⋮) to take them off the bar.
Live preview updates the real toolbar as you change it.

### Tag suggestions + fuzzy add

Star a page → a suggestion bar appears with the current tags, frequency-mined word suggestions
(title-weighted 5×), and a fuzzy autocomplete input drawing from your existing tag library.

### Downloads pane

Slide-in right-edge panel with progress bars, open/show-in-folder, clear-completed. Optional
default-folder + skip-the-save-as-dialog setting.

### Userscripts

Tampermonkey-style: drop `.user.js` files into a watched folder, they install + auto-run
matching pages. GM\_ APIs, multi-process popups, IndexedDB-backed storage.

### Local HTTP + WebSocket API

Everything the chrome UI does is exposed at `http://127.0.0.1:17745` with a bearer token. Build
external agents that query your visits, queue pages, listen for live events. See `docs/API.md`.

### Web Serial support

ESP devices and other USB-serial hardware work out of the box. Native picker prompt on first
connect, persistent permission after.

### URL bar quick view

Focus the URL bar → fullscreen graph overlay of your history. Type to fuzzy-search; press `s` to
toggle favorites-only, `l` for a vertical list view, `Tab` to cycle, `Enter` to open.

---

## Status

Personal daily-driver. Solo project, open-source forever (GPL-3.0 inherited from upstream).
Built with Claude Code as a thinking partner. Expect rough edges.

---

## Running locally

```bash
yarn install
yarn build:core
yarn --cwd ./packages/shell start
```

That's it — Electron launches with the cool chrome, the local API on 17745, and a fresh SQLite
database under your user-data dir.

For development:

```bash
# In separate terminals:
yarn --cwd ./packages/core watch        # rebuild @cool/core on change
yarn --cwd ./packages/ui-chrome dev     # Vite dev server for the chrome UI
yarn --cwd ./packages/ui-graph dev      # Vite dev server for the graph UI
yarn --cwd ./packages/shell start       # the actual Electron app
```

---

## Architecture

```
packages/
├── core/           @cool/core — TypeScript: SQLite schema, visit tracking,
│                   semantic indexer, Fastify API server, EventBus
├── shell/          Electron main process — wires Chrome extensions,
│                   web-store install, scraper, thumbnailer, ad-blocker,
│                   download manager, userscript runtime
├── ui-chrome/      React app for the top chrome bar — bubble, URL bar,
│                   toolbar, popovers, downloads pane, command palette
└── ui-graph/       React app for the graph overlay — Sigma.js + Graphology
                    + d3-force, FilterPanel, ClustersPanel, NodeInspector,
                    Settings overlay
```

Two renderer processes (chrome UI + graph UI) talk to one main process which owns the SQLite DB
and serves the Fastify API. The chrome UI talks to main mostly via IPC; the graph UI talks
exclusively via the HTTP/WS API.

---

## Credits

- Forked from [samuelmaddock/electron-browser-shell](https://github.com/samuelmaddock/electron-browser-shell) — Sam Maddock built the Chrome-extension-in-Electron substrate this depends on. None of cool would work without it.
- [@ghostery/adblocker](https://github.com/ghostery/adblocker), [@xenova/transformers](https://github.com/xenova/transformers.js), [Sigma.js](https://www.sigmajs.org/), [d3-force](https://d3js.org/d3-force), [Fastify](https://fastify.dev/), [better-sqlite3](https://github.com/WiseLibs/better-sqlite3).
