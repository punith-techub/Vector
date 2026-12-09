import { Handle, Position, type Node, type NodeProps } from '@xyflow/react'
import { Box, GitBranch, Plus, Minus } from 'lucide-react'
import type { GraphNode } from '../../api/client'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'

export type SkillFlowNode = Node<{ node: GraphNode; children: number }, 'skill'>

export function SkillNode({ data }: NodeProps<SkillFlowNode>) {
  const expanded = useWorkspaceStore((state) => state.expandedNodeIds.has(data.node.id))
  const selectNode = useWorkspaceStore((state) => state.selectNode)
  const Icon = ['branch', 'loop'].includes(data.node.kind) ? GitBranch : Box
  return (
    <div className="skill-node">
      <Handle type="target" position={Position.Top} />
      <button className="node-label nodrag" onClick={() => selectNode(data.node.id)}>
        <span className="node-kind"><Icon size={13} aria-hidden="true" /> {data.node.kind}</span>
        <strong title={data.node.label}>{data.node.label}</strong>
      </button>
      <span className="node-complexity" title="Complexity">{data.node.complexity}</span>
      {data.children > 0 && <button
        className="node-expand icon-button nodrag"
        title={expanded ? 'Collapse branch' : 'Expand branch'}
        aria-label={(expanded ? 'Collapse ' : 'Expand ') + data.node.label}
        aria-expanded={expanded}
        onClick={(event) => {
          event.stopPropagation()
          useWorkspaceStore.setState((state) => {
            const ids = new Set(state.expandedNodeIds)
            if (ids.has(data.node.id)) ids.delete(data.node.id)
            else ids.add(data.node.id)
            return { expandedNodeIds: ids }
          })
        }}
      >{expanded ? <Minus size={13} /> : <Plus size={13} />} {data.children}</button>}
      <Handle type="source" position={Position.Bottom} />
    </div>
  )
}
