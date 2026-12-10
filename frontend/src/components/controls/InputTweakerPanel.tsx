import { useId, useState } from 'react'
import { Plus, SlidersHorizontal, Trash2 } from 'lucide-react'
import type { HeapOp, InputFieldSchema, Preset } from '../../api/client'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'

export function InputTweakerPanel() {
  const preset = useWorkspaceStore((state) => state.preset)
  const title = useId()
  const disclosure = (
    <>
      <SlidersHorizontal size={15} aria-hidden="true" /> <span id={title}>Input Lab</span>
      {!preset && <small>Awaiting preset</small>}
    </>
  )

  return (
    <details className="input-lab">
      <summary>{disclosure}</summary>
      {preset ? <PresetInputs key={preset.id} preset={preset} /> : <p>Load a preset to view and edit its inputs.</p>}
    </details>
  )
}

function PresetInputs({ preset }: { preset: Preset }) {
  const inputs = useWorkspaceStore((state) => state.inputs)
  const running = useWorkspaceStore((state) => state.running)
  const [rawText, setRawText] = useState(() => JSON.stringify(inputs, null, 2))
  const [statusMsg, setStatusMsg] = useState<string | null>(null)

  const updateInputs = (next: Record<string, unknown>, message?: string) => {
    useWorkspaceStore.setState({ inputs: next, error: null })
    setRawText(JSON.stringify(next, null, 2))
    if (message) setStatusMsg(message)
  }

  if (!preset.input_schema.executable) {
    return (
      <div className="input-lab-body">
        <p>{preset.description}</p>
        <p className="input-note">Analysis-only preset ({preset.language.toUpperCase()}) — inspect the multi-language Skill Tree above or export to SVG/PNG/HTML.</p>
      </div>
    )
  }

  return (
    <div className="input-lab-body">
      <p>{preset.description}</p>
      {preset.input_schema.fields.length > 0 && (
        <div className="input-fields">
          {preset.input_schema.fields.map((field) => (
            <SchemaFieldControl
              key={field.name}
              field={field}
              value={inputs[field.name]}
              disabled={running}
              onChange={(val) => updateInputs({ ...inputs, [field.name]: val }, `Updated ${field.label}`)}
            />
          ))}
        </div>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault()
          const field = event.currentTarget.elements.namedItem('inputs')
          if (!(field instanceof HTMLTextAreaElement)) return
          try {
            const value: unknown = JSON.parse(field.value)
            if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error()
            updateInputs(value as Record<string, unknown>, 'Applied JSON inputs')
            field.setCustomValidity('')
          } catch {
            field.setCustomValidity('Enter a valid JSON object.')
            field.reportValidity()
          }
        }}
      >
        <label>
          Preset inputs (JSON)
          <textarea
            name="inputs"
            rows={4}
            spellCheck={false}
            value={rawText}
            onChange={(event) => {
              event.target.setCustomValidity('')
              setRawText(event.target.value)
              setStatusMsg(null)
            }}
          />
        </label>
        <div className="input-actions">
          <button className="button" type="submit" disabled={running}>
            Apply inputs
          </button>
          <button
            className="button"
            type="button"
            disabled={running}
            onClick={() => updateInputs(preset.default_inputs, 'Reset to defaults')}
          >
            Reset defaults
          </button>
          {statusMsg && <small>{statusMsg}</small>}
        </div>
      </form>
    </div>
  )
}

function SchemaFieldControl({
  field,
  value,
  disabled,
  onChange,
}: {
  field: InputFieldSchema
  value: unknown
  disabled: boolean
  onChange: (next: unknown) => void
}) {
  const [draftNum, setDraftNum] = useState('42')
  const [sqVal, setSqVal] = useState('33')
  const [heapId, setHeapId] = useState('p5')
  const [heapBytes, setHeapBytes] = useState('64')

  if (field.widget === 'number_array') {
    const items = Array.isArray(value) ? value.map(Number).filter((n) => !Number.isNaN(n)) : []
    return (
      <div className="schema-field">
        <span className="schema-label">{field.label}</span>
        <div className="chip-row">
          {items.map((num, idx) => (
            <span className="chip" key={`${idx}-${num}`}>
              <span>{num}</span>
              <button
                type="button"
                aria-label={`Remove ${num}`}
                disabled={disabled}
                onClick={() => onChange(items.filter((_, i) => i !== idx))}
              >
                <Trash2 size={11} />
              </button>
            </span>
          ))}
        </div>
        <div className="inline-add">
          <input
            type="number"
            aria-label={`Add number to ${field.label}`}
            value={draftNum}
            disabled={disabled}
            onChange={(e) => setDraftNum(e.target.value)}
          />
          <button
            type="button"
            className="button"
            disabled={disabled}
            onClick={() => {
              const parsed = Number(draftNum)
              if (!Number.isNaN(parsed)) onChange([...items, parsed])
            }}
          >
            <Plus size={13} /> Add
          </button>
        </div>
      </div>
    )
  }

  if (field.widget === 'number_slider') {
    const num = typeof value === 'number' ? value : Number(field.min ?? 0)
    return (
      <label className="schema-field">
        <span className="schema-label">
          {field.label}: <strong className="mono">{num}</strong>
        </span>
        <input
          type="range"
          min={field.min ?? 0}
          max={field.max ?? 100}
          step={field.step ?? 1}
          value={num}
          disabled={disabled}
          onChange={(e) => onChange(Number(e.target.value))}
        />
      </label>
    )
  }

  if (field.widget === 'stack_queue_ops') {
    const ops = Array.isArray(value) ? value.map(String) : []
    return (
      <div className="schema-field">
        <span className="schema-label">{field.label}</span>
        <div className="chip-row">
          {ops.map((op, idx) => (
            <span className="chip" key={`${idx}-${op}`}>
              <span>{op}</span>
              <button
                type="button"
                aria-label={`Remove ${op}`}
                disabled={disabled}
                onClick={() => onChange(ops.filter((_, i) => i !== idx))}
              >
                <Trash2 size={11} />
              </button>
            </span>
          ))}
        </div>
        <div className="inline-add">
          <input
            type="text"
            aria-label="Stack or queue value"
            value={sqVal}
            disabled={disabled}
            onChange={(e) => setSqVal(e.target.value)}
          />
          <button type="button" className="button" disabled={disabled} onClick={() => onChange([...ops, `push:${sqVal || '0'}`])}>
            Push
          </button>
          <button type="button" className="button" disabled={disabled} onClick={() => onChange([...ops, 'pop'])}>
            Pop
          </button>
          <button type="button" className="button" disabled={disabled} onClick={() => onChange([...ops, `enqueue:${sqVal || '0'}`])}>
            Enqueue
          </button>
          <button type="button" className="button" disabled={disabled} onClick={() => onChange([...ops, 'dequeue'])}>
            Dequeue
          </button>
        </div>
      </div>
    )
  }

  if (field.widget === 'heap_ops') {
    const ops = Array.isArray(value) ? (value as HeapOp[]) : []
    const safeBytes = Math.max(8, Number(heapBytes) || 64)
    const safeId = heapId.trim() || 'p5'
    return (
      <div className="schema-field">
        <span className="schema-label">{field.label}</span>
        <div className="chip-row">
          {ops.map((op, idx) => (
            <span className="chip" key={`${idx}-${op.op}-${op.id}`}>
              <span>
                {op.op === 'malloc' || op.op === 'realloc'
                  ? `${op.op}(${op.id}, ${op.bytes}B)`
                  : op.op === 'calloc'
                    ? `calloc(${op.id}, ${op.count}x${op.elem_bytes}B)`
                    : `free(${op.id})`}
              </span>
              <button
                type="button"
                aria-label={`Remove heap op ${idx + 1}`}
                disabled={disabled}
                onClick={() => onChange(ops.filter((_, i) => i !== idx))}
              >
                <Trash2 size={11} />
              </button>
            </span>
          ))}
        </div>
        <div className="inline-add">
          <input
            type="text"
            aria-label="Pointer ID"
            placeholder="ptr id"
            value={heapId}
            disabled={disabled}
            onChange={(e) => setHeapId(e.target.value)}
            style={{ width: 68 }}
          />
          <input
            type="number"
            aria-label="Bytes"
            value={heapBytes}
            disabled={disabled}
            onChange={(e) => setHeapBytes(e.target.value)}
            style={{ width: 76 }}
          />
          <button
            type="button"
            className="button"
            disabled={disabled}
            onClick={() => onChange([...ops, { op: 'malloc', id: safeId, bytes: safeBytes }])}
          >
            malloc
          </button>
          <button
            type="button"
            className="button"
            disabled={disabled}
            onClick={() => onChange([...ops, { op: 'realloc', id: safeId, bytes: safeBytes }])}
          >
            realloc
          </button>
          <button
            type="button"
            className="button"
            disabled={disabled}
            onClick={() => onChange([...ops, { op: 'free', id: safeId }])}
          >
            free
          </button>
        </div>
      </div>
    )
  }

  if (field.widget === 'select' && field.options?.length) {
    return (
      <label className="schema-field">
        <span className="schema-label">{field.label}</span>
        <select
          className="schema-input"
          value={String(value ?? field.options[0])}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        >
          {field.options.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      </label>
    )
  }

  if (field.widget === 'number') {
    return (
      <label className="schema-field">
        <span className="schema-label">{field.label}</span>
        <input
          className="schema-input"
          type="number"
          min={field.min ?? undefined}
          max={field.max ?? undefined}
          step={field.step ?? 1}
          value={Number(value ?? 1)}
          disabled={disabled}
          onChange={(e) => onChange(Number(e.target.value))}
        />
      </label>
    )
  }

  return (
    <label className="schema-field">
      <span className="schema-label">{field.label}</span>
      <input
        className="schema-input"
        type="text"
        value={String(value ?? '')}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  )
}
