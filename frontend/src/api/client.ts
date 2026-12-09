// Provisional wire types for this foundation. Replace with Punith's canonical
// contracts/types.ts exports when they land. Keep protocol parsing in this module.
export type Language = 'python' | 'c' | 'java' | 'cobol' | 'fortran'
export type CodeFile = { path: string; content: string; language?: Language | null }
export type AbstractionLevel = 1 | 2 | 3
export type Preset = {
  id: string
  title: string
  category: string
  language: string
  files: CodeFile[]
  entry_file: string
  default_inputs: Record<string, unknown>
  input_schema: unknown
  description: string
}
export type GraphNode = {
  id: string
  label: string
  kind: string
  file_path: string
  start_line: number
  end_line: number
  parent_id?: string | null
  complexity: number
}
export type GraphEdge = { id: string; source: string; target: string; kind: string }
export type CodeGraph = {
  root_node_id: string
  nodes: GraphNode[]
  edges: GraphEdge[]
  impact_map: Record<string, { upstream: string[]; downstream: string[] }>
}
export type TraceStep = { step_index: number; node_id: string; file_path: string; line: number }
export type Bottleneck = { node_id: string; file_path: string; line: number; severity: string; reason: string }
export type Trace = {
  status: 'ok' | 'error' | 'timeout'
  stdout: string
  stderr: string
  steps: TraceStep[]
  bottlenecks: Bottleneck[]
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function codeFile(value: unknown): value is CodeFile {
  return record(value) && typeof value.path === 'string' && typeof value.content === 'string' &&
    (value.language == null || ['python', 'c', 'java', 'cobol', 'fortran'].includes(String(value.language)))
}

function preset(value: unknown): value is Preset {
  return record(value) && typeof value.id === 'string' && typeof value.title === 'string' &&
    typeof value.language === 'string' && typeof value.entry_file === 'string' &&
    typeof value.category === 'string' && typeof value.description === 'string' &&
    'input_schema' in value && record(value.default_inputs) && Array.isArray(value.files) &&
    value.files.every(codeFile)
}

function graphNode(value: unknown): value is GraphNode {
  return record(value) && typeof value.id === 'string' && typeof value.label === 'string' &&
    typeof value.kind === 'string' && typeof value.file_path === 'string' &&
    typeof value.start_line === 'number' && typeof value.end_line === 'number' &&
    (value.parent_id == null || typeof value.parent_id === 'string') && typeof value.complexity === 'number'
}

function graphEdge(value: unknown): value is GraphEdge {
  return record(value) && typeof value.id === 'string' && typeof value.source === 'string' &&
    typeof value.target === 'string' && typeof value.kind === 'string'
}

function traceStep(value: unknown): value is TraceStep {
  return record(value) && typeof value.step_index === 'number' && typeof value.node_id === 'string' &&
    typeof value.file_path === 'string' && typeof value.line === 'number'
}

function impactMap(value: unknown): value is CodeGraph['impact_map'] {
  return record(value) && Object.values(value).every((entry) =>
    record(entry) && Array.isArray(entry.upstream) && Array.isArray(entry.downstream) &&
    [...entry.upstream, ...entry.downstream].every((id) => typeof id === 'string'),
  )
}

function bottleneck(value: unknown): value is Bottleneck {
  return record(value) && typeof value.node_id === 'string' && typeof value.file_path === 'string' &&
    typeof value.line === 'number' && typeof value.severity === 'string' && typeof value.reason === 'string'
}

async function request(path: string, options: RequestInit = {}): Promise<unknown> {
  const response = await fetch('/api' + path, {
    ...options,
    signal: options.signal ?? AbortSignal.timeout(8000),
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
    if (!Array.isArray(records) || !records.every(preset)) throw new Error('Unexpected preset response.')
    return records
  },
  async analyze(files: CodeFile[], entryFile: string, level: AbstractionLevel): Promise<CodeGraph> {
    const result = await request('/analyze', post({
      files, entry_file: entryFile, language: 'auto', abstraction_level: level,
    }))
    if (!record(result) || typeof result.root_node_id !== 'string' || !Array.isArray(result.nodes) ||
      !result.nodes.every(graphNode) || !Array.isArray(result.edges) || !result.edges.every(graphEdge) ||
      !impactMap(result.impact_map)) throw new Error('Unexpected analysis response.')

    return { ...result, root_node_id: result.root_node_id, nodes: result.nodes,
      edges: result.edges, impact_map: result.impact_map }
  },
  async execute(preset: Preset, inputs: Record<string, unknown>): Promise<Trace> {
    const result = await request('/execute', post({
      language: preset.language, files: preset.files, entry_file: preset.entry_file,
      inputs, max_steps: 400, mode: 'docker',
    }))
    if (!record(result) || (result.status !== 'ok' && result.status !== 'error' && result.status !== 'timeout') ||
      typeof result.stdout !== 'string' || typeof result.stderr !== 'string' || !Array.isArray(result.steps) ||
      !result.steps.every(traceStep) || !Array.isArray(result.bottlenecks) ||
      !result.bottlenecks.every(bottleneck)) {
      throw new Error('Unexpected execution response.')
    }
    return { ...result, status: result.status, stdout: result.stdout, stderr: result.stderr,
      steps: result.steps, bottlenecks: result.bottlenecks }
  },
}
