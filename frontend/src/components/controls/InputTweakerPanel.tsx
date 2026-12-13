import { useEffect, useMemo, useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import type { Preset } from '../../api/contracts'
import { runUnavailable, selectActiveStep, useWorkspaceStore } from '../../store/useWorkspaceStore'
import { autoRunUnavailable, createInputScheduler } from './inputs/autoRun'
import { parseInputs, structuredInputs, toStructured, validateInputs } from './inputs/inputValidation'
import { SchemaField } from './inputs/SchemaField'

type Transport = 'rest' | 'stream'
type Draft = { mode: 'interactive'; values: Record<string, unknown> } | { mode: 'json'; text: string }
const operationLabels: Record<string, string> = {
  push: 'Add to stack (push)', pop: 'Remove from stack (pop)',
  enqueue: 'Add to queue (enqueue)', dequeue: 'Remove from queue (dequeue)',
  malloc: 'Allocate memory (malloc)', calloc: 'Allocate and initialize (calloc)',
  realloc: 'Resize memory (realloc)', free: 'Release memory (free)',
}
const sortingLabels: Record<string, string> = { both: 'Both algorithms', bubble: 'Bubble Sort', quick: 'Quick Sort' }
const orderLabels: Record<string, string> = {
  tok_alice_pro: 'Alice · Pro (demo)', tok_bob_std: 'Bob · Standard (demo)',
  'SKU-402': 'Product 402 (SKU-402)', 'SKU-101': 'Product 101 (SKU-101)', 'SKU-999': 'Product 999 (SKU-999)',
}

export function InputTweakerPanel({ transport = 'rest', learning = false }: { transport?: Transport; learning?: boolean }) {
  const preset = useWorkspaceStore((state) => state.preset)
  const pending = useWorkspaceStore((state) => state.inputDraftPending)
  return <details className="input-lab">
    <summary><SlidersHorizontal size={15} aria-hidden="true" /> <span>{learning ? 'Try Your Inputs' : 'Input Lab'}</span>
      <small>{pending ? 'Unapplied inputs' : preset?.input_schema.executable === false ? 'Analysis only' : preset?.title ?? 'Awaiting preset'}</small>
    </summary>
    {preset ? preset.input_schema.executable === false
      ? <div className="lab-analysis">
        <h3>Explore the source and architecture</h3>
        <p>{preset.description}</p>
        <ul>{preset.files.map((file) => <li key={file.path}><code>{file.path}</code></li>)}</ul>
        <p>Use the graph and source inspector to explore dependencies and the impact of a change.</p>
      </div>
      : <PresetInputs key={preset.id} preset={preset} transport={transport} learning={learning} />
      : <p>Load a preset to view and edit its inputs.</p>}
  </details>
}

function Lesson({ preset }: { preset: Preset }) {
  switch (preset.id) {
    case 'binary-search-lab': return <p className="lab-hint">Search a sorted array. Repeated values can return any matching index.</p>
    case 'stack-queue-sim': return <p className="lab-hint">Stacks remove the last item added (LIFO). Queues remove the first (FIFO). Try removing items from an empty structure.</p>
    case 'c-dynamic-memory': return <p className="lab-hint">Simulated C heap and CPU model. The 4,096-byte virtual heap aligns blocks to 8 bytes. malloc reserves bytes, calloc initializes elements to zero, realloc resizes a block, and free releases it. Oversized requests can demonstrate allocation failure.</p>
    case 'sorting-bottleneck': return <p className="lab-hint">Try unsorted values with either algorithm or both. A trace records up to 400 steps.</p>
    case 'order-transaction-app': return <p className="lab-hint">Choose a demo customer and product, then enter the quantity and an optional coupon. The tokens are built-in demonstration values.</p>
    default: return null
  }
}

function StackSnapshot() {
  const step = useWorkspaceStore(selectActiveStep)
  const frames = step?.ram.stack_frames
  return <div className="lab-snapshot"><strong>Recorded at the selected step</strong>
    {['stack', 'queue'].map((name) => {
      const snapshot = frames?.find((frame) => frame.variables[name] !== undefined)?.variables[name]?.value
      return <span key={name}>{name === 'stack' ? 'Stack' : 'Queue'} <code>
        {Array.isArray(snapshot) ? JSON.stringify(snapshot) : typeof snapshot === 'string' && snapshot.startsWith('deque(')
          ? snapshot : 'Unavailable'}
      </code></span>
    })}
  </div>
}

// The published health schema does not attest to fail-closed execution or cancellation.
function autoRunVerified(): boolean { return false }

function PresetInputs({ preset, transport, learning }: { preset: Preset; transport: Transport; learning: boolean }) {
  const inputs = useWorkspaceStore((state) => state.inputs)
  const setPending = useWorkspaceStore((state) => state.setInputDraftPending)
  const applyInputDraft = useWorkspaceStore((state) => state.applyInputDraft)
  const resetInputs = useWorkspaceStore((state) => state.resetInputs)
  const [mode, setMode] = useState<Draft['mode']>('interactive')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [feedback, setFeedback] = useState('')
  const [auto, setAuto] = useState(false)
  const safeAuto = autoRunVerified()
  const enabledAuto = safeAuto && auto
  const scheduler = useMemo(() => createInputScheduler({
    eligible: (revision) => {
      const state = useWorkspaceStore.getState()
      return enabledAuto && state.workspaceRevision === revision && state.preset?.id === preset.id &&
        !state.running && !state.analyzing && !state.analysisPending && !runUnavailable(state)
    },
    execute: async () => {
      const { run } = useWorkspaceStore.getState()
      await run(transport)
      return !!useWorkspaceStore.getState().trace
    },
  }), [enabledAuto, preset.id, transport])
  useEffect(() => () => scheduler.cancel(), [scheduler])

  const structured = draft?.mode === 'interactive' ? draft.values : toStructured(preset, inputs)
  const raw = draft?.mode === 'json' ? draft.text : JSON.stringify(inputs, null, 2)
  const rawValue = mode === 'json' ? parseInputs(raw) : undefined
  const validation = mode === 'interactive' ? structuredInputs(preset, structured) : rawValue === undefined
    ? { inputs: null, errors: { '': 'Enter valid JSON.' } as Record<string, string> }
    : validateInputs(preset, rawValue)

  function update(next: Draft) {
    scheduler.cancel()
    setPending(preset.id, true)
    setDraft(next)
    setFeedback('')
  }

  function changeMode(next: Draft['mode']) {
    if (next === mode) return
    if (draft && !validation.inputs) {
      setFeedback('Correct the errors or discard the draft before switching.')
      return
    }
    if (draft && validation.inputs) {
      setDraft(next === 'json'
        ? { mode: next, text: JSON.stringify(validation.inputs, null, 2) }
        : { mode: next, values: toStructured(preset, validation.inputs) })
    }
    setMode(next)
    setFeedback('')
  }

  return <form className="lab-form" onSubmit={(event) => {
    event.preventDefault()
    if (!draft || !validation.inputs) return
    const before = useWorkspaceStore.getState().workspaceRevision
    const result = applyInputDraft(preset.id, validation.inputs)
    if (!result.inputs) return
    setDraft(null)
    setFeedback('Inputs applied.')
    const after = useWorkspaceStore.getState().workspaceRevision
    if (before !== after) scheduler.schedule(after)
  }}>
    <div className="lab-scroll" tabIndex={0} role="region" aria-label="Input controls">
      <div className="lab-intro" hidden={learning}>
        <p><strong>{preset.category}</strong> · {preset.language.toUpperCase()} · Executable preset</p>
        <p>{preset.description}</p>
        <Lesson preset={preset} />
      </div>
      <div className="lab-mode" hidden={learning && mode === 'interactive'} role="group" aria-label="Input editing mode">
        <button type="button" className="button" aria-pressed={mode === 'interactive'} onClick={() => changeMode('interactive')}>Interactive controls</button>
        <button type="button" className="button" aria-pressed={mode === 'json'} onClick={() => changeMode('json')}>Advanced JSON</button>
      </div>
      {mode === 'interactive' ? <div className="lab-fields">
        {preset.input_schema.fields.map((field) => <SchemaField key={field.name} field={field}
          value={structured[field.name]} error={validation.errors[field.name]} sortingTools={preset.id === 'sorting-bottleneck'}
          optionLabels={preset.id === 'order-transaction-app' ? orderLabels : learning ? { ...operationLabels, ...sortingLabels } : undefined}
          onChange={(value) => update({ mode: 'interactive', values: { ...structured, [field.name]: value } })} />)}
      </div> : <>
        <label>Preset inputs (JSON)
          <textarea spellCheck={false} rows={6} value={raw} aria-invalid={!validation.inputs}
            onChange={(event) => update({ mode: 'json', text: event.target.value })} />
        </label>
        <div className="input-actions">
          <button type="button" className="button" disabled={rawValue === undefined}
            onClick={() => update({ mode: 'json', text: JSON.stringify(rawValue, null, 2) })}>Format JSON</button>
          <button type="button" className="button"
            onClick={() => setFeedback(validation.inputs ? 'JSON matches the input schema.' : 'Correct the JSON errors shown below.')}>Validate JSON</button>
        </div>
        {Object.entries(validation.errors).filter(([name]) => name !== '').map(([name, error]) =>
          <p className="lab-error" role="alert" key={name}>{name}: {error}</p>)}
      </>}
      {validation.errors[''] && <p className="lab-error" role="alert">{validation.errors['']}</p>}
      {preset.id === 'stack-queue-sim' && <StackSnapshot />}
    </div>
    <div className="lab-footer">
      <div className="input-actions">
        <button className="button lab-apply" type="submit" disabled={!draft || !validation.inputs}>Apply inputs</button>
        {draft && <button type="button" className="button" onClick={() => {
          scheduler.cancel()
          setPending(preset.id, false)
          setDraft(null)
          setFeedback('Draft discarded.')
        }}>Discard draft</button>}
        <button type="button" className="button" onClick={() => {
          scheduler.cancel()
          resetInputs()
          setDraft(null)
          setFeedback('Preset defaults restored.')
        }}>Reset defaults</button>
      </div>
      <div className="lab-mode-execution" hidden={learning}>
        <label className="lab-check"><input type="checkbox" aria-label="Auto-run" checked={enabledAuto} disabled={!safeAuto}
          onChange={(event) => setAuto(event.target.checked)} /> Auto-run</label>
        <span>{safeAuto ? 'Runs after valid inputs are applied.' : autoRunUnavailable}</span>
      </div>
      <div className="lab-feedback" role="status">{feedback || (draft ? 'Apply or discard the draft before running.' : '')}</div>
    </div>
  </form>
}
