import { describe, expect, it } from 'vitest'
import type { GraphNode, HeapBlock, StackFrame, TraceStep } from '../api/contracts'
import { analyzeStaticAccess, buildExplodedModel } from '../components/explode/nodeMemoryModel'

describe('analyzeStaticAccess', () => {
  it('augmented assignment reads and writes the target', () => {
    const a = analyzeStaticAccess('total += n')
    expect(a.writes).toEqual(['total'])
    expect(a.reads).toEqual(['total', 'n'])
  })

  it('assignment with a call separates calls from reads', () => {
    const a = analyzeStaticAccess('avg = total / len(nums)')
    expect(a.writes).toEqual(['avg'])
    expect(a.reads).toEqual(['total', 'nums'])
    expect(a.calls).toEqual(['len'])
  })

  it('for-in writes the loop variable and reads the iterable', () => {
    const a = analyzeStaticAccess('for n in nums:')
    expect(a.writes).toEqual(['n'])
    expect(a.reads).toEqual(['nums'])
  })

  it('if condition only reads', () => {
    const a = analyzeStaticAccess('if n > 4:')
    expect(a.reads).toEqual(['n'])
    expect(a.writes).toEqual([])
  })

  it('C malloc declaration writes the pointer and records the allocation', () => {
    const a = analyzeStaticAccess('int *p = malloc(8 * sizeof(int));')
    expect(a.writes).toEqual(['p'])
    expect(a.calls).toContain('malloc')
    expect(a.allocations).toContain('malloc')
    expect(a.reads).toEqual([])
  })

  it('C free reads the pointer', () => {
    const a = analyzeStaticAccess('free(p);')
    expect(a.reads).toEqual(['p'])
    expect(a.writes).toEqual([])
    expect(a.allocations).toEqual(['free'])
  })

  it('subscript assignment writes the container and reads index and value', () => {
    const a = analyzeStaticAccess('arr[i] = x')
    expect(a.writes).toEqual(['arr'])
    expect(a.reads).toEqual(['i', 'x'])
  })

  it('ignores comparisons, strings and keywords', () => {
    const a = analyzeStaticAccess('ok = name == "total" and count >= 2')
    expect(a.writes).toEqual(['ok'])
    expect(a.reads).toEqual(['name', 'count'])
  })

  it('tuple targets, C increments and function parameters', () => {
    expect(analyzeStaticAccess('a, b = b, a').writes).toEqual(['a', 'b'])
    expect(analyzeStaticAccess('i++;').writes).toEqual(['i'])
    expect(analyzeStaticAccess('def binary_search(arr, key):').writes).toEqual(['arr', 'key'])
    expect(analyzeStaticAccess('stack.append(val)').allocations).toEqual(['.append()'])
  })
})

const node: GraphNode = {
  id: 'main.py:L5:statement', label: 'total += n', kind: 'statement', file_path: 'main.py',
  start_line: 5, end_line: 5, complexity: 1, summary: '', code_snippet: 'total += n',
}

function frame(vars: Record<string, unknown>): StackFrame {
  return {
    fn_name: '<module>', frame_id: 1,
    variables: Object.fromEntries(Object.entries(vars).map(([k, v], i) => [k, { value: v, type: typeof v, addr: '0x7ff1' + i }])),
  }
}

function step(index: number, nodeId: string, vars: Record<string, unknown>, heap: HeapBlock[] = [], bytes = 0): TraceStep {
  return {
    step_index: index, node_id: nodeId, file_path: 'main.py', line: 5, event: 'line', operation_label: 'op ' + index,
    ram: { stack_frames: [frame(vars)], heap_blocks: heap, current_bytes: bytes, peak_bytes: bytes, fragmentation_pct: 0 },
    cpu: { pc_line: 5, cycle_count: index, stage: 'EXECUTE', instruction: 'ADD total, n', registers: {}, flags: { ZF: false, LT: false, GT: false }, line_time_us: 1 },
  }
}

const block: HeapBlock = { addr: '0x2000', size_bytes: 64, label: 'nums (list)', status: 'allocated', alloc_step: 2 }

describe('buildExplodedModel', () => {
  it('diffs memory across one execution of the node', () => {
    const steps = [
      step(0, 'other', { total: 0 }),
      step(1, node.id, { total: 0, n: 5 }, [], 0),
      step(2, 'other', { total: 5, n: 5 }, [block], 64),
    ]
    const model = buildExplodedModel(node, steps)
    expect(model.hasTrace).toBe(true)
    expect(model.visits).toHaveLength(1)
    const visit = model.visits[0]!
    expect(visit.stepIndex).toBe(1)
    const total = visit.vars.find((v) => v.name === 'total')!
    expect(total).toMatchObject({ change: 'changed', before: 0, after: 5 })
    expect(visit.vars.find((v) => v.name === 'n')?.change).toBe('same')
    expect(visit.heap).toEqual([expect.objectContaining({ addr: '0x2000', change: 'allocated', statusBefore: null })])
    expect(visit).toMatchObject({ bytesBefore: 0, bytesAfter: 64, operationLabel: 'op 1' })
    expect(model.access.writes).toEqual(['total'])
  })

  it('records every visit of a node executed more than once', () => {
    const steps = [step(0, node.id, { total: 0 }), step(1, 'x', { total: 3 }), step(2, node.id, { total: 3 }), step(3, 'x', { total: 8 })]
    const model = buildExplodedModel(node, steps)
    expect(model.visits.map((v) => [v.visitIndex, v.stepIndex])).toEqual([[0, 0], [1, 2]])
    expect(model.visits[1]!.vars.find((v) => v.name === 'total')).toMatchObject({ before: 3, after: 8 })
  })

  it('treats the after state of the last step as unchanged', () => {
    const model = buildExplodedModel(node, [step(0, 'x', { total: 1 }), step(1, node.id, { total: 1 }, [block])])
    const visit = model.visits[0]!
    expect(visit.afterFrames).toBe(visit.beforeFrames)
    expect(visit.vars.every((v) => v.change === 'same')).toBe(true)
    expect(visit.heap.every((h) => h.change === 'same')).toBe(true)
  })

  it('marks status transitions to freed', () => {
    const freed = { ...block, status: 'freed' as const }
    const model = buildExplodedModel(node, [step(0, node.id, {}, [block]), step(1, 'x', {}, [freed])])
    expect(model.visits[0]!.heap[0]).toMatchObject({ change: 'freed', statusBefore: 'allocated', statusAfter: 'freed' })
  })

  it('works without a trace', () => {
    for (const steps of [null, undefined, []]) {
      const model = buildExplodedModel(node, steps)
      expect(model.visits).toEqual([])
      expect(model.hasTrace).toBe(false)
      expect(model.access.reads).toEqual(['total', 'n'])
    }
  })
})

describe('buildExplodedModel post-state timing (C VM)', () => {
  it('compares against the previous step when snapshots are taken after the line runs', () => {
    const ram = (bytes: number, blocks: { addr: string; status: 'allocated' | 'freed' }[]) => ({
      stack_frames: [], current_bytes: bytes, peak_bytes: bytes, fragmentation_pct: 0,
      heap_blocks: blocks.map((b) => ({ addr: b.addr, size_bytes: 64, label: 'p', status: b.status, alloc_step: 0 })),
    })
    const cpu = { pc_line: 1, cycle_count: 1, stage: 'EXECUTE' as const, instruction: 'CALL malloc', registers: {},
      flags: { ZF: false, LT: false, GT: false }, line_time_us: 1 }
    const step = (i: number, node: string, r: ReturnType<typeof ram>) => ({ step_index: i, node_id: node,
      file_path: 'heap.c', line: i + 1, event: 'line' as const, operation_label: 'op', ram: r, cpu })
    const steps = [step(0, 'a', ram(0, [])), step(1, 'm', ram(64, [{ addr: '0x1000', status: 'allocated' }])),
      step(2, 'n', ram(128, [{ addr: '0x1000', status: 'allocated' }, { addr: '0x1040', status: 'allocated' }]))]
    const node = { id: 'm', label: 'p = malloc(64);', kind: 'call' as const, file_path: 'heap.c', start_line: 2,
      end_line: 2, complexity: 1, summary: '', code_snippet: 'p = malloc(64);' }
    const visit = buildExplodedModel(node, steps, 'after').visits[0]
    expect(visit?.bytesBefore).toBe(0)
    expect(visit?.bytesAfter).toBe(64)
    expect(visit?.heap.map((h) => [h.addr, h.change])).toEqual([['0x1000', 'allocated']])
  })
})
