// Frontend compatibility types matched to the published contracts/schemas.py and
// types.ts. Jeevan does not contain the shared files. Replace this boundary on merge.
export const languages = ['python', 'c', 'java', 'cobol', 'fortran'] as const
export const nodeKinds = ['module', 'class', 'function', 'branch', 'loop', 'call', 'statement', 'external'] as const
export const edgeKinds = ['calls', 'imports', 'control_true', 'control_false', 'loop_back', 'data_flow', 'uses_db', 'uses_api'] as const
export const heapStatuses = ['allocated', 'reallocated', 'freed', 'leaked'] as const
export const pipelineStages = ['FETCH', 'DECODE', 'EXECUTE', 'MEMORY', 'WRITEBACK'] as const
export const traceEvents = ['call', 'line', 'branch', 'return', 'alloc', 'realloc', 'free', 'exception'] as const
export const severities = ['high', 'medium', 'low'] as const
export const executionStatuses = ['ok', 'error', 'timeout'] as const
export const sandboxModes = ['docker', 'local_isolated', 'c_vm'] as const
export const executionModes = ['auto', 'docker', 'local'] as const
export const inputWidgets = ['number_array', 'number_slider', 'stack_queue_ops', 'heap_ops', 'select', 'number', 'string', 'boolean', 'json'] as const
export const presetKinds = ['array_search', 'stack_queue', 'heap_lab', 'sorting', 'order_app', 'analysis_only'] as const

type Value<T extends readonly string[]> = T[number]
export type Language = Value<typeof languages>
export type ExecutableLanguage = 'python' | 'c'
export type AbstractionLevel = 1 | 2 | 3
export type SandboxMode = Value<typeof sandboxModes>

export interface CodeFile {
  path: string
  content: string
  language?: Language | null
}
export interface AnalyzeRequest {
  files: CodeFile[]
  entry_file?: string | null
  language: string
  abstraction_level: AbstractionLevel
}
export interface GraphNode {
  id: string
  label: string
  kind: Value<typeof nodeKinds>
  file_path: string
  start_line: number
  end_line: number
  parent_id?: string | null
  group_id?: string | null
  complexity: number
  summary: string
  code_snippet: string
}
export interface GraphEdge {
  id: string
  source: string
  target: string
  kind: Value<typeof edgeKinds>
  label?: string | null
}
export interface SemanticGroup {
  id: string
  label: string
  description: string
  node_ids: string[]
  abstraction_level: AbstractionLevel
}
export interface ImpactEntry { upstream: string[]; downstream: string[] }
export interface CodeGraphResponse {
  project_id: string
  language: string
  root_node_id: string
  nodes: GraphNode[]
  edges: GraphEdge[]
  groups: SemanticGroup[]
  impact_map: Record<string, ImpactEntry>
  warnings: string[]
}
export interface ExecuteRequest {
  language: ExecutableLanguage
  files: CodeFile[]
  entry_file: string
  inputs: Record<string, unknown>
  max_steps?: number
  mode?: Value<typeof executionModes>
  graph_nodes?: GraphNode[] | null
}
export interface StackVariable { value: unknown; type: string; addr: string; points_to?: string | null }
export interface StackFrame { fn_name: string; frame_id: number; variables: Record<string, StackVariable> }
export interface HeapBlock {
  addr: string
  size_bytes: number
  label: string
  status: Value<typeof heapStatuses>
  alloc_step: number
}
export interface RamState {
  stack_frames: StackFrame[]
  heap_blocks: HeapBlock[]
  current_bytes: number
  peak_bytes: number
  fragmentation_pct: number
}
export interface CpuState {
  pc_line: number
  cycle_count: number
  stage: Value<typeof pipelineStages>
  instruction: string
  registers: Record<string, string | number>
  flags: { ZF: boolean; LT: boolean; GT: boolean }
  line_time_us: number
}
export interface TraceStep {
  step_index: number
  node_id: string
  file_path: string
  line: number
  event: Value<typeof traceEvents>
  operation_label: string
  ram: RamState
  cpu: CpuState
}
export interface BottleneckReport {
  node_id: string
  file_path: string
  line: number
  severity: Value<typeof severities>
  reason: string
  avg_time_us: number
  peak_alloc_bytes: number
}
export interface ExecutionTraceResponse {
  status: Value<typeof executionStatuses>
  stdout: string
  stderr: string
  duration_ms: number
  sandbox_mode: SandboxMode
  steps: TraceStep[]
  bottlenecks: BottleneckReport[]
}
export interface InputFieldSchema {
  name: string
  label: string
  widget: Value<typeof inputWidgets>
  description?: string
  min?: number | null
  max?: number | null
  step?: number | null
  options?: string[]
  item_format?: string | null
  allowed_ops?: string[]
}
export interface Preset {
  id: string
  title: string
  category: string
  language: Language
  files: CodeFile[]
  entry_file: string
  default_inputs: Record<string, unknown>
  input_schema: { kind: Value<typeof presetKinds>; executable: boolean; fields: InputFieldSchema[] }
  description: string
}
export interface HealthResponse {
  status: 'ok' | 'degraded'
  service: string
  version: string
  sandbox_modes: string[]
  docker_available: boolean
  routes: { analyze?: boolean; execute?: boolean; ai?: boolean; export?: boolean }
}
export interface ExportRequest {
  format: 'html' | 'json'
  title?: string
  graph: CodeGraphResponse
  trace?: ExecutionTraceResponse | null
  files?: CodeFile[]
  svg_markup?: string | null
}
