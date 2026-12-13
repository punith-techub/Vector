import type { ExecutionTraceResponse, TraceStep } from '../../../../contracts/types'
import { CpuPipelineVisualizer } from './CpuPipelineVisualizer'
import { MemoryTimelineChart } from './MemoryTimelineChart'
import { RamVisualizer } from './RamVisualizer'

export interface HardwareVizPanelProps {
  trace: ExecutionTraceResponse | null
  showCpu?: boolean
  steps?: TraceStep[]
  currentStepIndex: number
  onSelectStep: (stepIndex: number) => void
  onJumpToNode: (nodeId: string) => void
}

export function HardwareVizPanel({
  trace,
  steps,
  currentStepIndex,
  onSelectStep,
  onJumpToNode,
  showCpu = true,
}: HardwareVizPanelProps) {
  const resolvedSteps = steps ?? trace?.steps ?? []
  if (resolvedSteps.length === 0) {
    return (
      <div
        className="rounded-md border border-dashed border-[#283142] bg-[#0B0E14] p-4 text-center text-xs text-[#94A3B8]"
        data-testid="hardware-viz-empty"
      >
        Run the sandbox to inspect live Stack frames, Heap blocks, and 5-stage CPU pipeline state.
      </div>
    )
  }

  const safeIdx = Math.min(Math.max(0, currentStepIndex), resolvedSteps.length - 1)
  const step = resolvedSteps[safeIdx]
  if (!step) {
    return null
  }

  return (
    <div className="flex flex-col gap-3 p-3" data-testid="hardware-viz-panel">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#283142] bg-[#131822] px-3 py-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded bg-[#112933] px-2 py-0.5 font-mono font-semibold text-[#22D3EE]">
            Step {step.step_index + 1}/{resolvedSteps.length}
          </span>
          <span className="font-mono text-[#E6EDF3]">{step.operation_label}</span>
        </div>

        <button
          type="button"
          onClick={() => onJumpToNode(step.node_id)}
          className="rounded border border-[#283142] bg-[#1B2230] px-2 py-1 font-mono text-[11px] text-[#22D3EE] hover:border-[#4d617a]"
        >
          {step.file_path}:L{step.line} ({step.node_id})
        </button>
      </div>

      <RamVisualizer ram={step.ram} />
      {showCpu && <CpuPipelineVisualizer
        cpu={step.cpu}
        steps={resolvedSteps}
        currentStepIndex={safeIdx}
      />}
      <MemoryTimelineChart
        steps={resolvedSteps}
        currentStepIndex={safeIdx}
        onSelectStep={onSelectStep}
      />
    </div>
  )
}

export default HardwareVizPanel
