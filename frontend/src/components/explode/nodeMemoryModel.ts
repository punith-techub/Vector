// Pure data model for the node "Exploded view": static read/write analysis of a node's
// source text plus a before/after memory diff for every time the node ran in the trace.
import type { GraphNode, HeapBlock, StackFrame, StackVariable, TraceStep } from '../../api/contracts'
import type { ExplodedNodeModel, HeapChange, HeapDiff, NodeVisit, StaticAccess, VarDiff } from './types'

const KEYWORDS = new Set([
  // Python
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue',
  'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in',
  'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield',
  'self', 'cls', 'print',
  // C
  'auto', 'case', 'char', 'const', 'default', 'do', 'double', 'enum', 'extern', 'float', 'goto',
  'int', 'long', 'register', 'short', 'signed', 'sizeof', 'static', 'struct', 'switch', 'typedef',
  'union', 'unsigned', 'void', 'volatile', 'NULL', 'true', 'false', 'bool', 'size_t', 'include',
])
const C_TYPES = /^(?:(?:const|unsigned|signed|static|long|short|struct\s+\w+|int|char|float|double|void|bool|size_t)\s+)+\**\s*/
const ALLOC_FNS = new Set(['malloc', 'calloc', 'realloc', 'free'])
const ALLOC_METHODS = ['append', 'extend', 'insert', 'pop']
const ALLOC_CTORS = ['list', 'dict', 'set']

class Ordered {
  private items: string[] = []
  add(value: string | undefined | null) {
    if (value && !this.items.includes(value)) this.items.push(value)
  }
  get list() { return this.items }
}

/** Remove string/char literal contents and comments so identifiers inside them are ignored. */
function stripLiterals(code: string): string {
  return code
    .replace(/("""|''')[\s\S]*?\1/g, '""')
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
    .replace(/#.*$/gm, '')
    .replace(/\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
}

/** Identifiers in an expression that are read (not called functions, not attribute names, not keywords). */
function readIdentifiers(expr: string, reads: Ordered, calls: Ordered) {
  const re = /[A-Za-z_]\w*/g
  let m: RegExpExecArray | null
  while ((m = re.exec(expr))) {
    const name = m[0]
    const start = m.index
    const prev = expr.slice(0, start).trimEnd()
    if (prev.endsWith('.') || prev.endsWith('->')) continue // attribute / member name
    if (/^\d/.test(name)) continue
    const rest = expr.slice(start + name.length)
    if (/^\s*\(/.test(rest)) {
      if (name !== 'sizeof' && !KEYWORDS.has(name)) calls.add(name)
      else if (name === 'print') calls.add(name)
      continue
    }
    if (KEYWORDS.has(name)) continue
    reads.add(name)
  }
}

/** Base names written by an assignment target (handles tuples, subscripts, attributes, C declarators). */
function targetNames(target: string): string[] {
  const cleaned = target.trim().replace(C_TYPES, '')
  return cleaned.split(',').map((part) => {
    const t = part.trim().replace(/^[*&(\s]+/, '').replace(/^\*+/, '')
    const base = /^[A-Za-z_]\w*/.exec(t)
    return base ? base[0] : ''
  }).filter((name) => name && !KEYWORDS.has(name))
}

/** Index of the top-level assignment operator (=, +=, ...), ignoring ==, <=, >=, != and nested brackets. */
function findAssignment(code: string): { index: number; length: number; augmented: boolean } | null {
  let depth = 0
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]
    if (ch === '(' || ch === '[' || ch === '{') depth++
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1)
    if (depth || ch !== '=') continue
    const next = code[i + 1]
    const prev = code[i - 1] ?? ''
    if (next === '=') { i++; continue }
    if (prev === '=' || prev === '!' || prev === '<' || prev === '>') {
      // `<<=` / `>>=` are augmented assignments; plain <=, >=, != are comparisons.
      if ((prev === '<' || prev === '>') && code[i - 2] === prev) return { index: i - 2, length: 3, augmented: true }
      continue
    }
    if (/[+\-*/%&|^@]/.test(prev)) {
      const twoChar = /\*\*|\/\//.test(code.slice(i - 2, i)) ? 2 : 1
      return { index: i - twoChar, length: twoChar + 1, augmented: true }
    }
    return { index: i, length: 1, augmented: false }
  }
  return null
}

export function analyzeStaticAccess(code: string): StaticAccess {
  const reads = new Ordered()
  const writes = new Ordered()
  const calls = new Ordered()
  const allocations = new Ordered()
  const source = stripLiterals(code)

  for (const rawLine of source.split(/\r?\n/)) {
    let line = rawLine.trim().replace(/[:;{]\s*$/, '').trim()
    if (!line) continue

    // Allocation-shaped operations (independent of read/write classification).
    for (const fn of ALLOC_FNS) if (new RegExp(`\\b${fn}\\s*\\(`).test(line)) allocations.add(fn)
    for (const method of ALLOC_METHODS) if (new RegExp(`\\.${method}\\s*\\(`).test(line)) allocations.add(`.${method}()`)
    for (const ctor of ALLOC_CTORS) if (new RegExp(`(?<![\\w.])${ctor}\\s*\\(`).test(line)) allocations.add(`${ctor}()`)
    if (/\bnew\s+[A-Za-z_]/.test(line)) allocations.add('new')
    if (/\[[^\]]*\bfor\b[^\]]*\]|\{[^}]*\bfor\b[^}]*\}/.test(line)) allocations.add('comprehension')
    else {
      if (/(^|[=(,:\s])\[/.test(line)) allocations.add('list literal')
      if (/(^|[=(,:\s])\{/.test(line) && !/^(if|for|while|else|do|switch)\b/.test(line)) allocations.add('dict/set literal')
    }

    // Function definitions: parameters are written on entry; the body is not analysed here.
    const def = /^(?:async\s+)?def\s+\w+\s*\(([^)]*)\)/.exec(line) ??
      /^(?:[A-Za-z_][\w\s*]*?)\b\w+\s*\(([^)]*)\)\s*$/.exec(line)
    if (def && (/^(?:async\s+)?def\s/.test(line) || C_TYPES.test(line))) {
      for (const param of (def[1] ?? '').split(',')) {
        const name = param.split(/[:=]/)[0]?.trim().replace(/^\*+/, '').split(/\s+/).pop()?.replace(/^[*&]+/, '').replace(/\[.*$/, '')
        if (name && /^[A-Za-z_]\w*$/.test(name) && !KEYWORDS.has(name)) writes.add(name)
      }
      continue
    }
    if (/^class\s/.test(line)) continue

    // Control headers.
    const forIn = /^(?:async\s+)?for\s+(.+?)\s+in\s+(.+)$/.exec(line)
    if (forIn) {
      targetNames(forIn[1] ?? '').forEach((n) => writes.add(n))
      readIdentifiers(forIn[2] ?? '', reads, calls)
      continue
    }
    const cFor = /^for\s*\((.*)\)$/.exec(line)
    if (cFor) {
      for (const part of (cFor[1] ?? '').split(';')) analyseSimple(part.trim())
      continue
    }
    const header = /^(?:if|elif|while|return|assert|switch|else\s+if)\b\s*(.*)$/.exec(line)
    if (header) {
      readIdentifiers(header[1] ?? '', reads, calls)
      continue
    }
    if (/^(?:else|try|finally|pass|break|continue|do)\b/.test(line)) continue
    const del = /^del\s+(.+)$/.exec(line)
    if (del) {
      targetNames(del[1] ?? '').forEach((n) => writes.add(n))
      continue
    }
    if (/^(?:global|nonlocal)\s/.test(line)) continue
    line = line.replace(/^raise\s+/, '')
    analyseSimple(line)
  }

  function analyseSimple(stmt: string) {
    if (!stmt) return
    // ++x / x++ / --x / x--
    const incdec = /^(?:(\+\+|--)\s*([A-Za-z_]\w*)|([A-Za-z_]\w*)\s*(\+\+|--))$/.exec(stmt)
    if (incdec) {
      const name = incdec[2] ?? incdec[3] ?? ''
      reads.add(name)
      writes.add(name)
      return
    }
    const assign = findAssignment(stmt)
    if (!assign) {
      readIdentifiers(stmt.replace(C_TYPES, ''), reads, calls)
      return
    }
    const lhs = stmt.slice(0, assign.index)
    const rhs = stmt.slice(assign.index + assign.length)
    // Python annotations `x: int = 5` -> drop the annotation.
    const target = lhs.replace(/:\s*[^,=]+$/, '')
    const names = targetNames(target)
    if (assign.augmented) names.forEach((n) => reads.add(n))
    // Index/attribute expressions on the left are reads (arr[i] reads i).
    const subscriptReads = target.replace(C_TYPES, '').replace(/^[*&\s]+/, '').replace(/^[A-Za-z_]\w*/, '')
    readIdentifiers(subscriptReads, reads, calls)
    readIdentifiers(rhs, reads, calls)
    names.forEach((n) => writes.add(n))
  }

  return { reads: reads.list, writes: writes.list, calls: calls.list, allocations: allocations.list }
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  try { return JSON.stringify(a) === JSON.stringify(b) } catch { return false }
}

function innermost(frames: readonly StackFrame[]): StackFrame | undefined {
  return frames[frames.length - 1]
}

function findFrame(frames: readonly StackFrame[], target: StackFrame): StackFrame | undefined {
  return frames.find((f) => f.frame_id === target.frame_id && f.fn_name === target.fn_name) ??
    frames.find((f) => f.frame_id === target.frame_id)
}

function diffFrame(before: StackFrame | undefined, after: StackFrame | undefined, includeSame: boolean): VarDiff[] {
  const frame = before ?? after
  if (!frame) return []
  const bVars: Record<string, StackVariable> = before?.variables ?? {}
  const aVars: Record<string, StackVariable> = after?.variables ?? {}
  const names = [...Object.keys(bVars), ...Object.keys(aVars).filter((n) => !(n in bVars))]
  const out: VarDiff[] = []
  for (const name of names) {
    const b = bVars[name]
    const a = aVars[name]
    const change = !b ? 'added' : !a ? 'removed' : same(b.value, a.value) && b.type === a.type ? 'same' : 'changed'
    if (change === 'same' && !includeSame) continue
    out.push({
      name,
      frameId: frame.frame_id,
      fnName: frame.fn_name,
      type: (a ?? b)?.type ?? 'unknown',
      before: b?.value,
      after: a?.value,
      change,
      pointsTo: (a ? a.points_to : b?.points_to) ?? null,
    })
  }
  return out
}

function heapChange(before: HeapBlock | undefined, after: HeapBlock | undefined): HeapChange {
  if (!before && after) return after.status === 'freed' ? 'freed' : after.status
  // A block vanishing from the list is window eviction (the Python tracer keeps the last 24
  // blocks; the C VM keeps freed blocks with status 'freed'), not a free.
  if (before && !after) return 'same'
  if (!before || !after) return 'same'
  if (after.status === before.status && after.size_bytes === before.size_bytes) return 'same'
  if (after.status === 'freed') return 'freed'
  if (after.status === 'leaked') return 'leaked'
  if (after.status === 'reallocated' || after.size_bytes !== before.size_bytes) return 'reallocated'
  return after.status === 'allocated' ? 'allocated' : 'same'
}

function diffHeap(before: readonly HeapBlock[], after: readonly HeapBlock[]): HeapDiff[] {
  const bMap = new Map(before.map((b) => [b.addr, b]))
  const aMap = new Map(after.map((b) => [b.addr, b]))
  const addrs = [...bMap.keys(), ...[...aMap.keys()].filter((k) => !bMap.has(k))]
  return addrs.map((addr) => {
    const b = bMap.get(addr)
    const a = aMap.get(addr)
    const ref = (a ?? b) as HeapBlock
    return {
      addr,
      label: ref.label,
      sizeBytes: ref.size_bytes,
      statusBefore: b?.status ?? null,
      statusAfter: a?.status ?? null,
      change: heapChange(b, a),
    }
  })
}

function buildVisit(steps: readonly TraceStep[], stepIndex: number, visitIndex: number,
  timing: StateTiming): NodeVisit {
  const step = steps[stepIndex] as TraceStep
  // 'before': step.ram is the state before the line runs (Python settrace), so the effect shows at the next step.
  // 'after': step.ram is already the post-state (C VM), so compare against the previous step.
  const prior = timing === 'after' ? steps[stepIndex - 1] ?? step : step
  const next = timing === 'after' ? step : steps[stepIndex + 1] ?? step
  const beforeFrames = prior.ram.stack_frames
  const afterFrames = next.ram.stack_frames
  const active = innermost(beforeFrames) ?? innermost(afterFrames)
  const vars: VarDiff[] = []
  if (active) {
    const bActive = findFrame(beforeFrames, active)
    const aActive = findFrame(afterFrames, active)
    vars.push(...diffFrame(bActive, aActive, true))
  }
  // Changed variables in any other frame (e.g. a callee frame that appeared, or a caller's list mutated).
  const seen = new Set<string>()
  for (const frame of [...beforeFrames, ...afterFrames]) {
    const key = frame.frame_id + ':' + frame.fn_name
    if (seen.has(key) || (active && frame.frame_id === active.frame_id)) continue
    seen.add(key)
    vars.push(...diffFrame(findFrame(beforeFrames, frame), findFrame(afterFrames, frame), false))
  }
  return {
    visitIndex,
    stepIndex,
    beforeFrames,
    beforeHeap: prior.ram.heap_blocks,
    afterFrames,
    afterHeap: next.ram.heap_blocks,
    vars,
    heap: diffHeap(prior.ram.heap_blocks, next.ram.heap_blocks),
    cpu: step.cpu,
    operationLabel: step.operation_label,
    event: step.event,
    bytesBefore: prior.ram.current_bytes,
    bytesAfter: next.ram.current_bytes,
  }
}

function sourceFor(node: GraphNode): string {
  const code = node.code_snippet?.trim() ? node.code_snippet : node.label
  if (node.kind === 'module' || node.kind === 'class' || node.kind === 'function' || node.kind === 'external') {
    return code.split(/\r?\n/)[0] ?? ''
  }
  return code
}

/** When a trace step's RAM snapshot is taken relative to executing its line. */
export type StateTiming = 'before' | 'after'

export function buildExplodedModel(node: GraphNode, steps: readonly TraceStep[] | null | undefined,
  timing: StateTiming = 'before'): ExplodedNodeModel {
  const visits: NodeVisit[] = []
  if (steps) {
    for (let i = 0; i < steps.length; i++) {
      if (steps[i]?.node_id === node.id) visits.push(buildVisit(steps, i, visits.length, timing))
    }
  }
  return { node, access: analyzeStaticAccess(sourceFor(node)), visits, hasTrace: !!steps?.length }
}
