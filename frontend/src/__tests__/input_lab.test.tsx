import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App'
import { api } from '../api/client'
import type { InputFieldSchema, Preset } from '../api/contracts'
import { InputTweakerPanel } from '../components/controls/InputTweakerPanel'
import { createInputScheduler } from '../components/controls/inputs/autoRun'
import { structuredInputs, validateInputs } from '../components/controls/inputs/inputValidation'
import { buildExecutionRequest, useWorkspaceStore } from '../store/useWorkspaceStore'
import { graph, health } from './fixtures'
import { lab, labs } from './input_lab_fixtures'

const store = useWorkspaceStore.getState
const binary = lab('binary-search-lab')
const stack = lab('stack-queue-sim')
const heap = lab('c-dynamic-memory')
const sorting = lab('sorting-bottleneck')
const order = lab('order-transaction-app')
const enterprise = lab('enterprise-multilang')

describe('published Input Lab contracts', () => {
  it.each(labs)('accepts unchanged published defaults for $id', (preset) => {
    expect(validateInputs(preset, preset.default_inputs)).toEqual({ errors: {}, inputs: preset.default_inputs })
  })

  it('accepts empty, repeated, negative and absent-target binary inputs and preserves extra JSON keys', () => {
    const draft = { arr: ['-5', '2', '2'], key: '99', extra: { flag: false, values: [1, null] } }
    expect(structuredInputs(binary, draft).inputs).toEqual({ ...draft, arr: [-5, 2, 2], key: 99 })
    expect(validateInputs(binary, { arr: [], key: 0 }).inputs).toEqual({ arr: [], key: 0 })
    expect(validateInputs(binary, { arr: [1, 0], key: 101 }).errors).toHaveProperty('arr')
    expect(validateInputs(binary, { arr: [1, 0], key: 101 }).errors).toHaveProperty('key')
    expect(validateInputs(binary, { arr: [1.2], key: -1 }).inputs).toBeNull()
    expect(structuredInputs(binary, { arr: ['9007199254740993'], key: '' }).inputs).toBeNull()
  })

  it('accepts underflow and backend string values, with exact op[:value] serialization', () => {
    const ops = ['pop', 'dequeue', 'push:-10', 'enqueue:hello: world', 'push:+4']
    expect(validateInputs(stack, { ops }).inputs).toEqual({ ops })
    for (const op of ['push:', 'enqueue', 'walk:1', 'pop:1', 'push:--2']) {
      expect(validateInputs(stack, { ops: [op] }).errors).toHaveProperty('ops')
    }
  })

  it('validates heap parameters and preserves virtual-heap failure demonstrations', () => {
    const draft = [
      { op: 'malloc', id: 'p1', bytes: '8192' }, { op: 'calloc', id: 'p2', count: '4', elem_bytes: '8' },
      { op: 'realloc', id: 'missing', bytes: '16' }, { op: 'free', id: 'missing' }, { op: 'free', id: 'missing' },
    ]
    expect(structuredInputs(heap, { heap_ops: draft }).inputs).toEqual({ heap_ops: [
      { ...draft[0], bytes: 8192 }, { ...draft[1], count: 4, elem_bytes: 8 }, { ...draft[2], bytes: 16 }, draft[3], draft[4],
    ] })
    for (const op of [{ op: 'free', id: '' }, { op: 'calloc', id: 'p', count: 1 }, { op: 'malloc', id: 'p', bytes: 2.5 }]) {
      expect(validateInputs(heap, { heap_ops: [op] }).errors).toHaveProperty('heap_ops')
    }
  })

  it('preserves sorting ordering, option values and order coupon text with exact boundaries', () => {
    const arr = [2, 5, 1]
    for (const algorithm of ['both', 'bubble', 'quick']) {
      expect(validateInputs(sorting, { arr, algorithm }).inputs).toEqual({ arr, algorithm })
    }
    expect(validateInputs(sorting, { arr, algorithm: 'insertion' }).inputs).toBeNull()
    const customer = { user_token: 'tok_bob_std', item_id: 'SKU-999', qty: 100, coupon: '  ' }
    expect(validateInputs(order, customer).inputs).toEqual(customer)
    expect(validateInputs(order, { ...customer, qty: 1, coupon: '' }).inputs).not.toBeNull()
    for (const qty of [0, 101, 2.2, '2']) expect(validateInputs(order, { ...customer, qty }).inputs).toBeNull()
    expect(validateInputs(order, { ...customer, item_id: 'invalid' }).inputs).toBeNull()
  })

  it('rejects unknown widgets and invalid roots and protects the preset identity at apply time', () => {
    const invalid: InputFieldSchema = { name: 'new', label: 'New', widget: 'unknown' as InputFieldSchema['widget'] }
    expect(validateInputs({ ...binary, input_schema: { ...binary.input_schema, fields: [invalid] } }, { new: 4 }).errors)
      .toEqual({ new: 'Unsupported input widget.' })
    expect(validateInputs(binary, null).inputs).toBeNull()
    expect(validateInputs(binary, { ...binary.default_inputs, extra: { n: Infinity } }).inputs).toBeNull()
    useWorkspaceStore.setState({ preset: binary, inputs: binary.default_inputs })
    expect(store().applyInputDraft(stack.id, { ops: [] }).inputs).toBeNull()
    expect(store().inputs).toEqual(binary.default_inputs)
    store().reset()
  })
})

describe('Input Lab controls', () => {
  let container: HTMLDivElement
  let root: Root
  function button(label: string) {
    const result = [...container.querySelectorAll('button')].find((element) =>
      element.textContent?.trim() === label || element.getAttribute('aria-label') === label)
    if (!result) throw new Error('Missing button: ' + label)
    return result
  }
  function field(label: string) {
    const control = container.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('[aria-label="' + label + '"]') ??
      [...container.querySelectorAll('label')].find((element) => element.firstChild?.textContent?.trim() === label)?.control
    if (!(control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement)) {
      throw new Error('Missing field: ' + label)
    }
    return control
  }
  const click = async (label: string) => act(async () => button(label).click())

  async function change(label: string, value: string) {
    const control = field(label)
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), 'value')?.set?.call(control, value)
      control.dispatchEvent(new Event(control instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
    })
  }

  async function render(preset: Preset, app = false) {
    vi.spyOn(api, 'ping').mockResolvedValue(health)
    vi.spyOn(api, 'presets').mockResolvedValue(labs)
    vi.spyOn(api, 'analyze').mockResolvedValue({ ...graph, nodes: [], edges: [] })
    await act(async () => {
      useWorkspaceStore.setState({ preset, inputs: structuredClone(preset.default_inputs), health, presets: labs })
      root.render(app ? <App /> : <InputTweakerPanel />)
    })
  }

  beforeEach(() => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
    store().reset()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
    vi.restoreAllMocks()
  })

  it('edits and sorts the binary array explicitly, guards Run while incomplete, and serializes exact values', async () => {
    const execute = vi.spyOn(api, 'execute')
    await render(binary)
    await change('Comma-separated values', '5,2,2,-2')
    expect(button('Apply inputs').disabled).toBe(true)
    expect(container.textContent).toContain('non-decreasing')
    await act(async () => store().run())
    expect(execute).not.toHaveBeenCalled()
    await click('Sort array')
    await click('Add element')
    expect(button('Apply inputs').disabled).toBe(true)
    await change('Sorted Array element 4', '12')
    await click('Remove element 1')
    await change('Target Key', '101')
    expect(button('Apply inputs').disabled).toBe(true)
    await change('Target Key slider', '99')
    await click('Apply inputs')
    expect(buildExecutionRequest(store())?.inputs).toEqual({ arr: [-2, 2, 5, 12], key: 99 })
    await click('Reset defaults')
    expect(store().inputs).toEqual(binary.default_inputs)
  })

  it('edits, moves and removes stack operations before applying', async () => {
    await render(stack)
    await change('New stack or queue operation', 'enqueue')
    await click('Add operation')
    expect(button('Apply inputs').disabled).toBe(true)
    await change('Operation 7 value', 'hello:friend')
    await click('Move operation 7 up')
    await click('Remove operation 1')
    await click('Apply inputs')
    expect(store().inputs.ops).toEqual(['push:25', 'pop', 'enqueue:7', 'enqueue:14', 'enqueue:hello:friend', 'dequeue'])
    expect(container.textContent).toContain('Unavailable')
  })

  it('edits heap IDs, switches parameters when the operation changes, and preserves sequence', async () => {
    await render(heap)
    await change('Operation 1 action', 'calloc')
    await change('Operation 1 count', '2')
    await change('Operation 1 element bytes', '12')
    await change('Operation 1 allocation ID', 'p0')
    await click('Move operation 1 down')
    await click('Apply inputs')
    const ops = store().inputs.heap_ops as unknown[]
    expect(ops.slice(0, 2)).toEqual([{ op: 'malloc', id: 'p2', bytes: 128 }, { op: 'calloc', id: 'p0', count: 2, elem_bytes: 12 }])
  })

  it('changes sorting and order fields through the published options', async () => {
    await render(sorting)
    await change('Algorithm Mode', 'quick')
    await click('Apply inputs')
    expect(buildExecutionRequest(store())?.inputs).toEqual({ arr: sorting.default_inputs.arr, algorithm: 'quick' })
    await render(order)
    await change('Auth Token', 'tok_bob_std')
    await change('Item SKU', 'SKU-101')
    await change('Quantity', '1')
    await change('Coupon Code', '')
    await click('Apply inputs')
    expect(buildExecutionRequest(store())?.inputs).toEqual({ user_token: 'tok_bob_std', item_id: 'SKU-101', qty: 1, coupon: '' })
  })

  it('generates and reverses sorting values without applying or running automatically', async () => {
    await render(sorting)
    const execute = vi.spyOn(api, 'execute')
    await click('Generate eight values')
    expect(store().inputs).toEqual(sorting.default_inputs)
    expect(store().inputDraftPending).toBe(true)
    const sample = Array.from({ length: 8 }, (_, index) => Number(field('Unsorted Array element ' + index).value))
    expect(sample.every((number) => Number.isInteger(number) && number >= 1 && number <= 99)).toBe(true)
    await click('Reverse values')
    await click('Apply inputs')
    expect(store().inputs.arr).toEqual([...sample].reverse())
    expect(execute).not.toHaveBeenCalled()
  })

  it('keeps raw and interactive drafts in sync including extra keys and rejects malformed JSON', async () => {
    await render(binary)
    await click('Advanced JSON')
    await change('Preset inputs (JSON)', '{')
    expect(button('Apply inputs').disabled).toBe(true)
    await click('Interactive controls')
    expect(container.textContent).toContain('Correct the errors or discard')
    await change('Preset inputs (JSON)', '{"arr":[2,2],"key":2,"extension":{"keep":false}}')
    await click('Format JSON')
    await click('Validate JSON')
    expect(container.textContent).toContain('JSON matches')
    await click('Interactive controls')
    await change('Target Key', '3')
    await click('Apply inputs')
    expect(store().inputs).toEqual({ arr: [2, 2], key: 3, extension: { keep: false } })
    await click('Advanced JSON')
    await click('Reset defaults')
    expect(JSON.parse(field('Preset inputs (JSON)').value)).toEqual(binary.default_inputs)
  })

  it('renders generic decimal, boolean, string and JSON controls without descriptions', async () => {
    const generic: Preset = { ...binary, id: 'future-lab',
      default_inputs: { precision: 0.5, enabled: false, text: 'initial', payload: 'raw string' },
      input_schema: { ...binary.input_schema, fields: [
        { name: 'precision', label: 'Precision', widget: 'number', step: 0.25 },
        { name: 'enabled', label: 'Enabled', widget: 'boolean' },
        { name: 'text', label: 'Text', widget: 'string' },
        { name: 'payload', label: 'Payload', widget: 'json' },
      ] } }
    await render(generic)
    await act(async () => field('Enabled').click())
    await change('Precision', '1.25')
    await change('Text', '  ')
    await change('Payload', '[]')
    await click('Apply inputs')
    expect(store().inputs).toEqual({ precision: 1.25, enabled: true, text: '  ', payload: [] })
  })

  it('confirms dirty preset switches and hides unsupported execution for enterprise files', async () => {
    localStorage.removeItem('vector-mode')
    const execute = vi.spyOn(api, 'execute')
    await render(binary, true)
    await change('Target Key', '20')
    await click('Advanced')
    expect(store().inputDraftPending).toBe(true)
    await change('Preset', enterprise.id)
    expect(store().preset?.id).toBe(binary.id)
    expect(button('Run Code').disabled).toBe(true)
    await click('Stay here')
    expect(store().inputDraftPending).toBe(true)
    await change('Preset', enterprise.id)
    await click('Discard and switch')
    expect(store().preset?.id).toBe(enterprise.id)
    expect(store().inputDraftPending).toBe(false)
    expect(container.textContent).toContain('matrix.f90')
    expect(container.querySelector('.lesson-run .run-button')).toBeNull()
    await act(async () => store().run('stream'))
    expect(execute).not.toHaveBeenCalled()
  })

  it('leaves auto-run visibly disabled for the published health schema', async () => {
    await render(binary)
    const auto = field('Auto-run')
    expect(auto.hasAttribute('disabled')).toBe(true)
    expect(container.textContent).toContain('verified sandbox isolation')
  })
})

describe('automatic scheduling under a synthetic verified policy', () => {
  afterEach(() => vi.useRealTimers())

  it('debounces edits, serializes confirmed workers and checks the latest eligible revision', async () => {
    vi.useFakeTimers()
    let finish: (confirmed: boolean) => void = () => {}
    const execute = vi.fn().mockImplementationOnce(() => new Promise<boolean>((resolve) => { finish = resolve }))
      .mockResolvedValue(true)
    let revision = 1
    const eligible = vi.fn((candidate: number) => candidate === revision)
    const scheduler = createInputScheduler({ eligible, execute })
    scheduler.schedule(1)
    await vi.advanceTimersByTimeAsync(300)
    revision = 2
    scheduler.schedule(2)
    await vi.advanceTimersByTimeAsync(499)
    expect(execute).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(execute).toHaveBeenCalledTimes(1)
    revision = 3
    scheduler.schedule(3)
    await vi.advanceTimersByTimeAsync(2000)
    expect(execute).toHaveBeenCalledTimes(1)
    finish(true)
    await vi.advanceTimersByTimeAsync(500)
    expect(execute).toHaveBeenCalledTimes(2)
    expect(eligible).toHaveBeenLastCalledWith(3)
  })

  it('suppresses queued work after uncertain completion and cancels timers on reset or unmount', async () => {
    vi.useFakeTimers()
    let finish: (confirmed: boolean) => void = () => {}
    const execute = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve }))
    const scheduler = createInputScheduler({ eligible: () => true, execute })
    scheduler.schedule(1)
    scheduler.cancel()
    await vi.advanceTimersByTimeAsync(500)
    expect(execute).not.toHaveBeenCalled()
    scheduler.schedule(2)
    await vi.advanceTimersByTimeAsync(500)
    scheduler.schedule(3)
    finish(false)
    await vi.advanceTimersByTimeAsync(1000)
    scheduler.schedule(4)
    await vi.advanceTimersByTimeAsync(1000)
    expect(execute).toHaveBeenCalledTimes(1)
  })
})
