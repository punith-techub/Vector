import type { CpuState, PipelineStage, TraceStep } from '../../../../contracts/types'

export interface CpuPipelineVisualizerProps {
  cpu: CpuState
  steps?: TraceStep[]
  currentStepIndex?: number
}

const PIPELINE_STAGES: PipelineStage[] = ['FETCH', 'DECODE', 'EXECUTE', 'MEMORY', 'WRITEBACK']

export function CpuPipelineVisualizer({
  cpu,
  steps = [],
  currentStepIndex = 0,
}: CpuPipelineVisualizerProps) {
  const registerEntries = Object.entries(cpu.registers)
  const windowStart = Math.max(0, currentStepIndex - 5)
  const windowSteps = steps.slice(windowStart, windowStart + 10)
  const maxUs = Math.max(1, ...windowSteps.map((s) => s.cpu.line_time_us), cpu.line_time_us)

  return (
    <section
      className="rounded-md border border-[#283142] bg-[#0B0E14] p-3"
      data-testid="cpu-pipeline-visualizer"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
          CPU 5-Stage Pipeline &amp; Registers
        </h3>
        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
          <span className="rounded bg-[#1B2230] px-2 py-0.5 text-[#22D3EE]">
            PC: line {cpu.pc_line}
          </span>
          <span className="rounded bg-[#1B2230] px-2 py-0.5 text-[#E6EDF3]">
            Cycles: {cpu.cycle_count}
          </span>
          <span className="rounded bg-[#1B2230] px-2 py-0.5 text-[#FBBF24]">
            {cpu.line_time_us.toFixed(1)} us
          </span>
        </div>
      </div>

      {/* 5-Stage Pipeline Bar */}
      <div className="mb-3 grid grid-cols-5 gap-1.5" role="list" aria-label="CPU pipeline stages">
        {PIPELINE_STAGES.map((stage) => {
          const active = cpu.stage === stage
          return (
            <div
              key={stage}
              role="listitem"
              aria-current={active ? 'step' : undefined}
              data-active={active ? 'true' : 'false'}
              className="rounded border px-2 py-1.5 text-center font-mono text-[11px] font-semibold transition-colors"
              style={{
                borderColor: active ? '#22D3EE' : '#283142',
                backgroundColor: active ? 'rgba(34, 211, 238, 0.16)' : '#131822',
                color: active ? '#22D3EE' : '#94A3B8',
              }}
            >
              {stage}
            </div>
          )
        })}
      </div>

      {/* Active Decoded Instruction + Flags */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded border border-[#283142] bg-[#131822] px-2.5 py-2">
        <div className="min-w-0 font-mono text-xs text-[#E6EDF3]">
          <span className="mr-2 text-[#94A3B8]">INSTR:</span>
          <span className="text-[#34D399]">{cpu.instruction || 'NOP'}</span>
        </div>
        <div className="flex items-center gap-1.5 font-mono text-[11px]" aria-label="CPU condition flags">
          {(['ZF', 'LT', 'GT'] as const).map((flag) => {
            const set = cpu.flags[flag]
            return (
              <span
                key={flag}
                data-flag={flag}
                data-set={set ? 'true' : 'false'}
                className="rounded border px-1.5 py-0.5 font-semibold"
                style={{
                  borderColor: set ? '#34D399' : '#283142',
                  backgroundColor: set ? 'rgba(52, 211, 153, 0.14)' : '#0B0E14',
                  color: set ? '#34D399' : '#64748B',
                }}
              >
                {flag}:{set ? '1' : '0'}
              </span>
            )
          })}
        </div>
      </div>

      {/* Registers + Per-line Microsecond Bar Chart */}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded border border-[#283142] bg-[#131822] p-2">
          <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
            Registers
          </div>
          {registerEntries.length === 0 ? (
            <span className="text-xs text-[#94A3B8]">No registers active</span>
          ) : (
            <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
              {registerEntries.map(([reg, val]) => (
                <div
                  key={reg}
                  className="flex items-center justify-between rounded bg-[#1B2230] px-2 py-1"
                >
                  <span className="text-[#94A3B8]">{reg}</span>
                  <span className="font-semibold text-[#E6EDF3]">{String(val)}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded border border-[#283142] bg-[#131822] p-2">
          <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
            Line Execution Time (us)
          </div>
          {windowSteps.length === 0 ? (
            <div className="flex items-center gap-2 font-mono text-[11px] text-[#E6EDF3]">
              <span>L{cpu.pc_line}</span>
              <div className="h-2 flex-1 rounded bg-[#1B2230]">
                <div
                  className="h-full rounded bg-[#22D3EE]"
                  style={{ width: '100%' }}
                />
              </div>
              <span>{cpu.line_time_us.toFixed(1)}</span>
            </div>
          ) : (
            <div className="flex h-16 items-end gap-1 pt-2">
              {windowSteps.map((s) => {
                const isCurrent = s.step_index === currentStepIndex
                const pct = Math.max(12, Math.round((s.cpu.line_time_us / maxUs) * 100))
                return (
                  <div
                    key={s.step_index}
                    className="flex flex-1 flex-col items-center gap-0.5"
                    title={`Step ${s.step_index + 1} (L${s.line}): ${s.cpu.line_time_us.toFixed(1)} us`}
                  >
                    <div className="flex h-10 w-full items-end">
                      <div
                        className="w-full rounded-t"
                        style={{
                          height: `${pct}%`,
                          backgroundColor: isCurrent ? '#22D3EE' : '#334155',
                        }}
                      />
                    </div>
                    <span className="font-mono text-[9px] text-[#94A3B8]">L{s.line}</span>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
