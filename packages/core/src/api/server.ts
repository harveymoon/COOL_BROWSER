import Fastify, { type FastifyInstance } from 'fastify'
import websocketPlugin from '@fastify/websocket'
import staticPlugin from '@fastify/static'
import corsPlugin from '@fastify/cors'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import type { Database } from 'better-sqlite3'
import type { EventBus } from '../events/bus'
import type { ExclusionSet } from '../db/exclusions'
import type { BrowserController } from './types'
import { ensureToken, constantTimeEqual } from './auth'
import { registerVisitRoutes } from './routes/visits'
import { registerPageRoutes } from './routes/pages'
import { registerMetaRoutes } from './routes/meta'
import { registerChromeRoutes } from './routes/chrome'
import { registerSettingsRoutes } from './routes/settings'
import { registerUserscriptRoutes } from './routes/userscripts'
import { registerSemanticsRoutes } from './routes/semantics'
import { registerSyncRoutes } from './routes/sync'
import { registerPairRoutes, type DiscoveredPeer } from './routes/pair'
import { PairingManager } from '../sync/pairing'
import { PeerStore } from '../sync/peers'
import { UserscriptRepo } from '../userscripts/repo'
import type { SemanticIndexer } from '../semantics/indexer'

export interface ApiOptions {
  /** Directory to store api_token.txt (typically Electron userData). */
  tokenDir: string
  /** Bind port. Defaults to 17745 (memorable, unlikely to collide). */
  port?: number
  /** Bind host. Defaults to 127.0.0.1 (local-only). The shell sets 0.0.0.0 so
   * paired LAN peers can reach /sync + /pair/claim; all other routes remain
   * bearer/HMAC/code protected. */
  host?: string
  /** Optional path to the built ui-graph dist/ — served unauthenticated at /ui/. */
  graphUiDir?: string
  db: Database
  bus: EventBus
  exclusions: ExclusionSet
  controller: BrowserController
  /** Optional — if provided, /semantics/* and /pages/:id/similar routes are registered. */
  indexer?: SemanticIndexer
  /** Shared peer store — pass the same instance the SyncManager uses so pairing
   * and discovery stay consistent. Defaults to a file in tokenDir. */
  peers?: PeerStore
  /** Shared pairing manager. Defaults to a fresh instance. */
  pairing?: PairingManager
  /** Shell-provided trigger for an immediate sync pass (POST /sync/now). */
  onSyncNow?: () => Promise<unknown>
  /** Shell-provided. Returns the SyncManager's mDNS-discovered devices for the
   * /pair/discover endpoint that powers the pair-by-picker UI. */
  getDiscovered?: () => DiscoveredPeer[]
  /** Shell-provided. App semver (from packages/shell/package.json). Surfaced
   * in /status so the About page can show it. */
  appVersion?: string
  /** Shell-provided. Git short hash + ISO commit date of the running code.
   * Null when not in a git tree (packaged builds). */
  commit?: { hash: string; date: string } | null
}

export class ApiServer {
  private fastify: FastifyInstance | null = null
  private boundPort: number | null = null
  readonly token: string
  readonly tokenPath: string

  constructor(private opts: ApiOptions) {
    const info = ensureToken(join(opts.tokenDir, 'api_token.txt'))
    this.token = info.token
    this.tokenPath = info.path
    if (info.created) {
      console.log(`[cool/api] generated token at ${info.path}`)
    }
  }

  async start(): Promise<{ port: number; token: string }> {
    const fastify = Fastify({ logger: false })

    // The chrome UI lives at chrome-extension://<id>, the graph UI is served
    // from the API origin itself, and external agents may run anywhere on
    // localhost. Allow any origin — server only listens on 127.0.0.1 and
    // requires a bearer token, so opening CORS doesn't change the threat model.
    await fastify.register(corsPlugin, {
      origin: true,
      credentials: false,
      allowedHeaders: ['Authorization', 'Content-Type'],
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    })

    // Auth: bearer token from either Authorization header (preferred for HTTP)
    // or `?token=...` query param (required for browser WebSocket connections —
    // the WebSocket constructor can't set custom headers). /status and /ui/*
    // are public so agents can probe and the UI can boot.
    fastify.addHook('onRequest', async (req, reply) => {
      if (req.url === '/status' || req.url.startsWith('/ui/') || req.url === '/ui') return
      // Cross-device endpoints carry their own auth (per-pair HMAC for /sync,
      // the one-time code for /pair/claim) — paired peers don't have our bearer
      // token. The route handlers reject unauthenticated callers.
      const path = (() => {
        try {
          return new URL(req.url, 'http://x').pathname
        } catch {
          return req.url
        }
      })()
      if (
        path === '/sync/hello' ||
        path === '/sync/changes' ||
        path === '/sync/apply' ||
        path === '/pair/claim'
      ) {
        return
      }

      let provided: string | null = null
      const header = req.headers['authorization']
      if (typeof header === 'string' && header.startsWith('Bearer ')) {
        provided = header.slice('Bearer '.length).trim()
      } else {
        // Parse query token. req.url is path+search, so build a URL with a
        // throwaway origin.
        try {
          const u = new URL(req.url, 'http://x')
          provided = u.searchParams.get('token')
        } catch {
          /* malformed url */
        }
      }
      if (!provided) {
        return reply.code(401).send({ error: 'missing token' })
      }
      if (!constantTimeEqual(provided, this.token)) {
        return reply.code(401).send({ error: 'invalid token' })
      }
    })

    await fastify.register(websocketPlugin)

    if (this.opts.graphUiDir && existsSync(this.opts.graphUiDir)) {
      await fastify.register(staticPlugin, {
        root: this.opts.graphUiDir,
        prefix: '/ui/',
        decorateReply: false,
      })
    }

    await registerVisitRoutes(fastify, { db: this.opts.db, controller: this.opts.controller })
    await registerPageRoutes(fastify, { db: this.opts.db, bus: this.opts.bus })
    await registerMetaRoutes(fastify, {
      db: this.opts.db,
      exclusions: this.opts.exclusions,
      appVersion: this.opts.appVersion,
      commit: this.opts.commit,
    })
    await registerChromeRoutes(fastify, { controller: this.opts.controller })
    await registerSettingsRoutes(fastify, { db: this.opts.db, bus: this.opts.bus })
    const peers = this.opts.peers ?? new PeerStore(join(this.opts.tokenDir, 'sync-peers.json'))
    const pairing = this.opts.pairing ?? new PairingManager()
    await registerSyncRoutes(fastify, {
      db: this.opts.db,
      bus: this.opts.bus,
      peers,
      onSyncNow: this.opts.onSyncNow,
    })
    await registerPairRoutes(fastify, {
      db: this.opts.db,
      pairing,
      peers,
      getDiscovered: this.opts.getDiscovered,
      myPort: this.opts.port ?? 17745,
    })
    await registerUserscriptRoutes(fastify, {
      repo: new UserscriptRepo(this.opts.db),
      bus: this.opts.bus,
    })
    if (this.opts.indexer) {
      await registerSemanticsRoutes(fastify, {
        db: this.opts.db,
        indexer: this.opts.indexer,
      })
    }

    // WebSocket event stream. Clients connect with Authorization header.
    fastify.get('/events', { websocket: true }, (socket /* SocketStream */) => {
      const unsubscribe = this.opts.bus.on((evt) => {
        try {
          socket.send(JSON.stringify(evt))
        } catch (_e) {
          /* socket may be closing */
        }
      })
      socket.on('close', () => unsubscribe())
    })

    const port = this.opts.port ?? 17745
    const host = this.opts.host ?? '127.0.0.1'
    await fastify.listen({ port, host })
    this.fastify = fastify
    this.boundPort = port

    console.log(`[cool/api] listening on http://${host}:${port}`)
    console.log(`[cool/api] token: ${this.token.slice(0, 8)}…  (full token: ${this.tokenPath})`)

    return { port, token: this.token }
  }

  async stop(): Promise<void> {
    await this.fastify?.close()
    this.fastify = null
    this.boundPort = null
  }

  get port(): number | null {
    return this.boundPort
  }
}
