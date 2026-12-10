import { useMemo, useState } from 'react'
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, FileCode, GitBranch, Minus, Plus, RefreshCw } from 'lucide-react'
import { traceEvents, type ExecutionTraceResponse, type TraceStep } from '../../api/contracts'

export const eventIcons = {
  call: ArrowDownLeft, line: FileCode, branch: GitBranch, return: ArrowUpRight,
  alloc: Plus, realloc: RefreshCw, free: Minus, exception: AlertTriangle,
}

const formatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })
export const formatMetric = (value: number) => formatter.format(value)
export function peakTrackedBytes(trace: ExecutionTraceResponse): number | null {
  return trace.steps.length
    ? trace.steps.reduce((peak, step) => Math.max(peak, step.ram.peak_bytes), 0)
    : null
}

export function metricDelta(before: number | null, after: number | null) {
  if (before === null || after === null) return null
  const absolute = after - before
  return { absolute, percent: before === 0 ? null : (absolute / before) * 100 }
}

export function comparableTrace(baseline: ExecutionTraceResponse | null, trace: ExecutionTraceResponse | null) {
  return baseline?.status === 'ok' && trace?.status === 'ok' && baseline.sandbox_mode === trace.sandbox_mode ? baseline : null
}

const pageSize = 40
export function ExecutionHistory({ steps, current, seek }: {
  steps: TraceStep[]
  current: number
  seek: (index: number) => void
}) {
  const [filter, setFilter] = useState<TraceStep['event'] | 'all'>('all')
  const [page, setPage] = useState(0)
  const filtered = useMemo(() => filter === 'all' ? steps : steps.filter((step) => step.event === filter), [steps, filter])
  const visiblePage = Math.min(page, Math.max(0, Math.ceil(filtered.length / pageSize) - 1))
  const items = filtered.slice(visiblePage * pageSize, (visiblePage + 1) * pageSize)

  return <section className="execution-drawer" aria-label="Recorded event history">
    <div className="execution-drawer-tools">
      <label>Event type <select className="speed" value={filter} onChange={(event) => {
        setFilter(traceEvents.find((value) => value === event.target.value) ?? 'all')
        setPage(0)
      }}>
        <option value="all">All events</option>
        {traceEvents.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
      </select></label>
      <button className="button" onClick={() => {
        setFilter('all')
        setPage(Math.floor(current / pageSize))
      }}>Show current event</button>
    </div>
    {items.length === 0 && <p>No events match this filter.</p>}
    <ol className="execution-event-list">
      {items.map((step) => {
        const Icon = eventIcons[step.event]
        return <li key={step.step_index}>
          <button type="button" data-event={step.event} aria-current={step.step_index === current ? 'step' : undefined}
            onClick={() => seek(step.step_index)}>
            <span className="execution-event-index">{step.step_index + 1}</span>
            <Icon size={14} aria-hidden="true" />
            <span className="execution-event-kind">{step.event}</span>
            <strong title={step.operation_label}>{step.operation_label}</strong>
            <small title={step.file_path + ':' + step.line}>{step.file_path}:{step.line}</small>
          </button>
        </li>
      })}
    </ol>
    {filtered.length > pageSize && <div className="execution-drawer-tools">
      <button className="button" disabled={visiblePage === 0} onClick={() => setPage(visiblePage - 1)}>Previous events</button>
      <span>{visiblePage * pageSize + 1}–{Math.min((visiblePage + 1) * pageSize, filtered.length)} of {filtered.length}</span>
      <button className="button" disabled={(visiblePage + 1) * pageSize >= filtered.length}
        onClick={() => setPage(visiblePage + 1)}>Next events</button>
    </div>}
  </section>
}

const outputLimit = 32000
export function ExecutionOutput({ trace }: { trace: ExecutionTraceResponse }) {
  const [copyStatus, setCopyStatus] = useState('')
  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopyStatus(label + ' copied.')
    } catch {
      setCopyStatus('Copy unavailable. Select the output text to copy it manually.')
    }
  }

  return <section className="execution-drawer" aria-label="Execution output">
    <p className="execution-output-status">Execution {trace.status === 'ok' ? 'completed' : trace.status === 'timeout' ? 'timed out' : 'failed'}</p>
    {([['Standard output', trace.stdout], ['Standard error', trace.stderr]] as const).map(([label, text]) =>
      <section key={label} className="execution-output-section" aria-label={label}>
        <header><h3>{label}</h3><button className="button" disabled={!text}
          onClick={() => void copy(text, label)}>Copy {label.toLowerCase()}</button></header>
        {text ? <pre tabIndex={0}>{text.slice(0, outputLimit)}</pre> : <p>No {label.toLowerCase()} recorded.</p>}
        {text.length > outputLimit && <small>Showing the first {formatMetric(outputLimit)} characters. Copy includes all recorded output.</small>}
      </section>)}
    {copyStatus && <p role="status">{copyStatus}</p>}
  </section>
}

export function ExecutionComparison({ trace, baseline }: {
  trace: ExecutionTraceResponse | null
  baseline: ExecutionTraceResponse | null
}) {
  const before = comparableTrace(baseline, trace)
  if (!before || !trace) return <section className="execution-drawer" aria-label="Before and after comparison">
    <p>No compatible baseline. Compare successful runs of different source revisions with the same inputs and sandbox.</p>
  </section>

  const measures = [
    { name: 'Recorded steps', before: before.steps.length, after: trace.steps.length, unit: '' },
    { name: 'Reported duration', before: before.duration_ms, after: trace.duration_ms, unit: ' ms' },
    { name: trace.sandbox_mode === 'c_vm' ? 'Peak virtual heap' : 'Peak tracked allocations',
      before: peakTrackedBytes(before), after: peakTrackedBytes(trace), unit: ' B' },
    { name: 'Bottleneck count', before: before.bottlenecks.length, after: trace.bottlenecks.length, unit: '' },
  ]
  return <section className="execution-drawer" aria-label="Before and after comparison">
    <p>Compatible runs · before → after</p>
    <dl className="execution-comparisons">
      {measures.map((measure) => {
        const delta = metricDelta(measure.before, measure.after)
        const value = (number: number | null) => number === null ? 'Unavailable' : formatMetric(number) + measure.unit
        return <div key={measure.name}>
          <dt>{measure.name}</dt>
          <dd>{value(measure.before)} → {value(measure.after)}</dd>
          <dd>{delta ? <>
            {delta.absolute === 0 ? 'Unchanged' :
              <strong>{delta.absolute < 0 ? 'Lower' : 'Higher'} by {value(Math.abs(delta.absolute))}</strong>}
            {delta.percent === null ? ' · percentage unavailable' : ' · ' + (delta.percent > 0 ? '+' : '') + formatMetric(delta.percent) + '%'}
          </> : 'No comparable measurement'}</dd>
        </div>
      })}
    </dl>
    <small>Duration reflects individual runs. Repeat measurements before drawing performance conclusions.</small>
  </section>
}
