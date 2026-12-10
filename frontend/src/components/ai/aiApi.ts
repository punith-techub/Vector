/**
 * Typed client for Shashank's /api/ai/* endpoints (kept here instead of Jeevan's
 * api/client.ts so the two tracks never edit the same file).
 */
import type {
  AIChatRequest,
  AIChatResponse,
  AIMode,
  Citation,
  CodeFile,
  CodeGraphResponse,
  ExecutionTraceResponse,
  SemanticGroup,
  SeverityLevel,
} from '../../../../contracts/types'

export type { AIChatRequest, AIChatResponse, AIMode, Citation }

export interface GroupResponse {
  groups: SemanticGroup[]
  ai_mode: AIMode
}

export interface BottleneckAdvice {
  node_id: string
  file_path: string
  line: number
  severity: SeverityLevel
  title: string
  explanation: string
  suggestion: string
}

export interface BottleneckAdviceResponse {
  summary: string
  items: BottleneckAdvice[]
  citations: Citation[]
  ai_mode: AIMode
}

export interface ExplainDiffRequest {
  original_files: CodeFile[]
  modified_files: CodeFile[]
  graph?: CodeGraphResponse | null
  baseline_trace?: ExecutionTraceResponse | null
  current_trace?: ExecutionTraceResponse | null
}

export interface FileDiffSummary {
  file_path: string
  added: number
  removed: number
  changed_ranges: { start: number; end: number }[]
  node_ids: string[]
}

export interface RuntimeDelta {
  baseline_status: string
  current_status: string
  baseline_steps: number
  current_steps: number
  steps_delta: number
  baseline_peak_bytes: number
  current_peak_bytes: number
  peak_bytes_delta: number
  baseline_duration_ms: number
  current_duration_ms: number
  duration_ms_delta: number
}

export interface ExplainDiffResponse {
  summary: string
  verdict: 'improved' | 'regressed' | 'broke' | 'fixed' | 'neutral' | 'unknown'
  changed_files: FileDiffSummary[]
  runtime_delta: RuntimeDelta | null
  citations: Citation[]
  ai_mode: AIMode
}

const TIMEOUT_MS = 20000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMode(value: unknown): value is AIMode {
  return value === 'gemini' || value === 'deterministic_fallback'
}

function citations(value: unknown): Citation[] {
  if (!Array.isArray(value)) return []
  return value.filter((c): c is Citation =>
    isRecord(c) && typeof c.file_path === 'string' && typeof c.line === 'number' &&
    (c.node_id == null || typeof c.node_id === 'string'))
    .map((c) => ({ file_path: c.file_path, line: c.line, node_id: c.node_id ?? undefined }))
}

async function post(path: string, body: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  const abort = () => controller.abort()
  signal?.addEventListener('abort', abort, { once: true })
  try {
    const response = await fetch('/api/ai/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (!response.ok) {
      const status = response.status
      if (status === 404) throw new Error('The AI service is not available on this backend.')
      if (status === 503) throw new Error('The backend is offline.')
      throw new Error('AI request failed (HTTP ' + status + ').')
    }
    const json: unknown = await response.json()
    if (!isRecord(json)) throw new Error('Unexpected AI response.')
    return json
  } catch (error) {
    if (controller.signal.aborted && !signal?.aborted) throw new Error('The AI request timed out.')
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

function stripNulls<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null && v !== undefined)) as T
}

export const aiApi = {
  async chat(request: AIChatRequest, signal?: AbortSignal): Promise<AIChatResponse> {
    const json = await post('chat', stripNulls(request), signal)
    if (typeof json.answer !== 'string' || !isMode(json.ai_mode)) throw new Error('Unexpected AI response.')
    return { answer: json.answer, citations: citations(json.citations), ai_mode: json.ai_mode }
  },

  async group(graph: CodeGraphResponse, signal?: AbortSignal): Promise<GroupResponse> {
    const json = await post('group', { graph }, signal)
    if (!Array.isArray(json.groups) || !isMode(json.ai_mode)) throw new Error('Unexpected AI response.')
    const groups = json.groups.filter((g): g is SemanticGroup =>
      isRecord(g) && typeof g.id === 'string' && typeof g.label === 'string' && Array.isArray(g.node_ids))
    return { groups, ai_mode: json.ai_mode }
  },

  async bottlenecks(
    body: { trace: ExecutionTraceResponse | null; graph?: CodeGraphResponse | null; selected_node_id?: string | null },
    signal?: AbortSignal,
  ): Promise<BottleneckAdviceResponse> {
    const json = await post('bottlenecks', stripNulls(body), signal)
    if (typeof json.summary !== 'string' || !Array.isArray(json.items) || !isMode(json.ai_mode)) {
      throw new Error('Unexpected AI response.')
    }
    const items = json.items.filter((i): i is BottleneckAdvice =>
      isRecord(i) && typeof i.title === 'string' && typeof i.file_path === 'string' && typeof i.line === 'number')
    return { summary: json.summary, items, citations: citations(json.citations), ai_mode: json.ai_mode }
  },

  async explainDiff(request: ExplainDiffRequest, signal?: AbortSignal): Promise<ExplainDiffResponse> {
    const json = await post('explain-diff', stripNulls(request), signal)
    if (typeof json.summary !== 'string' || !isMode(json.ai_mode)) throw new Error('Unexpected AI response.')
    return {
      summary: json.summary,
      verdict: (typeof json.verdict === 'string' ? json.verdict : 'unknown') as ExplainDiffResponse['verdict'],
      changed_files: Array.isArray(json.changed_files) ? (json.changed_files as FileDiffSummary[]) : [],
      runtime_delta: isRecord(json.runtime_delta) ? (json.runtime_delta as unknown as RuntimeDelta) : null,
      citations: citations(json.citations),
      ai_mode: json.ai_mode,
    }
  },
}
