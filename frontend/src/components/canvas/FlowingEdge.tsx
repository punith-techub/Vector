import { BaseEdge, getBezierPath, type Edge, type EdgeProps } from '@xyflow/react'
import { memo } from 'react'
import { relationshipPath, type Direction, type Size } from './graphLayout'

export type SkillFlowEdge = Edge<{
  direction: Direction
  offset: number
  label: string
  containment?: boolean
  selfSize?: Size
}, 'flowing'>

export const FlowingEdge = memo(function FlowingEdge({ id, data, animated, style, markerEnd, ...positions }: EdgeProps<SkillFlowEdge>) {
  const path = data && !data.containment ? relationshipPath({
    ...positions, direction: data.direction, offset: data.offset, selfSize: data.selfSize,
  }) : getBezierPath(positions)[0]
  return <g>
    {data && <title>{data.label}</title>}
    <BaseEdge id={id} path={path} style={style} markerEnd={markerEnd} />
    {animated && <circle className="flow-pulse" r={4} fill="#B4F5FD" aria-hidden="true">
      <animateMotion path={path} dur="1s" repeatCount="indefinite" />
    </circle>}
  </g>
})
