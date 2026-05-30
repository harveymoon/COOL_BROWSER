import type Graph from 'graphology'
import {
  forceSimulation,
  forceManyBody,
  forceLink,
  forceCollide,
  forceX,
  forceY,
  type Simulation,
  type SimulationNodeDatum,
  type SimulationLinkDatum,
} from 'd3-force'

/**
 * Gentle pull each node toward its domain's wheel slot. Local link springs
 * still dominate within a clump; this just nudges whole domain groups into
 * separate neighborhoods of the canvas.
 */
const DOMAIN_CLUSTER_STRENGTH = 0.04

/**
 * Smaller pull on tagged nodes toward their primary tag's wheel slot. Tag
 * wheel orbits outside the domain wheel, so a tagged node mostly sits with
 * its domain but visibly leans toward its tag neighbors.
 */
const TAG_CLUSTER_STRENGTH = 0.018

/**
 * Topic pull ceiling. Slider 0..1 maps linearly to 0..MAX. Set well
 * above DOMAIN_CLUSTER_STRENGTH so when the user cranks topicStrength
 * to 1, topic clearly dominates domain (instead of barely matching it
 * like the v1 cap did). For composable "view topics only" cases the
 * user pairs topicStrength=1 with domainStrength=0.
 */
const TOPIC_CLUSTER_STRENGTH_MAX = 0.15

/**
 * Fixed wheel radius for domain centroids. Constant (not scaled by current
 * domain count) so a domain's distance from origin is deterministic across
 * sessions — same domain always lands in the same spatial slot, even if
 * domains are discovered in a different order this run.
 */
const DOMAIN_RADIUS = 220

/** Tag wheel orbits outside the domain wheel. */
const TAG_RADIUS = 360

/** Topic wheel sits between domain and tag, far enough out that tight
 * cluster pulls don't fight domain placement at low pull-strength. */
const TOPIC_RADIUS = 300

interface SimNode extends SimulationNodeDatum {
  id: string
  size: number
  domain?: string
  primaryTag?: string
  topicId?: string
  /** When non-null and the sim is in list-mode, this is the target Y
   * coordinate the node should drift toward. Computed by GraphView
   * when listMode flips on (ranked by favorites → engagement → others
   * → search-engine queries). */
  listY?: number | null
  /** Target X for list-mode multi-column layout. When the column
   * count is 1 this stays at 0; otherwise nodes get spread across
   * columns so the whole grid fits in the viewport. */
  listX?: number | null
}
interface SimLink extends SimulationLinkDatum<SimNode> {
  source: string | SimNode
  target: string | SimNode
  /** Target distance in graph units. Same-domain → small; cross-domain → larger. */
  distance: number
  /** Spring stiffness 0..1. Same-domain → high; cross-domain → low. */
  strength: number
}

export interface PhysicsSim {
  /**
   * Pull node/edge state from the graph.
   * - `structural: true` → nodes or edges were added/removed; bump alpha so the
   *   sim re-equilibrates around the new topology.
   * - `structural: false` → only attributes changed (size, color, label) on
   *   existing nodes; refresh the snapshot but do NOT restart alpha. This is
   *   the common WS-event path during active browsing and is what lets the
   *   sim actually come to rest.
   */
  sync(opts: { structural: boolean }): void
  /** Pin a node (e.g. during drag). */
  pin(id: string, x: number, y: number): void
  /** Release a pin (drop end). */
  unpin(id: string): void
  /**
   * Lock a node in place silently — sets fx/fy at the node's current
   * position without restarting the simulation. Used when the user opens
   * the inspector on a node so it doesn't drift while they're examining it.
   */
  lockSelected(id: string): void
  /** Release a silent lock. No alpha bump — other nodes keep their physics. */
  unlockSelected(id: string): void
  /** Stop the simulation entirely. */
  stop(): void
  /** Switch between bunch (or constellation) layout and the list-mode
   * column layout. When `on=true`, nodes feel a strong pull toward
   * (0, listY) so the cluster smoothly reflows into a vertical
   * column; favorites-first ordering is GraphView's responsibility. */
  setListMode(on: boolean): void
  /** Scale link spring strength at runtime. 0 disables link springs
   * entirely so nodes float free; 1 restores normal. Bumps alpha so
   * the layout re-equilibrates after the change. */
  setLinkStrength(multiplier: number): void
  /** Update any combination of layout-axis strengths (0..1) live so
   * the graph reorganizes immediately when the user drags Clusters
   * panel sliders. Omitted axes are left unchanged. */
  setStrengths(s: { domain?: number; tag?: number; topic?: number }): void
  /** Apply a temporary center-pull when filters hide most nodes, so
   * the remaining handful compresses toward origin instead of
   * holding the wide centroid-wheel layout it would naturally take.
   * `strength` is 0..0.2 typically — 0 disables (constellation natural).
   * Composes with bunch-mode center pull (whichever is stronger wins
   * since both target origin). */
  setFilterGravity(strength: number): void
}

/**
 * Deterministic-by-hash centroid caches: same domain (or tag) name always
 * lands in the same wheel slot across sessions. Module-scope so the cache
 * survives Sigma remounts within the same window — GitHub stays in "that"
 * area between lens switches.
 */
const domainCentroids = new Map<string, { x: number; y: number }>()
const tagCentroids = new Map<string, { x: number; y: number }>()
const topicCentroids = new Map<string, { x: number; y: number }>()

function hashStr(s: string): number {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0
  return h
}

export function getDomainCentroid(domain: string): { x: number; y: number } {
  const cached = domainCentroids.get(domain)
  if (cached) return cached
  const angle = ((hashStr(domain) % 10000) / 10000) * Math.PI * 2
  const pos = { x: Math.cos(angle) * DOMAIN_RADIUS, y: Math.sin(angle) * DOMAIN_RADIUS }
  domainCentroids.set(domain, pos)
  return pos
}

export function getTagCentroid(tag: string): { x: number; y: number } {
  const cached = tagCentroids.get(tag)
  if (cached) return cached
  const angle = ((hashStr('tag:' + tag) % 10000) / 10000) * Math.PI * 2
  const pos = { x: Math.cos(angle) * TAG_RADIUS, y: Math.sin(angle) * TAG_RADIUS }
  tagCentroids.set(tag, pos)
  return pos
}

export function getTopicCentroid(topicId: string, radius: number): { x: number; y: number } {
  // Use a radius-keyed cache so the topic-lens (which uses a bigger
  // radius for clearer separation) doesn't fight the constellation
  // cache from soft-pull mode.
  const cacheKey = `${radius}:${topicId}`
  const cached = topicCentroids.get(cacheKey)
  if (cached) return cached
  const angle = ((hashStr('topic:' + topicId) % 10000) / 10000) * Math.PI * 2
  const pos = { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius }
  topicCentroids.set(cacheKey, pos)
  return pos
}

/**
 * Continuous d3-force simulation that drives node positions in a graphology
 * graph. Edge distances are spring targets — same-domain edges pull tighter
 * (~25 graph units), cross-domain pull at ~80, spawn edges between domains
 * land in between. Repulsion + collision prevent overlap. A gentle per-domain
 * centroid force organizes the canvas into a deterministic wheel of domain
 * neighborhoods; tagged nodes feel a secondary pull toward their tag's slot.
 * Alpha decays naturally so motion settles when nothing has changed — call
 * `sync({structural: false})` on attribute-only updates to avoid waking it.
 */
export function createPhysicsSim(
  graph: Graph,
  options: {
    onTick: () => void
    bunchCenter?: boolean // pull toward origin (for bunch / live mode)
    /** Per-axis layout influence, each 0..1. Maps linearly to that
     * axis's MAX strength constant. Composable: user can blend any
     * combination, or zero one out entirely. */
    domainStrength?: number
    tagStrength?: number
    topicStrength?: number
    /** Multiplier on link spring strength. 1 = normal (default). 0
     * disables link springs so nodes only feel centroid pulls +
     * collide, which lets semantic clusters separate cleanly. */
    linkStrengthMultiplier?: number
  },
): PhysicsSim {
  const nodeById = new Map<string, SimNode>()
  let nodes: SimNode[] = []
  let links: SimLink[] = []

  let sim: Simulation<SimNode, SimLink> | null = null
  // First call to sync(): positions are presumably loaded from localStorage
  // and already at equilibrium — use a gentle alpha so the cluster doesn't
  // visibly reshuffle on every Ctrl+G open. Subsequent structural changes
  // (new visits arriving) get the full energetic restart.
  let firstSync = true

  function build(): void {
    // PRESERVE the existing SimNode objects across syncs — they carry
    // velocity (vx/vy) and pin state (fx/fy) that the simulation needs to
    // keep moving. Earlier we cleared nodeById here, which destroyed all
    // momentum on every WS-triggered refresh and made springs feel dead.
    nodes = []
    links = []
    const seen = new Set<string>()
    graph.forEachNode((id, attrs) => {
      seen.add(id)
      let node = nodeById.get(id)
      const domain = typeof attrs.domain === 'string' ? attrs.domain : undefined
      const primaryTag = typeof attrs.primaryTag === 'string' ? attrs.primaryTag : undefined
      const topicId = typeof attrs.topicId === 'string' ? attrs.topicId : undefined
      const listY = typeof attrs.listY === 'number' ? attrs.listY : null
      const listX = typeof attrs.listX === 'number' ? attrs.listX : null
      if (!node) {
        node = {
          id,
          x: typeof attrs.x === 'number' ? attrs.x : Math.random() * 2 - 1,
          y: typeof attrs.y === 'number' ? attrs.y : Math.random() * 2 - 1,
          size: typeof attrs.size === 'number' ? attrs.size : 6,
          domain,
          primaryTag,
          topicId,
          listY,
          listX,
        }
        nodeById.set(id, node)
      } else {
        // Size, domain, primaryTag, topicId, listX/Y can change between
        // syncs. Keep the SimNode identity (so velocity / pin state
        // survive) but refresh the mutable fields that forces read.
        node.size = typeof attrs.size === 'number' ? attrs.size : node.size
        node.domain = domain
        node.primaryTag = primaryTag
        node.topicId = topicId
        node.listY = listY
        node.listX = listX
      }
      nodes.push(node)
    })
    // Drop stale entries for nodes removed from the graph.
    for (const id of Array.from(nodeById.keys())) {
      if (!seen.has(id)) nodeById.delete(id)
    }
    graph.forEachEdge((_id, attrs, sourceId, targetId, sAttr, tAttr) => {
      const sd = sAttr.domain as string | undefined
      const td = tAttr.domain as string | undefined
      const sameDomain = !!sd && sd === td
      const kind = attrs.kind as 'nav' | 'spawn' | 'search' | undefined
      // Target spring distances per relationship kind:
      //   same-domain nav/spawn : tight (25)
      //   cross-domain spawn     : medium (60) — "open in new visit"
      //   cross-domain nav       : loose  (80) — manual hop across sites
      //   search (any domain)    : loosest (140) — indirect, context-only
      // Strengths bumped: too-low strength means a stretched link never
      // springs back perceptibly. Same-domain springs are stiff (snap tight),
      // cross-domain looser, search loosest but still present.
      let distance: number
      let strength: number
      if (kind === 'search') {
        distance = 140
        strength = 0.2
      } else if (sameDomain) {
        distance = 25
        strength = 1.0
      } else if (kind === 'spawn') {
        distance = 60
        strength = 0.6
      } else {
        distance = 80
        strength = 0.45
      }
      links.push({
        source: sourceId,
        target: targetId,
        distance,
        strength,
      })
    })
  }

  function ensureSim(): Simulation<SimNode, SimLink> {
    if (sim) return sim
    const linkMult = Math.max(0, options.linkStrengthMultiplier ?? 1)
    sim = forceSimulation<SimNode>([])
      .force(
        'link',
        forceLink<SimNode, SimLink>([])
          .id((n) => n.id)
          .distance((l) => l.distance)
          .strength((l) => l.strength * linkMult),
      )
      // Bunch mode wants a TIGHT center cluster (URL-bar search overlay,
      // Live lens). Weaker repulsion + tighter collide so center gravity
      // dominates and nodes pile in.
      .force('charge', forceManyBody().strength(options.bunchCenter ? -22 : -60))
      .force(
        'collide',
        forceCollide<SimNode>()
          .radius((n) => n.size + (options.bunchCenter ? 1 : 3))
          .strength(0.9),
      )
      // alphaMin: stops the sim entirely when alpha drops below this. We keep
      // it tiny so the sim stays nominally alive (any drag or data change
      // re-bumps alpha back up).
      .alphaMin(0.005)
      // alphaDecay slower → more ticks per restart, so stretched links have
      // time to snap back over multiple frames.
      .alphaDecay(0.02)
      // Lower velocityDecay = less friction = more visible re-equilibration.
      .velocityDecay(0.3)
      .on('tick', () => {
        for (const n of nodes) {
          if (typeof n.x === 'number') graph.setNodeAttribute(n.id, 'x', n.x)
          if (typeof n.y === 'number') graph.setNodeAttribute(n.id, 'y', n.y)
        }
        options.onTick()
      })
    if (options.bunchCenter) {
      // Bunch / Live: everything piles at origin. forceCenter() ONLY
      // translates the graph so its centroid is at (0,0) — it does NOT
      // pull individual nodes inward, so outliers just stayed wherever
      // forceAtlas2 left them. Use per-node forceX/forceY toward 0 so
      // every node feels a spring proportional to its distance — distant
      // nodes get pulled in hardest, the cluster genuinely compresses.
      // alphaTarget keeps the sim ticking at low energy so the inward
      // drift never stops while the overlay is open.
      sim
        .force('bunchX', forceX<SimNode>(0).strength(0.18))
        .force('bunchY', forceY<SimNode>(0).strength(0.18))
        .alphaTarget(0.03)
    } else {
      // Constellation: composable centroid wheels. Each axis's strength
      // is independent — sliders zero-able. Topic radius widens
      // automatically when its strength grows so dense topic clusters
      // separate cleanly without crowding the domain ring.
      const domainPull = clamp01(options.domainStrength ?? 1)
      const tagPull = clamp01(options.tagStrength ?? 1)
      const topicPull = clamp01(options.topicStrength ?? 0)
      const domainEff = DOMAIN_CLUSTER_STRENGTH * domainPull
      const tagEff = TAG_CLUSTER_STRENGTH * tagPull
      const topicEff = TOPIC_CLUSTER_STRENGTH_MAX * topicPull
      // Expand topic radius the more topic dominates the layout. At
      // topicPull=0 use the baseline; at 1 expand to ~420 so the
      // separate clusters spread across the canvas.
      const topicRadius = TOPIC_RADIUS + (420 - TOPIC_RADIUS) * topicPull
      sim
        .force(
          'domainX',
          forceX<SimNode>((n) => (n.domain ? getDomainCentroid(n.domain).x : 0)).strength(
            domainEff,
          ),
        )
        .force(
          'domainY',
          forceY<SimNode>((n) => (n.domain ? getDomainCentroid(n.domain).y : 0)).strength(
            domainEff,
          ),
        )
        .force(
          'tagX',
          forceX<SimNode>((n) => (n.primaryTag ? getTagCentroid(n.primaryTag).x : 0)).strength(
            (n) => (n.primaryTag ? tagEff : 0),
          ),
        )
        .force(
          'tagY',
          forceY<SimNode>((n) => (n.primaryTag ? getTagCentroid(n.primaryTag).y : 0)).strength(
            (n) => (n.primaryTag ? tagEff : 0),
          ),
        )
        .force(
          'topicX',
          forceX<SimNode>((n) =>
            n.topicId ? getTopicCentroid(n.topicId, topicRadius).x : 0,
          ).strength((n) => (n.topicId ? topicEff : 0)),
        )
        .force(
          'topicY',
          forceY<SimNode>((n) =>
            n.topicId ? getTopicCentroid(n.topicId, topicRadius).y : 0,
          ).strength((n) => (n.topicId ? topicEff : 0)),
        )
    }
    return sim
  }

  function clamp01(n: number): number {
    return Math.max(0, Math.min(1, n))
  }

  function sync({ structural }: { structural: boolean }): void {
    build()
    const s = ensureSim()
    s.nodes(nodes)
    const linkForce = s.force('link') as ReturnType<typeof forceLink<SimNode, SimLink>>
    linkForce.links(links)
    if (structural) {
      // First sync gets a subtle bump (positions came from storage); later
      // syncs get a fuller restart so genuine topology changes settle in.
      s.alpha(firstSync ? 0.08 : 0.4).restart()
    }
    firstSync = false
    // Attribute-only sync: forceCollide / domain accessors read live from
    // node fields, so the refresh above is enough. No alpha bump → the sim
    // continues decaying to rest instead of jittering on every WS event.
  }

  function pin(id: string, x: number, y: number): void {
    const n = nodeById.get(id)
    if (!n) return
    n.fx = x
    n.fy = y
    // Just enough energy to let neighbors shuffle as we drag — earlier we
    // used 0.5 which felt explosive.
    sim?.alpha(0.25).restart()
  }

  function unpin(id: string): void {
    const n = nodeById.get(id)
    if (!n) return
    n.fx = null
    n.fy = null
    // Moderate restart on drop so springs visibly re-tension without flinging
    // the whole cluster across the canvas (was 0.9).
    sim?.alpha(0.4).restart()
  }

  // Single-holder selection lock. lockSelected acts as a "select this
  // node now" — it RELEASES whoever was previously selected so a click
  // on B while A is held cleanly transfers ownership to B without
  // relying on React useEffect cleanup ordering. Drag pins (`pin`)
  // are a separate concept and don't touch this.
  let currentlySelected: string | null = null

  function lockSelected(id: string): void {
    const n = nodeById.get(id)
    if (!n) return
    // Release prior holder, if any.
    if (currentlySelected && currentlySelected !== id) {
      const prev = nodeById.get(currentlySelected)
      if (prev) {
        prev.fx = null
        prev.fy = null
      }
    }
    if (typeof n.x === 'number') n.fx = n.x
    if (typeof n.y === 'number') n.fy = n.y
    currentlySelected = id
    // No restart — other nodes keep their natural physics; this one just
    // refuses to move from where it was when locked.
  }

  function unlockSelected(id: string): void {
    const n = nodeById.get(id)
    if (!n) return
    n.fx = null
    n.fy = null
    if (currentlySelected === id) currentlySelected = null
    // Same — silent release. The node rejoins the natural equilibrium on
    // the next tick the sim runs.
  }

  function stop(): void {
    sim?.stop()
    sim = null
  }

  function setListMode(on: boolean): void {
    if (!sim) ensureSim()
    if (!sim) return
    if (on) {
      // Swap bunch-toward-center for grid-toward-(listX,listY). High
      // strength so the layout forms decisively over ~2s of ticks.
      // listX defaults to 0 (single column); multi-column layouts
      // spread nodes horizontally by setting listX per node.
      sim
        .force('bunchX', forceX<SimNode>((n) => n.listX ?? 0).strength(0.9))
        .force('bunchY', forceY<SimNode>((n) => n.listY ?? 0).strength(0.9))
        .alpha(0.7)
        .alphaTarget(0.05)
        .restart()
    } else {
      // Restore bunch-center forces if we're a bunch-mode sim.
      if (options.bunchCenter) {
        sim
          .force('bunchX', forceX<SimNode>(0).strength(0.18))
          .force('bunchY', forceY<SimNode>(0).strength(0.18))
          .alpha(0.5)
          .alphaTarget(0.03)
          .restart()
      } else {
        // Constellation sims don't have bunch forces — remove the
        // overrides cleanly.
        sim.force('bunchX', null).force('bunchY', null).alpha(0.4).alphaTarget(0).restart()
      }
    }
  }

  function setLinkStrength(multiplier: number): void {
    if (!sim) ensureSim()
    if (!sim) return
    const m = Math.max(0, multiplier)
    const linkForce = sim.force('link') as ReturnType<typeof forceLink<SimNode, SimLink>>
    linkForce.strength((l) => l.strength * m)
    sim.alpha(0.5).restart()
  }

  // Track current strengths so partial updates via setStrengths can
  // preserve unchanged axes. Initialized from options.
  let curDomain = Math.max(0, Math.min(1, options.domainStrength ?? 1))
  let curTag = Math.max(0, Math.min(1, options.tagStrength ?? 1))
  let curTopic = Math.max(0, Math.min(1, options.topicStrength ?? 0))

  function setStrengths(s: { domain?: number; tag?: number; topic?: number }): void {
    if (!sim) ensureSim()
    if (!sim) return
    if (typeof s.domain === 'number') curDomain = Math.max(0, Math.min(1, s.domain))
    if (typeof s.tag === 'number') curTag = Math.max(0, Math.min(1, s.tag))
    if (typeof s.topic === 'number') curTopic = Math.max(0, Math.min(1, s.topic))
    const domainEff = DOMAIN_CLUSTER_STRENGTH * curDomain
    const tagEff = TAG_CLUSTER_STRENGTH * curTag
    const topicEff = TOPIC_CLUSTER_STRENGTH_MAX * curTopic
    const topicRadius = TOPIC_RADIUS + (420 - TOPIC_RADIUS) * curTopic
    sim
      .force(
        'domainX',
        forceX<SimNode>((n) => (n.domain ? getDomainCentroid(n.domain).x : 0)).strength(domainEff),
      )
      .force(
        'domainY',
        forceY<SimNode>((n) => (n.domain ? getDomainCentroid(n.domain).y : 0)).strength(domainEff),
      )
      .force(
        'tagX',
        forceX<SimNode>((n) => (n.primaryTag ? getTagCentroid(n.primaryTag).x : 0)).strength((n) =>
          n.primaryTag ? tagEff : 0,
        ),
      )
      .force(
        'tagY',
        forceY<SimNode>((n) => (n.primaryTag ? getTagCentroid(n.primaryTag).y : 0)).strength((n) =>
          n.primaryTag ? tagEff : 0,
        ),
      )
      .force(
        'topicX',
        forceX<SimNode>((n) =>
          n.topicId ? getTopicCentroid(n.topicId, topicRadius).x : 0,
        ).strength((n) => (n.topicId ? topicEff : 0)),
      )
      .force(
        'topicY',
        forceY<SimNode>((n) =>
          n.topicId ? getTopicCentroid(n.topicId, topicRadius).y : 0,
        ).strength((n) => (n.topicId ? topicEff : 0)),
      )
    sim.alpha(0.4).restart()
  }

  // Filter-driven center gravity. Constellation has no native
  // bunch force, so when filters narrow the graph to a handful of
  // nodes they'd otherwise stay spread across their domain-wheel
  // slots. We add a center-pull whose strength scales with how
  // much was filtered out: ~0 for "nothing filtered", up to ~0.18
  // for "almost everything filtered" — same ceiling as bunch
  // gravity so the visual feels consistent.
  let curFilterGravity = 0
  function setFilterGravity(strength: number): void {
    if (!sim) ensureSim()
    if (!sim) return
    const g = Math.max(0, Math.min(0.25, strength))
    if (Math.abs(g - curFilterGravity) < 0.005) return
    curFilterGravity = g
    if (g <= 0.001) {
      // Only clear the forces if bunch isn't using them. In bunch
      // mode setListMode owns bunchX/Y; leave it alone.
      if (!options.bunchCenter) {
        sim.force('filterGravityX', null).force('filterGravityY', null)
      }
    } else {
      sim
        .force('filterGravityX', forceX<SimNode>(0).strength(g))
        .force('filterGravityY', forceY<SimNode>(0).strength(g))
    }
    sim.alpha(0.4).restart()
  }

  return {
    sync,
    pin,
    unpin,
    lockSelected,
    unlockSelected,
    stop,
    setListMode,
    setLinkStrength,
    setStrengths,
    setFilterGravity,
  }
}

/**
 * For each visible node, decide which centroid is producing the
 * largest force magnitude under the current strength weights. The
 * heatmap painter and the color-by=source mapping both use this.
 *
 * Returns null when the node has no membership in any of the three
 * axes (no domain, no tag, no topic) OR when all axis strengths are 0.
 */
export function dominantSource(
  node: { x: number; y: number; domain?: string; primaryTag?: string; topicId?: string },
  strengths: { domain: number; tag: number; topic: number },
  topicRadius = TOPIC_RADIUS,
): 'domain' | 'tag' | 'topic' | null {
  // Force magnitude this tick ≈ strength × distance to target. Pick
  // whichever produces the largest signed force on this node.
  let best: 'domain' | 'tag' | 'topic' | null = null
  let bestMag = 0
  if (node.domain && strengths.domain > 0) {
    const c = getDomainCentroid(node.domain)
    const dx = c.x - node.x
    const dy = c.y - node.y
    const mag = strengths.domain * Math.sqrt(dx * dx + dy * dy)
    if (mag > bestMag) {
      bestMag = mag
      best = 'domain'
    }
  }
  if (node.primaryTag && strengths.tag > 0) {
    const c = getTagCentroid(node.primaryTag)
    const dx = c.x - node.x
    const dy = c.y - node.y
    const mag = strengths.tag * Math.sqrt(dx * dx + dy * dy)
    if (mag > bestMag) {
      bestMag = mag
      best = 'tag'
    }
  }
  if (node.topicId && strengths.topic > 0) {
    const c = getTopicCentroid(node.topicId, topicRadius)
    const dx = c.x - node.x
    const dy = c.y - node.y
    const mag = strengths.topic * Math.sqrt(dx * dx + dy * dy)
    if (mag > bestMag) {
      bestMag = mag
      best = 'topic'
    }
  }
  return best
}
