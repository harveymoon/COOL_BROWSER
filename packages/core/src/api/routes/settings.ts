import type { FastifyInstance } from 'fastify'
import type { Database } from 'better-sqlite3'
import type { EventBus } from '../../events/bus'

/**
 * User preferences. Persisted in the existing `kv` table under
 * `settings:<key>` so we don't need a new schema migration. Keys are
 * whitelisted to avoid agents writing arbitrary garbage.
 */

const KEY_PREFIX = 'settings:'

interface SettingSpec {
  key: string
  default: string
  /** Optional validator — return null if valid, error string if not. */
  validate?: (v: string) => string | null
}

function isHexColor(v: string): string | null {
  if (!/^#[0-9a-fA-F]{6}$/.test(v)) return 'must be a #rrggbb hex color'
  return null
}

const SETTINGS: ReadonlyArray<SettingSpec> = [
  { key: 'accent_color', default: '#7c7cff', validate: isHexColor },
  // Base color for panel borders. Background / surface / hover / active are
  // derived by shifting lightness in HSL — one knob covers the whole theme
  // ladder so the user doesn't have to tune seven separate values.
  { key: 'surface_hue', default: '#20203a', validate: isHexColor },
  // Comma-separated extension ids whose toolbar icons should be hidden.
  // The puzzle-piece popover (and Settings → Extensions) toggles these.
  { key: 'hidden_extensions', default: '' },
  // Comma-separated extension ids that are loaded-but-disabled. The shell
  // calls session.removeExtension on each at startup + on toggle, and
  // re-loads from the cached path when toggled back on.
  { key: 'disabled_extensions', default: '' },
  // Absolute path of the directory cool watches for `.user.js` files. The
  // shell injects a runtime default (path.join(userData, 'userscripts'))
  // when the kv row is empty; we leave default '' here so the shell's
  // bootstrap is authoritative for the platform-specific path.
  { key: 'userscripts_dir', default: '' },
  // Default download destination — when set together with
  // downloads_skip_dialog=1, the shell auto-saves to this folder and
  // suppresses the OS save-as prompt. Empty = always show the prompt.
  { key: 'downloads_dir', default: '' },
  { key: 'downloads_skip_dialog', default: '0' },
  // JSON-encoded array of toolbar layout entries; empty = use default
  // order built into the chrome. The chrome decides which item ids are
  // valid — agents can't reorder beyond known buttons because the
  // renderer just ignores unknown ids.
  { key: 'toolbar_layout', default: '' },
  // Comma-separated extension IDs in their desired toolbar order. Any
  // installed extension not in the list is appended at the end. Empty =
  // use the order electron-chrome-extensions returns.
  { key: 'extensions_order', default: '' },
  // Single-instance views: when '1', opening a URL whose domain
  // already has an active visit focuses the existing one instead of
  // spawning a second copy. Sites listed in single_instance_exempt
  // (comma-separated hostnames) are exempt — multiple instances are
  // allowed for them.
  { key: 'single_instance_views', default: '1' },
  { key: 'single_instance_exempt', default: '' },
  // Built-in ad blocker. EasyList+EasyPrivacy via
  // @ghostery/adblocker-electron. Default ON. allowlist is a
  // comma-separated host list of sites where blocking is suppressed.
  { key: 'ad_block_enabled', default: '1' },
  { key: 'ad_block_allowlist', default: '' },
  // Cookie banner killer — uses the "I don't care about cookies" +
  // EasyList Cookie filter lists in addition to the ads/tracking
  // engine. Default ON; flipping this rebuilds the engine.
  { key: 'cookie_banner_killer', default: '1' },
  // Lifetime counters maintained by the shell. Read-only-ish — agents
  // CAN reset them by writing 0 here.
  { key: 'ad_block_total', default: '0' },
  // First time the user enabled ad block (epoch ms). Used to show
  // "blocked N items since <date>" in the stats panel.
  { key: 'ad_block_since', default: '0' },
  // Comma-separated hostnames where every URL should collapse to the
  // origin (path + query stripped). On top of the built-in list in
  // canonical.ts (calendar.google.com, accounts.google.com). Used for
  // single-page apps where path variation is internal navigation that
  // doesn't deserve its own node in the graph. Subdomain suffix match
  // so `foo.com` also catches `app.foo.com`.
  { key: 'canonical_collapse_hosts', default: '' },
]

const SETTING_BY_KEY = new Map(SETTINGS.map((s) => [s.key, s]))

function readAll(db: Database): Record<string, string> {
  const rows = db
    .prepare('SELECT key, value FROM kv WHERE key LIKE ?')
    .all(KEY_PREFIX + '%') as Array<{ key: string; value: string }>
  const map = new Map(rows.map((r) => [r.key.slice(KEY_PREFIX.length), r.value]))
  const out: Record<string, string> = {}
  for (const spec of SETTINGS) {
    out[spec.key] = map.get(spec.key) ?? spec.default
  }
  return out
}

export async function registerSettingsRoutes(
  fastify: FastifyInstance,
  ctx: { db: Database; bus: EventBus },
): Promise<void> {
  fastify.get('/settings', async () => readAll(ctx.db))

  fastify.put<{ Body: Record<string, unknown> }>('/settings', async (req, reply) => {
    const body = req.body
    if (!body || typeof body !== 'object') {
      return reply.code(400).send({ error: 'body must be an object' })
    }
    const changed: string[] = []
    const upsert = ctx.db.prepare(
      'INSERT INTO kv(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    )
    for (const [k, v] of Object.entries(body)) {
      const spec = SETTING_BY_KEY.get(k)
      if (!spec) {
        return reply.code(400).send({ error: `unknown setting: ${k}` })
      }
      if (typeof v !== 'string') {
        return reply.code(400).send({ error: `${k} must be a string` })
      }
      const err = spec.validate?.(v)
      if (err) return reply.code(400).send({ error: `${k}: ${err}` })
      upsert.run(KEY_PREFIX + k, v)
      changed.push(k)
    }
    if (changed.length > 0) {
      ctx.bus.emit({ type: 'settings.updated', keys: changed })
    }
    return readAll(ctx.db)
  })
}
