import { cosine, normalize } from './similarity'

export interface KMeansResult {
  /** Centroid vectors, one per cluster, L2-normalized. */
  centroids: Float32Array[]
  /** Cluster index for each input row, in the same order as `vectors`. */
  assignments: number[]
}

/**
 * Spherical k-means (cosine similarity, L2-normalized centroids) with
 * k-means++ seeding. Inputs must be unit-norm — the indexer's pipeline
 * normalizes already, so this is fine in practice.
 *
 * Returns `{ centroids, assignments }`. If `vectors.length < k` we
 * return one centroid per input.
 */
export function kmeans(vectors: Float32Array[], k: number, maxIter = 50): KMeansResult {
  if (vectors.length === 0) return { centroids: [], assignments: [] }
  if (vectors.length <= k) {
    return {
      centroids: vectors.map((v) => copyVec(v)),
      assignments: vectors.map((_, i) => i),
    }
  }

  const dim = vectors[0].length
  const centroids: Float32Array[] = kmeansPlusPlusInit(vectors, k)
  const assignments = new Array<number>(vectors.length).fill(-1)

  for (let iter = 0; iter < maxIter; iter++) {
    let changed = 0
    // Assign each vector to its nearest (highest cosine) centroid.
    for (let i = 0; i < vectors.length; i++) {
      let best = 0
      let bestScore = -Infinity
      for (let c = 0; c < k; c++) {
        const s = cosine(vectors[i], centroids[c])
        if (s > bestScore) {
          bestScore = s
          best = c
        }
      }
      if (assignments[i] !== best) {
        assignments[i] = best
        changed++
      }
    }
    if (changed === 0 && iter > 0) break

    // Recompute centroids = normalized mean of members.
    const newCentroids: Float32Array[] = []
    const counts = new Array<number>(k).fill(0)
    for (let c = 0; c < k; c++) newCentroids.push(new Float32Array(dim))
    for (let i = 0; i < vectors.length; i++) {
      const c = assignments[i]
      const v = vectors[i]
      const cv = newCentroids[c]
      for (let j = 0; j < dim; j++) cv[j] += v[j]
      counts[c]++
    }
    for (let c = 0; c < k; c++) {
      if (counts[c] === 0) {
        // Empty cluster — re-seed from the input furthest from any centroid.
        newCentroids[c] = copyVec(vectors[furthestFromAny(vectors, centroids)])
      } else {
        const cv = newCentroids[c]
        for (let j = 0; j < dim; j++) cv[j] /= counts[c]
        normalize(cv)
      }
      centroids[c] = newCentroids[c]
    }
  }

  return { centroids, assignments }
}

function copyVec(v: Float32Array): Float32Array {
  const out = new Float32Array(v.length)
  out.set(v)
  return out
}

function kmeansPlusPlusInit(vectors: Float32Array[], k: number): Float32Array[] {
  // Pick first centroid randomly, then weight subsequent picks by (1 - cos)
  // distance squared — the standard k-means++ probability for cosine space.
  const centroids: Float32Array[] = []
  const firstIdx = Math.floor(Math.random() * vectors.length)
  centroids.push(copyVec(vectors[firstIdx]))

  while (centroids.length < k) {
    const weights = vectors.map((v) => {
      let nearest = -Infinity
      for (const c of centroids) {
        const s = cosine(v, c)
        if (s > nearest) nearest = s
      }
      const d = 1 - nearest
      return d * d
    })
    const total = weights.reduce((a, b) => a + b, 0)
    if (total === 0) {
      // All vectors are identical to existing centroids; fill remaining
      // slots by repeating to avoid an infinite loop.
      centroids.push(copyVec(vectors[0]))
      continue
    }
    let r = Math.random() * total
    let pick = 0
    for (let i = 0; i < weights.length; i++) {
      r -= weights[i]
      if (r <= 0) {
        pick = i
        break
      }
    }
    centroids.push(copyVec(vectors[pick]))
  }

  return centroids
}

function furthestFromAny(vectors: Float32Array[], centroids: Float32Array[]): number {
  let worst = 0
  let worstScore = Infinity
  for (let i = 0; i < vectors.length; i++) {
    let nearest = -Infinity
    for (const c of centroids) {
      const s = cosine(vectors[i], c)
      if (s > nearest) nearest = s
    }
    if (nearest < worstScore) {
      worstScore = nearest
      worst = i
    }
  }
  return worst
}
