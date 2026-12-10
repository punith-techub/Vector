import type {
  AbstractionLevel,
  BottleneckReport,
  CodeFile,
  CodeGraphResponse,
  ExecutionTraceResponse,
  ExportRequest,
  GraphEdge,
  GraphNode,
  HeapOp,
  InputFieldSchema,
  LanguageName,
  Preset,
  PresetInputSchema,
  TraceStep,
} from '../../../contracts/types'

export type Language = LanguageName
export type CodeGraph = CodeGraphResponse
export type Trace = ExecutionTraceResponse
export type Bottleneck = BottleneckReport
export type {
  AbstractionLevel,
  BottleneckReport,
  CodeFile,
  CodeGraphResponse,
  ExecutionTraceResponse,
  ExportRequest,
  GraphEdge,
  GraphNode,
  HeapOp,
  InputFieldSchema,
  LanguageName,
  Preset,
  PresetInputSchema,
  TraceStep,
}

const VALID_LANGUAGES = new Set(['python', 'c', 'java', 'cobol', 'fortran'])

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeCodeFile(value: unknown): CodeFile | null {
  if (!record(value) || typeof value.path !== 'string' || typeof value.content !== 'string') {
    return null
  }
  if (value.language != null && !VALID_LANGUAGES.has(String(value.language))) {
    return null
  }
  return {
    path: value.path,
    content: value.content,
    language: value.language ? (value.language as LanguageName) : undefined,
  }
}

function normalizePreset(value: unknown): Preset | null {
  if (
    !record(value) ||
    typeof value.id !== 'string' ||
    typeof value.title !== 'string' ||
    typeof value.language !== 'string' ||
    !VALID_LANGUAGES.has(value.language) ||
    typeof value.entry_file !== 'string' ||
    typeof value.category !== 'string' ||
    typeof value.description !== 'string' ||
    !('input_schema' in value) ||
    !record(value.default_inputs) ||
    !Array.isArray(value.files)
  ) {
    return null
  }
  const files: CodeFile[] = []
  for (const item of value.files) {
    const parsed = normalizeCodeFile(item)
    if (!parsed) return null
    files.push(parsed)
  }
  const rawSchema = record(value.input_schema) ? value.input_schema : {}
  const input_schema: PresetInputSchema = {
    kind: typeof rawSchema.kind === 'string' ? (rawSchema.kind as PresetInputSchema['kind']) : 'json' as never,
    executable: typeof rawSchema.executable === 'boolean' ? rawSchema.executable : true,
    fields: Array.isArray(rawSchema.fields) ? (rawSchema.fields as PresetInputSchema['fields']) : [],
  }
  return {
    id: value.id,
    title: value.title,
    category: value.category,
    language: value.language as LanguageName,
    files,
    entry_file: value.entry_file,
    default_inputs: value.default_inputs,
    input_schema,
    description: value.description,
  }
}

function graphNode(value: unknown): value is GraphNode {
  return (
    record(value) &&
    typeof value.id === 'string' &&
    typeof value.label === 'string' &&
    typeof value.kind === 'string' &&
    typeof value.file_path === 'string' &&
    typeof value.start_line === 'number' &&
    typeof value.end_line === 'number' &&
    (value.parent_id == null || typeof value.parent_id === 'string') &&
    typeof value.complexity === 'number'
  )
}

function graphEdge(value: unknown): value is GraphEdge {
  return (
    record(value) &&
    typeof value.id === 'string' &&
    typeof value.source === 'string' &&
    typeof value.target === 'string' &&
    typeof value.kind === 'string'
  )
}

function traceStep(value: unknown): value is TraceStep {
  return (
    record(value) &&
    typeof value.step_index === 'number' &&
    typeof value.node_id === 'string' &&
    typeof value.file_path === 'string' &&
    typeof value.line === 'number'
  )
}

function impactMap(value: unknown): value is CodeGraphResponse['impact_map'] {
  return (
    record(value) &&
    Object.values(value).every(
      (entry) =>
        record(entry) &&
        Array.isArray(entry.upstream) &&
        Array.isArray(entry.downstream) &&
        [...entry.upstream, ...entry.downstream].every((id) => typeof id === 'string'),
    )
  )
}

function bottleneck(value: unknown): value is BottleneckReport {
  return (
    record(value) &&
    typeof value.node_id === 'string' &&
    typeof value.file_path === 'string' &&
    typeof value.line === 'number' &&
    typeof value.severity === 'string' &&
    typeof value.reason === 'string'
  )
}

async function request(path: string, options: RequestInit = {}): Promise<unknown> {
  const response = await fetch('/api' + path, {
    ...options,
    signal: options.signal ?? AbortSignal.timeout(10000),
    headers: { Accept: 'application/json', ...options.headers },
  })
  if (!response.ok) throw new Error('Request failed (HTTP ' + response.status + ').')
  return response.json()
}

function post(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

export const api = {
  async ping() {
    const result = await request('/health')
    if (!record(result)) throw new Error('Unexpected health response.')
  },
  async presets(): Promise<Preset[]> {
    const result = await request('/presets')
    const records = record(result) ? result.presets : result
    if (!Array.isArray(records)) throw new Error('Unexpected preset response.')
    const parsed: Preset[] = []
    for (const item of records) {
      const normalized = normalizePreset(item)
      if (!normalized) throw new Error('Unexpected preset response.')
      parsed.push(normalized)
    }
    return parsed
  },
  async analyze(files: CodeFile[], entryFile: string, level: AbstractionLevel): Promise<CodeGraphResponse> {
    const result = await request(
      '/analyze',
      post({
        files,
        entry_file: entryFile,
        language: 'auto',
        abstraction_level: level,
      }),
    )
    if (
      !record(result) ||
      typeof result.root_node_id !== 'string' ||
      !Array.isArray(result.nodes) ||
      !result.nodes.every(graphNode) ||
      !Array.isArray(result.edges) ||
      !result.edges.every(graphEdge) ||
      !impactMap(result.impact_map)
    ) {
      throw new Error('Unexpected analysis response.')
    }

    return {
      project_id: typeof result.project_id === 'string' ? result.project_id : 'vector-project',
      language: typeof result.language === 'string' ? result.language : 'auto',
      root_node_id: result.root_node_id,
      nodes: result.nodes.map((node) => ({
        ...node,
        parent_id: node.parent_id ?? undefined,
        group_id: node.group_id ?? undefined,
        summary: typeof node.summary === 'string' ? node.summary : '',
        code_snippet: typeof node.code_snippet === 'string' ? node.code_snippet : '',
      })),
      edges: result.edges,
      groups: Array.isArray(result.groups) ? (result.groups as CodeGraphResponse['groups']) : [],
      impact_map: result.impact_map,
      warnings: Array.isArray(result.warnings) ? (result.warnings as string[]) : [],
    }
  },
  async execute(
    preset: Preset,
    inputs: Record<string, unknown>,
    graphNodes?: GraphNode[],
  ): Promise<ExecutionTraceResponse> {
    const result = await request(
      '/execute',
      post({
        language: preset.language,
        files: preset.files,
        entry_file: preset.entry_file,
        inputs,
        max_steps: 400,
        mode: 'auto',
        ...(graphNodes?.length ? { graph_nodes: graphNodes } : {}),
      }),
    )
    if (
      !record(result) ||
      (result.status !== 'ok' && result.status !== 'error' && result.status !== 'timeout') ||
      typeof result.stdout !== 'string' ||
      typeof result.stderr !== 'string' ||
      !Array.isArray(result.steps) ||
      !result.steps.every(traceStep) ||
      !Array.isArray(result.bottlenecks) ||
      !result.bottlenecks.every(bottleneck)
    ) {
      throw new Error('Unexpected execution response.')
    }
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      duration_ms: typeof result.duration_ms === 'number' ? result.duration_ms : 0,
      sandbox_mode:
        result.sandbox_mode === 'docker' || result.sandbox_mode === 'c_vm'
          ? result.sandbox_mode
          : 'local_isolated',
      steps: result.steps,
      bottlenecks: result.bottlenecks,
    }
  },
  async exportReport(payload: ExportRequest): Promise<Blob> {
    const response = await fetch('/api/export', {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
      headers: {
        'Content-Type': 'application/json',
        Accept: payload.format === 'html' ? 'text/html,application/json' : 'application/json',
      },
      body: JSON.stringify(payload),
    })
    if (!response.ok) throw new Error('Export failed (HTTP ' + response.status + ').')
    return response.blob()
  },
}
