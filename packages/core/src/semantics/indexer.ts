import type { Database } from 'better-sqlite3'
import type { EventBus } from '../events/bus'
import { SemanticRepo } from './repo'
import { kmeans } from './clustering'
import { normalize, topK, type ScoredId } from './similarity'

export const SEMANTICS_MODEL = 'Xenova/all-MiniLM-L6-v2'
export const SEMANTICS_DIM = 384
const MAX_INPUT_CHARS = 1500
const DEFAULT_TOPIC_COUNT = 12

/** Loose shape of `@xenova/transformers`'s feature-extraction output. */
interface PipelineOutput {
  data: Float32Array
}
type FeaturePipeline = (
  text: string,
  options?: { pooling?: 'mean'; normalize?: boolean },
) => Promise<PipelineOutput>

interface IndexerStatus {
  enabled: boolean
  modelReady: boolean
  indexed: number
  total: number
  queueDepth: number
  lastBuiltAt: number
}

/**
 * Owns the semantic layer end-to-end:
 *   - Lazy-loads the Transformers.js sentence-transformer pipeline.
 *   - Maintains a queue of pageIds pending embedding; processes
 *     sequentially so a backfill doesn't block the indexer's worker.
 *   - Reads `title + meta_description + scraped_text[:1500]` from pages
 *     and writes the resulting 384-dim L2-normalized vector to
 *     `page_embeddings`.
 *   - Runs k-means recluster on demand and stores topic centroids +
 *     per-page primary topic assignments.
 *
 * Honors `kv` settings: `semantics.enabled` and `semantics.topic_count`.
 */
export class SemanticIndexer {
  private pipeline: FeaturePipeline | null = null
  private modelLoading: Promise<void> | null = null
  private queue: string[] = []
  private busy = false
  private repo: SemanticRepo

  constructor(
    private deps: {
      db: Database
      bus: EventBus
      /** Writable directory the Transformers.js cache lives in. Defaults
       * to `./.cache` next to node_modules which fails inside an Electron
       * webpack bundle — caller should pass app.getPath('userData') +
       * '/transformers-cache'. */
      cacheDir?: string
    },
  ) {
    this.repo = new SemanticRepo(deps.db)
  }

  // ---------- Status / settings ----------

  isEnabled(): boolean {
    const row = this.deps.db
      .prepare("SELECT value FROM kv WHERE key = 'semantics.enabled'")
      .get() as { value: string } | undefined
    return row?.value === '1'
  }

  setEnabled(enabled: boolean): void {
    this.deps.db
      .prepare(
        `INSERT INTO kv (key, value) VALUES ('semantics.enabled', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(enabled ? '1' : '0')
    if (enabled) {
      this.queueBackfill()
    }
  }

  getTopicCount(): number {
    const row = this.deps.db
      .prepare("SELECT value FROM kv WHERE key = 'semantics.topic_count'")
      .get() as { value: string } | undefined
    const n = row ? Number(row.value) : DEFAULT_TOPIC_COUNT
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_TOPIC_COUNT
  }

  setTopicCount(k: number): void {
    const clean = Math.max(2, Math.min(48, Math.floor(k)))
    this.deps.db
      .prepare(
        `INSERT INTO kv (key, value) VALUES ('semantics.topic_count', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(String(clean))
  }

  status(): IndexerStatus {
    const lastBuilt = this.deps.db
      .prepare("SELECT value FROM kv WHERE key = 'semantics.last_built_at'")
      .get() as { value: string } | undefined
    return {
      enabled: this.isEnabled(),
      modelReady: this.pipeline != null,
      indexed: this.repo.countEmbeddings(),
      total: this.repo.countScrapedPages(),
      queueDepth: this.queue.length,
      lastBuiltAt: lastBuilt ? Number(lastBuilt.value) || 0 : 0,
    }
  }

  // ---------- Queue + worker ----------

  /** Enqueue a single page for embedding. No-op if semantics is disabled
   * — flipping the toggle is the only way to opt in. */
  enqueue(pageId: string): void {
    if (!this.isEnabled()) return
    if (this.queue.includes(pageId)) return
    this.queue.push(pageId)
    void this.process()
  }

  /** Queue every page that has scraped_text but no current embedding. */
  queueBackfill(): void {
    const ids = this.repo.listPagesNeedingIndex(SEMANTICS_MODEL)
    for (const id of ids) {
      if (!this.queue.includes(id)) this.queue.push(id)
    }
    if (ids.length > 0) {
      this.emitStatus()
      void this.process()
      return
    }
    // Nothing to embed — but a prior session may have finished embedding
    // without ever clustering (older versions did this). Run the
    // maybeRecluster check here so the user doesn't sit at "Last
    // clustered: never" with all pages indexed and no work to do.
    try {
      this.maybeRecluster()
    } catch (e) {
      console.warn('[cool/semantics] startup recluster check failed', e)
    }
    this.emitStatus()
  }

  private async ensureModel(): Promise<void> {
    if (this.pipeline) return
    if (this.modelLoading) return this.modelLoading
    // Wrap in a try/catch so a rejected load doesn't cache forever — a
    // network blip on first download would otherwise permanently wedge
    // the indexer, since subsequent calls would await the same rejected
    // promise and re-throw. Clearing `modelLoading` on failure lets the
    // next enqueue / Reindex retry from scratch.
    this.modelLoading = (async () => {
      // Dynamic import — keep Transformers.js out of the main process
      // hot path until the user actually opts into semantics.
      const transformers = await import('@xenova/transformers')
      // Force a writable cache dir + remote-only loads. Inside an
      // Electron webpack bundle the default `node_modules/.cache` is
      // unwritable, which silently stalls the first download.
      const env = (transformers as unknown as { env: Record<string, unknown> }).env
      if (this.deps.cacheDir) env.cacheDir = this.deps.cacheDir
      env.allowLocalModels = false
      env.useBrowserCache = false
      const lastReported = new Map<string, number>()
      const progressCallback = (data: {
        status?: string
        file?: string
        progress?: number
        loaded?: number
        total?: number
      }) => {
        if (data.status === 'download') {
          console.log(`[cool/semantics] downloading ${data.file}`)
        } else if (data.status === 'progress' && data.file) {
          const pct = Math.floor(data.progress ?? 0)
          const prev = lastReported.get(data.file) ?? -1
          if (pct - prev >= 10 || pct === 100) {
            console.log(`[cool/semantics] ${data.file} ${pct}%`)
            lastReported.set(data.file, pct)
          }
        } else if (data.status === 'done' && data.file) {
          console.log(`[cool/semantics] ${data.file} done`)
        } else if (data.status === 'ready') {
          console.log(`[cool/semantics] model ready`)
        }
      }
      console.log(
        `[cool/semantics] loading model ${SEMANTICS_MODEL} (cacheDir=${env.cacheDir ?? 'default'})`,
      )
      try {
        this.pipeline = (await transformers.pipeline('feature-extraction', SEMANTICS_MODEL, {
          quantized: true,
          progress_callback: progressCallback,
        })) as unknown as FeaturePipeline
        console.log(`[cool/semantics] pipeline ready`)
        this.emitStatus()
      } catch (err) {
        // Important: null this out so a future retry can re-attempt.
        // Without this, a transient network failure permanently wedges
        // the indexer for the rest of the session.
        this.modelLoading = null
        console.error('[cool/semantics] model load failed', err)
        throw err
      }
    })()
    return this.modelLoading
  }

  private async process(): Promise<void> {
    if (this.busy) return
    this.busy = true
    let processedAtLeastOne = false
    try {
      await this.ensureModel()
      while (this.queue.length > 0) {
        if (!this.isEnabled()) {
          // User toggled off mid-backfill — drop the rest.
          this.queue = []
          break
        }
        const id = this.queue.shift()!
        try {
          await this.indexOne(id)
          processedAtLeastOne = true
        } catch (e) {
          console.warn('[cool/semantics] indexOne failed', id, e)
        }
      }
    } finally {
      this.busy = false
      // Auto-recluster when the queue drains, so the user never has to
      // think about "Last clustered: never" — the topic layer is just
      // ready once embedding finishes. Heuristic in maybeRecluster
      // keeps this cheap: only runs on real growth.
      if (processedAtLeastOne) {
        try {
          this.maybeRecluster()
        } catch (e) {
          console.warn('[cool/semantics] auto-recluster failed', e)
        }
      }
      this.emitStatus()
    }
  }

  /** Run recluster only if it would meaningfully change topics:
   *  - We've never clustered before AND have enough embeddings (≥5)
   *  - OR embeddings grew by ≥10 since the last cluster
   * Cheap to run (a few hundred ms for ~1000 pages), so we're liberal. */
  private maybeRecluster(): void {
    const total = this.repo.countEmbeddings()
    if (total < 5) return // Not enough data to cluster meaningfully.
    const lastBuilt = this.deps.db
      .prepare("SELECT value FROM kv WHERE key = 'semantics.last_built_at'")
      .get() as { value: string } | undefined
    const lastCount = this.deps.db
      .prepare("SELECT value FROM kv WHERE key = 'semantics.last_clustered_count'")
      .get() as { value: string } | undefined
    const neverBuilt = !lastBuilt || !lastBuilt.value
    const lastN = lastCount ? Number(lastCount.value) || 0 : 0
    const grew = total - lastN >= 10
    if (!neverBuilt && !grew) return
    console.log(
      `[cool/semantics] auto-recluster (total=${total}, lastClustered=${lastN}, neverBuilt=${neverBuilt})`,
    )
    this.recluster()
    this.deps.db
      .prepare(
        `INSERT INTO kv (key, value) VALUES ('semantics.last_clustered_count', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(String(total))
  }

  private async indexOne(pageId: string): Promise<void> {
    if (!this.pipeline) return
    const row = this.deps.db
      .prepare('SELECT title, meta_description, scraped_text FROM pages WHERE id = ?')
      .get(pageId) as
      | { title: string | null; meta_description: string | null; scraped_text: string | null }
      | undefined
    if (!row || !row.scraped_text) return
    const text = composeInput(row.title, row.meta_description, row.scraped_text)
    if (!text) return
    const out = await this.pipeline(text, { pooling: 'mean', normalize: true })
    if (!out?.data || out.data.length !== SEMANTICS_DIM) {
      throw new Error(`unexpected embedding shape: ${out?.data?.length}`)
    }
    this.repo.upsertEmbedding(pageId, out.data, SEMANTICS_MODEL)
    this.deps.bus.emit({ type: 'page.indexed', pageId, at: Date.now() })
  }

  // ---------- Queries ----------

  similar(pageId: string, n = 10, minScore = 0): ScoredId[] {
    const query = this.repo.getEmbedding(pageId)
    if (!query) return []
    const all = this.repo.listEmbeddings()
    return topK(pageId, query.vector, all, n, minScore)
  }

  // ---------- Clustering ----------

  /** Re-run k-means. Uses configured topic_count unless overridden. */
  recluster(k?: number): void {
    const all = this.repo.listEmbeddings()
    if (all.length < 2) return
    const desired = Math.max(2, Math.min(48, k ?? this.getTopicCount()))
    const result = kmeans(
      all.map((r) => r.vector),
      desired,
    )

    // Member counts + lookup index for cluster -> assigned pageIds.
    const memberPageIds: string[][] = result.centroids.map(() => [])
    for (let i = 0; i < all.length; i++) {
      const c = result.assignments[i]
      if (c >= 0 && c < memberPageIds.length) {
        memberPageIds[c].push(all[i].pageId)
      }
    }

    const topics = result.centroids.map((centroid, i) => ({
      centroid: normalize(centroid),
      label: labelTopic(this.deps.db, memberPageIds[i]),
      pageCount: memberPageIds[i].length,
    }))

    const assignments = all.map((row, i) => ({
      pageId: row.pageId,
      topicIndex: result.assignments[i],
      // dot product against centroid as "fit" score in [0..1]
      score:
        result.assignments[i] >= 0
          ? safeCosine(row.vector, result.centroids[result.assignments[i]])
          : 0,
    }))

    this.repo.replaceTopics(topics, assignments)
    this.deps.db
      .prepare(
        `INSERT INTO kv (key, value) VALUES ('semantics.last_built_at', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(String(Date.now()))
    this.emitStatus()
  }

  clearAll(): void {
    this.queue = []
    this.repo.clearAll()
    this.deps.db.prepare("DELETE FROM kv WHERE key = 'semantics.last_built_at'").run()
    this.emitStatus()
  }

  /** Expose the repo for routes that just need to read assignments / topics. */
  getRepo(): SemanticRepo {
    return this.repo
  }

  private emitStatus(): void {
    const s = this.status()
    this.deps.bus.emit({
      type: 'semantics.status',
      enabled: s.enabled,
      modelReady: s.modelReady,
      indexed: s.indexed,
      total: s.total,
      queueDepth: s.queueDepth,
      at: Date.now(),
    })
  }
}

/** Build the input text for the embedding model. Truncates to keep
 * tokens roughly under the model's context window (sentence
 * transformers max ~256 tokens; ~1500 chars is a generous cap). */
function composeInput(title: string | null, description: string | null, scraped: string): string {
  const parts: string[] = []
  if (title) parts.push(title.trim())
  if (description) parts.push(description.trim())
  parts.push(scraped.slice(0, MAX_INPUT_CHARS).trim())
  return parts
    .filter((p) => p.length > 0)
    .join(' — ')
    .trim()
}

/** Pick the cluster's label from the top frequency terms across member
 * pages. Tokenizer + stopwords match the existing tag-suggestion logic
 * so labels feel consistent with what the user sees in the inspector. */
function labelTopic(db: Database, memberPageIds: string[]): string | null {
  if (memberPageIds.length === 0) return null
  const placeholders = memberPageIds.map(() => '?').join(',')
  const rows = db
    .prepare(
      `SELECT title, meta_description, scraped_text FROM pages WHERE id IN (${placeholders})`,
    )
    .all(...memberPageIds) as Array<{
    title: string | null
    meta_description: string | null
    scraped_text: string | null
  }>
  const joined = rows
    .map((r) =>
      [r.title, r.meta_description, r.scraped_text?.slice(0, 800)].filter(Boolean).join(' '),
    )
    .join(' ')
  const counts = new Map<string, number>()
  const tokens = joined.toLowerCase().match(/[a-z][a-z0-9'-]{2,}/g) ?? []
  for (const t of tokens) {
    if (STOPWORDS.has(t)) continue
    if (t.length < 4) continue
    counts.set(t, (counts.get(t) ?? 0) + 1)
  }
  const ordered = Array.from(counts.entries())
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([w]) => w)
  return ordered.length > 0 ? ordered.join(', ') : null
}

function safeCosine(a: Float32Array, b: Float32Array): number {
  let s = 0
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) s += a[i] * b[i]
  return s
}

/** Minimal stopword set duplicating the spirit of suggestTags but kept
 * inline here so this module has zero cross-package dependencies. */
const STOPWORDS = new Set([
  'about',
  'after',
  'again',
  'against',
  'all',
  'also',
  'and',
  'any',
  'are',
  'because',
  'been',
  'before',
  'being',
  'between',
  'both',
  'but',
  'can',
  'could',
  'did',
  'does',
  'doing',
  'during',
  'each',
  'few',
  'for',
  'from',
  'further',
  'had',
  'has',
  'have',
  'having',
  'here',
  'how',
  'its',
  'just',
  'may',
  'might',
  'more',
  'most',
  'must',
  'not',
  'now',
  'off',
  'once',
  'only',
  'other',
  'our',
  'out',
  'over',
  'own',
  'same',
  'should',
  'some',
  'such',
  'than',
  'that',
  'the',
  'their',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'through',
  'too',
  'under',
  'until',
  'very',
  'was',
  'were',
  'what',
  'when',
  'where',
  'which',
  'while',
  'who',
  'whom',
  'why',
  'will',
  'with',
  'would',
  'you',
  'your',
  'yours',
  'yourself',
  'yourselves',
])
