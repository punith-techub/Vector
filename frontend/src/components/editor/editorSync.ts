/**
 * Pure helpers shared by Shashank's editor & AI panels.
 *
 * findNarrowestNode() mirrors contracts/schemas.py::resolve_node_for_line() exactly
 * (same path normalization, same "smallest span, then kind specificity, then latest
 * start line" ordering) so Code -> Node selection agrees with the backend tracer.
 */
import type {
  CodeFile,
  ExecutionTraceResponse,
  GraphNode,
} from '../../../../contracts/types'

const KIND_SPECIFICITY: Record<string, number> = {
  statement: 0,
  call: 1,
  branch: 2,
  loop: 3,
  function: 4,
  class: 5,
  module: 6,
  external: 7,
}

/** Python: path.replace('\\', '/').lstrip('./') */
export function normalizePath(path: string | null | undefined): string {
  return (path ?? '').replace(/\\/g, '/').replace(/^[./]+/, '')
}

export function samePath(a: string | null | undefined, b: string | null | undefined): boolean {
  return normalizePath(a) === normalizePath(b)
}

/** Narrowest GraphNode in `filePath` whose [start_line, end_line] contains `line`. */
export function findNarrowestNode(
  nodes: readonly GraphNode[] | null | undefined,
  filePath: string | null | undefined,
  line: number,
): GraphNode | null {
  if (!nodes?.length || !filePath || !Number.isFinite(line)) return null
  const target = normalizePath(filePath)
  let best: GraphNode | null = null
  for (const node of nodes) {
    if (normalizePath(node.file_path) !== target) continue
    if (node.start_line > line || line > node.end_line) continue
    if (!best || compareSpecificity(node, best) < 0) best = node
  }
  return best
}

function compareSpecificity(a: GraphNode, b: GraphNode): number {
  const span = Math.max(0, a.end_line - a.start_line) - Math.max(0, b.end_line - b.start_line)
  if (span !== 0) return span
  const kind = (KIND_SPECIFICITY[a.kind] ?? 99) - (KIND_SPECIFICITY[b.kind] ?? 99)
  if (kind !== 0) return kind
  return b.start_line - a.start_line
}

/** Monaco language id for a file (COBOL/FORTRAN have no built-in grammar -> plaintext). */
export function monacoLanguage(file: Pick<CodeFile, 'path' | 'language'> | null | undefined): string {
  if (!file) return 'plaintext'
  const ext = normalizePath(file.path).split('.').pop()?.toLowerCase() ?? ''
  const language = file.language ?? ({
    py: 'python', c: 'c', h: 'c', java: 'java', f90: 'fortran', f: 'fortran', cob: 'cobol', cbl: 'cobol',
  } as Record<string, string>)[ext]
  if (language === 'python' || language === 'c' || language === 'java') return language
  return 'plaintext'
}

export function languageBadge(file: Pick<CodeFile, 'path' | 'language'>): string {
  const ext = normalizePath(file.path).split('.').pop()?.toLowerCase() ?? ''
  const language = file.language ?? ext
  return ({ python: 'PY', py: 'PY', c: 'C', h: 'C', java: 'JAVA', fortran: 'F90', f90: 'F90', f: 'F90', cobol: 'COB', cob: 'COB', cbl: 'COB' } as Record<string, string>)[language] ?? ext.toUpperCase()
}

/** Replace 1-based inclusive lines [start, end] of `content` with `replacement`. */
export function spliceLines(content: string, start: number, end: number, replacement: string): string {
  const lines = content.split('\n')
  const from = Math.max(1, Math.min(start, lines.length + 1))
  const to = Math.max(from - 1, Math.min(end, lines.length))
  const body = replacement.replace(/\n$/, '').split('\n')
  return [...lines.slice(0, from - 1), ...body, ...lines.slice(to)].join('\n')
}

export interface TraceStats {
  status: string
  steps: number
  peakBytes: number
  durationMs: number
  hotspots: number
}

export function traceStats(trace: ExecutionTraceResponse | null | undefined): TraceStats | null {
  if (!trace) return null
  let peakBytes = 0
  for (const step of trace.steps) peakBytes = Math.max(peakBytes, step.ram.peak_bytes, step.ram.current_bytes)
  return {
    status: trace.status,
    steps: trace.steps.length,
    peakBytes,
    durationMs: trace.duration_ms,
    hotspots: trace.bottlenecks.filter((b) => b.severity === 'high').length,
  }
}

export function formatBytes(bytes: number): string {
  const abs = Math.abs(bytes)
  if (abs >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
  if (abs >= 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return Math.round(bytes) + ' B'
}

export function formatMicros(us: number): string {
  if (Math.abs(us) >= 1000) return (us / 1000).toFixed(2) + ' ms'
  return (Math.round(us * 10) / 10) + ' µs'
}

export function formatMs(ms: number): string {
  return (Math.round(ms * 10) / 10) + ' ms'
}

/** "+12" / "-3" / "±0" */
export function signed(value: number, digits = 0): string {
  const rounded = Number(value.toFixed(digits))
  if (rounded === 0) return '±0'
  return (rounded > 0 ? '+' : '') + rounded.toFixed(digits)
}

const STYLE_ID = 'vx-shashank-editor-styles'
const STYLES = `
.vx-node-range { background: rgba(34, 211, 238, 0.09); }
.vx-node-gutter { border-left: 3px solid #22D3EE; margin-left: 3px; }
.vx-exec-line { background: rgba(251, 191, 36, 0.17); }
.vx-exec-glyph::before { content: '\\25B6'; color: #FBBF24; font-size: 12px; padding-left: 4px; }
`

/** Monaco decoration classes must be global CSS; inject once (index.css is Jeevan's file). */
export function ensureEditorStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = STYLES
  document.head.append(style)
}

export const DEFAULT_RUN_DISABLED_REASON = 'Execution is disabled by the workspace safety gate.'

/** Why the central execution gate blocks Run, or null when Run is allowed. */
export function runBlockedReason(canRunSandbox: boolean, runDisabledReason?: string | null): string | null {
  if (canRunSandbox) return null
  return runDisabledReason?.trim() || DEFAULT_RUN_DISABLED_REASON
}
