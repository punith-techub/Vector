import { validGraphTopology } from '../components/canvas/graphModel'
import {
  edgeKinds, executionStatuses, heapStatuses, inputWidgets, languages, nodeKinds, pipelineStages,
  presetKinds, sandboxModes, severities, traceEvents,
  type AnalyzeRequest, type CodeFile, type CodeGraphResponse, type ExecuteRequest,
  type ExecutionTraceResponse, type ExportRequest, type GraphEdge, type GraphNode, type HealthResponse,
  type ImpactEntry, type InputFieldSchema, type Preset, type SemanticGroup, type TraceStep,
} from './contracts'

export type * from './contracts'
export type CodeGraph = CodeGraphResponse
export type Trace = ExecutionTraceResponse

type ErrorKind = 'cancelled' | 'timeout' | 'network' | 'http' | 'validation' | 'json' | 'response' | 'policy' | 'stream'

export class ApiError extends Error {
  constructor(readonly kind: ErrorKind, message: string, readonly status?: number, readonly validationCount?: number) {
    super(message)
    this.name = 'ApiError'
  }
}

export const MAX_TRACE_STEPS = 5000

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): value is string => typeof value === 'string'
const id = (value: unknown): value is string => text(value) && value.trim().length > 0
const bool = (value: unknown): value is boolean => typeof value === 'boolean'
const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const metric = (value: unknown): value is number => number(value) && value >= 0
const integer = (value: unknown): value is number => metric(value) && Number.isSafeInteger(value)
const line = (value: unknown): value is number => integer(value) && value > 0
const level = (value: unknown) => value === 1 || value === 2 || value === 3
const list = <T>(value: unknown, check: (item: unknown) => item is T): value is T[] =>
  Array.isArray(value) && value.every(check)
const oneOf = <T extends string>(value: unknown, values: readonly T[]): value is T =>
  values.some((member) => member === value)
const unique = (values: string[]) => new Set(values).size === values.length
const optionalText = (value: unknown) => value == null || text(value)
const impactEntry = (value: unknown): value is ImpactEntry =>
  record(value) && list(value.upstream, id) && list(value.downstream, id)

function codeFile(value: unknown): value is CodeFile {
  return record(value) && id(value.path) && text(value.content) &&
    (value.language == null || oneOf(value.language, languages))
}

function inputField(value: unknown): value is InputFieldSchema {
  return record(value) && id(value.name) && text(value.label) && oneOf(value.widget, inputWidgets) &&
    (value.description === undefined || text(value.description)) && optionalText(value.item_format) &&
    [value.min, value.max, value.step].every((item) => item == null || number(item)) &&
    [value.options, value.allowed_ops].every((item) => item === undefined || list(item, text))
}

function preset(value: unknown): value is Preset {
  return record(value) && id(value.id) && text(value.title) && oneOf(value.language, languages) &&
    id(value.entry_file) && text(value.category) && text(value.description) && record(value.default_inputs) &&
    list(value.files, codeFile) && unique(value.files.map((file) => file.path)) &&
    value.files.some((file) => file.path === value.entry_file) &&
    record(value.input_schema) && oneOf(value.input_schema.kind, presetKinds) &&
    bool(value.input_schema.executable) && list(value.input_schema.fields, inputField) &&
    unique(value.input_schema.fields.map((field) => field.name)) &&
    (value.max_steps === undefined || (line(value.max_steps) && value.max_steps <= MAX_TRACE_STEPS))
}

function graphNode(value: unknown): value is GraphNode {
  return record(value) && id(value.id) && text(value.label) && oneOf(value.kind, nodeKinds) &&
    id(value.file_path) && line(value.start_line) && line(value.end_line) && value.end_line >= value.start_line &&
    optionalText(value.parent_id) && optionalText(value.group_id) && integer(value.complexity) &&
    text(value.summary) && text(value.code_snippet)
}

function edge(value: unknown): value is GraphEdge {
  return record(value) && id(value.id) && id(value.source) && id(value.target) &&
    oneOf(value.kind, edgeKinds) && optionalText(value.label)
}

function group(value: unknown): value is SemanticGroup {
  return record(value) && id(value.id) && text(value.label) && text(value.description) &&
    list(value.node_ids, id) && unique(value.node_ids) && level(value.abstraction_level)
}

function graph(value: unknown): value is CodeGraphResponse {
  if (!record(value) || !id(value.project_id) || !id(value.language) || !id(value.root_node_id) ||
    !list(value.nodes, graphNode) || !list(value.edges, edge) || !list(value.groups, group) ||
    !record(value.impact_map) || !list(value.warnings, text)) return false
  const nodes = new Set(value.nodes.map((node) => node.id))
  return validGraphTopology({ nodes: value.nodes, edges: value.edges, groups: value.groups, root_node_id: value.root_node_id }) &&
    Object.entries(value.impact_map).every(([node, item]) => nodes.has(node) && impactEntry(item) &&
      [...item.upstream, ...item.downstream].every((reference) => nodes.has(reference)))
}

function ram(value: unknown) {
  return record(value) && integer(value.current_bytes) && integer(value.peak_bytes) &&
    value.current_bytes <= value.peak_bytes && metric(value.fragmentation_pct) && value.fragmentation_pct <= 100 &&
    Array.isArray(value.heap_blocks) && value.heap_blocks.every((block: unknown) =>
      record(block) && id(block.addr) && integer(block.size_bytes) && text(block.label) &&
      oneOf(block.status, heapStatuses) && integer(block.alloc_step)) &&
    Array.isArray(value.stack_frames) && value.stack_frames.every((frame: unknown) =>
      record(frame) && text(frame.fn_name) && integer(frame.frame_id) && record(frame.variables) &&
      Object.values(frame.variables).every((entry) => record(entry) && 'value' in entry &&
        text(entry.type) && text(entry.addr) && optionalText(entry.points_to)))
}

function cpu(value: unknown) {
  return record(value) && integer(value.pc_line) && integer(value.cycle_count) &&
    oneOf(value.stage, pipelineStages) && text(value.instruction) && metric(value.line_time_us) &&
    record(value.registers) && Object.values(value.registers).every((item) => text(item) ||
      (number(item) && Number.isSafeInteger(item))) && record(value.flags) &&
    bool(value.flags.ZF) && bool(value.flags.LT) && bool(value.flags.GT)
}

export function isTraceStep(value: unknown): value is TraceStep {
  // The runner may emit an empty node ID for a source line with no graph match.
  return record(value) && integer(value.step_index) && text(value.node_id) && id(value.file_path) &&
    line(value.line) && oneOf(value.event, traceEvents) && text(value.operation_label) &&
    ram(value.ram) && cpu(value.cpu)
}

function trace(value: unknown): value is ExecutionTraceResponse {
  return record(value) && oneOf(value.status, executionStatuses) && text(value.stdout) &&
    text(value.stderr) && metric(value.duration_ms) && oneOf(value.sandbox_mode, sandboxModes) &&
    list(value.steps, isTraceStep) && value.steps.every((step, index) => step.step_index === index) &&
    Array.isArray(value.bottlenecks) && value.bottlenecks.every((item: unknown) =>
      record(item) && text(item.node_id) && id(item.file_path) && line(item.line) &&
      oneOf(item.severity, severities) && text(item.reason) && metric(item.avg_time_us) &&
      integer(item.peak_alloc_bytes))
}

function health(value: unknown): value is HealthResponse {
  return record(value) && (value.status === 'ok' || value.status === 'degraded') &&
    value.service === 'vector-backend' && id(value.version) && list(value.sandbox_modes, id) &&
    bool(value.docker_available) &&
    (value.sandbox_startup_verified === undefined || bool(value.sandbox_startup_verified)) &&
    optionalText(value.docker_reason) &&
    record(value.routes) && Object.values(value.routes).every(bool)
}

function parse<T>(value: unknown, check: (data: unknown) => data is T, name: string): T {
  if (!check(value)) throw new ApiError('response', 'The backend returned an invalid ' + name + ' response.')
  return value
}

const cancelled = () => new ApiError('cancelled', 'Request cancelled.')
const timeout = () => new ApiError('timeout', 'The request timed out.')
type Options = { signal?: AbortSignal; timeoutMs?: number }
type Request = Options & { body?: unknown; download?: 'html' | 'json' }

export function serializeRequest(body: unknown): string {
  try {
    const json = JSON.stringify(body)
    if (json !== undefined) return json
  } catch {
    // The input error below avoids surfacing private request data.
  }
  throw new ApiError('validation', 'The request contains values that cannot be sent as JSON.')
}

async function request(path: string, options: Request = {}): Promise<unknown> {
  const { signal, timeoutMs = 8000, body, download } = options
  if (signal?.aborted) throw cancelled()
  const json = body === undefined ? undefined : serializeRequest(body)
  const controller = new AbortController()
  const abort = () => controller.abort(cancelled())
  signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => controller.abort(timeout()), timeoutMs)
  try {
    const response = await fetch('/api' + path, {
      method: body === undefined ? 'GET' : 'POST',
      signal: controller.signal,
      headers: {
        Accept: download === 'html' ? 'text/html' : 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: json,
    })
    if (controller.signal.aborted) throw controller.signal.reason
    if (!response.ok) {
      if (response.status === 422) {
        const data: unknown = await response.json().catch(() => null)
        const count = record(data) && Array.isArray(data.detail) ? data.detail.length : undefined
        throw new ApiError('validation', 'The backend rejected the request. Check the inputs and source settings.', 422, count)
      }
      throw new ApiError('http', 'Backend request failed (HTTP ' + response.status + ').', response.status)
    }
    if (download) {
      const mime = download === 'html' ? 'text/html' : 'application/json'
      if (response.headers.get('content-type')?.split(';')[0]?.trim() !== mime ||
        !/^attachment\b/i.test(response.headers.get('content-disposition') ?? '')) {
        throw new ApiError('response', 'The backend returned an invalid export response.')
      }
      const disposition = response.headers.get('content-disposition') ?? ''
      const name = /filename\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(disposition)
      const supplied = name?.[1] ?? name?.[2] ?? ''
      const filename = /^[\w.-]+$/.test(supplied) && supplied.toLowerCase().endsWith('.' + download)
        ? supplied : 'vector-report.' + download
      return { blob: await response.blob(), filename }
    }
    try {
      return await response.json()
    } catch {
      throw new ApiError('json', 'The backend returned invalid JSON.')
    }
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason
    if (error instanceof ApiError) throw error
    throw new ApiError('network', 'Could not reach the backend.')
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

export function assertExecutionRequest(input: ExecuteRequest) {
  if (input.language !== 'python' && input.language !== 'c') throw new ApiError('policy', 'This language supports analysis only.')
  if (input.language === 'python' && input.mode === 'local') {
    throw new ApiError('policy', 'Python execution cannot request host local mode.')
  }
  if (!input.files.some((file) => file.path === input.entry_file) ||
    (input.max_steps !== undefined && (!line(input.max_steps) || input.max_steps > MAX_TRACE_STEPS))) {
    throw new ApiError('validation', 'Check the execution entry file and step limit.')
  }
}

export function parseExecutionTrace(
  value: unknown,
  language: ExecuteRequest['language'],
  mode: ExecuteRequest['mode'] = 'docker',
): ExecutionTraceResponse {
  const result = parse(value, trace, 'execution trace')
  if (language === 'c') {
    if (result.sandbox_mode !== 'c_vm') throw new ApiError('policy', 'The backend reported an unexpected sandbox mode.')
    return result
  }
  const allowed = mode === 'docker' ? ['docker'] : ['docker', 'local_isolated']
  if (!allowed.includes(result.sandbox_mode)) {
    throw new ApiError('policy', 'The backend reported an unexpected sandbox mode.')
  }
  return result
}

export const api = {
  async ping(options?: Options) {
    return parse(await request('/health', { timeoutMs: 12000, ...options }), health, 'health')
  },
  async presets(options?: Options) {
    return parse(await request('/presets', options), (value): value is Preset[] =>
      list(value, preset) && unique(value.map((item) => item.id)), 'preset catalog')
  },
  async analyze(body: AnalyzeRequest, options?: Options) {
    return parse(await request('/analyze', { ...options, body }), graph, 'analysis')
  },
  async execute(body: ExecuteRequest, options?: Options) {
    assertExecutionRequest(body)
    const result = await request('/execute', { timeoutMs: 20000, ...options, body })
    return parseExecutionTrace(result, body.language, body.mode ?? 'auto')
  },
  async impact(body: { node_id: string; graph: CodeGraphResponse }, options?: Options) {
    return parse(await request('/analyze/impact', { ...options, body }), impactEntry, 'impact')
  },
  async export(body: ExportRequest, options?: Options) {
    const result = await request('/export', { ...options, body, download: body.format })
    if (!record(result) || !(result.blob instanceof Blob) || typeof result.filename !== 'string' || !result.blob.size) {
      throw new ApiError('response', 'The backend returned an invalid download.')
    }
    return { blob: result.blob, filename: result.filename }
  },
}
