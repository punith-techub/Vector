import { Handle, Position, type Node, type NodeProps } from '@xyflow/react'
import { ArrowUpRight, Braces, Code2, Database, Expand, FileCode2, GitBranch, Layers3, Minus, Plus, Repeat2, TriangleAlert } from 'lucide-react'
import { memo } from 'react'
import type { GraphNode } from '../../api/contracts'
import { selectActiveStep, selectPreviousExecutionNodeId, selectVisitedNode, useWorkspaceStore } from '../../store/useWorkspaceStore'
import type { Direction } from './graphLayout'

const icons = {
  module: FileCode2, class: Layers3, function: Braces, branch: GitBranch, loop: Repeat2,
  call: ArrowUpRight, statement: Code2, external: Database,
}

export type SkillFlowNode = Node<{
  node: GraphNode
  children: number
  canExpand: boolean
  direction: Direction
  active: boolean
  matched: boolean
  impacted: boolean
  bottleneck?: string
  onOpenSource?: (id: string) => void
}, 'skill'>

export const SkillNode = memo(function SkillNode({ data, selected }: NodeProps<SkillFlowNode>) {
  const { node, children, direction, bottleneck } = data
  const expanded = useWorkspaceStore((state) => state.expandedNodeIds.has(node.id))
  const selectNode = useWorkspaceStore((state) => state.selectNode)
  const toggleNode = useWorkspaceStore((state) => state.toggleNode)
  const openExplodedView = useWorkspaceStore((state) => state.openExplodedView)
  const visited = useWorkspaceStore((state) => selectVisitedNode(state, node.id))
  const previous = useWorkspaceStore((state) => selectPreviousExecutionNodeId(state) === node.id)
  const stepStatus = useWorkspaceStore((state) => {
    if (!data.active) return null
    if (selectActiveStep(state)?.event === 'exception') return 'Exception'
    if (state.trace?.status === 'ok' && !state.isPlaying && state.currentStepIndex === state.trace.steps.length - 1) return 'Completed'
    return state.isPlaying ? 'Playing' : 'Current step'
  })
  const Icon = icons[node.kind]
  const range = node.start_line === node.end_line ? 'L' + node.start_line : 'L' + node.start_line + '–' + node.end_line
  const filename = node.file_path.split(/[/\\]/).at(-1) ?? node.file_path
  const trail = previous && !data.active ? 'Previous' : visited && !data.active ? 'Visited' : null
  const status = [stepStatus, trail, selected && 'Selected', data.impacted && 'Impacted', data.matched && 'Match'].filter(Boolean)

  return <div className={['skill-node', 'kind-' + node.kind, trail && 'visited-card',
    previous && !data.active && 'previous-card', stepStatus === 'Exception' && 'exception-card'].filter(Boolean).join(' ')}
    onDoubleClick={(event) => { event.stopPropagation(); openExplodedView(node.id) }}>
    <Handle type="target" position={direction === 'TB' ? Position.Top : Position.Left} />
    <button className="node-label nodrag" aria-pressed={selected} onClick={(event) => {
      event.stopPropagation()
      const openSource = data.onOpenSource ?? selectNode
      openSource(node.id)
    }}
      title={[node.label, node.file_path + ':' + node.start_line, node.summary].filter(Boolean).join('\n')}>
      <span className="node-kind"><Icon size={15} aria-hidden="true" /> {node.kind}</span>
      <strong>{node.label}</strong>
      <span className="node-source"><span>{filename}</span> <span>{range}</span></span>
    </button>
    <button type="button" className="node-explode icon-button nodrag nopan" aria-label={'Explode ' + node.label}
      title="Exploded view: memory & data flow" onDoubleClick={(event) => event.stopPropagation()}
      onClick={(event) => { event.stopPropagation(); openExplodedView(node.id) }}><Expand size={13} aria-hidden="true" /></button>
    {node.complexity > 1 && <span className="node-complexity" title="Cyclomatic complexity" aria-label={'Complexity ' + node.complexity}>C{node.complexity}</span>}
    {children > 0 && <button
      className="node-expand icon-button nodrag"
      title={data.canExpand ? (expanded ? 'Collapse branch' : 'Expand branch') : 'Children are hidden at this abstraction level'}
      aria-label={(expanded ? 'Collapse ' : 'Expand ') + node.label} aria-expanded={expanded} disabled={!data.canExpand}
      onClick={(event) => { event.stopPropagation(); toggleNode(node.id) }}
    >{expanded ? <Minus size={13} /> : <Plus size={13} />} {children}</button>}
    <span className="node-states" title={status.join(' · ')}>
      {bottleneck && <span title={bottleneck}><TriangleAlert size={12} aria-hidden="true" /> Bottleneck</span>}
      {status.map((label) => <span key={String(label)}>{label}</span>)}
    </span>
    <Handle type="source" position={direction === 'TB' ? Position.Bottom : Position.Right} />
  </div>
})
