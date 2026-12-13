// Shared contract for the node "Exploded view" (memory + data-flow explanation of one node).
// Model (nodeMemoryModel.ts) produces these; UI (NodeExplodedView.tsx) only renders them.
import type { CpuState, GraphNode, HeapBlock, StackFrame, TraceStep } from '../../api/contracts'

/** How a variable changed across one execution of the node. */
export type VarChange = 'added' | 'changed' | 'removed' | 'same'
/** How a heap block changed across one execution of the node. */
export type HeapChange = 'allocated' | 'reallocated' | 'freed' | 'leaked' | 'same'

export interface VarDiff {
  name: string
  frameId: number
  fnName: string
  type: string
  before: unknown | undefined // value before the node ran (undefined if absent)
  after: unknown | undefined // value after the node ran (undefined if removed)
  change: VarChange
  /** Heap address this variable points to after the node ran (if any). */
  pointsTo: string | null
}

export interface HeapDiff {
  addr: string
  label: string
  sizeBytes: number
  statusBefore: HeapBlock['status'] | null // null = block did not exist before
  statusAfter: HeapBlock['status'] | null // null = block gone after
  change: HeapChange
}

/** One execution ("visit") of the node in the trace. */
export interface NodeVisit {
  visitIndex: number // 0-based among this node's visits
  stepIndex: number // index into trace steps of the step that executed this node
  /** Memory when the node is about to run (steps[stepIndex].ram). */
  beforeFrames: StackFrame[]
  beforeHeap: HeapBlock[]
  /** Memory right after it ran (steps[stepIndex + 1].ram, or same as before if last step). */
  afterFrames: StackFrame[]
  afterHeap: HeapBlock[]
  vars: VarDiff[] // all vars of the innermost (active) frame plus any changed var in other frames
  heap: HeapDiff[]
  cpu: CpuState
  operationLabel: string
  event: TraceStep['event']
  bytesBefore: number
  bytesAfter: number
}

/** Static (no-trace) read/write analysis of the node's source text. */
export interface StaticAccess {
  reads: string[]
  writes: string[]
  calls: string[]
  /** Heap-relevant operations spotted in the code: malloc/calloc/realloc/free, list/dict literals, append, etc. */
  allocations: string[]
}

export interface ExplodedNodeModel {
  node: GraphNode
  access: StaticAccess
  visits: NodeVisit[] // empty when there is no trace or the node never executed
  hasTrace: boolean
}
