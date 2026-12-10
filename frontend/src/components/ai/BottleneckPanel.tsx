import { useRef, useState } from 'react'
import { Activity, CheckCircle2, Gauge, Lightbulb, Sparkles } from 'lucide-react'
import type {
  BottleneckReport,
  ExecutionTraceResponse,
  SeverityLevel,
} from '../../../../contracts/types'
import { RuntimeDeltaCard } from '../editor/CodeDiffModal'
import { formatBytes, formatMicros, normalizePath, traceStats } from '../editor/editorSync'
import { readWorkspaceScope, useWorkspaceGraph } from '../editor/workspaceBridge'
import { ModeBadge } from './AIChatPanel'
import { aiApi } from './aiApi'
import { startAiRequest, useAiSession } from './aiSessionStore'

export interface BottleneckPanelProps {
  bottlenecks?: BottleneckReport[] | null
  baselineTrace: ExecutionTraceResponse | null
  currentTrace: ExecutionTraceResponse | null
  onJumpToNode: (nodeId: string) => void
}

const RANK: Record<SeverityLevel, number> = { high: 0, medium: 1, low: 2 }
const BADGE: Record<SeverityLevel, string> = {
  high: 'border-[var(--error)] text-[var(--error)]',
  medium: 'border-[var(--warning)] text-[var(--warning)]',
  low: 'border-[var(--line)] text-[var(--muted)]',
}

const lineKey = (b: { file_path: string; line: number }) => normalizePath(b.file_path) + ':' + b.line

/** Ranked profiler hotspots with severity badges, Baseline-vs-Current comparison and AI advice. */
export function BottleneckPanel({ bottlenecks, baselineTrace, currentTrace, onJumpToNode }: BottleneckPanelProps) {
  const graph = useWorkspaceGraph()
  const { advice, adviceFor, advicePending, adviceError } = useAiSession()
  const [showAll, setShowAll] = useState(false)
  const reports = [...(bottlenecks ?? currentTrace?.bottlenecks ?? [])]
    .map((report, order) => ({ report, order }))
    .sort((a, b) => RANK[a.report.severity] - RANK[b.report.severity] || a.order - b.order)
    .map(({ report }) => report)
  const baselineByLine = new Map((baselineTrace?.bottlenecks ?? []).map((b) => [lineKey(b), b]))
  const currentKeys = new Set(reports.map(lineKey))
  const resolved = (baselineTrace?.bottlenecks ?? []).filter((b) => b.severity !== 'low' && !currentKeys.has(lineKey(b)))
  const visible = showAll ? reports : reports.slice(0, 8)
  const adviceIsCurrent = advice && adviceFor === currentTrace
  const latestTrace = useRef(currentTrace)
  latestTrace.current = currentTrace

  async function explain() {
    if (!currentTrace || useAiSession.getState().advicePending) return
    const targetTrace = currentTrace
    const startedScope = readWorkspaceScope()
    const req = startAiRequest()
    const isCurrent = () => {
      if (req.signal.aborted || useAiSession.getState().revision !== req.revision) return false
      const live = readWorkspaceScope()
      return live.presetId === startedScope.presetId && live.epoch === startedScope.epoch && latestTrace.current === targetTrace
    }
    useAiSession.setState({ advicePending: true, adviceError: null })
    try {
      const result = await aiApi.bottlenecks({ trace: targetTrace, graph }, req.signal)
      if (!isCurrent()) return
      useAiSession.setState({ advice: result, adviceFor: targetTrace })
    } catch (error) {
      if (!isCurrent()) return
      useAiSession.setState({ adviceError: error instanceof Error ? error.message : 'AI advice failed.' })
    } finally {
      req.finish()
      if (isCurrent()) {
        useAiSession.setState({ advicePending: false })
      }
    }
  }

  if (!currentTrace) {
    return (
      <div className="module-state">
        <div className="module-icon"><Gauge size={19} aria-hidden="true" /></div>
        <strong>No profile yet</strong>
        <p>Run the sandbox to rank slow lines, heavy allocations and leaks.</p>
        {baselineTrace && <p>A baseline run is saved; run again after editing to compare.</p>}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2.5 p-2.5 text-xs" data-testid="bottleneck-panel">
      <section aria-label="Baseline versus current">
        <h3 className="mb-1.5 flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
          <Activity size={12} aria-hidden="true" /> {baselineTrace ? 'Baseline vs current' : 'Current run'}
        </h3>
        <RuntimeDeltaCard baseline={traceStats(baselineTrace)} current={traceStats(currentTrace)} />
      </section>

      <section aria-label="Ranked bottlenecks">
        <div className="mb-1.5 flex items-center gap-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">Hotspots ({reports.length})</h3>
          <button type="button" className="button ml-auto !min-h-[26px] !px-2" disabled={advicePending} onClick={() => void explain()}>
            <Sparkles size={12} /> {advicePending ? 'Analyzing…' : 'Explain with AI'}
          </button>
        </div>
        {reports.length === 0 ? (
          <p className="text-[var(--muted)]">No hotspots recorded for this run.</p>
        ) : (
          <ol className="grid gap-1">
            {visible.map((report, index) => {
              const before = baselineByLine.get(lineKey(report))
              const delta = before ? report.avg_time_us - before.avg_time_us : null
              return (
                <li key={lineKey(report) + ':' + index}>
                  <button type="button" data-testid="bottleneck-row" onClick={() => onJumpToNode(report.node_id)}
                    className="flex w-full flex-col gap-0.5 rounded border border-[var(--line)] bg-[var(--canvas)] p-2 text-left hover:border-[var(--execution)]">
                    <span className="flex items-center gap-1.5">
                      <span className="w-4 text-[10px] text-[var(--muted)]">{index + 1}</span>
                      <span className={'rounded border px-1 text-[9px] font-bold uppercase ' + BADGE[report.severity]}>{report.severity}</span>
                      <span className="font-mono text-[var(--execution)]">{report.file_path}:{report.line}</span>
                      <span className="ml-auto font-mono text-[10px]">{formatMicros(report.avg_time_us)}</span>
                    </span>
                    <span className="pl-5 text-[11px] text-[var(--muted)]">{report.reason}</span>
                    <span className="flex gap-3 pl-5 font-mono text-[10px] text-[var(--muted)]">
                      {report.peak_alloc_bytes > 0 && <span>+{formatBytes(report.peak_alloc_bytes)} heap</span>}
                      {baselineTrace && (before
                        ? <span className={delta !== null && delta < 0 ? 'text-[var(--success)]' : delta ? 'text-[var(--error)]' : ''}>
                            was {formatMicros(before.avg_time_us)} {before.severity !== report.severity ? '(' + before.severity + ')' : ''}
                          </span>
                        : <span className="text-[var(--warning)]">new since baseline</span>)}
                    </span>
                  </button>
                </li>
              )
            })}
          </ol>
        )}
        {reports.length > 8 && (
          <button type="button" className="mt-1 text-[11px] text-[var(--execution)]" onClick={() => setShowAll(!showAll)}>
            {showAll ? 'Show top 8' : 'Show all ' + reports.length}
          </button>
        )}
        {resolved.length > 0 && (
          <p className="mt-1.5 flex flex-wrap items-center gap-1 text-[var(--success)]">
            <CheckCircle2 size={12} aria-hidden="true" /> Resolved since baseline:
            {resolved.map((b) => <span key={lineKey(b)} className="font-mono">{b.file_path}:{b.line}</span>)}
          </p>
        )}
      </section>

      {adviceError && <p role="alert" className="text-[var(--error)]">{adviceError}</p>}
      {adviceIsCurrent && (
        <section aria-label="AI bottleneck advice" className="rounded-md border border-[var(--line)] bg-[var(--canvas)] p-2">
          <div className="mb-1 flex items-center gap-1.5 font-semibold">
            <Lightbulb size={12} className="text-[var(--warning)]" aria-hidden="true" /> Advice <ModeBadge mode={advice.ai_mode} />
          </div>
          <p className="mb-2 leading-relaxed">{advice.summary}</p>
          <ul className="grid gap-1.5">
            {advice.items.map((item, index) => (
              <li key={item.file_path + item.line + item.title + index}>
                <button type="button" data-testid="advice-row" onClick={() => onJumpToNode(item.node_id)} className="w-full text-left">
                  <span className={'mr-1 rounded border px-1 text-[9px] font-bold uppercase ' + BADGE[item.severity]}>{item.severity}</span>
                  <span className="font-medium">{item.title}</span>
                  <span className="ml-1 font-mono text-[10px] text-[var(--execution)]">{item.file_path}:{item.line}</span>
                  <span className="block text-[11px] text-[var(--muted)]">{item.explanation}</span>
                  <span className="block text-[11px] text-[var(--success)]">Fix: {item.suggestion}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

export default BottleneckPanel
