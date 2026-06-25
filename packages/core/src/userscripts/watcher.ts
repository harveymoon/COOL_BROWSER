import { promises as fs } from 'node:fs'
import path from 'node:path'
import chokidar from 'chokidar'
import type { EventBus } from '../events/bus'
import type { UserscriptRepo } from './repo'
import { parseMetadata } from './parse'
import { idFromMaterializedName } from './materialize'

interface WatcherCtx {
  dir: string
  repo: UserscriptRepo
  bus: EventBus
}

/**
 * Bidirectional sync between a watched directory of `.user.js` files and
 * the userscripts table. New / changed files get parsed + upserted; deleted
 * files soft-delete the matching row. Emits `userscript.updated` on every
 * change so subscribers (settings page, injector) re-fetch.
 *
 * Returns a `stop()` so the caller can restart the watcher when the user
 * picks a new directory in settings.
 */
export async function startUserscriptWatcher(
  ctx: WatcherCtx,
): Promise<{ stop: () => Promise<void> }> {
  // Ensure the directory exists. First-launch friendly: also drop a README
  // so the user understands what the folder is for.
  await fs.mkdir(ctx.dir, { recursive: true })
  const readme = path.join(ctx.dir, 'README.txt')
  try {
    await fs.access(readme)
  } catch {
    await fs.writeFile(
      readme,
      'Drop *.user.js files here. cool_browser watches this folder and reloads scripts on save.\n' +
        'Edit in any external editor (VS Code, etc.) or use Settings > Userscripts.\n',
    )
  }

  const w = chokidar.watch(ctx.dir, {
    ignoreInitial: false,
    awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 30 },
    ignored: (p) => p.endsWith('.tmp') || p.endsWith('.swp'),
  })

  function isCandidate(filePath: string): boolean {
    const lower = filePath.toLowerCase()
    if (path.basename(lower) === 'readme.txt') return false
    // Accept `.user.js` (canonical), `.js`, or `.txt`. Tampermonkey exports
    // and ad-hoc copies often land as plain `.txt` files; the metadata-
    // block check below skips files that aren't actually userscripts.
    return lower.endsWith('.user.js') || lower.endsWith('.js') || lower.endsWith('.txt')
  }

  async function onAddOrChange(filePath: string): Promise<void> {
    if (!isCandidate(filePath)) return
    let source: string
    try {
      source = await fs.readFile(filePath, 'utf-8')
    } catch (err) {
      console.warn('[userscripts] read failed', filePath, err)
      return
    }
    // Require a real ==UserScript== block so README files / random `.txt`s
    // in the watched directory don't get persisted as scripts.
    const meta = parseMetadata(source)
    if (!meta) return

    // Materialized sync files (`cool-<id>.user.js`) map back to an existing
    // synced row — link by id so we never create a duplicate of a synced
    // script. If the row is gone, fall through to normal handling.
    const syncedId = idFromMaterializedName(path.basename(filePath))
    if (syncedId) {
      const row = ctx.repo.get(syncedId)
      if (row) {
        if (row.source !== source) {
          const updated = ctx.repo.update(syncedId, { source })
          if (updated) ctx.bus.emit({ type: 'userscript.updated', ids: [updated.id] })
        }
        return
      }
    }

    const existing = ctx.repo.getByFilePath(filePath)
    if (existing) {
      // Skip if the source is identical — chokidar can fire multiple times
      // per save (atomic-write tools touch the file twice).
      if (existing.source === source) return
      const updated = ctx.repo.update(existing.id, { source })
      if (updated) ctx.bus.emit({ type: 'userscript.updated', ids: [updated.id] })
    } else {
      const created = ctx.repo.create({ source, filePath })
      ctx.bus.emit({ type: 'userscript.updated', ids: [created.id] })
    }
  }

  function onRemove(filePath: string): void {
    if (!isCandidate(filePath)) return
    const id = ctx.repo.removeByFilePath(filePath)
    if (id) ctx.bus.emit({ type: 'userscript.updated', ids: [id] })
  }

  w.on('add', onAddOrChange)
  w.on('change', onAddOrChange)
  w.on('unlink', onRemove)
  w.on('error', (err) => console.warn('[userscripts] watcher error', err))

  return {
    stop: async () => {
      await w.close()
    },
  }
}
