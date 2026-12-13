import { useId, useState } from 'react'
import type { InputFieldSchema } from '../../../api/contracts'
import { heapParameters, numericDraft, record, stackTakesValue } from './inputValidation'

interface Props {
  field: InputFieldSchema
  value: unknown
  error?: string
  optionLabels?: Record<string, string>
  sortingTools?: boolean
  onChange: (value: unknown) => void
}

const text = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : ''
const items = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const replace = (list: unknown[], index: number, value: unknown) => list.map((item, i) => index === i ? value : item)

function NumberArray({ value, onChange, field, sortingTools }: Props) {
  const array = items(value)
  const parsed = array.map(numericDraft)
  const canSort = parsed.every((item): item is number => typeof item === 'number' && Number.isFinite(item))
  return <>
    <ol className="lab-array" aria-label={field.label}>
      {array.map((item, index) => <li key={index}>
        <label>{index}<input aria-label={field.label + ' element ' + index} inputMode="decimal" value={text(item)}
          onChange={(event) => onChange(replace(array, index, event.target.value))} /></label>
        <button type="button" className="lab-icon" aria-label={'Remove element ' + index}
          onClick={() => onChange(array.filter((_, i) => index !== i))}>×</button>
      </li>)}
    </ol>
    <div className="input-actions">
      <button type="button" className="button" onClick={() => onChange([...array, ''])}>Add element</button>
      <button type="button" className="button" disabled={!canSort || array.length < 2}
        onClick={() => { if (canSort) onChange([...parsed].sort((a, b) => a - b)) }}>Sort array</button>
    </div>
    {sortingTools && <div className="input-actions">
      <button type="button" className="button" onClick={() => onChange(Array.from({ length: 8 }, () => Math.floor(Math.random() * 99) + 1))}>Generate eight values</button>
      <button type="button" className="button" disabled={array.length < 2} onClick={() => onChange([...array].reverse())}>Reverse values</button>
    </div>}
    <label>Comma-separated values<input value={array.map(text).join(',')} placeholder="2, 5, 8"
      onChange={(event) => onChange(event.target.value ? event.target.value.split(',') : [])} /></label>
  </>
}

function OperationList({ field, value, onChange, optionLabels }: Props) {
  const list = items(value)
  const options = field.allowed_ops ?? []
  const heap = field.widget === 'heap_ops'
  const label = heap ? 'heap operation' : 'stack or queue operation'
  const [newOp, setNewOp] = useState(options[0] ?? '')
  const makeOperation = (op: string, id = '') => heap
    ? { op, id, ...Object.fromEntries(heapParameters(op).map((param) => [param, ''])) }
    : op + (stackTakesValue(op) ? ':' : '')

  function move(index: number, direction: number) {
    const reordered = [...list]
    const target = index + direction
    reordered[index] = list[target]
    reordered[target] = list[index]
    onChange(reordered)
  }

  return <>
    <ol className="lab-operations">
      {list.map((item, index) => {
        const raw = text(item)
        const colon = raw.indexOf(':')
        const data = record(item) ? item : {}
        const op = heap ? text(data.op) : colon === -1 ? raw : raw.slice(0, colon)
        const prefix = 'Operation ' + (index + 1)
        const change = (updated: unknown) => onChange(replace(list, index, updated))
        return <li key={index}>
          <span className="lab-row-index" aria-hidden="true">{index + 1}</span>
          <label>Action<select aria-label={prefix + ' action'} value={op}
            onChange={(event) => change(makeOperation(event.target.value, text(data.id)))}>
            {!options.includes(op) && <option value={op}>Choose action</option>}
            {options.map((option) => <option key={option} value={option}>{optionLabels?.[option] ?? option}</option>)}
          </select></label>
          {heap ? <>
            <label>Allocation ID<input aria-label={prefix + ' allocation ID'} value={text(data.id)}
              onChange={(event) => change({ ...data, id: event.target.value })} /></label>
            {heapParameters(op).map((param) => {
              const name = { bytes: 'Bytes', count: 'Count', elem_bytes: 'Element bytes' }[param] ?? param
              return <label key={param}>{name}<input aria-label={prefix + ' ' + name.toLowerCase()} inputMode="numeric"
                value={text(data[param])} onChange={(event) => change({ ...data, [param]: event.target.value })} /></label>
            })}
          </> : stackTakesValue(op) && <label>Value<input aria-label={prefix + ' value'}
            value={colon < 0 ? '' : raw.slice(colon + 1)}
            onChange={(event) => change(op + ':' + event.target.value)} /></label>}
          <div className="lab-row-actions">
            <button type="button" className="lab-icon" aria-label={'Move operation ' + (index + 1) + ' up'}
              disabled={index === 0} onClick={() => move(index, -1)}>↑</button>
            <button type="button" className="lab-icon" aria-label={'Move operation ' + (index + 1) + ' down'}
              disabled={index === list.length - 1} onClick={() => move(index, 1)}>↓</button>
            <button type="button" className="lab-icon" aria-label={'Remove operation ' + (index + 1)}
              onClick={() => onChange(list.filter((_, i) => index !== i))}>×</button>
          </div>
        </li>
      })}
    </ol>
    <div className="lab-inline">
      <label>New {label}<select aria-label={'New ' + label} value={newOp} onChange={(event) => setNewOp(event.target.value)}>
        {options.map((option) => <option key={option} value={option}>{optionLabels?.[option] ?? option}</option>)}
      </select></label>
      <button type="button" className="button" disabled={!options.includes(newOp)}
        onClick={() => onChange([...list, makeOperation(newOp)])}>Add operation</button>
    </div>
  </>
}

function FieldControl(props: Props) {
  const { field, value, onChange, error } = props
  const scalar = text(value)
  const label = field.label
  switch (field.widget) {
    case 'number_array': return <NumberArray {...props} />
    case 'stack_queue_ops':
    case 'heap_ops': return <OperationList {...props} />
    case 'number_slider':
    case 'number': {
      const parsed = numericDraft(value)
      const min = field.min
      const max = field.max
      const range = field.widget === 'number_slider' && min != null && max != null
      return <div className="lab-inline lab-number">
        <input aria-label={label} aria-invalid={!!error} inputMode="decimal" value={scalar}
          onChange={(event) => onChange(event.target.value)} />
        {range && <>
          <span className="lab-range-bound">{min}</span>
          <input aria-label={label + ' slider'} type="range" min={min} max={max} step={field.step ?? 'any'}
            value={typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : min}
            onChange={(event) => onChange(event.target.value)} />
          <span className="lab-range-bound">{max}</span>
        </>}
      </div>
    }
    case 'select': return <select aria-label={label} aria-invalid={!!error} value={scalar}
      onChange={(event) => onChange(event.target.value)}>
      {!field.options?.includes(scalar) && <option value={scalar}>Choose an option</option>}
      {field.options?.map((option) => <option key={option} value={option}>
        {props.optionLabels?.[option] ?? option}
      </option>)}
    </select>
    case 'string': return <input aria-label={label} aria-invalid={!!error} value={scalar}
      onChange={(event) => onChange(event.target.value)} />
    case 'boolean': return <label className="lab-check"><input aria-label={label} type="checkbox" checked={value === true}
      onChange={(event) => onChange(event.target.checked)} /> Enabled</label>
    case 'json': return <textarea aria-label={label} aria-invalid={!!error} rows={3} spellCheck={false}
      value={scalar} onChange={(event) => onChange(event.target.value)} />
    default: return <p role="alert">Unsupported input widget.</p>
  }
}

export function SchemaField(props: Props) {
  const details = useId()
  const { field, error } = props
  const hasDetails = !!(field.description || error)
  return <fieldset className="lab-field" aria-describedby={hasDetails ? details : undefined}>
    <legend>{field.label}</legend>
    {hasDetails && <div id={details}>
      {field.description && <p className="lab-hint">{field.description}</p>}
      {error && <p className="lab-error" role="alert">{error}</p>}
    </div>}
    <FieldControl {...props} />
  </fieldset>
}
