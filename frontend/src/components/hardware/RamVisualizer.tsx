import type { HeapStatus, RamState } from '../../../../contracts/types'

export interface RamVisualizerProps {
  ram: RamState
}

const HEAP_STATUS_STYLES: Record<HeapStatus, { border: string; bg: string; badge: string; text: string }> = {
  allocated: {
    border: '1px solid #10B981',
    bg: 'rgba(16, 185, 129, 0.12)',
    badge: '#34D399',
    text: 'allocated',
  },
  reallocated: {
    border: '1px solid #F59E0B',
    bg: 'rgba(245, 158, 11, 0.14)',
    badge: '#FBBF24',
    text: 'reallocated',
  },
  freed: {
    border: '1px dashed #64748B',
    bg: 'rgba(100, 116, 139, 0.10)',
    badge: '#94A3B8',
    text: 'freed',
  },
  leaked: {
    border: '1px solid #FB7185',
    bg: 'rgba(251, 113, 133, 0.15)',
    badge: '#FB7185',
    text: 'leaked',
  },
}

function formatValue(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((v) => JSON.stringify(v)).join(', ')}]`
  }
  if (typeof value === 'object' && value !== null) {
    return JSON.stringify(value)
  }
  return String(value)
}

export function RamVisualizer({ ram }: RamVisualizerProps) {
  return (
    <div className="grid gap-3 md:grid-cols-2" data-testid="ram-visualizer">
      {/* Call Stack Frames */}
      <section className="rounded-md border border-[#283142] bg-[#0B0E14] p-3">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
            Call Stack Frames
          </h3>
          <span className="font-mono text-[11px] text-[#22D3EE]">
            {ram.stack_frames.length} {ram.stack_frames.length === 1 ? 'frame' : 'frames'}
          </span>
        </div>

        {ram.stack_frames.length === 0 ? (
          <p className="text-xs text-[#94A3B8]">No active stack frames at this step.</p>
        ) : (
          <div className="flex flex-col gap-2">
            {ram.stack_frames.map((frame) => {
              const entries = Object.entries(frame.variables)
              return (
                <div
                  key={`${frame.frame_id}-${frame.fn_name}`}
                  className="rounded border border-[#283142] bg-[#131822] p-2"
                >
                  <div className="mb-1.5 flex items-center justify-between border-b border-[#283142] pb-1">
                    <span className="font-mono text-xs font-semibold text-[#E6EDF3]">
                      {frame.fn_name}()
                    </span>
                    <span className="font-mono text-[11px] text-[#94A3B8]">
                      frame #{frame.frame_id}
                    </span>
                  </div>

                  {entries.length === 0 ? (
                    <span className="text-[11px] text-[#94A3B8]">No local variables</span>
                  ) : (
                    <div className="flex flex-col gap-1">
                      {entries.map(([varName, info]) => (
                        <div
                          key={varName}
                          className="flex flex-wrap items-center justify-between gap-2 rounded bg-[#1B2230] px-2 py-1 font-mono text-[11px]"
                        >
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold text-[#22D3EE]">{varName}</span>
                            <span className="text-[#94A3B8]">({info.type})</span>
                            <span className="text-[#E6EDF3]">= {formatValue(info.value)}</span>
                          </div>
                          <div className="flex items-center gap-1.5 text-[10px] text-[#94A3B8]">
                            <span>{info.addr}</span>
                            {info.points_to && (
                              <span className="rounded bg-[#112933] px-1.5 py-0.5 text-[#22D3EE]">
                                ptr -&gt; {info.points_to}
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* Heap & Memory Block Grid */}
      <section className="rounded-md border border-[#283142] bg-[#0B0E14] p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
            Heap &amp; Memory Blocks
          </h3>
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
            <span className="rounded bg-[#1B2230] px-1.5 py-0.5 text-[#E6EDF3]">
              Current: {ram.current_bytes} B
            </span>
            <span className="rounded bg-[#1B2230] px-1.5 py-0.5 text-[#22D3EE]">
              Peak: {ram.peak_bytes} B
            </span>
            <span
              className="rounded bg-[#1B2230] px-1.5 py-0.5"
              style={{ color: ram.fragmentation_pct > 0 ? 'var(--warning)' : 'var(--success)' }}
            >
              Frag: {ram.fragmentation_pct.toFixed(1)}%
            </span>
          </div>
        </div>

        {ram.heap_blocks.length === 0 ? (
          <p className="text-xs text-[#94A3B8]">No heap allocations recorded at this step.</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {ram.heap_blocks.map((block, idx) => {
              const style = HEAP_STATUS_STYLES[block.status] ?? HEAP_STATUS_STYLES.allocated
              return (
                <div
                  key={`${block.addr}-${block.alloc_step}-${idx}`}
                  className="rounded p-2 font-mono text-[11px]"
                  style={{ border: style.border, background: style.bg }}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-semibold text-[#E6EDF3]">{block.addr}</span>
                    <span
                      className="rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase"
                      style={{ color: style.badge, background: '#0B0E14' }}
                    >
                      {style.text}
                    </span>
                  </div>
                  <div className="mt-1 truncate text-[#E6EDF3]">{block.label}</div>
                  <div className="mt-1 flex items-center justify-between text-[10px] text-[#94A3B8]">
                    <span>{block.size_bytes} bytes</span>
                    <span>step #{block.alloc_step}</span>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
