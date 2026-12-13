import { useEffect, useId, useMemo, useRef, useState, type ComponentProps } from 'react'
import { DiffEditor, type DiffOnMount } from '@monaco-editor/react'
import { FlaskConical, RotateCcw, Sparkles, X } from 'lucide-react'
import type { CodeFile, CodeGraphResponse, ExecutionTraceResponse } from '../../../../contracts/types'
import { aiApi, type ExplainDiffResponse } from '../ai/aiApi'
import {
  formatBytes, formatMs, monacoLanguage, runBlockedReason, samePath, signed, traceStats, type TraceStats,
} from './editorSync'

export interface CodeDiffModalProps {
  theme?: 'vs' | 'vs-dark'
  open: boolean
  onClose: () => void
  files: CodeFile[]
  /** Original (pre-edit) content keyed by file path. */
  originals: Record<string, string>
  initialPath?: string | null
  graph?: CodeGraphResponse | null
  baselineTrace?: ExecutionTraceResponse | null
  currentTrace?: ExecutionTraceResponse | null
  running?: boolean
  canRunSandbox?: boolean
  runDisabledReason?: string | null
  onRunSandbox: () => void
  onRevertFile: (path: string, content: string) => void
  onJumpToNode?: (nodeId: string) => void
}

const VERDICT_STYLE: Record<string, string> = {
  improved: 'text-[var(--success)]',
  fixed: 'text-[var(--success)]',
  regressed: 'text-[var(--warning)]',
  broke: 'text-[var(--error)]',
  neutral: 'text-[var(--muted)]',
  unknown: 'text-[var(--muted)]',
}

function DeltaCell({ label, before, after, format, lowerIsBetter = true }: {
  label: string; before?: number; after?: number; format: (n: number) => string; lowerIsBetter?: boolean
}) {
  const delta = before !== undefined && after !== undefined ? after - before : null
  const good = delta !== null && delta !== 0 && (delta < 0) === lowerIsBetter
  const tone = delta === null || delta === 0 ? 'text-[var(--muted)]' : good ? 'text-[var(--success)]' : 'text-[var(--error)]'
  return (
    <div className="rounded border border-[var(--line)] bg-[var(--canvas)] px-2 py-1.5">
      <div className="text-[10px] uppercase tracking-wide text-[var(--muted)]">{label}</div>
      <div className="font-mono text-xs">
        {before !== undefined ? format(before) : '—'} → {after !== undefined ? format(after) : '—'}
      </div>
      {delta !== null && <div className={'font-mono text-[11px] ' + tone}>{signed(delta, Number.isInteger(delta) ? 0 : 1)}</div>}
    </div>
  )
}

/**
 * @monaco-editor/react's DiffEditor disposes its text models before the diff widget on unmount,
 * which makes Monaco throw "TextModel got disposed before DiffEditorWidget model got reset".
 * This wrapper's cleanup runs first (React unmounts parents before children): it detaches the
 * models from the widget and disposes them itself, leaving the library only the widget to dispose.
 */
function SafeDiffEditor(props: ComponentProps<typeof DiffEditor>) {
  const editorRef = useRef<Parameters<DiffOnMount>[0] | null>(null)
  useEffect(() => () => {
    const editor = editorRef.current
    const models = editor?.getModel()
    editor?.setModel(null)
    models?.original.dispose()
    models?.modified.dispose()
  }, [])
  return <DiffEditor {...props} onMount={(editor, monaco) => { editorRef.current = editor; props.onMount?.(editor, monaco) }} />
}

export function RuntimeDeltaCard({
  baseline,
  current,
  compact = false,
}: {
  baseline: TraceStats | null
  current: TraceStats | null
  compact?: boolean
}) {
  if (!baseline && !current) {
    return <p className="text-xs text-[var(--muted)]">No traces yet. Run the sandbox before and after editing to compare runtime and memory.</p>
  }
  return (
    <div
      className={compact ? 'grid grid-cols-2 gap-2' : 'grid grid-cols-2 gap-2 sm:grid-cols-4'}
      aria-label="Runtime and memory delta"
    >
      <DeltaCell label="Steps" before={baseline?.steps} after={current?.steps} format={(n) => String(n)} />
      <DeltaCell label="Peak RAM" before={baseline?.peakBytes} after={current?.peakBytes} format={formatBytes} />
      <DeltaCell label="Duration" before={baseline?.durationMs} after={current?.durationMs} format={formatMs} />
      <DeltaCell label="High hotspots" before={baseline?.hotspots} after={current?.hotspots} format={(n) => String(n)} />
    </div>
  )
}

/** Before/After review of the user's inline edits: Monaco DiffEditor + runtime/memory delta + AI explanation. */
export function CodeDiffModal({
  open, onClose, files, originals, initialPath, graph, baselineTrace, currentTrace, running,
  theme = 'vs-dark', canRunSandbox = true, runDisabledReason, onRunSandbox, onRevertFile, onJumpToNode,
}: CodeDiffModalProps) {
  const changed = useMemo(
    () => files.filter((file) => originals[file.path] !== undefined && originals[file.path] !== file.content),
    [files, originals],
  )
  const [path, setPath] = useState<string | null>(null)
  const [explanation, setExplanation] = useState<ExplainDiffResponse | null>(null)
  const [explaining, setExplaining] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const explainAbort = useRef<AbortController | null>(null)
  const explainRevision = useRef(0)
  const runReasonId = useId()

  useEffect(() => {
    if (!open) return
    setPath((current) => {
      const preferred = current ?? initialPath ?? null
      return changed.some((f) => samePath(f.path, preferred)) ? preferred : (changed[0]?.path ?? null)
    })
  }, [open, changed, initialPath])

  useEffect(() => {
    if (!open) return
    closeButton.current?.focus()
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  useEffect(() => {
    explainRevision.current += 1
    explainAbort.current?.abort()
    explainAbort.current = null
    setExplaining(false)
    setError(null)
    setExplanation(null)
  }, [open, files, currentTrace])

  if (!open) return null

  const file = changed.find((f) => samePath(f.path, path)) ?? null
  const baseline = traceStats(baselineTrace)
  const current = traceStats(currentTrace)
  const blockedReason = runBlockedReason(canRunSandbox, runDisabledReason)
  const runAllowed = !blockedReason && !running

  async function explain() {
    explainAbort.current?.abort()
    const controller = new AbortController()
    explainAbort.current = controller
    const revision = ++explainRevision.current
    setExplaining(true)
    setError(null)
    try {
      const result = await aiApi.explainDiff({
        original_files: changed.map((f) => ({ ...f, content: originals[f.path] ?? '' })),
        modified_files: changed,
        graph: graph ?? null,
        baseline_trace: baselineTrace ?? null,
        current_trace: currentTrace ?? null,
      }, controller.signal)
      if (!controller.signal.aborted && explainRevision.current === revision) {
        setExplanation(result)
      }
    } catch (err) {
      if (!controller.signal.aborted && explainRevision.current === revision) {
        setError(err instanceof Error ? err.message : 'The AI explanation failed.')
      }
    } finally {
      if (explainAbort.current === controller) {
        explainAbort.current = null
      }
      if (!controller.signal.aborted && explainRevision.current === revision) {
        setExplaining(false)
      }
    }
  }

  return (
    <div className="nokey fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="presentation"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div role="dialog" aria-modal="true" aria-labelledby="vx-diff-title"
        className="flex max-h-[92vh] w-[min(1100px,96vw)] flex-col gap-3 overflow-auto rounded-lg border border-[var(--line)] bg-[var(--panel)] p-4 text-[var(--text)]">
        <div className="flex items-center gap-2">
          <h2 id="vx-diff-title" className="text-sm font-semibold">Review edit · Before vs After</h2>
          <span className="text-xs text-[var(--muted)]">{changed.length} changed file(s)</span>
          <button ref={closeButton} type="button" aria-label="Close diff" onClick={onClose}
            className="ml-auto rounded p-1 text-[var(--muted)] hover:text-[var(--text)]"><X size={16} /></button>
        </div>

        {changed.length === 0 ? (
          <p className="rounded border border-dashed border-[var(--line)] p-6 text-center text-sm text-[var(--muted)]">
            No edits yet. Change code in the editor, then review the diff here.
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {changed.map((f) => (
                <button key={f.path} type="button" aria-pressed={samePath(f.path, path)} onClick={() => setPath(f.path)}
                  className={'rounded border px-2 py-1 font-mono text-[11px] ' + (samePath(f.path, path)
                    ? 'border-[var(--execution)] text-[var(--execution)]' : 'border-[var(--line)] text-[var(--muted)]')}>
                  {f.path}
                </button>
              ))}
              {file && (
                <button type="button" className="button ml-auto" onClick={() => onRevertFile(file.path, originals[file.path] ?? file.content)}>
                  <RotateCcw size={13} /> Revert {file.path}
                </button>
              )}
            </div>
            {file && (
              <div className="h-[44vh] min-h-[220px] overflow-hidden rounded border border-[var(--line)]" data-testid="vx-diff-editor">
                <SafeDiffEditor original={originals[file.path] ?? ''} modified={file.content} language={monacoLanguage(file)}
                  theme={theme} originalModelPath={'original://' + file.path} modifiedModelPath={'modified://' + file.path}
                  options={{ readOnly: true, renderSideBySide: true, minimap: { enabled: false }, fontSize: 12,
                    scrollBeyondLastLine: false, automaticLayout: true }} />
              </div>
            )}
          </>
        )}

        <section className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">Runtime &amp; memory delta</h3>
            <button type="button" className="button ml-auto" disabled={!runAllowed}
              data-run-gate={blockedReason ? 'closed' : 'open'} aria-describedby={blockedReason ? runReasonId : undefined}
              title={blockedReason ?? 'Run the current code in the sandbox'}
              onClick={() => { if (runAllowed) onRunSandbox() }}>
              <FlaskConical size={13} /> {running ? 'Running…' : 'Test Edit in Sandbox'}
            </button>
            <button type="button" className="button" disabled={explaining || changed.length === 0} onClick={() => void explain()}>
              <Sparkles size={13} /> {explaining ? 'Explaining…' : 'Explain change with AI'}
            </button>
          </div>
          {blockedReason && (
            // The modal covers the host's status line, so the gate's reason must be visible here.
            <p id={runReasonId} role="status" data-testid="run-gate-reason"
              className="rounded border border-[var(--warning)]/40 px-2 py-1 text-xs text-[var(--warning)]">
              Run unavailable: {blockedReason}
            </p>
          )}
          <RuntimeDeltaCard baseline={baseline} current={current} />
          {baseline && !current && (
            <p className="text-xs text-[var(--muted)]">
              Baseline captured. No post-edit trace yet: click Test Edit in Sandbox. The workspace may refuse to run edited
              code when an isolated sandbox is not available.
            </p>
          )}
          {error && <p role="alert" className="text-xs text-[var(--error)]">{error}</p>}
          {explanation && (
            <div className="rounded border border-[var(--line)] bg-[var(--canvas)] p-3 text-xs leading-relaxed" aria-live="polite">
              <div className="mb-1 flex items-center gap-2">
                {explanation.verdict !== 'unknown' && (
                  <span className={'font-semibold uppercase ' + (VERDICT_STYLE[explanation.verdict] ?? '')}>{explanation.verdict}</span>
                )}
                <span className="rounded bg-[var(--surface)] px-1.5 text-[10px] text-[var(--muted)]">
                  {explanation.ai_mode === 'gemini' ? 'Gemini' : 'Offline fallback'}
                </span>
              </div>
              <p className="whitespace-pre-wrap">{explanation.summary}</p>
              {explanation.citations.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {explanation.citations.map((c) => (
                    <button key={c.file_path + ':' + c.line + ':' + (c.node_id ?? '')} type="button"
                      disabled={!c.node_id || !onJumpToNode}
                      onClick={() => { if (c.node_id && onJumpToNode) { onJumpToNode(c.node_id); onClose() } }}
                      className="rounded border border-[var(--line)] px-1.5 font-mono text-[10px] text-[var(--execution)] disabled:text-[var(--muted)]">
                      {c.file_path}:{c.line}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}

export default CodeDiffModal
