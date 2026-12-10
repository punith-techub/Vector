import { BaseEdge, getBezierPath, type Edge, type EdgeProps } from '@xyflow/react'
import { memo, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'
import { stepDurationMs } from '../controls/playbackClock'
import { relationshipPath, type Direction, type Size } from './graphLayout'

const motionQuery = '(prefers-reduced-motion: reduce)'
const prefersReducedMotion = () => window.matchMedia?.(motionQuery).matches ?? false
function watchMotionPreference(callback: () => void) {
  const preference = window.matchMedia?.(motionQuery)
  preference?.addEventListener?.('change', callback)
  return () => preference?.removeEventListener?.('change', callback)
}

function TracePulse({ path, duration }: { path: string; duration: number }) {
  const reducedMotion = useSyncExternalStore(watchMotionPreference, prefersReducedMotion, () => true)
  const motion = useRef<SVGAnimateMotionElement>(null)
  useLayoutEffect(() => {
    if (!reducedMotion) motion.current?.beginElement?.()
  }, [path, duration, reducedMotion])
  if (reducedMotion) return null
  return <circle className="flow-pulse" r={4} fill="#B4F5FD" aria-hidden="true"
    style={{ animationDuration: duration + 'ms' }}>
    <animateMotion ref={motion} path={path} begin="indefinite" dur={duration + 'ms'} repeatCount={1} fill="freeze" />
  </circle>
}

export type SkillFlowEdge = Edge<{
  direction: Direction
  offset: number
  label: string
  containment?: boolean
  active?: boolean
  selfSize?: Size
}, 'flowing'>

export const FlowingEdge = memo(function FlowingEdge({ id, data, style, markerEnd, ...positions }: EdgeProps<SkillFlowEdge>) {
  const moving = !!data?.active && !data.containment
  const duration = useWorkspaceStore((state) => moving && state.isPlaying &&
    state.playbackMotionIndex === state.currentStepIndex ? stepDurationMs(state.playbackSpeed) : 0)
  const frame = useWorkspaceStore((state) => duration ? state.playbackEpoch + ':' + state.currentStepIndex : '')
  const path = data && !data.containment ? relationshipPath({
    ...positions, direction: data.direction, offset: data.offset, selfSize: data.selfSize,
  }) : getBezierPath(positions)[0]
  return <g>
    {data && <title>{data.label}</title>}
    <BaseEdge id={id} path={path} style={style} markerEnd={markerEnd} />
    {duration > 0 && <TracePulse key={frame + ':' + duration} path={path} duration={duration} />}
  </g>
})
