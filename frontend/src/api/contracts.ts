// Canonical shared TypeScript contracts + runtime enum arrays for validation.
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
export const presetKinds = ['array_search', 'stack_queue', 'heap_lab', 'sorting', 'order_app', 'analysis_only', 'game'] as const

export type * from '../../../contracts/types'
export type { LanguageName as Language } from '../../../contracts/types'
