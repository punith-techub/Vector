import type { CodeGraphResponse, ExecuteRequest, ExecutionTraceResponse, HealthResponse, Preset, TraceStep } from '../api/contracts'

export const health: HealthResponse = {
  status: 'ok', service: 'vector-backend', version: '0.1.0', docker_available: true,
  sandbox_modes: ['docker', 'local_isolated', 'c_vm'], routes: { analyze: true, execute: true, export: true, ai: false },
}

export const binarySearch: Preset = {
  id: 'binary-search-lab', title: 'Binary Search Lab', category: 'test', language: 'python',
  files: [{ path: 'main.py', content: '# Test-only source\n# Return the matching index\n', language: 'python' },
    { path: 'helper.py', content: '# Test-only helper', language: null }],
  entry_file: 'main.py', default_inputs: { arr: [2, 5, 8, 12, 16, 23], key: 16 },
  input_schema: { executable: true, kind: 'array_search', fields: [
    { name: 'arr', label: 'Sorted Array', widget: 'number_array', min: null },
    { name: 'key', label: 'Target Key', widget: 'number_slider', min: 0, max: 30, step: 1 },
  ] },
  description: 'Deterministic test fixture.',
}

export const graph: CodeGraphResponse = {
  project_id: 'vector-main', language: 'python', root_node_id: 'module',
  nodes: [
    { id: 'module', label: 'Main', kind: 'module', file_path: 'main.py', start_line: 1, end_line: 2, parent_id: null,
      group_id: 'main', complexity: 1, summary: 'Main module', code_snippet: '# fixture' },
    { id: 'lookup', label: 'Lookup', kind: 'function', file_path: 'helper.py', start_line: 1, end_line: 1,
      parent_id: 'module', group_id: 'main', complexity: 1, summary: 'Lookup function', code_snippet: '# helper' },
  ],
  edges: [{ id: 'calls', source: 'module', target: 'lookup', kind: 'calls', label: null }],
  groups: [{ id: 'main', label: 'Main', description: 'Fixture group', node_ids: ['module', 'lookup'], abstraction_level: 2 }],
  impact_map: { module: { upstream: [], downstream: ['lookup'] }, lookup: { upstream: ['module'], downstream: [] } },
  warnings: [],
}

export function traceStep(index: number, node = index === 0 ? 'module' : 'lookup'): TraceStep {
  return {
    step_index: index, node_id: node, file_path: node === 'module' ? 'main.py' : 'helper.py', line: 1,
    event: 'line', operation_label: 'Compare target',
    ram: {
      stack_frames: [{ fn_name: 'binary_search', frame_id: 1,
        variables: { key: { value: 16, type: 'int', addr: '0x1100', points_to: null } } }],
      heap_blocks: [{ addr: '0x1000', size_bytes: 16, label: 'array', status: 'allocated', alloc_step: 0 }],
      current_bytes: 16, peak_bytes: 16, fragmentation_pct: 0,
    },
    cpu: {
      pc_line: 1, stage: 'EXECUTE', cycle_count: index + 1, instruction: 'COMPARE',
      registers: { key: 16, mode: 'simulated' }, flags: { ZF: index > 0, LT: false, GT: false }, line_time_us: 1.5,
    },
  }
}

export const trace: ExecutionTraceResponse = {
  status: 'ok', sandbox_mode: 'docker', stdout: 'Found key=16 at index=4\n', stderr: '', duration_ms: 1.5,
  steps: [traceStep(0), traceStep(1)],
  bottlenecks: [{ node_id: 'lookup', file_path: 'helper.py', line: 1, severity: 'low', reason: 'Fixture',
    avg_time_us: 1.5, peak_alloc_bytes: 16 }],
}

export const executeRequest: ExecuteRequest = {
  language: 'python', files: binarySearch.files, entry_file: binarySearch.entry_file, inputs: binarySearch.default_inputs,
  max_steps: 400, mode: 'docker', graph_nodes: graph.nodes,
}

export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { resolve, reject, promise }
}
