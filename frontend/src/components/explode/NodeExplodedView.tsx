import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { ArrowRight, ChevronLeft, ChevronRight, Crosshair, Play, X } from 'lucide-react'
import type { ExplodedNodeModel, HeapDiff, NodeVisit, VarDiff } from './types'
import './explode.css'

export interface NodeExplodedViewProps {
  model: ExplodedNodeModel
  onClose: () => void
  onJumpToStep?: (stepIndex: number) => void
  activeStepIndex?: number | null
}

type Phase = 'before' | 'after'
const STAGES = ['FETCH', 'DECODE', 'EXECUTE', 'MEMORY', 'WRITEBACK'] as const

function show(value: unknown): string {
  if (value === undefined) return '—'
  if (value === null) return 'None'
  if (typeof value === 'string') return value.length > 28 ? JSON.stringify(value.slice(0, 26) + '…') : JSON.stringify(value)
  try {
    const text = JSON.stringify(value)
    return text.length > 32 ? text.slice(0, 31) + '…' : text
  } catch {
    return String(value)
  }
}

function blockWidth(size: number): number {
  return Math.round(Math.min(160, Math.max(56, 20 + Math.log2(Math.max(2, size)) * 14)))
}

function signed(delta: number): string {
  return (delta > 0 ? '+' : delta < 0 ? '−' : '±') + Math.abs(delta) + ' B'
}

function DataFlow({ model }: { model: ExplodedNodeModel }) {
  const { reads, writes, calls, allocations } = model.access
  return <div className="xv-flow" aria-label="Data flow">
    <div className="xv-flow-side xv-flow-in">
      {reads.length ? reads.map((name) => <span key={name} className="xv-chip xv-chip-read" data-testid="xv-read">
        {name}<ArrowRight size={12} aria-hidden="true" className="xv-chip-arrow" /></span>)
        : <span className="xv-chip xv-chip-ghost">∅</span>}
    </div>
    <div className="xv-flow-core">
      <svg className="xv-flow-lines" viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true">
        <line x1="0" y1="10" x2="34" y2="10" className="xv-line-read" />
        <line x1="66" y1="10" x2="100" y2="10" className="xv-line-write" />
      </svg>
      <span className={'xv-node-pill xv-kind-' + model.node.kind}>{model.node.kind}</span>
      {(calls.length > 0 || allocations.length > 0) && <div className="xv-flow-below">
        {calls.map((name) => <span key={'c:' + name} className="xv-chip xv-chip-call" data-testid="xv-call">{name}()</span>)}
        {allocations.map((name, i) => <span key={'a:' + name + i} className="xv-chip xv-chip-alloc" data-testid="xv-alloc">
          <span className="xv-heap-icon" aria-hidden="true" />{name}</span>)}
      </div>}
    </div>
    <div className="xv-flow-side xv-flow-out">
      {writes.length ? writes.map((name) => <span key={name} className="xv-chip xv-chip-write" data-testid="xv-write">
        <ArrowRight size={12} aria-hidden="true" className="xv-chip-arrow" />{name}</span>)
        : <span className="xv-chip xv-chip-ghost">∅</span>}
    </div>
  </div>
}

function VarRow({ v, phase, refFor }: { v: VarDiff; phase: Phase; refFor: (el: HTMLElement | null) => void }) {
  const hidden = (phase === 'before' && v.change === 'added') || (phase === 'after' && v.change === 'removed')
  const value = phase === 'before' ? v.before : v.after
  const cls = ['xv-var', 'xv-var-' + v.change, hidden && 'xv-var-hidden', phase === 'after' && 'xv-var-live'].filter(Boolean).join(' ')
  return <div className={cls} ref={refFor} data-change={v.change} data-testid="xv-var">
    <span className="xv-var-name">{v.name}</span>
    <span className="xv-var-value">
      {phase === 'after' && v.change === 'changed'
        ? <span className="xv-tween"><s>{show(v.before)}</s> ⟶ <b>{show(v.after)}</b></span>
        : show(value)}
    </span>
    <span className="xv-var-type">{v.type}</span>
    {v.pointsTo && <span className="xv-var-ptr" aria-label={'points to ' + v.pointsTo}>●</span>}
  </div>
}

function HeapCell({ h, phase, refFor }: { h: HeapDiff; phase: Phase; refFor: (el: HTMLElement | null) => void }) {
  const status = phase === 'before' ? h.statusBefore : h.statusAfter
  const gone = status === null
  const tone = phase === 'after' && h.change !== 'same' ? h.change : (status ?? 'allocated')
  const cls = ['xv-block', 'xv-block-' + tone, gone && 'xv-block-gone', phase === 'after' && h.change !== 'same' && 'xv-block-changed']
    .filter(Boolean).join(' ')
  return <div className={cls} ref={refFor} style={{ width: blockWidth(h.sizeBytes) }} data-testid="xv-block" data-change={h.change}
    title={h.label}>
    <span className="xv-block-addr">{h.addr}</span>
    <span className="xv-block-size">{h.sizeBytes} B</span>
    <span className="xv-block-label">{h.label}</span>
  </div>
}

interface Arrow { key: string; d: string }

function MemoryDiagram({ visit, phase }: { visit: NodeVisit; phase: Phase }) {
  const host = useRef<HTMLDivElement>(null)
  const varEls = useRef(new Map<string, HTMLElement>())
  const blockEls = useRef(new Map<string, HTMLElement>())
  const [arrows, setArrows] = useState<Arrow[]>([])

  const frames = useMemo(() => {
    const byFrame = new Map<number, { fnName: string; vars: VarDiff[] }>()
    for (const v of visit.vars) {
      const entry = byFrame.get(v.frameId) ?? { fnName: v.fnName, vars: [] }
      entry.vars.push(v)
      byFrame.set(v.frameId, entry)
    }
    return [...byFrame.entries()].sort((a, b) => a[0] - b[0])
  }, [visit])
  const heap = useMemo(() => [...visit.heap].sort((a, b) => parseInt(a.addr, 16) - parseInt(b.addr, 16)), [visit])

  const measure = useCallback(() => {
    const root = host.current
    if (!root || typeof root.getBoundingClientRect !== 'function') return
    const base = root.getBoundingClientRect()
    if (!base.width) { setArrows([]); return }
    const next: Arrow[] = []
    for (const v of visit.vars) {
      if (!v.pointsTo) continue
      const from = varEls.current.get(v.frameId + ':' + v.name)
      const to = blockEls.current.get(v.pointsTo)
      if (!from || !to) continue
      const a = from.getBoundingClientRect()
      const b = to.getBoundingClientRect()
      if (!a.width || !b.width) continue
      const x1 = a.right - base.left
      const y1 = a.top + a.height / 2 - base.top
      const x2 = b.left + b.width / 2 - base.left
      const y2 = b.top - base.top
      const mid = (x1 + x2) / 2
      next.push({ key: v.frameId + ':' + v.name, d: `M ${x1} ${y1} C ${mid} ${y1}, ${x2} ${y1}, ${x2} ${y2}` })
    }
    setArrows(next)
  }, [visit])

  useLayoutEffect(() => {
    measure()
    if (typeof ResizeObserver === 'undefined' || !host.current) return
    const observer = new ResizeObserver(() => measure())
    observer.observe(host.current)
    return () => observer.disconnect()
  }, [measure, phase])

  const delta = visit.bytesAfter - visit.bytesBefore
  const peak = Math.max(1, visit.bytesBefore, visit.bytesAfter)
  return <div className="xv-memory" ref={host} data-phase={phase}>
    <div className="xv-stack" aria-label="Stack">
      <div className="xv-col-title">Stack</div>
      {frames.length ? frames.map(([frameId, frame]) => <div key={frameId} className="xv-frame">
        <div className="xv-frame-head">{frame.fnName}</div>
        {frame.vars.map((v) => <VarRow key={v.name} v={v} phase={phase}
          refFor={(el) => { const k = frameId + ':' + v.name; if (el) varEls.current.set(k, el); else varEls.current.delete(k) }} />)}
      </div>) : <div className="xv-frame xv-frame-empty">∅</div>}
    </div>
    <div className="xv-heap" aria-label="Heap">
      <div className="xv-col-title">Heap</div>
      <div className="xv-strip">
        {heap.length ? heap.map((h) => <HeapCell key={h.addr} h={h} phase={phase}
          refFor={(el) => { if (el) blockEls.current.set(h.addr, el); else blockEls.current.delete(h.addr) }} />)
          : <div className="xv-block xv-block-empty">∅</div>}
      </div>
      <div className="xv-gauge" aria-label="Tracked bytes">
        <div className="xv-gauge-bar"><i style={{ width: (100 * visit.bytesBefore / peak) + '%' }} className="xv-gauge-before" />
          <i style={{ width: (100 * visit.bytesAfter / peak) + '%' }} className="xv-gauge-after" /></div>
        <span className="xv-gauge-text">{visit.bytesBefore} B ⟶ {visit.bytesAfter} B
          <b className={delta > 0 ? 'xv-up' : delta < 0 ? 'xv-down' : ''}> {signed(delta)}</b></span>
      </div>
    </div>
    {arrows.length > 0 && <svg className="xv-arrows" aria-hidden="true">
      <defs><marker id="xv-arrowhead" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
        <path d="M 0 0 L 10 5 L 0 10 z" /></marker></defs>
      {arrows.map((a) => <path key={a.key} d={a.d} markerEnd="url(#xv-arrowhead)" />)}
    </svg>}
  </div>
}

function CpuStrip({ visit }: { visit: NodeVisit }) {
  const { cpu } = visit
  return <div className="xv-cpu" aria-label="CPU">
    <code className="xv-instr">{cpu.instruction || '—'}</code>
    <div className="xv-stages">{STAGES.map((stage) =>
      <span key={stage} className={'xv-stage' + (stage === cpu.stage ? ' xv-stage-on' : '')} title={stage}>{stage[0]}</span>)}</div>
    <div className="xv-flags">{(['ZF', 'LT', 'GT'] as const).map((flag) =>
      <span key={flag} className={'xv-flag' + (cpu.flags[flag] ? ' xv-flag-on' : '')}><i />{flag}</span>)}</div>
    <span className="xv-cycles">⟳ {cpu.cycle_count}</span>
  </div>
}

function GhostMemory({ model }: { model: ExplodedNodeModel }) {
  const names = model.access.writes.length ? model.access.writes : model.access.reads
  return <div className="xv-memory xv-memory-ghost" aria-label="Memory preview">
    <div className="xv-stack"><div className="xv-col-title">Stack</div>
      <div className="xv-frame">{names.length ? names.map((name) => <div key={name} className="xv-var xv-var-ghost">
        <span className="xv-var-name">{name}</span><span className="xv-var-value">?</span><span className="xv-var-type" /></div>)
        : <div className="xv-var xv-var-ghost"><span className="xv-var-value">?</span></div>}</div>
    </div>
    <div className="xv-heap"><div className="xv-col-title">Heap</div>
      <div className="xv-strip">{model.access.allocations.length
        ? model.access.allocations.map((a, i) => <div key={a + i} className="xv-block xv-block-ghost"><span className="xv-block-addr">0x????</span>
          <span className="xv-block-label">{a}</span></div>)
        : <div className="xv-block xv-block-ghost"><span className="xv-block-addr">0x????</span></div>}</div>
    </div>
  </div>
}

export function NodeExplodedView({ model, onClose, onJumpToStep, activeStepIndex }: NodeExplodedViewProps) {
  const titleId = useId()
  const closeRef = useRef<HTMLButtonElement>(null)
  const { node, visits } = model
  const initialVisit = Math.max(0, visits.findIndex((v) => v.stepIndex === activeStepIndex))
  const [visitIdx, setVisitIdx] = useState(initialVisit)
  const [phase, setPhase] = useState<Phase>('after')
  const [animating, setAnimating] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => { closeRef.current?.focus() }, [])
  useEffect(() => { setVisitIdx(Math.max(0, visits.findIndex((v) => v.stepIndex === activeStepIndex))) }, [visits, activeStepIndex])
  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.stopPropagation(); onClose() }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const visit = visits[Math.min(visitIdx, visits.length - 1)] ?? null
  const reduced = typeof window !== 'undefined' && typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches

  function animate() {
    clearTimeout(timer.current)
    setPhase('before')
    setAnimating(true)
    timer.current = setTimeout(() => { setPhase('after'); setAnimating(false) }, reduced ? 0 : 700)
  }
  function goto(index: number) {
    setVisitIdx(Math.min(Math.max(0, index), visits.length - 1))
    setPhase('after')
  }
  function backdrop(event: MouseEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget) onClose()
  }

  return <div className="xv-backdrop" onMouseDown={backdrop} data-testid="xv-backdrop">
    <div className="xv-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <header className="xv-head">
        <span className={'xv-badge xv-kind-' + node.kind}>{node.kind}</span>
        <h2 id={titleId} className="xv-title">{node.label}</h2>
        <span className="xv-loc">{node.file_path}:{node.start_line}{node.end_line > node.start_line ? '–' + node.end_line : ''}</span>
        <button ref={closeRef} type="button" className="xv-close" aria-label="Close exploded view" onClick={onClose}><X size={16} /></button>
      </header>

      <DataFlow model={model} />

      {visit ? <>
        <div className="xv-controls">
          <div className="xv-seg" role="group" aria-label="Memory phase">
            <button type="button" aria-pressed={phase === 'before'} className={phase === 'before' ? 'xv-on' : ''}
              onClick={() => setPhase('before')}>Before</button>
            <button type="button" aria-pressed={phase === 'after'} className={phase === 'after' ? 'xv-on' : ''}
              onClick={() => setPhase('after')}>After</button>
          </div>
          <button type="button" className="xv-btn" onClick={animate} disabled={animating}><Play size={13} /> Animate</button>
          {visits.length > 1 && <div className="xv-scrub" data-testid="xv-scrubber">
            <button type="button" className="xv-icon" aria-label="Previous visit" disabled={visitIdx <= 0}
              onClick={() => goto(visitIdx - 1)}><ChevronLeft size={14} /></button>
            <input type="range" min={0} max={visits.length - 1} value={visitIdx} aria-label="Visit"
              onChange={(event) => goto(Number(event.target.value))} />
            <button type="button" className="xv-icon" aria-label="Next visit" disabled={visitIdx >= visits.length - 1}
              onClick={() => goto(visitIdx + 1)}><ChevronRight size={14} /></button>
            <span className="xv-visit-count">Visit {visitIdx + 1} / {visits.length}</span>
          </div>}
          {onJumpToStep && <button type="button" className="xv-btn" onClick={() => onJumpToStep(visit.stepIndex)}>
            <Crosshair size={13} /> Jump playback here</button>}
        </div>
        <MemoryDiagram key={visit.stepIndex + ':' + phase} visit={visit} phase={phase} />
        <CpuStrip visit={visit} />
      </> : <>
        <GhostMemory model={model} />
        <p className="xv-empty">{model.hasTrace ? "This node didn't run in the current trace." : 'Run the program to see live memory for this node.'}</p>
      </>}
    </div>
  </div>
}

export default NodeExplodedView
