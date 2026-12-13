import { memo, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { Background, MarkerType, MiniMap, Position, ReactFlow, ReactFlowProvider, useReactFlow, useNodesInitialized, type NodeChange } from '@xyflow/react'
import { Network } from 'lucide-react'
import '@xyflow/react/dist/style.css'
import { selectActiveExecutionNodeId, selectActiveStep, selectPreviousExecutionNodeId, useWorkspaceStore } from '../../store/useWorkspaceStore'
import { CanvasToolbar } from './CanvasToolbar'
import { FlowingEdge, type SkillFlowEdge } from './FlowingEdge'
import { SkillNode, type SkillFlowNode } from './SkillNode'
import { dependencyRoutes, layoutGraph, type Direction, type Size } from './graphLayout'
import { atLevel, executionEdge, expandSubtree, hierarchyPath, impactView, indexGraph, projectGraph, searchGraph } from './graphModel'

const nodeTypes = { skill: SkillNode }
const edgeTypes = { flowing: FlowingEdge }
const rootPage = 12
const initialViewport = { x: 24, y: 24, zoom: 1 }
const minimapSize = { width: 150, height: 95 }
const minimapNodeColor = (node: SkillFlowNode) =>
  node.selected ? '#5cc8be' : node.className?.includes('execution-node') ? '#e5b567' : '#69727e'
const relationship = {
  calls: ['Call', '#5cc8be'], imports: ['Import', '#a1acbd'], control_true: ['True branch', '#81c784'],
  control_false: ['False branch', '#e57373'], loop_back: ['Loop back', '#e5b567'], data_flow: ['Data flow', '#80abda'],
  uses_db: ['Database dependency', '#d99b76'], uses_api: ['API dependency', '#83b7c1'],
} as const

type Props = { viewport: RefObject<HTMLDivElement>; onRetry: () => void; onOpenSource?: (id: string) => void; learning?: boolean; theme?: 'light' | 'dark' }

export const SkillTreeCanvas = memo(function SkillTreeCanvas(props: Props) {
  return <ReactFlowProvider><GraphWorkspace {...props} /></ReactFlowProvider>
})

function GraphWorkspace({ viewport, onRetry, onOpenSource, learning = false, theme = 'dark' }: Props) {
  const graph = useWorkspaceStore((state) => state.graph)
  const preset = useWorkspaceStore((state) => state.preset)
  const offline = useWorkspaceStore((state) => state.connection === 'offline')
  const pending = useWorkspaceStore((state) => state.analyzing || state.analysisPending)
  const expanded = useWorkspaceStore((state) => state.expandedNodeIds)
  const selected = useWorkspaceStore((state) => state.selectedNodeId)
  const selectNode = useWorkspaceStore((state) => state.selectNode)
  const setExpanded = useWorkspaceStore((state) => state.setExpandedNodes)
  const impactFilter = useWorkspaceStore((state) => state.impactFilter)
  const level = useWorkspaceStore((state) => state.abstractionLevel)
  const bottlenecks = useWorkspaceStore((state) => state.trace?.bottlenecks)
  const current = useWorkspaceStore(selectActiveExecutionNodeId)
  const previous = useWorkspaceStore(selectPreviousExecutionNodeId)
  const follow = useWorkspaceStore((state) => state.followExecution)
  const flow = useReactFlow<SkillFlowNode, SkillFlowEdge>()
  const nodesInitialized = useNodesInitialized()
  const initialFitDone = useRef(false)

  useEffect(() => {
    const element = viewport.current
    if (!element || !nodesInitialized || !flow.viewportInitialized || initialFitDone.current) return
    let frame = 0
    function fitVisibleCanvas() {
      if (initialFitDone.current || !element?.clientWidth || !element.clientHeight) return
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (!element.clientWidth || !element.clientHeight || initialFitDone.current) return
        initialFitDone.current = true
        void flow.fitView({ padding: 0.21, maxZoom: 1.15 })
      })
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fitVisibleCanvas)
    observer?.observe(element)
    fitVisibleCanvas()
    return () => {
      observer?.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [flow, nodesInitialized, viewport])
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [resultIndex, setResultIndex] = useState(0)
  const [direction, setDirection] = useState<Direction>('TB')
  const [showMinimap, setShowMinimap] = useState(true)
  const [rootLimit, setRootLimit] = useState(rootPage)
  const [sizes, setSizes] = useState<Map<string, Size>>(() => new Map())
  const [focusRequest, setFocusRequest] = useState<{ id: string } | null>(null)
  const [branchNotice, setBranchNotice] = useState<string | null>(null)
  const unmappedSource = useWorkspaceStore((state) => {
    const step = selectActiveStep(state)
    return state.graph && step && !indexGraph(state.graph).nodes.has(step.node_id) ? step.file_path + ':' + step.line : null
  })
  const index = graph ? indexGraph(graph) : null

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setResultIndex(0)
      setDebounced(query)
    }, 160)
    return () => window.clearTimeout(timer)
  }, [query])

  const searching = query.trim().length > 0
  const matches = useMemo(() => index && searching ? searchGraph(index, debounced) : [], [index, debounced, searching])
  const matchSet = useMemo(() => new Set(matches), [matches])
  const match = matches[resultIndex % Math.max(1, matches.length)] ?? null
  const baseIds = useMemo(() => index ? projectGraph(index, expanded, level, [], rootLimit) : [],
    [index, expanded, level, rootLimit])
  const baseSet = useMemo(() => new Set(baseIds), [baseIds])
  const followReveal = follow && current && !baseSet.has(current) ? current : null
  const selectedReveal = selected && !baseSet.has(selected) ? selected : null
  const matchReveal = match && !baseSet.has(match) ? match : null
  const visibilityKey = useMemo(() => JSON.stringify(index && (followReveal || selectedReveal || matchReveal)
    ? projectGraph(index, expanded, level, [followReveal, selectedReveal, matchReveal], rootLimit) : baseIds),
  [index, expanded, level, rootLimit, baseIds, followReveal, selectedReveal, matchReveal])
  const visibleIds = useMemo<string[]>(() => JSON.parse(visibilityKey), [visibilityKey])
  const layout = useMemo(() => index ? layoutGraph(index, visibleIds, sizes, direction) : new Map(),
    [index, visibleIds, sizes, direction])
  const visible = useMemo(() => new Set(visibleIds), [visibleIds])
  const routes = useMemo(() => index ? dependencyRoutes(index, visible) : [], [index, visible])
  const impact = useMemo(() => index ? impactView(index, selected, impactFilter) : null, [index, selected, impactFilter])
  const flagByNode = useMemo(() => new Map(bottlenecks?.map((item) => [item.node_id, item.reason])), [bottlenecks])
  const breadcrumb = index ? hierarchyPath(index, selected ?? match ?? graph?.root_node_id ?? null) : []
  const activeRelationship = index ? executionEdge(index, previous, current) : undefined
  const notice = unmappedSource ? 'Unmapped execution step · ' + unmappedSource : branchNotice

  function motionDuration() {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 180
  }

  useEffect(() => {
    if (match) setFocusRequest({ id: match })
  }, [match])

  useEffect(() => {
    if (!focusRequest || !flow.viewportInitialized) return
    const place = layout.get(focusRequest.id)
    if (!place) return
    void flow.setCenter(place.x + place.width / 2, place.y + place.height / 2, {
      zoom: Math.max(flow.getZoom(), 0.95), duration: motionDuration(),
    })
    setFocusRequest(null)
  }, [focusRequest, layout, flow])

  function navigate(id: string) {
    selectNode(id)
    setFocusRequest({ id })
  }

  function search(value: string) {
    setQuery(value)
    if (!value.trim()) {
      setDebounced('')
      setFocusRequest(null)
    }
  }

  function measure(changes: NodeChange<SkillFlowNode>[]) {
    const measurements = changes.filter((change) => change.type === 'dimensions' && change.dimensions)
    if (!measurements.length) return
    setSizes((currentSizes) => {
      let next: Map<string, Size> | undefined
      for (const change of measurements) {
        if (change.type !== 'dimensions' || !change.dimensions) continue
        const width = Math.ceil(change.dimensions.width)
        const height = Math.ceil(change.dimensions.height)
        const old = currentSizes.get(change.id)
        if (width === 0 || height === 0 || (old?.width === width && old.height === height)) continue
        next ??= new Map(currentSizes)
        next.set(change.id, { width, height })
      }
      return next ?? currentSizes
    })
  }

  const staticNodes = useMemo<SkillFlowNode[]>(() => {
    if (!index) return []
    return visibleIds.flatMap((id) => {
      const node = index.nodes.get(id)
      const position = layout.get(id)
      if (!node || !position) return []
      const children = index.children.get(id) ?? []
      const impacted = impact?.enabled && impact.affected.has(id)
      const bottleneck = flagByNode.get(id)
      const matched = matchSet.has(id)
      const dimmed = impact?.enabled && id !== selected && !impacted
      return [{
        id, type: 'skill', position: { x: position.x, y: position.y }, selected: id === selected,
        measured: sizes.get(id),
        sourcePosition: direction === 'TB' ? Position.Bottom : Position.Right,
        targetPosition: direction === 'TB' ? Position.Top : Position.Left,
        ariaLabel: node.label + ', ' + node.kind + ', ' + node.file_path + ', line ' + node.start_line,
        className: [bottleneck && 'bottleneck-node', matched && 'matched-node',
          impacted && 'impacted-node', dimmed && 'dimmed-node'].filter(Boolean).join(' '),
        data: { node, children: children.length, canExpand: children.some((child) => {
          const entry = index.nodes.get(child)
          return entry ? atLevel(entry, level) : false
        }), direction, active: false, matched, impacted: !!impacted, bottleneck, onOpenSource },
      }]
    })
  }, [index, visibleIds, layout, sizes, impact, flagByNode, matchSet, selected, direction, level, onOpenSource])
  const nodes = useMemo(() => current && visible.has(current) ? staticNodes.map((node) => node.id === current
    ? { ...node, className: node.className + ' execution-node', data: { ...node.data, active: true } } : node)
    : staticNodes, [current, staticNodes, visible])

  const staticEdges = useMemo<SkillFlowEdge[]>(() => {
    if (!index) return []
    const pointers: SkillFlowEdge[] = visibleIds.flatMap((child) => {
      const parent = index.parents.get(child)
      if (!parent || !visible.has(parent)) return []
      return [{ id: 'containment:' + child, type: 'flowing', source: parent, target: child, focusable: false, selectable: false,
        style: { stroke: '#727b86', strokeDasharray: '4 5', opacity: impact?.enabled ? 0.35 : 0.72 },
        data: { direction, offset: 0, containment: true, label: 'Source containment' } }]
    })
    for (const { edge, offset } of routes) {
      const [name, color] = relationship[edge.kind]
      const label = edge.label ? name + ' · ' + edge.label : name
      const related = impact?.enabled && impact.relationship(edge)
      pointers.push({
        id: 'relationship:' + edge.id, source: edge.source, target: edge.target, type: 'flowing',
        ariaLabel: label + ': ' + index.nodes.get(edge.source)?.label + ' to ' + index.nodes.get(edge.target)?.label,
        zIndex: 1, selectable: false,
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 15, height: 15 },
        style: { stroke: color, strokeWidth: related ? 2.6 : 1.6,
          opacity: impact?.enabled && !related ? 0.30 : 1 },
        data: { direction, offset, label, selfSize: edge.source === edge.target ? layout.get(edge.source) : undefined },
      })
    }
    return pointers
  }, [index, visibleIds, visible, routes, direction, impact, layout])
  const edges = useMemo(() => activeRelationship ? staticEdges.map((edge) =>
    edge.id !== 'relationship:' + activeRelationship || !edge.data ? edge : {
      ...edge, zIndex: 3, className: 'current-relationship', data: { ...edge.data, active: true },
      style: { ...edge.style, strokeWidth: 2.8, opacity: 1 },
    }) : staticEdges, [activeRelationship, staticEdges])

  const heading = pending ? 'Analyzing source' : graph ? 'No graph nodes' : preset ? 'Graph unavailable' : 'No graph loaded'
  return <>
    <CanvasToolbar learning={learning} index={index} direction={direction} setDirection={setDirection} query={query} setQuery={search}
      resultIndex={resultIndex % Math.max(1, matches.length)} resultCount={matches.length}
      advanceSearch={(offset) => {
        setResultIndex((current) => matches.length ? (current + matches.length + offset) % matches.length : 0)
        if (matches.length === 1 && match) setFocusRequest({ id: match })
      }}
      path={breadcrumb} selected={selected} focus={(id) => setFocusRequest({ id })} navigate={navigate} openSymbol={(id) => {
        if (onOpenSource) onOpenSource(id)
        else selectNode(id)
        setFocusRequest({ id })
      }}
      zoom={(amount) => { void (amount > 0 ? flow.zoomIn : flow.zoomOut)({ duration: motionDuration() }) }}
      fit={() => { void flow.fitView({ padding: 0.21, duration: motionDuration() }) }}
      resetViewport={() => { void flow.setViewport(initialViewport, { duration: motionDuration() }) }}
      showMinimap={showMinimap} toggleMinimap={() => setShowMinimap((shown) => !shown)}
      expand={(id) => {
        if (!index) return
        const result = expandSubtree(index, expanded, id)
        setExpanded(result.expanded)
        setBranchNotice(result.truncated ? 'Subtree expansion reached its limit. Open remaining branches individually.' : null)
      }}
      collapse={() => { setExpanded(new Set()); search(''); selectNode(graph?.root_node_id ?? ''); setBranchNotice(null) }}
      resetExploration={() => {
        setExpanded(new Set(graph ? [graph.root_node_id] : []))
        setRootLimit(rootPage)
        search('')
        setBranchNotice(null)
        if (graph) navigate(graph.root_node_id)
      }}
      impact={impact} visibleCount={nodes.length} visibleRelationships={routes.length}
      moreComponents={!!index && index.roots.length > rootLimit}
      revealComponents={() => setRootLimit((limit) => limit + rootPage)} notice={notice} />
    <div className="canvas-viewport" ref={viewport} aria-label="Skill tree canvas" role="region">
      {nodes.length > 0 ? <ReactFlow
        nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
        onNodesChange={measure} minZoom={0.12} maxZoom={2}
        colorMode={theme} nodesDraggable={false} nodesConnectable={false} elementsSelectable
        onNodeClick={(_event, node) => (onOpenSource ?? selectNode)(node.id)}
      >
        <Background gap={24} size={1} color={theme === 'light' ? '#a8bbc9' : '#35475b'} />
        {showMinimap && <MiniMap ariaLabel="Skill tree minimap" position="top-right" pannable zoomable style={minimapSize}
          maskColor={theme === 'light' ? 'rgba(219,231,241,.76)' : 'rgba(16,17,19,.74)'}
          nodeColor={minimapNodeColor} />}
      </ReactFlow> : <div className="canvas-empty">
        <div className="empty-symbol"><Network size={29} aria-hidden="true" /></div>
        <h2>{heading}</h2>
        <p>{pending ? 'Waiting for the analyzer to return a graph.' :
          graph ? 'The analyzer returned no source nodes.' :
            offline ? 'Start the Vector backend, then reconnect to load a preset.' :
              preset ? 'Retry analysis to load the selected preset.' : 'Choose a preset to explore its structure and execution.'}</p>
        {offline && <button className="button" onClick={onRetry}>Retry connection</button>}
        {!offline && !graph && preset && !pending &&
          <button className="button" onClick={() => void useWorkspaceStore.getState().analyze()}>Retry analysis</button>}
      </div>}
    </div>
  </>
}
