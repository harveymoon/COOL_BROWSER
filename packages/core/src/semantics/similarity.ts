/**
 * Cosine similarity on L2-normalized vectors. Since the indexer
 * normalizes every vector at write-time, cosine reduces to a dot product.
 * Both vectors must share the same dimensionality; mismatched dims throw.
 */
export function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) {
    throw new Error(`cosine: dim mismatch ${a.length} vs ${b.length}`)
  }
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

export interface ScoredId {
  pageId: string
  score: number
}

/**
 * Linear top-K over an array of {pageId, vector} pairs. Skips the query
 * page itself. For ~50K pages with 384-dim vectors this is ~20–50 ms,
 * which is acceptable for an on-demand /similar request.
 */
export function topK(
  queryPageId: string,
  query: Float32Array,
  all: Array<{ pageId: string; vector: Float32Array }>,
  n: number,
  minScore = 0,
): ScoredId[] {
  const heap: ScoredId[] = []
  for (const row of all) {
    if (row.pageId === queryPageId) continue
    if (row.vector.length !== query.length) continue
    const s = cosine(query, row.vector)
    if (s < minScore) continue
    if (heap.length < n) {
      heap.push({ pageId: row.pageId, score: s })
      heap.sort((x, y) => x.score - y.score)
    } else if (s > heap[0].score) {
      heap[0] = { pageId: row.pageId, score: s }
      heap.sort((x, y) => x.score - y.score)
    }
  }
  return heap.sort((x, y) => y.score - x.score)
}

/**
 * L2-normalize in place. Used after a manual centroid average; the
 * indexer's pipeline already normalizes its own output.
 */
export function normalize(v: Float32Array): Float32Array {
  let norm = 0
  for (let i = 0; i < v.length; i++) norm += v[i] * v[i]
  norm = Math.sqrt(norm)
  if (norm === 0) return v
  for (let i = 0; i < v.length; i++) v[i] /= norm
  return v
}

/** Serialise a Float32Array to a Buffer for SQLite BLOB storage. */
export function vectorToBuffer(v: Float32Array): Buffer {
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength)
}

/** Deserialise a SQLite BLOB back into a Float32Array view. Copies the
 * bytes so the buffer's lifecycle doesn't tie to the row read. */
export function bufferToVector(b: Buffer): Float32Array {
  const copy = new ArrayBuffer(b.byteLength)
  new Uint8Array(copy).set(new Uint8Array(b.buffer, b.byteOffset, b.byteLength))
  return new Float32Array(copy)
}
