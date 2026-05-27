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
 * Fixed wheel radius for domain centroids. Constant (not scaled by current
 * domain count) so a domain's distance from origin is deterministic across
 * sessions — same domain always lands in the same spatial slot, even if
 * domains are discovered in a different order this run.
 */
const DOMAIN_RADIUS = 220

/** Tag wheel orbits outside the domain wheel. */
const TAG_RADIUS = 360

interface SimNode extends SimulationNodeDatum {
  id: string
  size: number
  domain?: string
  primaryTag?: string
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
}

/**
 * Deterministic-by-hash centroid caches: same domain (or tag) name always
 * lands in the same wheel slot across sessions. Module-scope so the cache
 * survives Sigma remounts within the same window — GitHub stays in "that"
 * area between lens switches.
 */
const domainCentroids = new Map<string, { x: number; y: number }>()
const tagCentroids = new Map<string, { x: number; y: number }>()

function hashStr(s: string): number {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0
  return h
}

function getDomainCentroid(domain: string): { x: number; y: number } {
  const cached = domainCentroids.get(domain)
  if (cached) return cached
  const angle = ((hashStr(domain) % 10000) / 10000) * Math.PI * 2
  const pos = { x: Math.cos(angle) * DOMAIN_RADIUS, y: Math.sin(angle) * DOMAIN_RADIUS }
  domainCentroids.set(domain, pos)
  return pos
}

function getTagCentroid(tag: string): { x: number; y: number } {
  const cached = tagCentroids.get(tag)
  if (cached) return cached
  const angle = ((hashStr('tag:' + tag) % 10000) / 10000) * Math.PI * 2
  const pos = { x: Math.cos(angle) * TAG_RADIUS, y: Math.sin(angle) * TAG_RADIUS }
  tagCentroids.set(tag, pos)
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
      if (!node) {
        node = {
          id,
          x: typeof attrs.x === 'number' ? attrs.x : Math.random() * 2 - 1,
          y: typeof attrs.y === 'number' ? attrs.y : Math.random() * 2 - 1,
          size: typeof attrs.size === 'number' ? attrs.size : 6,
          domain,
          primaryTag,
        }
        nodeById.set(id, node)
      } else {
        // Size, domain, and primaryTag can change as visits update. Keep the
        // SimNode identity (so velocity / pin state survive) but refresh the
        // mutable fields that forces read.
        node.size = typeof attrs.size === 'number' ? attrs.size : node.size
        node.domain = domain
        node.primaryTag = primaryTag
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
    sim = forceSimulation<SimNode>([])
      .force(
        'link',
        forceLink<SimNode, SimLink>([])
          .id((n) => n.id)
          .distance((l) => l.distance)
          .strength((l) => l.strength),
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
      // Constellation: domain centroid wheel + secondary tag pull.
      sim
        .force(
          'domainX',
          forceX<SimNode>((n) => (n.domain ? getDomainCentroid(n.domain).x : 0)).strength(
            DOMAIN_CLUSTER_STRENGTH,
          ),
        )
        .force(
          'domainY',
          forceY<SimNode>((n) => (n.domain ? getDomainCentroid(n.domain).y : 0)).strength(
            DOMAIN_CLUSTER_STRENGTH,
          ),
        )
        .force(
          'tagX',
          forceX<SimNode>((n) => (n.primaryTag ? getTagCentroid(n.primaryTag).x : 0)).strength(
            (n) => (n.primaryTag ? TAG_CLUSTER_STRENGTH : 0),
          ),
        )
        .force(
          'tagY',
          forceY<SimNode>((n) => (n.primaryTag ? getTagCentroid(n.primaryTag).y : 0)).strength(
            (n) => (n.primaryTag ? TAG_CLUSTER_STRENGTH : 0),
          ),
        )
    }
    return sim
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

  function lockSelected(id: string): void {
    const n = nodeById.get(id)
    if (!n) return
    if (typeof n.x === 'number') n.fx = n.x
    if (typeof n.y === 'number') n.fy = n.y
    // No restart — other nodes keep their natural physics; this one just
    // refuses to move from where it was when locked.
  }

  function unlockSelected(id: string): void {
    const n = nodeById.get(id)
    if (!n) return
    n.fx = null
    n.fy = null
    // Same — silent release. The node rejoins the natural equilibrium on
    // the next tick the sim runs.
  }

  function stop(): void {
    sim?.stop()
    sim = null
  }

  return { sync, pin, unpin, lockSelected, unlockSelected, stop }
}
