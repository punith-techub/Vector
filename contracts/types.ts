/**
 * Frozen shared TypeScript data contracts for Vector.
 * Mirrors contracts/schemas.py 1-to-1 verbatim.
 */

export type LanguageName = 'python' | 'c' | 'java' | 'cobol' | 'fortran';
export type ExecutableLanguage = 'python' | 'c';
export type AbstractionLevel = 1 | 2 | 3;

export type NodeKind =
  | 'module'
  | 'class'
  | 'function'
  | 'branch'
  | 'loop'
  | 'call'
  | 'statement'
  | 'external';

export type EdgeKind =
  | 'calls'
  | 'imports'
  | 'control_true'
  | 'control_false'
  | 'loop_back'
  | 'data_flow'
  | 'uses_db'
  | 'uses_api';

export type HeapStatus = 'allocated' | 'reallocated' | 'freed' | 'leaked';
export type PipelineStage = 'FETCH' | 'DECODE' | 'EXECUTE' | 'MEMORY' | 'WRITEBACK';
export type TraceEvent =
  | 'call'
  | 'line'
  | 'branch'
  | 'return'
  | 'alloc'
  | 'realloc'
  | 'free'
  | 'exception';

export type SeverityLevel = 'high' | 'medium' | 'low';
export type ExecutionStatus = 'ok' | 'error' | 'timeout';
export type SandboxMode = 'docker' | 'local_isolated' | 'c_vm';
export type ExecutionModeRequest = 'auto' | 'docker' | 'local';
export type AIMode = 'gemini' | 'deterministic_fallback';

export type InputWidgetType =
  | 'number_array'
  | 'number_slider'
  | 'stack_queue_ops'
  | 'heap_ops'
  | 'select'
  | 'number'
  | 'string'
  | 'boolean'
  | 'json';

export type PresetSchemaKind =
  | 'array_search'
  | 'stack_queue'
  | 'heap_lab'
  | 'sorting'
  | 'order_app'
  | 'analysis_only'
  | 'game';

export type PresetId =
  | 'binary-search-lab'
  | 'stack-queue-sim'
  | 'c-dynamic-memory'
  | 'sorting-bottleneck'
  | 'order-transaction-app'
  | 'enterprise-multilang';

// ---------------------------------------------------------------------------
// Frozen Core Models (Roles_Phase-1.pdf Page 2)
// ---------------------------------------------------------------------------

export interface CodeFile {
  path: string;
  content: string;
  language?: LanguageName | null;
}

export interface AnalyzeRequest {
  files: CodeFile[];
  entry_file?: string | null;
  language: string;
  abstraction_level: AbstractionLevel;
}

export interface GraphNode {
  id: string;
  label: string;
  kind: NodeKind;
  file_path: string;
  start_line: number;
  end_line: number;
  parent_id?: string | null;
  group_id?: string | null;
  complexity: number;
  summary: string;
  code_snippet: string;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  kind: EdgeKind;
  label?: string | null;
}

export interface SemanticGroup {
  id: string;
  label: string;
  description: string;
  node_ids: string[];
  abstraction_level: AbstractionLevel;
}

export interface ImpactEntry {
  upstream: string[];
  downstream: string[];
}

export interface CodeGraphResponse {
  project_id: string;
  language: string;
  root_node_id: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  groups: SemanticGroup[];
  impact_map: Record<string, ImpactEntry>;
  warnings: string[];
}

export interface ExecuteRequest {
  language: ExecutableLanguage;
  files: CodeFile[];
  entry_file: string;
  inputs: Record<string, unknown>;
  max_steps?: number;
  mode?: ExecutionModeRequest;
  graph_nodes?: GraphNode[] | null;
}

export interface StackVariable {
  value: unknown;
  type: string;
  addr: string;
  points_to?: string | null;
}

export interface StackFrame {
  fn_name: string;
  frame_id: number;
  variables: Record<string, StackVariable>;
}

export interface HeapBlock {
  addr: string;
  size_bytes: number;
  label: string;
  status: HeapStatus;
  alloc_step: number;
}

export interface RamState {
  stack_frames: StackFrame[];
  heap_blocks: HeapBlock[];
  current_bytes: number;
  peak_bytes: number;
  fragmentation_pct: number;
}

export interface CpuFlags {
  ZF: boolean;
  LT: boolean;
  GT: boolean;
}

export interface CpuState {
  pc_line: number;
  cycle_count: number;
  stage: PipelineStage;
  instruction: string;
  registers: Record<string, string | number>;
  flags: CpuFlags;
  line_time_us: number;
}

export interface TraceStep {
  step_index: number;
  node_id: string;
  file_path: string;
  line: number;
  event: TraceEvent;
  operation_label: string;
  ram: RamState;
  cpu: CpuState;
}

export interface BottleneckReport {
  node_id: string;
  file_path: string;
  line: number;
  severity: SeverityLevel;
  reason: string;
  avg_time_us: number;
  peak_alloc_bytes: number;
}

export interface ExecutionTraceResponse {
  status: ExecutionStatus;
  stdout: string;
  stderr: string;
  duration_ms: number;
  sandbox_mode: SandboxMode;
  steps: TraceStep[];
  bottlenecks: BottleneckReport[];
}

export interface AIChatRequest {
  question: string;
  graph: CodeGraphResponse;
  trace?: ExecutionTraceResponse | null;
  selected_node_id?: string | null;
}

export interface Citation {
  file_path: string;
  line: number;
  node_id?: string | null;
}

export interface AIChatResponse {
  answer: string;
  citations: Citation[];
  ai_mode: AIMode;
}

// ---------------------------------------------------------------------------
// Preset, Input Operation, Export, Health & WebSocket Contracts
// ---------------------------------------------------------------------------

/** Canonical Stack/Queue string operations: "push:<val>" | "pop" | "enqueue:<val>" | "dequeue" */
export type StackQueueOpString =
  | `push:${string}`
  | 'pop'
  | `enqueue:${string}`
  | 'dequeue';

/** Canonical C Heap Lab operations */
export type HeapOp =
  | { op: 'malloc'; id: string; bytes: number }
  | { op: 'calloc'; id: string; count: number; elem_bytes: number }
  | { op: 'realloc'; id: string; bytes: number }
  | { op: 'free'; id: string };

export interface InputFieldSchema {
  name: string;
  label: string;
  widget: InputWidgetType;
  description?: string;
  min?: number | null;
  max?: number | null;
  step?: number | null;
  options?: string[];
  item_format?: string | null;
  allowed_ops?: string[];
}

export interface PresetInputSchema {
  kind: PresetSchemaKind;
  executable: boolean;
  fields: InputFieldSchema[];
}

export interface Preset {
  id: PresetId | string;
  title: string;
  category: string;
  language: LanguageName;
  files: CodeFile[];
  entry_file: string;
  default_inputs: Record<string, unknown>;
  input_schema: PresetInputSchema;
  description: string;
  /** Trace step budget for runs of this preset (1..5000). Defaults to 400 when absent. */
  max_steps?: number;
}

export interface ExportRequest {
  format: 'html' | 'json';
  title?: string;
  graph: CodeGraphResponse;
  trace?: ExecutionTraceResponse | null;
  files?: CodeFile[];
  svg_markup?: string | null;
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  service: string;
  version: string;
  sandbox_modes: SandboxMode[] | string[];
  docker_available: boolean;
  sandbox_startup_verified?: boolean;
  docker_reason?: string | null;
  routes: {
    analyze?: boolean;
    execute?: boolean;
    ai?: boolean;
    export?: boolean;
  };
}

export interface WsStartedMessage {
  type: 'started';
  sandbox_mode: SandboxMode;
  entry_file: string;
}

export interface WsTraceStepMessage {
  type: 'trace_step';
  step: TraceStep;
}

export interface WsCompleteMessage {
  type: 'complete';
  trace: ExecutionTraceResponse;
}

export interface WsErrorMessage {
  type: 'error';
  message: string;
  code: string;
  detail?: string | null;
}

export type WsExecuteServerMessage =
  | WsStartedMessage
  | WsTraceStepMessage
  | WsCompleteMessage
  | WsErrorMessage;
