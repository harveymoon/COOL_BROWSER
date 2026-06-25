import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { UserscriptRepo } from './repo'

// Synced userscripts arrive as DB rows (the table is a CRR) but must be written
// to the watched directory to actually run on this device. Materialized files
// use a `cool-<id>.user.js` name so the watcher can link them back to the
// existing row instead of creating a duplicate (see watcher.ts). The DB row's
// file_path is intentionally NOT touched — it's per-device and would churn
// across the CRR if we synced it.

const PREFIX = 'cool-'

export function materializedName(id: string): string {
  return `${PREFIX}${id}.user.js`
}

/** If `basename` is a materialized file, return the userscript id it maps to. */
export function idFromMaterializedName(basename: string): string | null {
  const m = basename.match(/^cool-(.+)\.user\.js$/)
  return m ? m[1] : null
}

/**
 * Write every enabled userscript to `dir` (idempotent by content) and delete
 * materialized files whose script is gone/disabled. Returns the number written.
 */
export async function materializeUserscripts(dir: string, repo: UserscriptRepo): Promise<number> {
  await fs.mkdir(dir, { recursive: true })
  const enabled = repo.list().filter((u) => u.enabled)

  let written = 0
  for (const us of enabled) {
    const file = path.join(dir, materializedName(us.id))
    let current: string | null = null
    try {
      current = await fs.readFile(file, 'utf8')
    } catch {
      /* not present yet */
    }
    if (current === us.source) continue
    await fs.writeFile(file, us.source)
    written++
  }

  // Prune materialized files whose script is no longer enabled/present.
  const live = new Set(enabled.map((u) => materializedName(u.id)))
  let entries: string[] = []
  try {
    entries = await fs.readdir(dir)
  } catch {
    /* dir vanished */
  }
  for (const f of entries) {
    if (idFromMaterializedName(f) && !live.has(f)) {
      try {
        await fs.unlink(path.join(dir, f))
      } catch {
        /* already gone */
      }
    }
  }

  return written
}
