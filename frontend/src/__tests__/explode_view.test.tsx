import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NodeExplodedView } from '../components/explode/NodeExplodedView'
import type { ExplodedNodeModel, NodeVisit } from '../components/explode/types'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
})

const cpu = { pc_line: 5, cycle_count: 12, stage: 'EXECUTE' as const, instruction: 'ADD total, n',
  registers: {}, flags: { ZF: false, LT: true, GT: false }, line_time_us: 1 }

function visit(stepIndex: number, before: number, after: number): NodeVisit {
  return {
    visitIndex: 0, stepIndex,
    beforeFrames: [], beforeHeap: [], afterFrames: [], afterHeap: [],
    vars: [
      { name: 'total', frameId: 1, fnName: '<module>', type: 'int', before, after, change: 'changed', pointsTo: null },
      { name: 'nums', frameId: 1, fnName: '<module>', type: 'list', before: [5, 3, 8], after: [5, 3, 8], change: 'same', pointsTo: '0x2000' },
    ],
    heap: [
      { addr: '0x2000', label: 'nums (list)', sizeBytes: 88, statusBefore: 'allocated', statusAfter: 'allocated', change: 'same' },
      { addr: '0x2058', label: 'buf', sizeBytes: 32, statusBefore: null, statusAfter: 'allocated', change: 'allocated' },
    ],
    cpu, operationLabel: 'total += n', event: 'line', bytesBefore: 88, bytesAfter: 120,
  }
}

function model(visits: NodeVisit[], hasTrace = true): ExplodedNodeModel {
  return {
    node: { id: 'main.py:L5:statement', label: 'total += n', kind: 'statement', file_path: 'main.py', start_line: 5,
      end_line: 5, parent_id: null, group_id: null, complexity: 1, summary: '', code_snippet: 'total += n' },
    access: { reads: ['total', 'n'], writes: ['total'], calls: [], allocations: [] },
    visits: visits.map((v, i) => ({ ...v, visitIndex: i })),
    hasTrace,
  }
}

function render(m: ExplodedNodeModel, props: Partial<Parameters<typeof NodeExplodedView>[0]> = {}) {
  const onClose = vi.fn()
  const onJumpToStep = vi.fn()
  act(() => root.render(<NodeExplodedView model={m} onClose={onClose} onJumpToStep={onJumpToStep} {...props} />))
  return { onClose, onJumpToStep }
}

const all = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)]

describe('NodeExplodedView', () => {
  it('shows reads flowing in and writes flowing out', () => {
    render(model([visit(3, 5, 13)]))
    expect(all('[data-testid="xv-read"]').map((el) => el.textContent)).toEqual(['total', 'n'])
    expect(all('[data-testid="xv-write"]').map((el) => el.textContent)).toEqual(['total'])
    expect(container.querySelector('[role="dialog"]')?.getAttribute('aria-modal')).toBe('true')
  })

  it('shows a changed variable as old ⟶ new and highlights new heap blocks', () => {
    render(model([visit(3, 5, 13)]))
    const changed = all('[data-testid="xv-var"]').find((el) => el.dataset.change === 'changed')
    expect(changed?.textContent).toContain('5 ⟶ 13')
    expect(changed?.className).toContain('xv-var-changed')
    const added = all('[data-testid="xv-block"]').find((el) => el.dataset.change === 'allocated')
    expect(added?.className).toContain('xv-block-allocated')
    expect(container.textContent).toContain('+32 B')
  })

  it('Before phase hides the new block and shows the old value', () => {
    render(model([visit(3, 5, 13)]))
    const before = all('button').find((b) => b.textContent === 'Before')!
    act(() => before.click())
    const changed = all('[data-testid="xv-var"]').find((el) => el.dataset.change === 'changed')
    expect(changed?.textContent).not.toContain('⟶')
    expect(all('[data-testid="xv-block"]').find((el) => el.dataset.change === 'allocated')?.className).toContain('xv-block-gone')
  })

  it('scrubs visits and jumps playback to the selected visit step', () => {
    const { onJumpToStep } = render(model([visit(3, 5, 13), visit(9, 13, 21)]))
    expect(container.querySelector('[data-testid="xv-scrubber"]')).not.toBeNull()
    expect(container.textContent).toContain('Visit 1 / 2')
    act(() => all('button').find((b) => b.getAttribute('aria-label') === 'Next visit')!.click())
    expect(container.textContent).toContain('Visit 2 / 2')
    expect(container.textContent).toContain('13 ⟶ 21')
    act(() => all('button').find((b) => b.textContent?.includes('Jump playback here'))!.click())
    expect(onJumpToStep).toHaveBeenCalledWith(9)
  })

  it('opens on the visit matching the active playback step', () => {
    render(model([visit(3, 5, 13), visit(9, 13, 21)]), { activeStepIndex: 9 })
    expect(container.textContent).toContain('Visit 2 / 2')
  })

  it('has no scrubber for a single visit', () => {
    render(model([visit(3, 5, 13)]))
    expect(container.querySelector('[data-testid="xv-scrubber"]')).toBeNull()
  })

  it('closes on Escape, backdrop click, and the close button, and focuses close on open', () => {
    const { onClose } = render(model([visit(3, 5, 13)]))
    const close = container.querySelector<HTMLButtonElement>('button[aria-label="Close exploded view"]')!
    expect(document.activeElement).toBe(close)
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(onClose).toHaveBeenCalledTimes(1)
    const backdrop = container.querySelector<HTMLElement>('[data-testid="xv-backdrop"]')!
    act(() => { backdrop.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    expect(onClose).toHaveBeenCalledTimes(2)
    act(() => close.click())
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('shows the empty states when the node has no visits', () => {
    render(model([], false))
    expect(container.textContent).toContain('Run the program to see live memory for this node.')
    expect(all('.xv-var-ghost').length).toBe(1)
    act(() => root.render(<NodeExplodedView model={model([], true)} onClose={() => {}} />))
    expect(container.textContent).toContain("This node didn't run in the current trace.")
  })
})
