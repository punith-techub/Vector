import { BaseEdge, getBezierPath, type EdgeProps } from '@xyflow/react'

export function FlowingEdge({ id, animated, style, ...positions }: EdgeProps) {
  const [path] = getBezierPath(positions)
  return <>
    <BaseEdge id={id} path={path} style={style} />
    {animated && <circle className="flow-pulse" r={4} fill="#B4F5FD" aria-hidden="true">
      <animateMotion path={path} dur="1s" repeatCount="indefinite" />
    </circle>}
  </>
}
