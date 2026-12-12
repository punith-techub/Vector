import type { TraceStep } from '../../../../contracts/types'

export interface MemoryTimelineChartProps {
  steps: TraceStep[]
  currentStepIndex: number
  onSelectStep: (stepIndex: number) => void
}

export function MemoryTimelineChart({
  steps,
  currentStepIndex,
  onSelectStep,
}: MemoryTimelineChartProps) {
  if (steps.length === 0) {
    return null
  }

  const width = 640
  const height = 84
  const padX = 14
  const padY = 12
  const usableW = width - padX * 2
  const usableH = height - padY * 2

  const maxBytes = Math.max(1, ...steps.map((s) => s.ram.current_bytes))
  const points = steps.map((step, idx) => {
    const x =
      steps.length === 1
        ? padX + usableW / 2
        : padX + (idx / (steps.length - 1)) * usableW
    const y = padY + usableH - (step.ram.current_bytes / maxBytes) * usableH
    return { x, y, step, idx }
  })

  const polyline = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
  const lastPoint = points[points.length - 1]
  const area = lastPoint
    ? `${padX},${padY + usableH} ${polyline} ${lastPoint.x.toFixed(1)},${padY + usableH}`
    : ''
  const activePoint = points[Math.min(Math.max(0, currentStepIndex), points.length - 1)]

  return (
    <section
      className="rounded-md border border-[#283142] bg-[#0B0E14] p-3"
      data-testid="memory-timeline-chart"
    >
      <div className="mb-1.5 flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
          Memory &amp; Step Timeline
        </h3>
        <span className="font-mono text-[11px] text-[#94A3B8]">
          Click any point to jump to step (Peak {maxBytes} B)
        </span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-20 w-full overflow-visible rounded bg-[#131822]"
        role="img"
        aria-label="Memory usage across execution steps"
      >
        <polygon points={area} fill="rgba(34, 211, 238, 0.12)" />
        <polyline
          fill="none"
          stroke="#22D3EE"
          strokeWidth="2"
          points={polyline}
        />
        {activePoint && (
          <line
            x1={activePoint.x}
            y1={padY}
            x2={activePoint.x}
            y2={padY + usableH}
            stroke="#FBBF24"
            strokeDasharray="3 3"
            strokeWidth="1.5"
          />
        )}
        {points.map((pt) => {
          const isActive = pt.idx === currentStepIndex
          return (
            <circle
              key={pt.idx}
              cx={pt.x}
              cy={pt.y}
              r={isActive ? 5 : 3.5}
              fill={isActive ? '#FBBF24' : '#22D3EE'}
              stroke="#0B0E14"
              strokeWidth="1.5"
              style={{ cursor: 'pointer' }}
              data-testid={`timeline-point-${pt.idx}`}
              onClick={() => onSelectStep(pt.idx)}
            >
              <title>
                Step {pt.idx + 1}: {pt.step.ram.current_bytes} B ({pt.step.operation_label})
              </title>
            </circle>
          )
        })}
      </svg>
    </section>
  )
}
