import { useMemo, type RefObject } from 'react'
import { Background, Controls, ReactFlow, type Edge, type Node } from '@xyflow/react'
import dagre from 'dagre'
import { Network } from 'lucide-react'
import '@xyflow/react/dist/style.css'
import { selectActiveExecutionNodeId, selectPreviousExecutionNodeId, useWorkspaceStore } from '../../store/useWorkspaceStore'
import { FlowingEdge } from './FlowingEdge'
import { SkillNode, type SkillFlowNode } from './SkillNode'

const nodeTypes = { skill: SkillNode }
const edgeTypes = { flowing: FlowingEdge }
const edgeColors: Record<string, string> = {
  control_true: '#34D399', control_false: '#FB7185', calls: '#22D3EE',
  uses_db: '#A78BFA', uses_api: '#A78BFA',
}

type Props = { query: string; viewport: RefObject<HTMLDivElement>; onRetry: () => void }

export function SkillTreeCanvas({ query, viewport, onRetry }: Props) {
  const graph = useWorkspaceStore((state) => state.graph)
  const preset = useWorkspaceStore((state) => state.preset)
  const connection = useWorkspaceStore((state) => state.connection)
  const analyzing = useWorkspaceStore((state) => state.analyzing)
  const analysisPending = useWorkspaceStore((state) => state.analysisPending)
  const expanded = useWorkspaceStore((state) => state.expandedNodeIds)
  const selected = useWorkspaceStore((state) => state.selectedNodeId)
  const selectNode = useWorkspaceStore((state) => state.selectNode)
  const impact = useWorkspaceStore((state) => state.impactFilter)
  const trace = useWorkspaceStore((state) => state.trace)
  const current = useWorkspaceStore(selectActiveExecutionNodeId)
  const previous = useWorkspaceStore(selectPreviousExecutionNodeId)
  const follow = useWorkspaceStore((state) => state.followExecution)
  const revealedNode = follow ? current : null

  const layout = useMemo(() => {
    if (!graph) return { nodes: [], edges: [] }
    const parents = new Set(graph.nodes.map((node) => node.id))
    const children = new Map<string, number>()
    for (const node of graph.nodes) {
      if (node.parent_id) children.set(node.parent_id, (children.get(node.parent_id) ?? 0) + 1)
    }
    const term = query.trim().toLowerCase()
    const included = new Set(graph.nodes.filter((node) =>
      term ? (node.label + ' ' + node.file_path).toLowerCase().includes(term)
        : !node.parent_id || !parents.has(node.parent_id) || node.id === graph.root_node_id
    ).map((node) => node.id))

    if (!term) {
      // Add descendants only when every ancestor on the visible path is expanded.
      const queue = [...included]
      const visibleParents = new Set(expanded)
      const byParent = new Map<string, string[]>()
      const parentIds = new Map<string, string>()
      for (const node of graph.nodes) {
        if (!node.parent_id) continue
        parentIds.set(node.id, node.parent_id)
        const siblings = byParent.get(node.parent_id) ?? []
        siblings.push(node.id)
        byParent.set(node.parent_id, siblings)
      }
      const visited = new Set<string>()
      for (let parent = revealedNode ? parentIds.get(revealedNode) : undefined;
        parent && !visited.has(parent); parent = parentIds.get(parent)) {
        visited.add(parent)
        visibleParents.add(parent)
      }
      for (const id of queue) {
        if (!visibleParents.has(id)) continue
        for (const child of byParent.get(id) ?? []) {
          if (included.has(child)) continue
          included.add(child)
          queue.push(child)
        }
      }
    }

    const engine = new dagre.graphlib.Graph({ multigraph: true })
    engine.setGraph({ rankdir: 'TB', nodesep: 35, ranksep: 72 })
    engine.setDefaultEdgeLabel(() => ({}))
    for (const id of included) engine.setNode(id, { width: 210, height: 78 })
    const graphEdges = graph.edges.filter((edge) => included.has(edge.source) && included.has(edge.target))
    for (const edge of graphEdges) engine.setEdge(edge.source, edge.target, {}, edge.id)
    dagre.layout(engine)

    const nodes: SkillFlowNode[] = graph.nodes.filter((node) => included.has(node.id)).map((node) => {
      const position = engine.node(node.id)
      return {
        id: node.id,
        type: 'skill',
        position: { x: position.x - 105, y: position.y - 39 },
        data: { node, children: children.get(node.id) ?? 0 },
      }
    })
    return { nodes, edges: graphEdges }
  }, [expanded, graph, query, revealedNode])

  const nodes = useMemo<Node[]>(() => {
    const neighbors = selected ? graph?.impact_map[selected] : undefined
    const affected = new Set([
      ...(impact === 'upstream' || impact === 'both' ? neighbors?.upstream ?? [] : []),
      ...(impact === 'downstream' || impact === 'both' ? neighbors?.downstream ?? [] : []),
    ])
    const flagged = new Set(trace?.bottlenecks.map((entry) => entry.node_id))
    return layout.nodes.map((node) => ({
      ...node, selected: node.id === selected,
      style: { opacity: impact !== 'off' && selected && node.id !== selected && !affected.has(node.id) ? 0.35 : 1 },
      className: [flagged.has(node.id) && 'bottleneck-node', node.id === current && 'execution-node'].filter(Boolean).join(' '),
    }))
  }, [current, graph, impact, layout.nodes, selected, trace])

  const edges = useMemo<Edge[]>(() => {
    const matching = previous === current ? [] : graph?.edges.filter(
      (edge) => edge.source === previous && edge.target === current,
    )
    const activeEdge = matching?.length === 1 ? matching[0]?.id : undefined
    return layout.edges.map((edge) => ({
      id: edge.id, type: 'flowing', source: edge.source, target: edge.target, animated: edge.id === activeEdge,
      style: { stroke: edge.id === activeEdge ? '#22D3EE' : (edgeColors[edge.kind] ?? '#627188'),
        strokeWidth: edge.id === activeEdge ? 3 : 1.5 },
    }))
  }, [current, graph, layout.edges, previous])

  const offline = connection === 'offline'
  const pending = analysisPending || analyzing
  const heading = pending ? 'Analyzing source' : graph ? 'No matching nodes' :
    preset ? 'Graph unavailable' : 'No graph loaded'
  return (
    <div className="canvas-viewport" ref={viewport} aria-label="Skill tree canvas" role="region">
      {nodes.length > 0 ? (
        <ReactFlow
          key={graph?.root_node_id}
          nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} fitView minZoom={0.2}
          colorMode="dark" nodesDraggable={false} nodesConnectable={false} elementsSelectable
          onNodeClick={(_event, node) => selectNode(node.id)}
        >
          <Background gap={24} size={1} color="#29364a" />
          <Controls showInteractive={false} />
        </ReactFlow>
      ) : (
        <div className="canvas-empty">
          <div className="empty-symbol"><Network size={29} aria-hidden="true" /></div>
          <h2>{heading}</h2>
          <p>{pending ? 'Waiting for the analyzer to return a graph.' :
            graph ? 'Try a different node label or source path.' :
            offline ? 'Start the AURA backend, then reconnect to load a preset.' :
            preset ? 'Retry analysis to load the selected preset.' : 'Choose a preset to explore its structure and execution.'}</p>
          {offline && <button className="button" onClick={onRetry}>Retry connection</button>}
          {!offline && !graph && preset && !pending &&
            <button className="button" onClick={() => void useWorkspaceStore.getState().analyze()}>Retry analysis</button>}
        </div>
      )}
    </div>
  )
}
