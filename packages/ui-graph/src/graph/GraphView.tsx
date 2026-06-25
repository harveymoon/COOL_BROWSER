import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Graph from 'graphology'
import { Sigma } from 'sigma'
import { EdgeArrowProgram } from 'sigma/rendering'
import forceAtlas2 from 'graphology-layout-forceatlas2'
import noverlap from 'graphology-layout-noverlap'
import { createNodeImageProgram } from '@sigma/node-image'
import { createPhysicsSim, dominantSource, type PhysicsSim } from './d3sim'
import type { ClustersFilter, ColorBy } from './filters'
import type { Lens } from './lens'
import type { ApiClient, ApiVisit } from '../api/useApi'
import { useApiEvents } from '../api/useApiEvents'
import { useAudiblePageIds } from '../api/useAudiblePageIds'
import { Legend } from './Legend'
import { NodeMenu, type NodeMenuItem } from './NodeMenu'
import { NodeInspector } from './NodeInspector'
import { applySessionPathLayout } from './layout'
import {
  flushNow as flushPositions,
  getPosition as getStoredPosition,
  scheduleFlush as schedulePositionFlush,
  setPosition as savePosition,
} from './positions'
import { FilterPanel } from './FilterPanel'
import { ClustersPanel } from './ClustersPanel'
import {
  EMPTY_FILTERS,
  applyFilters,
  computeNodeSize,
  parseTagNames,
  loadFiltersFromStorage,
  resolveTimeRange,
  saveFiltersToStorage,
  topDomains,
  topTags,
  type GraphFilters,
} from './filters'

interface Props {
  lens: Lens
  api: ApiClient
  /** Overlay mode: chrome UI's URL-bar overlay rendering. Hides the filter
   * bar (URL bar drives search via postMessage) and uses bunch layout. */
  overlay?: boolean
}

/** Bunch layout is active when the lens or context wants a centered,
 * camera-zoomed-in cluster instead of the persistent Constellation map. */
function isBunchMode(lens: Lens, overlay: boolean): boolean {
  return overlay || lens === 'live'
}

interface MenuState {
  x: number
  y: number
  pageId: string
  title: string
  url: string
}

export function GraphView({ lens, api, overlay = false }: Props) {
  const bunch = isBunchMode(lens, overlay)
  // Session Path is a deterministic derived layout — no physics, no drag.
  // The lens's layout function fully owns each node's position.
  const isStaticLens = lens === 'session-path'
  const containerRef = useRef<HTMLDivElement | null>(null)
  const sigmaRef = useRef<Sigma | null>(null)
  const graph = useMemo(() => new Graph({ multi: false, type: 'mixed' }), [])
  const [counts, setCounts] = useState<{ nodes: number; edges: number }>({ nodes: 0, edges: 0 })
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [starred, setStarred] = useState<Set<string>>(new Set())
  // Mirror starred into a ref so the sigma nodeReducer (which closes
  // over the original render scope) can see the latest set without
  // resubscribing whenever a star is toggled.
  const starredRef = useRef(starred)
  starredRef.current = starred

  // Live audio state — populated by ws audio.changed events. Used to
  // draw a speaker glyph on active nodes that are currently playing
  // sound. Mirrored to a ref so the post-render ring/glyph painter
  // (which closes over the original effect scope) can read the
  // up-to-date set without re-binding sigma listeners.
  const audiblePageIds = useAudiblePageIds(api)
  const audiblePageIdsRef = useRef(audiblePageIds)
  audiblePageIdsRef.current = audiblePageIds

  // Page → topic assignments + similarity edges from the semantic
  // index. Refetched whenever a new clustering lands (recluster /
  // backfill done) or whenever the user flips into / out of semantic
  // modes. Kept in state so node-attr builds + edge builds both see
  // the same snapshot.
  const [topicAssignments, setTopicAssignments] = useState<Map<string, string>>(new Map())
  const [semanticEdges, setSemanticEdges] = useState<
    Array<{ from: string; to: string; score: number }>
  >([])
  const [sessionCount, setSessionCount] = useState(0)
  const [reloadTick, setReloadTick] = useState(0)
  const [inspectingPageId, setInspectingPageId] = useState<string | null>(null)
  // Lazy init from localStorage so the user's last-session filters +
  // cluster settings are restored on app launch. `search` is never
  // restored (transient URL-bar query). EMPTY_FILTERS is the fallback
  // when localStorage is empty / unparseable / disabled. Overlay mode
  // (URL-bar driven graph) starts clean so the URL bar's search box
  // doesn't inherit a stale filter from the persistent graph view.
  const [filters, setFilters] = useState<GraphFilters>(() =>
    overlay ? EMPTY_FILTERS : loadFiltersFromStorage(),
  )
  // Persist on change (skipping overlay mode — see above). Sets in the
  // filters get serialized to arrays inside saveFiltersToStorage; the
  // reverse happens in loadFiltersFromStorage.
  useEffect(() => {
    if (overlay) return
    saveFiltersToStorage(filters)
  }, [filters, overlay])
  const [availableDomains, setAvailableDomains] = useState<string[]>([])
  const [availableTags, setAvailableTags] = useState<string[]>([])
  // Visits actually returned by the API for the current time window — shown
  // in the FilterPanel so the user sees the impact of their Time choice.
  const [loadedVisitCount, setLoadedVisitCount] = useState(0)
  // Domain heatmap toggle — owned by the floating FilterPanel. Bubbles
  // render in a canvas behind sigma at z=5.
  // Heatmap toggle is now part of filters.clusters; this derived
  // boolean is what existing render paths key off.
  const heatmapOn = filters.clusters.heatmap
  const setHeatmapOn = (on: boolean) =>
    setFilters((prev) => ({
      ...prev,
      clusters: { ...prev.clusters, heatmap: on },
    }))
  const heatmapCanvasRef = useRef<HTMLCanvasElement | null>(null)
  // Perf hint: when the visit count is large enough to slow down the
  // physics sim, offer a one-click "shrink window by 1/4" action. We don't
  // re-prompt while the user is sitting on the same window — toast clears
  // on accept or explicit dismiss, re-arms only on window change.
  const [perfHint, setPerfHint] = useState<{ shown: boolean; dismissedFor: string }>({
    shown: false,
    dismissedFor: '',
  })
  // For the cyan ring overlay on active visits — kept in state so the
  // overlay re-renders on layout / camera changes.
  const [activeRings, setActiveRings] = useState<
    Array<{ id: string; cx: number; cy: number; r: number }>
  >([])
  // Hollow accent ring per queued visit — same overlay pattern as active
  // rings, but thinner and not glowing so they read as "potential" rather
  // than "happening now".
  const [queuedRings, setQueuedRings] = useState<
    Array<{ id: string; cx: number; cy: number; r: number }>
  >([])
  // Thin yellow outline around starred (favorite) nodes. The node
  // itself keeps its natural color (domain/topic/tag) — the ring is
  // the only "this is starred" visual marker. Less disruptive than
  // the previous "everything yellow" treatment.
  const [starredRings, setStarredRings] = useState<
    Array<{ id: string; cx: number; cy: number; r: number }>
  >([])
  // Speaker glyph positions for nodes currently emitting audio. Same
  // overlay-coords shape as the rings so the same SVG layer can paint
  // them above the canvas.
  const [audibleGlyphs, setAudibleGlyphs] = useState<
    Array<{ id: string; cx: number; cy: number; r: number }>
  >([])
  // Search query held in a ref so Sigma reducers can read the latest value
  // without us recreating the reducers on every keystroke.
  const searchRef = useRef<string>(filters.search.toLowerCase())
  searchRef.current = filters.search.toLowerCase()
  const bunchRef = useRef<boolean>(bunch)
  bunchRef.current = bunch
  const showEdgesRef = useRef<boolean>(filters.showEdges)
  showEdgesRef.current = filters.showEdges
  // Clusters config mirrored into a ref so per-frame reducers /
  // painters can read the latest user choice without re-creating
  // sigma's handlers.
  const clustersRef = useRef(filters.clusters)
  clustersRef.current = filters.clusters
  // Sigma boot effect populates this so data-load effects can re-kick the
  // physics simulation whenever nodes change.
  const kickPhysicsRef = useRef<(() => void) | null>(null)
  // d3-force simulation (Constellation only) — gives target-length springs
  // per edge so same-domain pages cluster tighter than cross-domain ones.
  const simRef = useRef<PhysicsSim | null>(null)
  useApiEvents(api, () => setReloadTick((t) => t + 1))

  const openVisit = useCallback(
    async (url: string) => {
      // Tell the host chrome to dismiss any overlay (Ctrl+G panel OR URL
      // bar overlay) BEFORE navigating. Otherwise the WebContentsView
      // reservation persists and the user returns to an empty frame on
      // whichever tab the overlay was opened over.
      try {
        window.parent?.postMessage({ type: 'cool:close-overlay' }, '*')
      } catch {
        /* no parent / cross-origin — ignore */
      }
      try {
        await api.openVisit(url)
      } catch (err) {
        console.error('[ui-graph] openVisit failed', err)
      }
    },
    [api],
  )

  const toggleStar = useCallback(
    async (pageId: string) => {
      try {
        if (starred.has(pageId)) await api.unstarPage(pageId)
        else await api.starPage(pageId)
        setStarred((prev) => {
          const next = new Set(prev)
          if (prev.has(pageId)) next.delete(pageId)
          else next.add(pageId)
          return next
        })
      } catch (err) {
        console.error('[ui-graph] toggleStar failed', err)
      }
    },
    [api, starred],
  )

  // Boot Sigma once + wire interaction.
  useEffect(() => {
    if (!containerRef.current) return
    const sigma = new Sigma(graph, containerRef.current, {
      renderEdgeLabels: false,
      defaultEdgeColor: '#7676a0',
      // Default fill for nodes that don't have a `color` attribute (rare —
      // population code sets a per-node color). Read from the user's theme
      // at boot. Won't update mid-session if accent changes, but ~every
      // node has its own color anyway so this is mostly invisible.
      defaultNodeColor: readCssVar('--cool-accent', '#7c7cff'),
      labelColor: { color: '#ffffff' },
      labelSize: 12,
      labelWeight: '600',
      labelFont: '-apple-system, "Segoe UI", system-ui, sans-serif',
      // Tuned to keep labels readable without crowding:
      // - density 0.7  (default ~1) → fewer labels per cell win the cull
      // - grid 50 px   → tighter overlap detection in dense clumps
      // - threshold 8  → only medium/large nodes get labels at all
      // - reducer below additionally hides labels when zoomed far out
      labelDensity: 0.7,
      labelGridCellSize: 50,
      labelRenderedSizeThreshold: 8,
      minCameraRatio: 0.05,
      maxCameraRatio: 12,
      // Parent → child edges (spawn / nav / search) render as arrows so
      // the direction of the relationship is visible at a glance. Tag-
      // lens clique edges are undirected — they explicitly override
      // `type: 'line'` when populated.
      defaultEdgeType: 'arrow',
      edgeProgramClasses: {
        arrow: EdgeArrowProgram,
      },
      nodeProgramClasses: {
        // padding inset the thumbnail by ~8% of the node radius so the
        // node's `color` peeks out as a thin ring around the image —
        // active visits get a cyan halo, starred a gold one, etc.
        image: createNodeImageProgram({ padding: 0.08 }),
      },
      defaultDrawNodeHover: drawDarkHover,
      // Search dims non-matching nodes (and their lone-side edges) instead
      // of removing them — layout stays stable while the query changes.
      // Reducers read searchRef so they always see the latest value without
      // being recreated on every keystroke.
      nodeReducer: (_node, attrs) => {
        const q = searchRef.current
        // Tab-cycle highlight wins over everything else — the user
        // pressed Tab to focus this specific node; render it with
        // the accent halo + larger size so they can spot it
        // immediately in a crowded view.
        if (attrs.tabHighlighted) {
          return {
            ...attrs,
            highlighted: true,
            size: (attrs.size as number) * 1.7,
            color: 'var(--cool-accent, #7c7cff)',
            zIndex: 10,
          }
        }
        // Live color-by override. The desiredNodes loop bakes in
        // a snapshot color, but colorBy='source' needs to reflect
        // the user's current strength sliders + the node's current
        // position. Recompute per frame using clustersRef so a
        // slider drag updates fills instantly.
        const c = clustersRef.current
        if (!attrs.isActive && !attrs.isQueued && c) {
          const liveColor = computeLiveNodeColor(c, attrs)
          if (liveColor) return { ...attrs, color: liveColor }
        }
        // Zoom-aware label cull: when zoomed far out (sigma's camera.ratio
        // is > 1 when zoomed out) labels swarm and become noise. Hide them
        // entirely in that range — hover still surfaces them via the dark
        // pill renderer. Hovered nodes keep their label regardless.
        const ratio = sigmaRef.current?.getCamera().ratio ?? 1
        const overviewZoom = ratio > 2.5
        const stripLabel = overviewZoom && !attrs.highlighted
        // Favorites-only filter (overlay mode): drop everything the
        // user hasn't explicitly starred. Wins over the search match
        // logic — if you want ONLY favorites, even a search hit on a
        // non-favorite should stay hidden.
        if (bunchRef.current && bunchFavoritesOnlyRef.current) {
          const pageId = (attrs.pageId as string | undefined) ?? ''
          if (pageId && !starredRef.current.has(pageId)) {
            return {
              ...attrs,
              color: '#1a1a28',
              label: '',
              size: 0,
              type: undefined,
              image: undefined,
            }
          }
        }
        // Bunch mode + active search: balloon matches, fade misses.
        if (bunchRef.current && q) {
          if (nodeMatches(attrs, q)) {
            return {
              ...attrs,
              size: (attrs.size as number) * 2.2,
              ...(stripLabel ? { label: '' } : null),
            }
          }
          return {
            ...attrs,
            color: '#1a1a28',
            label: '',
            size: Math.max(1, (attrs.size as number) * 0.3),
            type: undefined,
            image: undefined,
          }
        }
        // Favorites-only with no search: balloon the favorites that
        // remain visible so they read clearly against the empty stage.
        if (bunchRef.current && bunchFavoritesOnlyRef.current) {
          return {
            ...attrs,
            size: (attrs.size as number) * 1.6,
            ...(stripLabel ? { label: '' } : null),
          }
        }
        if (!q) return stripLabel ? { ...attrs, label: '' } : attrs
        if (nodeMatches(attrs, q)) {
          return stripLabel ? { ...attrs, label: '' } : attrs
        }
        return {
          ...attrs,
          color: '#2a2a3d',
          label: '',
          size: Math.max(1, (attrs.size as number) * 0.4),
          type: undefined,
          image: undefined,
        }
      },
      edgeReducer: (edge, attrs) => {
        // Show-edges toggle wins: when off, hide every edge entirely
        // so the canvas shows only nodes — the layout itself reflects
        // semantics via the centroid pulls.
        if (!showEdgesRef.current) return { ...attrs, hidden: true }
        const q = searchRef.current
        if (!q) return attrs
        const sAttrs = graph.getNodeAttributes(graph.source(edge))
        const tAttrs = graph.getNodeAttributes(graph.target(edge))
        if (nodeMatches(sAttrs, q) && nodeMatches(tAttrs, q)) return attrs
        return { ...attrs, color: '#1f1f2e', size: 1.2 }
      },
    })
    sigmaRef.current = sigma

    // Left click on a node → open the inspector side panel. Works in every
    // lens: each node carries a `pageId` attribute (set during populate),
    // so we don't care whether the node key is a page id or a visit id.
    // Click-to-inspect matches Obsidian / Roam conventions — examine first,
    // commit deliberately.
    sigma.on('clickNode', ({ node }) => {
      const isSessionMarker = graph.getNodeAttribute(node, 'isSessionMarker') as boolean | undefined
      if (isSessionMarker) return
      // Synthetic "Search the web" action nodes commit on single click —
      // there's nothing to inspect, the click IS the action.
      const isSearchAction = graph.getNodeAttribute(node, 'isSearchAction') as boolean | undefined
      if (isSearchAction) {
        const actionUrl = graph.getNodeAttribute(node, 'actionUrl') as string | undefined
        if (actionUrl) openVisit(actionUrl)
        setMenu(null)
        return
      }
      const pageId = (graph.getNodeAttribute(node, 'pageId') as string | undefined) ?? node
      setInspectingPageId(pageId)
      setMenu(null)
    })

    // Double-click a node → jump to the page. If it's already an active visit
    // it gets focused; otherwise a new visit is opened. Server-side dedupe
    // handles the choice via api.openVisit (default behavior).
    sigma.on('doubleClickNode', ({ node, event }) => {
      // Stop sigma's default zoom-to-node so the click does only one thing.
      event.preventSigmaDefault()
      const isSessionMarker = graph.getNodeAttribute(node, 'isSessionMarker') as boolean | undefined
      if (isSessionMarker) return
      const url = graph.getNodeAttribute(node, 'url') as string | undefined
      if (url) openVisit(url)
      setMenu(null)
      setInspectingPageId(null)
    })

    // Click or drag on the empty canvas → dismiss the inspector pane.
    // `downStage` fires on mousedown over any non-node area, covering both
    // a stationary click and the start of a camera pan. Node clicks fire
    // `downNode` instead, so they keep opening the inspector via clickNode.
    sigma.on('downStage', () => {
      setInspectingPageId(null)
      setMenu(null)
    })

    // Right click → graph-native context menu.
    sigma.on('rightClickNode', ({ node, event }) => {
      event.preventSigmaDefault()
      event.original.preventDefault()
      const attrs = graph.getNodeAttributes(node) as {
        url: string
        label: string
        title: string
        pageId?: string
        isSessionMarker?: boolean
      }
      if (attrs.isSessionMarker) return
      setMenu({
        x: event.x,
        y: event.y,
        pageId: attrs.pageId ?? node,
        title: attrs.title || attrs.label,
        url: attrs.url,
      })
    })

    // Suppress Chromium's default context menu on the graph canvas
    // when we don't have a node target (background right-click).
    const onContextMenu = (e: MouseEvent) => e.preventDefault()
    containerRef.current.addEventListener('contextmenu', onContextMenu)

    // Recompute active-visit ring overlay positions after every render
    // (sigma fires this on camera + data changes). The DOM overlay sits
    // above the canvas but with pointer-events:none so it doesn't steal
    // clicks from sigma.
    const recomputeRings = () => {
      const s = sigmaRef.current
      if (!s) return
      const rings: Array<{ id: string; cx: number; cy: number; r: number }> = []
      const queued: Array<{ id: string; cx: number; cy: number; r: number }> = []
      const starredR: Array<{ id: string; cx: number; cy: number; r: number }> = []
      const audible: Array<{ id: string; cx: number; cy: number; r: number }> = []
      graph.forEachNode((id, attrs) => {
        const display = s.getNodeDisplayData(id)
        if (!display) return
        const { x, y } = s.graphToViewport(display)
        const rendered = (display as { size: number }).size
        if (attrs.isActive) {
          rings.push({ id, cx: x, cy: y, r: rendered + 3 })
        } else if (attrs.isQueued) {
          queued.push({ id, cx: x, cy: y, r: rendered + 1.5 })
        }
        // Starred composes with any of the above. Drawn at radius+3
        // so it sits clearly OUTSIDE the node fill instead of looking
        // like an edge of it. Even queued favorites get the ring —
        // the user explicitly marked them, that signal should always
        // be visible. Consult the React-state starred set in addition
        // to attrs.isStarred so optimistic toggles light up the ring
        // immediately instead of waiting for the next visits refetch
        // to re-stamp the graph attribute.
        const pageId = (attrs.pageId as string | undefined) ?? ''
        const isStarred = attrs.isStarred || (pageId && starredRef.current.has(pageId))
        if (isStarred) {
          starredR.push({ id, cx: x, cy: y, r: rendered + 3 })
        }
        // Audio glyph — only on currently-active visits (closed pages
        // can't be audible by definition). Positioned at top-right of
        // the node so it doesn't fight with the cyan active ring.
        if (attrs.isActive && pageId && audiblePageIdsRef.current.has(pageId)) {
          audible.push({ id, cx: x, cy: y, r: rendered })
        }
      })
      setActiveRings(rings)
      setQueuedRings(queued)
      setStarredRings(starredR)
      setAudibleGlyphs(audible)
    }
    sigma.on('afterRender', recomputeRings)

    // ----- Noverlap physics: animated, runs until settled -----
    // Animates one noverlap iteration per RAF tick until no overlaps remain
    // (settled). Restarted whenever data/layout changes or a drag ends, so
    // dropping a node onto another visibly pushes them apart.
    let physicsRaf: number | null = null
    let physicsActive = false
    const physicsSettings = { margin: 8, ratio: 1.0, expansion: 1.05, gridSize: 24, speed: 3 }
    function stepPhysics(): void {
      physicsActive = true
      // Run a small batch of iterations per frame for smoothness.
      noverlap.assign(graph, { maxIterations: 1, settings: physicsSettings })
      sigma.scheduleRefresh()
      // Detect "settled" by checking if anything actually moved more than
      // epsilon since the last frame.
      const moved = checkAnyMovement(graph, lastPositions)
      lastPositions = snapshotPositions(graph)
      if (moved) {
        physicsRaf = requestAnimationFrame(stepPhysics)
      } else {
        physicsActive = false
        physicsRaf = null
      }
    }
    function kickPhysics(): void {
      if (!physicsActive) {
        lastPositions = snapshotPositions(graph)
        physicsRaf = requestAnimationFrame(stepPhysics)
      }
    }
    let lastPositions = new Map<string, [number, number]>()

    // ----- Node drag: user edits to layout, saved instantly -----
    let dragging: string | null = null
    // True once the user has actually moved the mouse since downNode. A
    // bare click (down + release with no movement) must not bump d3-sim's
    // alpha — otherwise the whole graph jolts every time you tap a node
    // to open the inspector.
    let dragMoved = false
    const mouseCaptor = sigma.getMouseCaptor()
    sigma.on('downNode', ({ node, event }) => {
      // Session Path is a static derived layout — drag would visually break it.
      // Bunch mode (URL-bar overlay, Live lens) is a transient cluster view
      // — pinning would alpha-bump d3-sim on every click and slowly expand
      // the cluster outward, so just don't grab nodes here.
      if (isStaticLens || bunch) return
      const isSessionMarker = graph.getNodeAttribute(node, 'isSessionMarker') as boolean | undefined
      if (isSessionMarker) return
      dragging = node
      dragMoved = false
      graph.setNodeAttribute(node, 'highlighted', true)
      // Silent pin (lockSelected does not restart alpha) — promote to a
      // real alpha-bumping pin only when the user actually moves the
      // mouse. Bare clicks stay quiet.
      simRef.current?.lockSelected(node)
      // Prevent the camera from panning while we drag this node.
      event.preventSigmaDefault?.()
      event.original.preventDefault()
    })
    const onMouseMoveBody = (e: {
      x: number
      y: number
      preventSigmaDefault?: () => void
      original: { preventDefault: () => void; stopPropagation: () => void }
    }) => {
      if (!dragging) return
      const pos = sigma.viewportToGraph(e)
      graph.setNodeAttribute(dragging, 'x', pos.x)
      graph.setNodeAttribute(dragging, 'y', pos.y)
      // Now it's a real drag — pin with a mild alpha bump so neighbours
      // re-tension. Only kicks once per frame regardless.
      simRef.current?.pin(dragging, pos.x, pos.y)
      dragMoved = true
      savePosition(dragging, pos.x, pos.y)
      schedulePositionFlush()
      e.preventSigmaDefault?.()
      e.original.preventDefault()
      e.original.stopPropagation()
    }
    mouseCaptor.on('mousemovebody', onMouseMoveBody)
    const stopDrag = () => {
      if (!dragging) return
      graph.removeNodeAttribute(dragging, 'highlighted')
      if (dragMoved) {
        // Real drag → release with a normal alpha bump so springs re-tension.
        simRef.current?.unpin(dragging)
        flushPositions()
      } else {
        // Bare click → release silently. No alpha bump, no flush needed
        // (positions weren't changed).
        simRef.current?.unlockSelected(dragging)
      }
      dragging = null
      dragMoved = false
      // Resolve any overlap created by the drop. Skipped in bunch mode —
      // forceAtlas2 with gravity:8 is pulling everything to center, noverlap
      // would fight that pull and produce endless jitter.
      if (!bunch) kickPhysics()
    }
    mouseCaptor.on('mouseup', stopDrag)
    mouseCaptor.on('mouseleave', stopDrag)

    // Persist layout-driven positions on a debounce — so positions set by
    // forceAtlas2 (or session-path layout) also survive reload.
    let saveTimer: ReturnType<typeof setTimeout> | null = null
    const persistAll = () => {
      graph.forEachNode((id, attrs) => {
        const x = attrs.x as number
        const y = attrs.y as number
        if (typeof x === 'number' && typeof y === 'number') savePosition(id, x, y)
      })
      schedulePositionFlush()
    }
    const queuePersist = () => {
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = setTimeout(persistAll, 1500)
    }
    sigma.on('afterRender', queuePersist)

    // 'H' to home — fit all nodes in view. Skip when typing in an input.
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
      const ae = document.activeElement
      if (
        ae &&
        (ae.tagName === 'INPUT' ||
          ae.tagName === 'TEXTAREA' ||
          (ae as HTMLElement).isContentEditable)
      ) {
        return
      }
      if (e.key === 'h' || e.key === 'H') {
        e.preventDefault()
        if (sigmaRef.current) fitAllNodes(sigmaRef.current, graph, 500)
      }
    }
    window.addEventListener('keydown', onKey)

    // Expose a way for the data-load effect to kick physics after nodes are
    // added/removed.
    kickPhysicsRef.current = kickPhysics

    // d3-force simulation: continuous spring physics with target distances
    // per edge. Constellation gets domain + tag centroid pulls; bunch gets a
    // central gravity force (pulls everything toward origin, compressing the
    // cluster as user narrows search). Session Path is fully deterministic
    // — no physics there.
    if (!isStaticLens) {
      simRef.current = createPhysicsSim(graph, {
        onTick: () => sigma.scheduleRefresh(),
        bunchCenter: bunch,
        // Three independent layout-influence axes, each 0..1.
        domainStrength: filters.clusters.domainStrength,
        tagStrength: filters.clusters.tagStrength,
        topicStrength: filters.clusters.topicStrength,
        // Edges-off mode disables the link springs entirely so domain /
        // tag / topic centroid pulls dominate the layout.
        linkStrengthMultiplier: filters.showEdges ? 1 : 0,
      })
    }

    return () => {
      containerRef.current?.removeEventListener('contextmenu', onContextMenu)
      window.removeEventListener('keydown', onKey)
      sigma.off('afterRender', recomputeRings)
      sigma.off('afterRender', queuePersist)
      mouseCaptor.off('mousemovebody', onMouseMoveBody)
      mouseCaptor.off('mouseup', stopDrag)
      mouseCaptor.off('mouseleave', stopDrag)
      if (saveTimer) clearTimeout(saveTimer)
      if (physicsRaf != null) cancelAnimationFrame(physicsRaf)
      flushPositions()
      simRef.current?.stop()
      simRef.current = null
      sigma.kill()
      sigmaRef.current = null
      kickPhysicsRef.current = null
    }
  }, [graph, openVisit, bunch, isStaticLens])

  // Perf-hint arming. Use a key derived from the current effective range so
  // the toast re-arms once the user changes window OR runs out of headroom
  // again. Threshold: 1500 nodes — d3-force + sigma starts dragging past
  // that on modest hardware.
  const PERF_NODE_THRESHOLD = 1500
  const perfKey = useMemo(() => {
    const r = resolveTimeRange(filters)
    return `${filters.time}:${r.since}:${r.until || 0}`
  }, [filters.time, filters.customSinceMs, filters.customUntilMs])

  useEffect(() => {
    if (counts.nodes > PERF_NODE_THRESHOLD) {
      setPerfHint((prev) => {
        if (prev.dismissedFor === perfKey) return prev
        return { shown: true, dismissedFor: prev.dismissedFor }
      })
    } else {
      setPerfHint((prev) => (prev.shown ? { ...prev, shown: false } : prev))
    }
  }, [counts.nodes, perfKey])

  const dismissPerfHint = useCallback(() => {
    setPerfHint({ shown: false, dismissedFor: perfKey })
  }, [perfKey])

  const shrinkTimeWindow = useCallback(() => {
    const range = resolveTimeRange(filters)
    const now = Date.now()
    const baselineMs = 365 * 24 * 60 * 60 * 1000 // 1 year, fallback for 'all'
    const until = range.until || now
    const since = range.since || until - baselineMs
    const duration = until - since
    const newDuration = duration * 0.75
    const newSince = until - newDuration
    setFilters({
      ...filters,
      time: 'custom',
      customSinceMs: Math.floor(newSince),
      customUntilMs: until,
    })
    setPerfHint({ shown: false, dismissedFor: perfKey })
  }, [filters, perfKey])

  // Semantics fetch: page→topic assignments + similarity edges from
  // the local index. Runs whenever the user picks a semantic mode or
  // switches into / out of the Topic lens, plus when `reloadTick`
  // bumps (so Settings → Recluster picks up).
  // We need semantic assignments whenever ANY of: (a) color or
  // heatmap reads topic, (b) similarity edges are on, (c) the
  // dominantSource calc could choose 'topic' (i.e. topic axis has
  // any strength). Cheaper to fetch once whenever any topic effect
  // could light up.
  const wantsSemantics =
    filters.clusters.topicStrength > 0 ||
    filters.clusters.colorBy === 'topic' ||
    filters.clusters.colorBy === 'source' ||
    filters.clusters.heatmapColorBy === 'topic' ||
    filters.clusters.heatmapColorBy === 'source' ||
    filters.clusters.showSemanticEdges
  const wantsSemanticEdges = filters.clusters.showSemanticEdges
  useEffect(() => {
    let cancelled = false
    if (!wantsSemantics) {
      setTopicAssignments(new Map())
      setSemanticEdges([])
      return
    }
    async function load() {
      try {
        const assignments = await api.semanticsAssignments()
        if (cancelled) return
        const m = new Map<string, string>()
        for (const a of assignments) m.set(a.page_id, a.topic_id)
        setTopicAssignments(m)
        if (wantsSemanticEdges) {
          const edges = await api.semanticsEdges({
            threshold: filters.clusters.edgeThreshold,
            topK: filters.clusters.edgesPerPage,
          })
          if (cancelled) return
          setSemanticEdges(edges)
        } else {
          setSemanticEdges([])
        }
      } catch (err) {
        if (!cancelled) console.warn('[ui-graph] semantics fetch failed', err)
      }
    }
    load()
    return () => {
      cancelled = true
    }
  }, [
    api,
    wantsSemantics,
    wantsSemanticEdges,
    filters.clusters.edgeThreshold,
    filters.clusters.edgesPerPage,
    reloadTick,
  ])

  // Pull data + populate graph whenever lens changes.
  useEffect(() => {
    let cancelled = false
    async function load() {
      // Push the Time filter to the server's `since` parameter so the
      // recency window IS the limit — instead of "last N visits regardless
      // of date", we get "all visits within this window". Default "All"
      // sends since=0 (server returns up to its own cap, currently 50k).
      const since = resolveTimeRange(filters).since
      const [active, previous, queued] = await Promise.all([
        api.visitsActive(),
        api.visitsPrevious({ since: since || undefined }),
        api.visitsQueued().catch(() => [] as ApiVisit[]),
      ])
      if (cancelled) return
      // Defense-in-depth: filter cool's own infra URLs from the rendered graph
      // even if backend exclusions weren't seeded when this visit was logged.
      // Scoped to port 17745 only — local dev work on other localhost ports
      // (Vite/Next/Django/etc.) should still appear in the graph.
      const visitsRaw = [...active, ...previous, ...queued].filter(
        (v) => !/^https?:\/\/(127\.0\.0\.1|localhost):17745\//.test(v.canonical_url),
      )
      // Populate filter sources from the FULL visit set (so picker shows all
      // options even when filters are narrow), then apply filters for render.
      setAvailableDomains(topDomains(visitsRaw))
      setAvailableTags(topTags(visitsRaw))
      setLoadedVisitCount(visitsRaw.length)
      const visits = applyFilters(visitsRaw, filters)
      // Queued visits have closed_at == null but they're NOT live tabs — so
      // exclude them from the "active" set or they'd render as cyan
      // thumbnails instead of hollow rings.
      const activeByPageId = new Set(
        visitsRaw.filter((v) => v.closed_at == null && !v.is_queued).map((v) => v.page_id),
      )
      const nextStarred = new Set<string>()
      for (const v of visits) if (v.starred) nextStarred.add(v.page_id)
      setStarred(nextStarred)

      // Session Path lens has its own layout (no force, custom positions).
      // Returns early since it owns node + edge population.
      if (lens === 'session-path') {
        const r = applySessionPathLayout(graph, visits, activeByPageId, nextStarred, domainColor)
        setCounts({ nodes: r.nodeCount, edges: r.edgeCount })
        setSessionCount(r.sessionCount)
        sigmaRef.current?.refresh()
        sigmaRef.current?.getCamera().animatedReset({ duration: 200 })
        return
      }
      setSessionCount(0)

      // Decide which visits this lens should render as nodes.
      //   Tag         : only pages with at least one tag
      //   Live        : only currently-active visits
      //   Others      : everything
      let renderVisits = visits
      if (lens === 'tag') {
        renderVisits = visits.filter((v) => parseTagNames(v.tag_names).size > 0)
      } else if (lens === 'live') {
        renderVisits = visits.filter((v) => activeByPageId.has(v.page_id))
      }

      // Canonical "is this page starred" set, derived from the raw
      // pre-filter visits so a starred page survives even if filter
      // narrowing dropped its row (e.g. time window cut the starred
      // page's only visit row that fell outside the range). The Quiet
      // slider and the thread-prune both consult this set so a star
      // is always an exemption regardless of which visit row makes
      // it into renderVisits.
      const starredPageIds = new Set<string>()
      for (const v of visitsRaw) if (v.starred) starredPageIds.add(v.page_id)

      // Discovery quiet filter: if every page in a connected "thread"
      // (component via parent_visit_id chains) is quiet (dwell < threshold,
      // not active, not starred), hide the entire thread. Threads with at
      // least one non-quiet page stay visible (quiet members still render
      // as tiny dots inside the thread).
      if (lens === 'constellation' && filters.minDwellMs > 0 && renderVisits.length > 0) {
        const parentOf = new Map<string, string>()
        function find(id: string): string {
          let r = id
          while (parentOf.get(r) && parentOf.get(r) !== r) r = parentOf.get(r)!
          if (!parentOf.has(r)) parentOf.set(r, r)
          let cur = id
          while (parentOf.get(cur) && parentOf.get(cur) !== r) {
            const next = parentOf.get(cur)!
            parentOf.set(cur, r)
            cur = next
          }
          return r
        }
        function union(a: string, b: string): void {
          const ra = find(a)
          const rb = find(b)
          if (ra !== rb) parentOf.set(ra, rb)
        }

        // Seed singleton components for each page.
        for (const v of renderVisits) find(v.page_id)
        // Union pages connected by spawn/nav.
        for (const v of renderVisits) {
          if (!v.parent_visit_id) continue
          const parent = renderVisits.find((p) => p.id === v.parent_visit_id)
          if (parent && parent.page_id !== v.page_id) union(v.page_id, parent.page_id)
        }

        // Per-component "interesting?" flag — any active/starred/non-quiet page.
        const interesting = new Map<string, boolean>()
        for (const v of renderVisits) {
          const root = find(v.page_id)
          if (interesting.get(root)) continue
          const isActive = activeByPageId.has(v.page_id)
          const isStarred = starredPageIds.has(v.page_id)
          const meets = (v.total_dwell_ms ?? 0) >= filters.minDwellMs
          if (isActive || isStarred || meets) interesting.set(root, true)
        }
        renderVisits = renderVisits.filter((v) => interesting.get(find(v.page_id)))
      }

      // In bunch mode with an active search, drop non-matching visits
      // entirely so they don't fight the physics and pull matches off-screen.
      // Edges are dropped wholesale in bunch (handled below). Match check
      // mirrors nodeMatches but works directly on the ApiVisit shape.
      const searchQ = filters.search.toLowerCase().trim()
      if (bunch && searchQ) {
        renderVisits = renderVisits.filter((v) => visitMatchesSearch(v, searchQ))
      }

      // ---- Pass-through visit detection ----
      // Redirect pages (e.g. news.google.com/read/<base64>) live for <1s
      // before navigating onward. They leave a visit row with tiny dwell
      // and exactly one child. Squash these: hide the node entirely and
      // reparent its children's edges to the first VISIBLE ancestor, so
      // A → B[spawn] → C[nav] renders as A → C[spawn] (the click that
      // started the chain is what's meaningful, not the redirect).
      const PASSTHROUGH_THRESHOLD_MS = 2000
      const hasChild = new Set<string>()
      for (const v of renderVisits) {
        if (v.parent_visit_id) hasChild.add(v.parent_visit_id)
      }
      const visitById = new Map<string, ApiVisit>(renderVisits.map((v) => [v.id, v]))
      const passthroughIds = new Set<string>()
      for (const v of renderVisits) {
        if (activeByPageId.has(v.page_id) || v.starred) continue
        if ((v.dwell_ms ?? 0) >= PASSTHROUGH_THRESHOLD_MS) continue
        if (!hasChild.has(v.id)) continue
        passthroughIds.add(v.id)
      }
      // Quiet-as-hidden: pages whose total dwell is below the user's
      // Quiet threshold AND aren't otherwise interesting get hidden
      // from the graph entirely (instead of just shrunk to a dot).
      // We add their visit ids to passthroughIds so the existing
      // resolver re-parents their children through them; a separate
      // `quietVisitIds` set lets us tag the resulting edge as having
      // crossed quiet territory so the renderer can dim it. ALL of
      // this is view-state only — the visit's actual parent_visit_id
      // in the DB never changes.
      const quietPageIds = new Set<string>()
      if (filters.minDwellMs > 0) {
        for (const v of renderVisits) {
          const isActive = activeByPageId.has(v.page_id)
          const isStarred = starredPageIds.has(v.page_id) || !!v.starred
          const isQueued = !!v.is_queued && !isActive
          if (
            !isActive &&
            !isStarred &&
            !isQueued &&
            (v.total_dwell_ms ?? 0) < filters.minDwellMs
          ) {
            quietPageIds.add(v.page_id)
          }
        }
      }
      const quietVisitIds = new Set<string>()
      for (const v of renderVisits) {
        if (quietPageIds.has(v.page_id)) {
          quietVisitIds.add(v.id)
          passthroughIds.add(v.id)
        }
      }
      // Walk up through passthroughs to find the first visible ancestor.
      // Returns the surviving parent + the kind the rerouted edge should
      // wear (the kind on the first squashed hop — i.e. the original click).
      // `throughQuiet` is true when the walk crossed at least one quiet
      // visit, so the edge renderer can render dimmer / thinner.
      function resolveVisibleParent(v: ApiVisit): {
        parent: ApiVisit
        kind: NonNullable<ApiVisit['parent_kind']>
        throughQuiet: boolean
      } | null {
        if (!v.parent_visit_id || !v.parent_kind) return null
        let p = visitById.get(v.parent_visit_id)
        let kind: NonNullable<ApiVisit['parent_kind']> = v.parent_kind
        let throughQuiet = false
        while (p && passthroughIds.has(p.id)) {
          if (quietVisitIds.has(p.id)) throughQuiet = true
          if (!p.parent_visit_id || !p.parent_kind) return null
          kind = p.parent_kind
          p = visitById.get(p.parent_visit_id)
        }
        return p ? { parent: p, kind, throughQuiet } : null
      }

      // ---- Build desired node + edge sets (pure data, no mutation yet) ----
      const desiredNodes = new Map<string, Record<string, unknown>>()
      for (const v of renderVisits) {
        if (passthroughIds.has(v.id)) continue
        if (desiredNodes.has(v.page_id)) continue
        const isActive = activeByPageId.has(v.page_id)
        // Source-of-truth starred check: prefer the page-scoped set
        // (computed from ALL visits, not just this row) so the per-node
        // render can never disagree with the thread filter.
        const isStarred = starredPageIds.has(v.page_id) || !!v.starred
        // Queued visit = link the user marked for later but hasn't opened.
        // Renders hollow (color matches surface, accent ring overlay paints
        // the visible outline). Smaller than regular nodes so they read as
        // "potential" rather than "visited."
        const isQueued = !!v.is_queued && !isActive
        // "Quiet" pass-through pages: dwell below the user's threshold AND
        // not interesting (not active, not starred). Render as tiny dim dots
        // with no label. Label still appears on hover or close-zoom thanks
        // to Sigma's labelRenderedSizeThreshold.
        const isQuiet =
          filters.minDwellMs > 0 &&
          !isActive &&
          !isStarred &&
          !isQueued &&
          (v.total_dwell_ms ?? 0) < filters.minDwellMs
        const tags = parseTagNames(v.tag_names)
        const primaryTag = tags.size > 0 ? Array.from(tags)[0] : null
        const topicId = topicAssignments.get(v.page_id) ?? undefined
        // Pick fill color from the user's `colorBy` choice. Active /
        // queued still override (they're structural states, not user
        // preferences). Starred is a yellow outline ring (SVG below),
        // not a fill — so the user can still see WHICH domain /
        // topic / tag a starred page belongs to.
        const baseColor = isActive
          ? '#7ce8ff'
          : isQueued
            ? 'rgba(20, 20, 34, 0.0)'
            : lens === 'tag' && primaryTag
              ? tagColor(primaryTag)
              : isQuiet
                ? '#3a3a55'
                : (pickNodeColor(filters.clusters.colorBy, {
                    domain: v.domain,
                    primaryTag,
                    topicId,
                    // Source-of-attraction uses the node's CURRENT x/y
                    // which graphology doesn't have yet on first
                    // render; default to domain color until the sim
                    // has settled enough for the source calc to make
                    // sense.
                  }) ?? domainColor(v.domain))
        // Active visits render as live thumbnails via the image node program.
        // In Live lens they're much bigger since they're the only nodes.
        const sizeActive = lens === 'live' ? 36 : 22
        const attrs: Record<string, unknown> = {
          label: truncate(v.title || hostnameOf(v.canonical_url) || v.canonical_url, 60),
          title: v.title || '',
          url: v.canonical_url,
          domain: v.domain,
          tagNames: Array.from(tags),
          primaryTag,
          topicId,
          pageId: v.page_id,
          // Raw engagement stats kept on the node so list-mode can rank
          // by combined visit + dwell instead of relying on the size
          // attribute (which only reflects whichever scale axis the user
          // happened to pick — count vs duration vs recency).
          visitCount: v.visit_count ?? 0,
          dwellMs: v.total_dwell_ms ?? 0,
          // Active/starred override the user-chosen scale so they remain
          // visually privileged. Quiet pages also use the fixed tiny dot.
          // Everything else is driven by filters.nodeScale. Starred
          // (favorite) pages render at 2x the computed size — the gold
          // outline ring alone is too subtle once a graph fills up.
          size: isActive
            ? sizeActive
            : isQueued
              ? 5
              : isQuiet
                ? 1.5
                : computeNodeSize(filters.nodeScale, {
                    visit_count: v.visit_count,
                    total_dwell_ms: v.total_dwell_ms,
                    opened_at: v.opened_at,
                  }) * (isStarred ? 2 : 1),
          color: baseColor,
          isActive,
          isStarred,
          isQuiet,
          isQueued,
        }
        if (isActive) {
          attrs.type = 'image'
          attrs.image = thumbnailUrl(api, v.page_id)
        } else {
          // Explicitly null so nodes switching out of active state revert
          // to the default circle program.
          attrs.type = undefined
          attrs.image = undefined
        }
        desiredNodes.set(v.page_id, attrs)
      }

      // URL-bar graph search (overlay/bunch mode) always surfaces two
      // "search the web" action nodes so the user never lands on a blank
      // canvas when their query has no local matches. Click → opens the
      // appropriate search engine for the current query. We gate on a
      // non-empty query so the empty state of the URL bar is still clean.
      if (overlay && searchQ) {
        const q = searchQ
        const ddgUrl = `https://duckduckgo.com/?q=${encodeURIComponent(q)}`
        const googleUrl = `https://www.google.com/search?q=${encodeURIComponent(q)}`
        const truncQ = truncate(q, 40)
        desiredNodes.set('__cool:search-ddg', {
          label: `Search DuckDuckGo for "${truncQ}"`,
          title: 'Search DuckDuckGo',
          url: ddgUrl,
          domain: 'duckduckgo.com',
          tagNames: [],
          primaryTag: null,
          pageId: '__cool:search-ddg',
          size: 14,
          color: '#de5833',
          isActive: false,
          isStarred: false,
          isQuiet: false,
          isQueued: false,
          isSearchAction: true,
          actionUrl: ddgUrl,
          type: undefined,
          image: undefined,
        })
        desiredNodes.set('__cool:search-google', {
          label: `Search Google for "${truncQ}"`,
          title: 'Search Google',
          url: googleUrl,
          domain: 'google.com',
          tagNames: [],
          primaryTag: null,
          pageId: '__cool:search-google',
          size: 14,
          color: '#4285f4',
          isActive: false,
          isStarred: false,
          isQuiet: false,
          isQueued: false,
          isSearchAction: true,
          actionUrl: googleUrl,
          type: undefined,
          image: undefined,
        })
      }

      const desiredEdges = new Map<
        string,
        { source: string; target: string; attrs: Record<string, unknown> }
      >()
      // Bunch mode = no edges, just a tight cluster of nodes. Edges only
      // make visual sense in the persistent Constellation layout. Topic
      // lens also opts out — semantic edges added below are the only
      // structure that view wants.
      if (!bunch && lens !== 'tag' && lens !== 'live') {
        for (const v of renderVisits) {
          // Skip the visit itself if it was squashed — its children will
          // walk up through it to reach the visible ancestor.
          if (passthroughIds.has(v.id)) continue
          const resolved = resolveVisibleParent(v)
          if (!resolved) continue
          const { parent, kind, throughQuiet } = resolved
          if (!lensWantsEdge(lens, kind)) continue
          if (parent.page_id === v.page_id) continue
          if (!desiredNodes.has(parent.page_id) || !desiredNodes.has(v.page_id)) continue
          const edgeId = `${parent.page_id}->${v.page_id}:${kind}`
          if (desiredEdges.has(edgeId)) continue
          // Edge styling per relationship kind:
          //   nav    : grey, thin   — within-tab link click
          //   spawn  : violet      — right-click "Visit site" / middle-click
          //   search : amber       — right-click → search the web
          // Domain similarity also influences the spring (handled by
          // d3sim.ts via the `domain` node attribute).
          const sameDomain = parent.domain === v.domain
          let edgeColor = '#6868a0'
          let edgeSize = 3
          if (kind === 'spawn') {
            edgeColor = '#9d7cff'
            edgeSize = 4
          } else if (kind === 'search') {
            edgeColor = '#ffb46e'
            edgeSize = 4
          }
          // Edges that traversed ≥1 hidden quiet visit get a dimmer,
          // thinner render so they read as "indirect" — but still
          // visible even when nodes are nearly touching.
          if (throughQuiet) {
            edgeColor = edgeColor + '88' // ~53% alpha
            edgeSize = Math.max(1.5, edgeSize * 0.6)
          }
          desiredEdges.set(edgeId, {
            source: parent.page_id,
            target: v.page_id,
            attrs: {
              color: edgeColor,
              size: edgeSize,
              kind,
              wentThroughQuiet: throughQuiet,
              weight: sameDomain ? 4 : 1,
            },
          })
        }
      }
      // Semantic similarity edges — added in topic-edges mode, the
      // Topic lens, or anytime the user explicitly turned on topic
      // edges in the FilterPanel. Sigma doesn't ship dashed-edge
      // programs so we use a thin pale-teal line + low z-priority so
      // they read as "ambient connection" without competing with the
      // primary nav/spawn edges. Skipped in bunch / live where edges
      // are never drawn anyway.
      if (
        !bunch &&
        lens !== 'live' &&
        semanticEdges.length > 0 &&
        filters.clusters.showSemanticEdges
      ) {
        for (const se of semanticEdges) {
          // Skip edges whose endpoints aren't in the current node set
          // (filtered out by time/tag/etc).
          if (!desiredNodes.has(se.from) || !desiredNodes.has(se.to)) continue
          const a = se.from < se.to ? se.from : se.to
          const b = se.from < se.to ? se.to : se.from
          const edgeId = `semantic:${a}-${b}`
          if (desiredEdges.has(edgeId)) continue
          desiredEdges.set(edgeId, {
            source: a,
            target: b,
            attrs: {
              color: '#5dd5c8',
              size: 1.5 + Math.min(1.5, (se.score - 0.5) * 4),
              kind: 'semantic',
              type: 'line',
              isSemantic: true,
            },
          })
        }
      }

      // Tag lens: clique edge between every pair of pages sharing a tag.
      if (lens === 'tag') {
        const tagToPages = new Map<string, string[]>()
        for (const v of renderVisits) {
          for (const t of parseTagNames(v.tag_names)) {
            if (!tagToPages.has(t)) tagToPages.set(t, [])
            const list = tagToPages.get(t)!
            if (!list.includes(v.page_id)) list.push(v.page_id)
          }
        }
        for (const [tag, pages] of tagToPages) {
          const color = tagColor(tag)
          for (let i = 0; i < pages.length; i++) {
            for (let j = i + 1; j < pages.length; j++) {
              const [a, b] = [pages[i], pages[j]]
              const edgeId = `tag:${tag}:${a}-${b}`
              if (desiredEdges.has(edgeId)) continue
              if (!desiredNodes.has(a) || !desiredNodes.has(b)) continue
              desiredEdges.set(edgeId, {
                source: a,
                target: b,
                attrs: { color, size: 2, kind: 'tag', type: 'line' },
              })
            }
          }
        }
      }

      // ---- Apply diff to the graphology instance ----
      // Existing nodes keep their x/y (and therefore position); we only
      // touch mutable attributes. New nodes get a random seed; forceAtlas2
      // settles them. Removed nodes are dropped.
      let newNodeCount = 0
      let removedNodeCount = 0
      for (const id of Array.from(graph.nodes())) {
        if (!desiredNodes.has(id)) {
          graph.dropNode(id)
          removedNodeCount++
        }
      }
      for (const [id, attrs] of desiredNodes) {
        if (graph.hasNode(id)) {
          for (const [k, v] of Object.entries(attrs)) {
            // Never overwrite x/y on existing nodes — bunch mode used to
            // re-randomize on every keystroke which caused visible jitter.
            // Force-layout will gently pull them toward the center.
            if (k === 'x' || k === 'y') continue
            graph.setNodeAttribute(id, k, v as never)
          }
        } else {
          // Constellation: restore the user's saved position if we have one.
          // Bunch: start at a tight random offset around center.
          const stored = bunch ? null : getStoredPosition(id)
          graph.addNode(id, {
            ...attrs,
            x: stored?.x ?? (bunch ? (Math.random() - 0.5) * 0.4 : Math.random()),
            y: stored?.y ?? (bunch ? (Math.random() - 0.5) * 0.4 : Math.random()),
          })
          if (!stored) newNodeCount++ // only force-relax for un-seeded nodes
        }
      }
      let edgesRemoved = 0
      let edgesAdded = 0
      for (const eid of Array.from(graph.edges())) {
        if (!desiredEdges.has(eid)) {
          graph.dropEdge(eid)
          edgesRemoved++
        }
      }
      for (const [id, e] of desiredEdges) {
        if (graph.hasEdge(id)) {
          for (const [k, v] of Object.entries(e.attrs)) {
            graph.setEdgeAttribute(id, k, v as never)
          }
        } else {
          try {
            graph.addEdgeWithKey(id, e.source, e.target, e.attrs)
            edgesAdded++
          } catch {
            /* endpoint missing — race, skip */
          }
        }
      }

      // Layout rules:
      //   - new nodes appeared: run forceAtlas2 to seed positions
      //   - bunch narrowing (typing in URL bar): d3-sim's center gravity
      //     continuously re-centers survivors; no one-shot nudge needed
      //   - constellation + no new nodes: never re-layout
      const wasEmptyBefore = graph.order === newNodeCount
      const structuralChange = newNodeCount > 0 || removedNodeCount > 0
      const shouldLayout = newNodeCount > 0
      if (shouldLayout && graph.order > 0) {
        const iterations = bunch ? 80 : wasEmptyBefore ? 100 : Math.min(50, 10 + newNodeCount * 4)
        forceAtlas2.assign(graph, {
          iterations,
          settings: {
            gravity: bunch ? 8 : 1,
            scalingRatio: bunch ? 4 : 18,
            slowDown: 1.5,
            barnesHutOptimize: graph.order > 200,
            adjustSizes: true,
            edgeWeightInfluence: 1,
          },
        })
      }
      setCounts({ nodes: graph.order, edges: graph.size })
      sigmaRef.current?.refresh()
      // Re-fit camera on:
      //   - first build (any mode)
      //   - any structural change in bunch (narrow / widen as you type)
      // Pure constellation narrowing leaves the camera alone — user manages
      // their viewport via drag + 'H'.
      const shouldFit = (wasEmptyBefore && graph.order > 0) || (bunch && structuralChange)
      if (shouldFit && sigmaRef.current) {
        const s = sigmaRef.current
        // Faster animation in bunch (220ms) so rapid keystrokes feel snappy
        // — slower 320ms only on the heavy first-build.
        const duration = wasEmptyBefore ? 320 : 220
        setTimeout(() => {
          if (s) fitAllNodes(s, graph, duration)
        }, 40)
      }
      // Kick the noverlap physics so any overlap from new nodes resolves
      // visibly. Skipped on static lenses (session-path owns its own
      // deterministic positions) AND in bunch mode (forceAtlas2's gravity
      // pulls everything to center; noverlap pushes them apart → endless
      // tug-of-war that manifests as jitter while typing in the URL bar).
      if (newNodeCount > 0 && !isStaticLens && !bunch) kickPhysicsRef.current?.()
      // d3-force: always refresh the sim's snapshot so updated sizes /
      // domain / primaryTag reach the forces. But only RESTART alpha when
      // topology changed — attribute-only WS events (focus, page.updated)
      // would otherwise re-energize the sim on every keystroke and the
      // graph would never settle. Runs in bunch too — d3-sim's center
      // gravity is what produces the "matches drift toward center" feel.
      if (!isStaticLens) {
        const isStructural = structuralChange || edgesAdded > 0 || edgesRemoved > 0
        simRef.current?.sync({ structural: isStructural })
        // Filter-smush: when the active filter set narrows the visible
        // node count well below the loaded total, pull the survivors
        // toward origin so they compress into a tight cluster instead
        // of holding the wide centroid-wheel positions they'd take
        // with no neighbors. Skipped in bunch (already centre-pulled)
        // and on static lenses (their layouts are deterministic).
        if (!bunch) {
          const loaded = Math.max(1, visitsRaw.length)
          const visible = graph.order
          const hiddenFraction = Math.max(0, 1 - visible / loaded)
          // Quadratic ramp: barely-filtered (5–10% hidden) shouldn't
          // disturb the natural layout. Heavy filtering (70%+ hidden)
          // applies most of the available gravity.
          const gravity = Math.pow(hiddenFraction, 2) * 0.18
          simRef.current?.setFilterGravity(gravity)
        }
      }
    }
    load().catch((err) => console.error('[ui-graph] load failed', err))
    return () => {
      cancelled = true
    }
  }, [lens, api, graph, reloadTick, filters, bunch])

  // Sigma only redraws when something it knows about changes. Search lives
  // in a ref to avoid re-creating reducers; poke sigma on each keystroke.
  // (The load effect itself runs on search changes too and handles the
  // bunch-mode camera fit + gentle re-clump.)
  useEffect(() => {
    sigmaRef.current?.refresh()
  }, [filters.search])

  // Selection lock: while the inspector is open on a node, freeze that
  // node in place. The d3 sim continues moving everything else, but the
  // selected node doesn't drift — the user can read the inspector content
  // without watching the node wander away. Releases automatically when the
  // inspector closes or selection moves to a different node.
  useEffect(() => {
    const sim = simRef.current
    if (!sim) return
    if (!inspectingPageId) return
    if (!graph.hasNode(inspectingPageId)) return
    sim.lockSelected(inspectingPageId)
    const locked = inspectingPageId
    return () => {
      sim.unlockSelected(locked)
    }
  }, [inspectingPageId, graph])

  // Overlay mode: listen for postMessage from the chrome UI's URL bar so
  // typing live-filters the graph without a full page reload. Also
  // accepts `cool:filter-starred` from the overlay's ★-only toggle pill
  // for "show me only the pages I've explicitly saved" focus mode.
  const [bunchFavoritesOnly, setBunchFavoritesOnly] = useState(false)
  const bunchFavoritesOnlyRef = useRef(false)
  bunchFavoritesOnlyRef.current = bunchFavoritesOnly
  useEffect(() => {
    if (!overlay) return
    const onMessage = (e: MessageEvent) => {
      const data = e.data
      if (!data || typeof data !== 'object') return
      if (data.type === 'cool:search' && typeof data.q === 'string') {
        setFilters((prev) => (prev.search === data.q ? prev : { ...prev, search: data.q }))
      } else if (data.type === 'cool:filter-starred' && typeof data.on === 'boolean') {
        setBunchFavoritesOnly(data.on)
      } else if (data.type === 'cool:list-mode' && typeof data.on === 'boolean') {
        setBunchListMode(data.on)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [overlay])

  // Bare-key hotkeys for overlay mode. Fired only when keyboard focus
  // is inside the iframe AND not in a text input — so they don't
  // intercept while typing in the URL bar or node inspector fields.
  //   s     = favorites-only filter
  //   l     = list-mode layout (vertical column, favorites pinned top)
  //   Tab   = cycle through visible nodes (Shift+Tab to reverse)
  //   Enter = open the currently tab-selected node
  // s/l bubble up to the parent chrome so its pill / button state
  // stays the canonical source of truth; Tab/Enter live entirely
  // inside the iframe.
  const [bunchListMode, setBunchListMode] = useState(false)
  const bunchListModeRef = useRef(false)
  bunchListModeRef.current = bunchListMode
  const [tabSelectedIdx, setTabSelectedIdx] = useState<number | null>(null)
  const tabSelectedIdxRef = useRef<number | null>(null)
  tabSelectedIdxRef.current = tabSelectedIdx

  // Ordered list of visible node ids used by Tab cycling. In list
  // mode the ordering matches the column (favorites first); in
  // bunch mode it matches graphology's iteration order which is
  // stable per render.
  const tabOrderRef = useRef<string[]>([])
  const recomputeTabOrder = useCallback(() => {
    if (!overlay) {
      tabOrderRef.current = []
      return
    }
    const items: Array<{ id: string; starred: boolean }> = []
    graph.forEachNode((id, attrs) => {
      const pageId = (attrs.pageId as string | undefined) ?? id
      items.push({ id, starred: starredRef.current.has(pageId) })
    })
    items.sort((a, b) => Number(b.starred) - Number(a.starred))
    tabOrderRef.current = items.map((i) => i.id)
  }, [graph, overlay])

  // Clear the tab-selection halo on the previously-highlighted node,
  // then set it on the new one. Sigma's nodeReducer already paints
  // `highlighted` differently — reusing that attr keeps styling
  // consistent.
  const applyTabHighlight = useCallback(
    (idx: number | null) => {
      // Wipe all highlights first.
      graph.forEachNode((id) => {
        if (graph.getNodeAttribute(id, 'tabHighlighted')) {
          graph.setNodeAttribute(id, 'tabHighlighted', false)
        }
      })
      if (idx == null) return
      const id = tabOrderRef.current[idx]
      if (!id) return
      graph.setNodeAttribute(id, 'tabHighlighted', true)
      // Pan the camera to the selected node so it's centered. In list
      // mode this scrolls the column; in bunch mode it shifts focus
      // to the chosen cluster member.
      try {
        const sigma = sigmaRef.current
        if (!sigma) return
        const x = graph.getNodeAttribute(id, 'x') as number | undefined
        const y = graph.getNodeAttribute(id, 'y') as number | undefined
        if (typeof x !== 'number' || typeof y !== 'number') return
        const display = sigma.graphToViewport({ x, y })
        const cam = sigma.getCamera()
        // Convert viewport back to camera coords to figure out where
        // to pan; simplest is to use animate with x/y in graph units
        // mapped to camera-normalized units. Sigma's camera animate
        // takes normalized x/y in [0,1]. Compute by reverse of
        // graphToViewport. For simplicity, just shift camera by the
        // delta from screen center to the node's screen position.
        const w = sigma.getContainer().offsetWidth
        const h = sigma.getContainer().offsetHeight
        const dx = (display.x - w / 2) / w
        const dy = (display.y - h / 2) / h
        cam.animate({ x: cam.x + dx * cam.ratio, y: cam.y + dy * cam.ratio }, { duration: 250 })
      } catch {
        /* sigma may not be ready */
      }
      sigmaRef.current?.refresh()
    },
    [graph],
  )

  useEffect(() => {
    if (!overlay) return
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      const tag = t?.tagName
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || t?.isContentEditable
      if (e.key === 'Tab') {
        // Tab works even with the URL bar in the parent focused
        // because the keydown reaches the iframe via DOM bubbling
        // when the iframe has focus. Skip if a node-inspector text
        // input is focused inside the iframe (rare in bunch mode).
        if (inInput) return
        if (e.ctrlKey || e.metaKey || e.altKey) return
        e.preventDefault()
        recomputeTabOrder()
        const list = tabOrderRef.current
        if (list.length === 0) return
        const cur = tabSelectedIdxRef.current
        const step = e.shiftKey ? -1 : 1
        const next =
          cur == null
            ? step === 1
              ? 0
              : list.length - 1
            : (cur + step + list.length) % list.length
        setTabSelectedIdx(next)
        applyTabHighlight(next)
        return
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (inInput) return
      if (e.key === 'Enter') {
        const cur = tabSelectedIdxRef.current
        if (cur == null) return
        const id = tabOrderRef.current[cur]
        if (!id) return
        const url = graph.getNodeAttribute(id, 'url') as string | undefined
        if (!url) return
        e.preventDefault()
        openVisit(url)
        return
      }
      if (e.key === 'Escape') {
        if (tabSelectedIdxRef.current != null) {
          e.preventDefault()
          setTabSelectedIdx(null)
          applyTabHighlight(null)
        }
        return
      }
      if (e.key === 's' || e.key === 'S') {
        e.preventDefault()
        try {
          window.parent?.postMessage({ type: 'cool:request-toggle-favorites' }, '*')
        } catch {
          /* no parent */
        }
      } else if (e.key === 'l' || e.key === 'L') {
        e.preventDefault()
        try {
          window.parent?.postMessage({ type: 'cool:request-toggle-list-mode' }, '*')
        } catch {
          /* no parent */
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [overlay, recomputeTabOrder, applyTabHighlight, graph, openVisit])

  // Reset tab selection whenever the user types — picking a new
  // selection from the existing one is confusing.
  useEffect(() => {
    setTabSelectedIdx(null)
    applyTabHighlight(null)
  }, [filters.search, bunchFavoritesOnly, bunchListMode, applyTabHighlight])

  // Re-run sigma's reducers when the favorites toggle flips so the
  // dimmed/restored nodes redraw without waiting on the next frame.
  useEffect(() => {
    sigmaRef.current?.refresh()
  }, [bunchFavoritesOnly])

  // Show-edges toggle: drop link-spring strength to 0 so domain /
  // tag / topic centroid pulls dominate, and refresh sigma so the
  // edgeReducer hides them visually.
  useEffect(() => {
    simRef.current?.setLinkStrength(filters.showEdges ? 1 : 0)
    sigmaRef.current?.refresh()
  }, [filters.showEdges])

  // Cluster strength slider changes (domain / tag / topic): push live
  // into the sim so the layout reorganizes instantly. Same kick on
  // every slider drag — no need for the user to wiggle a node first.
  useEffect(() => {
    const sim = simRef.current
    if (!sim) return
    sim.setStrengths({
      domain: filters.clusters.domainStrength,
      tag: filters.clusters.tagStrength,
      topic: filters.clusters.topicStrength,
    })
  }, [
    filters.clusters.domainStrength,
    filters.clusters.tagStrength,
    filters.clusters.topicStrength,
  ])
  // Color-by changes: poke sigma so the nodeReducer recomputes fills.
  useEffect(() => {
    sigmaRef.current?.refresh()
  }, [filters.clusters.colorBy])

  // Audio set changed (media started/paused): poke sigma so the
  // recomputeRings afterRender hook re-paints with the latest set.
  // Without this the speaker glyph wouldn't appear until something
  // else triggered a render.
  useEffect(() => {
    sigmaRef.current?.refresh()
  }, [audiblePageIds])

  // Starred set changed (user toggled a star): poke sigma so the
  // afterRender → recomputeRings cycle fires and the gold ring
  // appears / disappears immediately. Without this, the ring only
  // updates on the next render that sigma decides to do (camera
  // move, attr change), which can be never if the user toggles
  // and then sits still.
  useEffect(() => {
    sigmaRef.current?.refresh()
  }, [starred])

  // List-mode grid layout. Nodes wrap into multiple columns when one
  // column won't fit the viewport. Ordering tiers, top to bottom:
  //   0) starred / favorites
  //   1) high engagement (combined visit count + dwell)
  //   2) other results
  //   3) search-engine query landings (Google / DuckDuckGo) — buried
  //      because they're transient artifacts of *finding* something,
  //      not interesting destinations themselves.
  // Camera is framed around the target grid bbox immediately so the
  // user never has to press 'h' after switching to list view.
  useEffect(() => {
    if (!overlay) return
    const sim = simRef.current
    if (!sim) return
    if (bunchListMode) {
      const SEARCH_RE =
        /(google\.[^/]+\/search)|(duckduckgo\.com\/?\?q=)|(google search)|(at duckduckgo)|(- bing search)/i
      type Item = { id: string; tier: number; score: number }
      const items: Item[] = []
      graph.forEachNode((id, attrs) => {
        const pageId = (attrs.pageId as string | undefined) ?? id
        const title = String(attrs.title ?? attrs.label ?? '')
        const url = String(attrs.url ?? '')
        const visitCount = typeof attrs.visitCount === 'number' ? attrs.visitCount : 0
        const dwellMs = typeof attrs.dwellMs === 'number' ? attrs.dwellMs : 0
        const isStarred = starredRef.current.has(pageId)
        const isSearchLanding = SEARCH_RE.test(`${title} ${url}`)
        // Engagement score: visit count + log of dwell-seconds. Log
        // damps the long tail so one accidental tab left open for
        // hours doesn't outrank a page revisited 30 times.
        const score = visitCount + Math.log2(1 + Math.max(0, dwellMs) / 1000)
        let tier: number
        if (isStarred) tier = 0
        else if (isSearchLanding) tier = 3
        else if (score >= 4) tier = 1
        else tier = 2
        items.push({ id, tier, score })
      })
      // Sort: tier ascending; within tier by score descending so the
      // heaviest favorites / engaged pages float above lighter ones.
      items.sort((a, b) => a.tier - b.tier || b.score - a.score)

      // Multi-column wrap. Derive items-per-column from the actual
      // container height so a tall window uses one column and a short
      // window wraps. Row pixels → graph units is a wash because we
      // call setCustomBBox below to fit exactly this grid.
      const sigma = sigmaRef.current
      const containerH = sigma?.getContainer().clientHeight ?? 720
      const rowSpacing = 18
      const colSpacing = 90
      // Reserve ~16% top/bottom padding so the column doesn't crowd
      // edges (legend, FilterPanel sit in those margins).
      const usableH = Math.max(160, containerH * 0.84)
      // Each row of the column visually claims ~rowSpacing graph units;
      // mapping back to pixels through camera ratio gives the per-row
      // pixel target. Since we explicitly setCustomBBox to the grid
      // bbox below, ratio≈1 after fit, so px≈graph-units works.
      const itemsPerCol = Math.max(8, Math.floor(usableH / rowSpacing))
      const numCols = Math.max(1, Math.ceil(items.length / itemsPerCol))
      const lastColCount = items.length - (numCols - 1) * itemsPerCol
      const colXStart = -((numCols - 1) * colSpacing) / 2
      const rowYStart = ((itemsPerCol - 1) * rowSpacing) / 2

      items.forEach((it, idx) => {
        const col = Math.floor(idx / itemsPerCol)
        const row = idx % itemsPerCol
        // Sigma's Y axis: positive = UP on screen. Row 0 (top of
        // column) gets the most positive Y; last row the most
        // negative. Columns flow left → right.
        const x = colXStart + col * colSpacing
        const y = rowYStart - row * rowSpacing
        graph.setNodeAttribute(it.id, 'listX', x)
        graph.setNodeAttribute(it.id, 'listY', y)
      })
      sim.sync({ structural: false })
      sim.setListMode(true)

      // Frame the camera around the *target* grid bbox immediately —
      // animatedReset() reads CURRENT node positions, which are still
      // mid-flight from the cluster, so it would otherwise frame the
      // physics transient instead of the destination.
      try {
        if (sigma) {
          const padCol = colSpacing * 0.6
          const padRow = rowSpacing * 2.5
          // Use the LAST column's actual extent for the right edge
          // so a stub final column doesn't yank the bbox wider than
          // needed.
          const xMin = colXStart - padCol
          const xMax = colXStart + (numCols - 1) * colSpacing + padCol
          const yMax = rowYStart + padRow
          const yMin = rowYStart - (itemsPerCol - 1) * rowSpacing - padRow
          // Stub-column compensation: when the last column is short
          // its lowest node sits higher than yMin; that's fine, the
          // empty space just frames into existing padding.
          void lastColCount
          sigma.setCustomBBox({ x: [xMin, xMax], y: [yMin, yMax] })
          sigma.getCamera().animatedReset({ duration: 450 })
        }
      } catch {
        /* sigma may be gone mid-effect */
      }
    } else {
      graph.forEachNode((id) => {
        graph.setNodeAttribute(id, 'listY', null)
        graph.setNodeAttribute(id, 'listX', null)
      })
      sim.sync({ structural: false })
      sim.setListMode(false)
      // Restore the auto-bbox so subsequent layouts (constellation,
      // search-narrowed) aren't trapped inside the list-mode bbox.
      try {
        sigmaRef.current?.setCustomBBox(null)
      } catch {
        /* ignore */
      }
    }
  }, [bunchListMode, overlay, graph])

  // Heatmap toggle bridge — chrome posts `cool:heatmap` from its consolidated
  // toolbar. Always-on listener so it works in both embedded and standalone
  // modes (standalone could grow its own toggle later).
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const data = e.data
      if (!data || typeof data !== 'object') return
      if (data.type === 'cool:heatmap' && typeof data.on === 'boolean') {
        setHeatmapOn(data.on)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  // Heatmap renderer — paints one translucent domain-colored blob per
  // domain at the centroid of its visible nodes. Cheap: O(nodes) per repaint,
  // re-runs on every sigma afterRender so it tracks pan/zoom.
  useEffect(() => {
    const sigma = sigmaRef.current
    const canvas = heatmapCanvasRef.current
    if (!sigma || !canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    function paint() {
      const sg = sigmaRef.current
      const c = heatmapCanvasRef.current
      if (!sg || !c || !ctx) return
      // `clientWidth` on a canvas with no CSS-resolved size falls back to
      // intrinsic 300×150 even with `inset: 0`. Use the SIGMA container's
      // bounding rect — sigma sizes itself correctly, and our canvas should
      // span the same area.
      const refEl = containerRef.current ?? c
      const rect = refEl.getBoundingClientRect()
      const w = Math.max(1, Math.floor(rect.width))
      const h = Math.max(1, Math.floor(rect.height))
      const dpr = window.devicePixelRatio || 1
      if (c.width !== w * dpr || c.height !== h * dpr) {
        c.width = w * dpr
        c.height = h * dpr
        // Also force a CSS size so the display matches the buffer.
        c.style.width = w + 'px'
        c.style.height = h + 'px'
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)
      if (!heatmapOn) return
      // Soft per-node bloom. Each node paints a small radial gradient in
      // its domain color; overlapping discs naturally mix into colored
      // regions where clusters form. Sits BEHIND the sigma canvas (z=5) so
      // node + edge detail stays crisp on top.
      //
      // Blob radius scales inversely with camera ratio so the bloom balloons
      // as the user zooms in — at close zoom each cluster fills a visible
      // "field" instead of staying a thin halo. ratio<1 = zoomed in.
      const ratio = sg.getCamera().ratio || 1
      const blobRadius = Math.max(18, Math.min(180, 35 / ratio))
      // Heatmap color choice is read fresh each frame from clustersRef
      // so slider drags update the visualization live.
      const cfg = clustersRef.current
      const mode = cfg.heatmapColorBy
      const strengths = {
        domain: cfg.domainStrength,
        tag: cfg.tagStrength,
        topic: cfg.topicStrength,
      }
      graph.forEachNode((_id, attrs) => {
        const domain = typeof attrs.domain === 'string' ? attrs.domain : undefined
        if (!domain) return
        const gx = typeof attrs.x === 'number' ? attrs.x : null
        const gy = typeof attrs.y === 'number' ? attrs.y : null
        if (gx == null || gy == null) return
        const v = sg.graphToViewport({ x: gx, y: gy })
        const primaryTag = (attrs.primaryTag as string | null | undefined) ?? null
        const topicId = (attrs.topicId as string | undefined) ?? undefined
        let color: string
        if (mode === 'source') {
          const src = dominantSource(
            { x: gx, y: gy, domain, primaryTag: primaryTag ?? undefined, topicId },
            strengths,
          )
          color =
            src === 'tag' && primaryTag
              ? tagColor(primaryTag)
              : src === 'topic' && topicId
                ? topicColor(topicId)
                : domainColor(domain) // 'domain' or fallback when no axis pulls
        } else if (mode === 'tag') {
          color = primaryTag ? tagColor(primaryTag) : domainColor(domain)
        } else if (mode === 'topic') {
          color = topicId ? topicColor(topicId) : domainColor(domain)
        } else {
          color = domainColor(domain)
        }
        const grad = ctx.createRadialGradient(v.x, v.y, 0, v.x, v.y, blobRadius)
        grad.addColorStop(0, hexWithAlpha(color, 0.18))
        grad.addColorStop(0.6, hexWithAlpha(color, 0.08))
        grad.addColorStop(1, hexWithAlpha(color, 0))
        ctx.fillStyle = grad
        ctx.beginPath()
        ctx.arc(v.x, v.y, blobRadius, 0, Math.PI * 2)
        ctx.fill()
      })
    }
    sigma.on('afterRender', paint)
    // First paint may run before the canvas has been laid out; schedule a
    // sigma refresh so afterRender fires once the container is sized.
    paint()
    sigma.refresh()
    return () => {
      sigma.off('afterRender', paint)
    }
  }, [graph, heatmapOn])

  const menuItems: NodeMenuItem[] = menu
    ? [
        {
          label: 'Visit site',
          onClick: () => openVisit(menu.url),
        },
        {
          label: 'Visit site in new window',
          onClick: () => api.openVisit(menu.url, { inNewWindow: true }).catch(console.error),
        },
        {
          label: 'Inspect details',
          onClick: () => setInspectingPageId(menu.pageId),
        },
        {
          label: starred.has(menu.pageId) ? 'Unstar' : 'Star',
          onClick: () => toggleStar(menu.pageId),
        },
        {
          label: 'Copy URL',
          onClick: () => navigator.clipboard.writeText(menu.url).catch(console.error),
        },
      ]
    : []

  return (
    <>
      {!overlay && (
        <>
          <div
            style={{
              position: 'absolute',
              top: 12,
              left: 12,
              zIndex: 70,
            }}
          >
            <FilterPanel
              filters={filters}
              onChange={setFilters}
              availableDomains={availableDomains}
              availableTags={availableTags}
              loadedCount={loadedVisitCount}
              heatmapOn={heatmapOn}
              onHeatmapChange={setHeatmapOn}
            />
          </div>
          <div
            style={{
              position: 'absolute',
              top: 12,
              right: 12,
              zIndex: 70,
            }}
          >
            <ClustersPanel api={api} filters={filters} onChange={setFilters} />
          </div>
        </>
      )}
      <div ref={containerRef} style={{ position: 'absolute', inset: 0, zIndex: 10 }} />
      {/* Domain heatmap — sits BEHIND sigma (z=5) so nodes + edges stay
          crisp on top of a soft colored wash. Sigma's WebGL canvas is
          transparent by default so the heatmap shows through. */}
      <canvas
        ref={heatmapCanvasRef}
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          zIndex: 5,
          opacity: heatmapOn ? 1 : 0,
          transition: 'opacity 160ms ease-out',
        }}
      />
      {/* Active-visit cyan ring overlay. SVG sits over the canvas at full
          area, pointer-events disabled so clicks fall through to sigma. */}
      <svg
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          zIndex: 50,
        }}
      >
        {activeRings.map((r) => (
          <circle
            key={r.id}
            cx={r.cx}
            cy={r.cy}
            r={r.r}
            fill="none"
            stroke="#7ce8ff"
            strokeWidth={2.5}
            opacity={0.85}
            style={{ filter: 'drop-shadow(0 0 6px #7ce8ff)' }}
          />
        ))}
        {queuedRings.map((r) => (
          <circle
            key={r.id}
            cx={r.cx}
            cy={r.cy}
            r={r.r}
            fill="none"
            stroke="var(--cool-accent, #7c7cff)"
            strokeWidth={1.5}
            opacity={0.75}
          />
        ))}
        {starredRings.map((r) => (
          <circle
            key={`star-${r.id}`}
            cx={r.cx}
            cy={r.cy}
            r={r.r}
            fill="none"
            stroke="#ffd166"
            strokeWidth={2.5}
            opacity={1}
            style={{ filter: 'drop-shadow(0 0 4px rgba(255, 209, 102, 0.7))' }}
          />
        ))}
        {audibleGlyphs.map((g) => {
          // Top-right of the node, just outside the active ring (which
          // is drawn at r+3). Glyph diameter ~9px so it reads at a
          // glance without competing with the thumbnail. The icon is a
          // simple speaker silhouette + one wave arc — cheap SVG, no
          // font dependency. Gentle pulse to draw the eye toward the
          // tab that's making sound.
          const ox = g.cx + g.r * 0.72
          const oy = g.cy - g.r * 0.72
          const size = 5
          return (
            <g key={`audio-${g.id}`}>
              <circle
                cx={ox}
                cy={oy}
                r={size + 2}
                fill="rgba(20, 20, 34, 0.92)"
                stroke="#7ce8ff"
                strokeWidth={1}
                opacity={0.95}
                style={{ filter: 'drop-shadow(0 0 6px rgba(124, 232, 255, 0.65))' }}
              >
                <animate
                  attributeName="opacity"
                  values="0.65;1;0.65"
                  dur="1.6s"
                  repeatCount="indefinite"
                />
              </circle>
              <path
                d={`M ${ox - 2} ${oy - 1.4} L ${ox - 0.4} ${oy - 1.4} L ${ox + 1.4} ${oy - 3} L ${ox + 1.4} ${oy + 3} L ${ox - 0.4} ${oy + 1.4} L ${ox - 2} ${oy + 1.4} Z`}
                fill="#7ce8ff"
                opacity={0.95}
              />
              <path
                d={`M ${ox + 2.4} ${oy - 1.8} Q ${ox + 3.6} ${oy} ${ox + 2.4} ${oy + 1.8}`}
                fill="none"
                stroke="#7ce8ff"
                strokeWidth={1}
                strokeLinecap="round"
                opacity={0.9}
              />
            </g>
          )
        })}
      </svg>
      {lens === 'session-path' && sessionCount > 0 && (
        <div
          style={{
            position: 'absolute',
            top: 16,
            left: '50%',
            transform: 'translateX(-50%)',
            background: 'rgba(20, 20, 34, 0.92)',
            border: '1px solid var(--cool-border, #20203a)',
            borderRadius: 6,
            padding: '6px 14px',
            fontSize: 11.5,
            color: 'var(--cool-text, #d8d8e6)',
            pointerEvents: 'none',
            boxShadow: '0 6px 18px rgba(0,0,0,0.4)',
          }}
        >
          {sessionCount} session{sessionCount === 1 ? '' : 's'} · newest at top
        </div>
      )}
      <Legend lens={lens} nodeCount={counts.nodes} edgeCount={counts.edges} />
      {perfHint.shown && (
        <div
          style={{
            position: 'absolute',
            top: 16,
            left: '50%',
            transform: 'translateX(-50%)',
            background: 'rgba(20, 20, 34, 0.96)',
            backdropFilter: 'blur(6px)',
            border: '1px solid var(--cool-accent, #7c7cff)',
            borderRadius: 8,
            padding: '8px 12px',
            color: 'var(--cool-text, #d8d8e6)',
            fontSize: 11.5,
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            boxShadow: '0 8px 24px rgba(0,0,0,0.5)',
            zIndex: 75,
            animation: 'cool-fade-in 160ms ease-out',
          }}
        >
          <span>{counts.nodes.toLocaleString()} nodes — try a smaller window?</span>
          <button
            onClick={shrinkTimeWindow}
            style={{
              padding: '3px 10px',
              background: 'var(--cool-accent, #7c7cff)',
              color: '#fff',
              border: 'none',
              borderRadius: 999,
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Shrink ¼
          </button>
          <button
            onClick={dismissPerfHint}
            title="Dismiss for this window"
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--cool-text-muted, #a0a0c0)',
              cursor: 'pointer',
              fontSize: 14,
              padding: '0 4px',
              lineHeight: 1,
            }}
          >
            ×
          </button>
        </div>
      )}
      {menu && (
        <NodeMenu
          x={menu.x}
          y={menu.y}
          title={menu.title || menu.url}
          url={menu.url}
          items={menuItems}
          onClose={() => setMenu(null)}
        />
      )}
      {inspectingPageId && (
        <NodeInspector
          api={api}
          pageId={inspectingPageId}
          availableTags={availableTags}
          onClose={() => setInspectingPageId(null)}
          onChange={() => setReloadTick((t) => t + 1)}
        />
      )}
    </>
  )
}

function lensWantsEdge(lens: Lens, kind: string): boolean {
  switch (lens) {
    case 'session-path':
      return kind === 'nav'
    case 'live':
      return false
    default:
      return true
  }
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s
  return s.slice(0, max - 1) + '…'
}

function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname
  } catch {
    return null
  }
}

// Curated bright palette — Sigma's WebGL renderer reads hex reliably and these
// all sit ≥ 60% lightness so nothing disappears against the dark canvas.
const DOMAIN_PALETTE = [
  '#f6a5c0', // pink
  '#ff8e7e', // coral
  '#ffb74d', // amber
  '#d4d162', // chartreuse
  '#7cd992', // mint
  '#5fd0c8', // teal
  '#7cb6ff', // sky
  '#a89cff', // periwinkle
  '#cf9fff', // lavender
  '#e88ad1', // orchid
  '#9be7c4', // seafoam
  '#ffc4a4', // peach
]

// Authorized thumbnail URL — token goes in the query because <img> can't set
// Authorization headers. Cache-bust each load so freshly-captured thumbnails
// replace stale ones in the GPU texture cache.
function thumbnailUrl(api: ApiClient, pageId: string): string {
  return `${api.base}/pages/${pageId}/thumbnail/latest?token=${encodeURIComponent(
    api.token,
  )}&t=${Date.now()}`
}

// Snapshot every node's (x, y) so we can detect whether the noverlap pass
// actually moved anything (= still overlapping). When no movement detected,
// physics is "settled" and the RAF loop stops.
function snapshotPositions(graph: Graph): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>()
  graph.forEachNode((id, attrs) => {
    out.set(id, [attrs.x as number, attrs.y as number])
  })
  return out
}

function checkAnyMovement(
  graph: Graph,
  last: Map<string, [number, number]>,
  epsilon = 0.0005,
): boolean {
  let moved = false
  graph.forEachNode((id, attrs) => {
    if (moved) return
    const prev = last.get(id)
    if (!prev) {
      moved = true
      return
    }
    const dx = (attrs.x as number) - prev[0]
    const dy = (attrs.y as number) - prev[1]
    if (Math.abs(dx) > epsilon || Math.abs(dy) > epsilon) moved = true
  })
  return moved
}

// Compute a bounding box over all nodes and animate the camera to fit them.
// Uses Sigma's customBBox so we don't have to compute pixel ratio ourselves.
function fitAllNodes(sigma: Sigma, graph: Graph, duration = 400): void {
  if (graph.order === 0) return
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  let maxSize = 0
  graph.forEachNode((_id, attrs) => {
    const x = attrs.x as number
    const y = attrs.y as number
    const s = typeof attrs.size === 'number' ? (attrs.size as number) : 6
    if (typeof x !== 'number' || typeof y !== 'number') return
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
    if (s > maxSize) maxSize = s
  })
  if (!Number.isFinite(minX)) return
  // Bbox is computed from node CENTERS but rendered nodes extend by their
  // radius. Pad just enough to avoid clipping edge nodes — 5% of the span
  // plus 1.5× the largest node radius. Tighter than before so 'H' frames
  // the cluster snugly.
  const span = Math.max(maxX - minX, maxY - minY, 1)
  const sizePad = maxSize * 1.5
  const padX = Math.max(span * 0.05, sizePad)
  const padY = Math.max(span * 0.05, sizePad)
  sigma.setCustomBBox({
    x: [minX - padX, maxX + padX],
    y: [minY - padY, maxY + padY],
  })
  sigma.getCamera().animatedReset({ duration })
}

function domainColor(domain: string): string {
  let h = 0
  for (let i = 0; i < domain.length; i++) h = (h * 31 + domain.charCodeAt(i)) >>> 0
  return DOMAIN_PALETTE[h % DOMAIN_PALETTE.length]
}

// Read a CSS custom property from :root, trimmed; fall back if missing.
// Used by canvas-drawing code that can't reference CSS vars directly (e.g.
// drawDarkHover, which paints into the WebGL hover layer).
function readCssVar(name: string, fallback: string): string {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    return v || fallback
  } catch {
    return fallback
  }
}

// Convert a `#rrggbb` hex to rgba() with the given alpha. Used by the heatmap
// gradient stops; canvas doesn't accept hex+alpha shorthand directly.
function hexWithAlpha(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m) return hex
  const v = parseInt(m[1], 16)
  const r = (v >> 16) & 0xff
  const g = (v >> 8) & 0xff
  const b = v & 0xff
  return `rgba(${r},${g},${b},${alpha})`
}

// Split a query into independent terms. Whitespace separates terms; each term
// must match somewhere (AND), but a single term need not appear adjacent to
// the others. Lets the user type "pot pan" and hit titles like "Pan-Pot",
// "Pan Pot", "pots and pans" without caring about word order or separators.
function searchTerms(q: string): string[] {
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0)
}

function termMatches(term: string, haystacks: Array<string | undefined | null>): boolean {
  for (const h of haystacks) {
    if (h && h.toLowerCase().includes(term)) return true
  }
  return false
}

// Pre-graph match check on the raw ApiVisit — mirror of nodeMatches but on
// API shape (no `tagNames` array yet; parses tag_names pipe string).
function visitMatchesSearch(v: ApiVisit, q: string): boolean {
  if (!q) return true
  const terms = searchTerms(q)
  if (terms.length === 0) return true
  const tagFields = v.tag_names ? v.tag_names.split('|').filter(Boolean) : []
  const fields: string[] = []
  if (v.title) fields.push(v.title)
  if (v.canonical_url) fields.push(v.canonical_url)
  if (v.domain) fields.push(v.domain)
  for (const t of tagFields) fields.push(t)
  for (const term of terms) {
    if (!termMatches(term, fields)) return false
  }
  return true
}

// Does this node match the current search query? Each whitespace-separated
// term in the query must appear in at least one of: label, title, URL,
// domain, or any tag (substring, case-insensitive). Word order doesn't
// matter — "pot pan" matches "Pan-Pot" because both terms hit the title.
function nodeMatches(
  attrs: { label?: unknown; title?: unknown; url?: unknown; domain?: unknown; tagNames?: unknown },
  q: string,
): boolean {
  const terms = searchTerms(q)
  if (terms.length === 0) return true
  const fields: string[] = []
  if (typeof attrs.label === 'string') fields.push(attrs.label)
  if (typeof attrs.title === 'string') fields.push(attrs.title)
  if (typeof attrs.url === 'string') fields.push(attrs.url)
  if (typeof attrs.domain === 'string') fields.push(attrs.domain)
  if (Array.isArray(attrs.tagNames)) {
    for (const t of attrs.tagNames) {
      if (typeof t === 'string') fields.push(t)
    }
  }
  for (const term of terms) {
    if (!termMatches(term, fields)) return false
  }
  return true
}

// Custom hover renderer for Sigma — dark pill + bright text. Sigma's default
// uses a white pill which conflicts with our white labels.
function drawDarkHover(
  context: CanvasRenderingContext2D,
  data: { x: number; y: number; size: number; label?: string | null },
  settings: { labelSize: number; labelFont: string; labelWeight: string },
): void {
  const label = data.label
  if (!label) return
  const size = settings.labelSize
  context.font = `${settings.labelWeight} ${size}px ${settings.labelFont}`
  const metrics = context.measureText(label)
  const padX = 7
  const padY = 4
  const w = metrics.width + padX * 2
  const h = size + padY * 2
  const x = data.x + (data.size ?? 5) + 4
  const y = data.y - h / 2

  // Pill background. Theme colors read at draw-time from the document's
  // CSS custom properties so they track whatever the user picked in
  // Settings → Appearance. Falls back to hardcoded defaults on first paint
  // before useAccent has applied.
  const accent = readCssVar('--cool-accent', '#7c7cff')
  const surface = readCssVar('--cool-surface', '#141422')
  context.fillStyle = hexWithAlpha(surface, 0.96)
  context.beginPath()
  if (typeof context.roundRect === 'function') {
    context.roundRect(x, y, w, h, 7)
  } else {
    // Fallback for older Canvas without roundRect.
    context.rect(x, y, w, h)
  }
  context.fill()
  context.strokeStyle = accent
  context.lineWidth = 1
  context.stroke()

  // Subtle accent dot on the node itself to confirm hover target.
  context.beginPath()
  context.arc(data.x, data.y, (data.size ?? 5) + 2, 0, Math.PI * 2)
  context.strokeStyle = accent
  context.lineWidth = 1.5
  context.stroke()

  // Label.
  context.fillStyle = '#ffffff'
  context.textBaseline = 'middle'
  context.fillText(label, x + padX, y + h / 2)
}

// Distinct, denser palette for tags so clusters pop. Hashed by tag name so
// the color is stable across reloads.
const TAG_PALETTE = [
  '#ff7c8a',
  '#ffae5c',
  '#ffd166',
  '#a8e063',
  '#3ec98f',
  '#5fd0c8',
  '#7cb6ff',
  '#a89cff',
  '#e88ad1',
  '#ff9ec0',
]
function tagColor(tag: string): string {
  let h = 0
  for (let i = 0; i < tag.length; i++) h = (h * 33 + tag.charCodeAt(i)) >>> 0
  return TAG_PALETTE[h % TAG_PALETTE.length]
}

// Topic palette — distinct from tag palette so the two never visually
// merge when both lenses are on. Greens / teals / blues lean since
// they're under-used in the rest of the chrome.
const TOPIC_PALETTE = [
  '#5dd5c8',
  '#7cb6ff',
  '#a8e063',
  '#ff9ec0',
  '#ffae5c',
  '#a89cff',
  '#3ec98f',
  '#ffd166',
  '#e88ad1',
  '#ff7c8a',
  '#bdb2ff',
  '#90e0ef',
]
function topicColor(topicId: string): string {
  let h = 0
  for (let i = 0; i < topicId.length; i++) h = (h * 33 + topicId.charCodeAt(i)) >>> 0
  return TOPIC_PALETTE[h % TOPIC_PALETTE.length]
}

/**
 * Pick the node fill color from the user's `colorBy` choice given a
 * node's static membership attributes (domain / primaryTag / topicId).
 * Returns null when `colorBy === 'source'` since that requires the
 * node's current position — the caller falls back to domain.
 */
function pickNodeColor(
  colorBy: ColorBy,
  attrs: { domain: string; primaryTag: string | null; topicId: string | undefined },
): string | null {
  switch (colorBy) {
    case 'domain':
      return domainColor(attrs.domain)
    case 'tag':
      return attrs.primaryTag ? tagColor(attrs.primaryTag) : domainColor(attrs.domain)
    case 'topic':
      return attrs.topicId ? topicColor(attrs.topicId) : domainColor(attrs.domain)
    case 'none':
      return '#3a3a55'
    case 'source':
      // Computed per-frame in nodeReducer; null tells caller to fall back.
      return null
  }
}

/**
 * Per-frame color override used by the sigma nodeReducer. Only fires
 * for color modes that depend on live state (currently just 'source').
 * Other modes don't need a live override because their color is
 * baked into the node attrs at desiredNodes build time.
 */
function computeLiveNodeColor(c: ClustersFilter, attrs: Record<string, unknown>): string | null {
  if (c.colorBy !== 'source') return null
  const domain = (attrs.domain as string | undefined) ?? ''
  const primaryTag = (attrs.primaryTag as string | null | undefined) ?? null
  const topicId = (attrs.topicId as string | undefined) ?? undefined
  const x = attrs.x as number | undefined
  const y = attrs.y as number | undefined
  if (typeof x !== 'number' || typeof y !== 'number') return null
  const src = dominantSource(
    { x, y, domain, primaryTag: primaryTag ?? undefined, topicId },
    {
      domain: c.domainStrength,
      tag: c.tagStrength,
      topic: c.topicStrength,
    },
  )
  if (src === 'domain') return domainColor(domain)
  if (src === 'tag' && primaryTag) return tagColor(primaryTag)
  if (src === 'topic' && topicId) return topicColor(topicId)
  return domainColor(domain) // no axis pulls — neutral default
}

export type { ApiVisit }
