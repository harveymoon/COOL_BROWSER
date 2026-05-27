// Persist node positions across sessions so the graph layout feels stable.
// Keyed by page id (or visit id for session-path nodes). User edits via drag
// are saved immediately; layout-driven positions are saved on a debounce.

const STORAGE_KEY = 'cool.graph.positions.v1'

interface StoredPosition {
  x: number
  y: number
  at: number
}

type Store = Record<string, StoredPosition>

function read(): Store {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    return JSON.parse(raw) as Store
  } catch {
    return {}
  }
}

function write(store: Store): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store))
  } catch {
    /* quota — drop silently */
  }
}

/** Lazy-loaded cache; survives the lifetime of the page. */
let cache: Store | null = null
function ensureCache(): Store {
  if (cache == null) cache = read()
  return cache
}

export function getPosition(id: string): { x: number; y: number } | null {
  const c = ensureCache()
  const p = c[id]
  return p ? { x: p.x, y: p.y } : null
}

export function setPosition(id: string, x: number, y: number): void {
  const c = ensureCache()
  c[id] = { x, y, at: Date.now() }
}

let writeTimer: ReturnType<typeof setTimeout> | null = null
/** Debounce writes — drag emits many positions per second. */
export function scheduleFlush(): void {
  if (writeTimer) return
  writeTimer = setTimeout(() => {
    writeTimer = null
    if (cache) write(cache)
  }, 500)
}

/** Immediate flush — call on mouseup so the final drag position is durable. */
export function flushNow(): void {
  if (writeTimer) {
    clearTimeout(writeTimer)
    writeTimer = null
  }
  if (cache) write(cache)
}

/** Drop stored positions for ids no longer in `aliveIds`. Run occasionally
 * so localStorage doesn't bloat with stale page ids. */
export function gc(aliveIds: ReadonlySet<string>): void {
  const c = ensureCache()
  let mutated = false
  for (const id of Object.keys(c)) {
    if (!aliveIds.has(id)) {
      delete c[id]
      mutated = true
    }
  }
  if (mutated) scheduleFlush()
}
