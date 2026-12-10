import type { InputFieldSchema, Preset } from '../../../api/contracts'

type Inputs = Record<string, unknown>
export type InputValidation = { inputs: Inputs | null; errors: Record<string, string> }
export const record = (value: unknown): value is Inputs =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function validNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) &&
    (!Number.isInteger(value) || Number.isSafeInteger(value))
}

function jsonValue(value: unknown): boolean {
  if (value === null || typeof value === 'boolean' || typeof value === 'string' || validNumber(value)) return true
  if (Array.isArray(value)) return value.every(jsonValue)
  return record(value) && Object.getPrototypeOf(value) === Object.prototype && Object.values(value).every(jsonValue)
}

export function numericDraft(value: unknown): unknown {
  if (typeof value !== 'string' || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) return value
  return Number(value)
}

export const heapParameters = (op: unknown) =>
  op === 'calloc' ? ['count', 'elem_bytes'] : op === 'malloc' || op === 'realloc' ? ['bytes'] : []
export const stackTakesValue = (op: string) => op === 'push' || op === 'enqueue'

function numberError(value: unknown, field: InputFieldSchema) {
  if (!validNumber(value)) return 'Enter a finite number within JavaScript’s safe integer range.'
  if (field.min != null && value < field.min) return 'Minimum: ' + field.min + '.'
  if (field.max != null && value > field.max) return 'Maximum: ' + field.max + '.'
  if (field.step != null && field.step > 0) {
    const steps = (value - (field.min ?? 0)) / field.step
    if (Math.abs(steps - Math.round(steps)) > 1e-8) return 'Use increments of ' + field.step + '.'
  }
}

function operationError(value: unknown, field: InputFieldSchema) {
  if (!Array.isArray(value)) return 'Enter an ordered operation list.'
  for (const [index, item] of value.entries()) {
    if (field.widget === 'stack_queue_ops') {
      if (typeof item !== 'string') return 'Operation ' + (index + 1) + ' must use op[:value].'
      const colon = item.indexOf(':')
      const op = colon === -1 ? item : item.slice(0, colon)
      const argument = colon === -1 ? '' : item.slice(colon + 1)
      if (!field.allowed_ops?.includes(op)) return 'Operation ' + (index + 1) + ' is unsupported.'
      if (stackTakesValue(op) ? !argument.trim() : colon !== -1) {
        return 'Operation ' + (index + 1) + (stackTakesValue(op) ? ' requires a value.' : ' takes no value.')
      }
      if (stackTakesValue(op) && /^--+\p{Decimal_Number}+$/u.test(argument)) {
        return 'Operation ' + (index + 1) + ' has a malformed integer.'
      }
    } else {
      if (!record(item) || typeof item.op !== 'string' || !field.allowed_ops?.includes(item.op) ||
        typeof item.id !== 'string' || !item.id.trim()) return 'Operation ' + (index + 1) + ' needs a supported action and an allocation ID.'
      for (const parameter of heapParameters(item.op)) {
        const size = item[parameter]
        if (typeof size !== 'number' || !Number.isSafeInteger(size)) {
          return 'Operation ' + (index + 1) + ' needs a safe integer for ' + parameter + '.'
        }
      }
    }
  }
}

function validateField(preset: Preset, field: InputFieldSchema, value: unknown): string | undefined {
  switch (field.widget) {
    case 'number_array': {
      const integers = preset.id === 'binary-search-lab' || preset.id === 'sorting-bottleneck'
      if (!Array.isArray(value)) return 'Enter an array.'
      for (const [index, item] of value.entries()) {
        if (integers && !Number.isSafeInteger(item)) return 'Element ' + index + ' needs a safe integer.'
        const problem = numberError(item, field)
        if (problem) return 'Element ' + index + ': ' + problem
        if (preset.id === 'binary-search-lab' && index > 0 && item < value[index - 1]) {
          return 'Sort the array in non-decreasing order before applying.'
        }
      }
      return
    }
    case 'number':
    case 'number_slider': return numberError(value, field)
    case 'stack_queue_ops':
    case 'heap_ops': return operationError(value, field)
    case 'select': return typeof value === 'string' && field.options?.includes(value) ? undefined : 'Choose a published option.'
    case 'string': return typeof value === 'string' ? undefined : 'Enter text.'
    case 'boolean': return typeof value === 'boolean' ? undefined : 'Choose true or false.'
    case 'json': return jsonValue(value) ? undefined : 'Enter a valid JSON value with safe numbers.'
    default: return 'Unsupported input widget.'
  }
}

export function validateInputs(preset: Preset, input: unknown): InputValidation {
  if (!record(input)) return { inputs: null, errors: { '': 'Inputs must be a JSON object.' } }
  const entries: [string, string][] = []
  for (const field of preset.input_schema.fields) {
    const error = validateField(preset, field, Object.hasOwn(input, field.name) ? input[field.name] : undefined)
    if (error) entries.push([field.name, error])
  }
  if (Object.values(input).some((value) => !jsonValue(value))) entries.push(['', 'Use valid JSON values with safe numbers.'])
  return { inputs: entries.length ? null : input, errors: Object.fromEntries(entries) }
}

export function parseInputs(text: string): unknown {
  try { return JSON.parse(text) as unknown } catch { return undefined }
}

export function structuredInputs(preset: Preset, draft: Inputs): InputValidation {
  const inputs = { ...draft }
  for (const field of preset.input_schema.fields) {
    const value = inputs[field.name]
    if (field.widget === 'number' || field.widget === 'number_slider') inputs[field.name] = numericDraft(value)
    if (field.widget === 'number_array' && Array.isArray(value)) inputs[field.name] = value.map(numericDraft)
    if (field.widget === 'json' && typeof value === 'string') inputs[field.name] = parseInputs(value)
    if (field.widget === 'heap_ops' && Array.isArray(value)) {
      inputs[field.name] = value.map((op: unknown) => {
        if (!record(op)) return op
        const result = { ...op }
        for (const key of heapParameters(op.op)) result[key] = numericDraft(op[key])
        return result
      })
    }
  }
  return validateInputs(preset, inputs)
}

export function toStructured(preset: Preset, inputs: Inputs): Inputs {
  const result = { ...inputs }
  for (const field of preset.input_schema.fields) {
    if (field.widget === 'json') result[field.name] = JSON.stringify(inputs[field.name], null, 2)
  }
  return result
}
