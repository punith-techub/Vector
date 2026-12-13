import type { TraceStep } from '../../api/contracts'

function scalarList(value: unknown) {
  return Array.isArray(value) && value.every((item) => item === null ||
    ['string', 'number', 'boolean'].includes(typeof item)) ? value : null
}

export function RecordedLesson({ id, step }: { id?: string; step: TraceStep }) {
  const frames = step.ram.stack_frames
  if (id === 'c-dynamic-memory') {
    return <div className="memory-readout">
      <span><strong>{step.ram.current_bytes} B</strong> in use</span>
      <span><strong>{step.ram.peak_bytes} B</strong> peak so far</span>
      <span>Virtual C heap</span>
    </div>
  }
  if (id === 'stack-queue-sim') {
    const variables = frames.find((frame) => frame.variables.stack && frame.variables.queue)?.variables
    const stack = scalarList(variables?.stack?.value ?? frames.find((frame) => frame.variables.final_stack)?.variables.final_stack?.value)
    const queue = scalarList(variables?.queue?.value ?? frames.find((frame) => frame.variables.final_queue)?.variables.final_queue?.value)
    return <div className="recorded-structures">
      {[['Stack', stack], ['Queue', queue]].map(([label, values]) => (
        <div key={String(label)}>
          <strong>{String(label)}</strong>
          {Array.isArray(values)
            ? values.length ? <ol className={label === 'Stack' ? 'recorded-stack' : 'recorded-cells'}>
              {(label === 'Stack' ? [...values].reverse() : values).map((value, index) => <li key={index}>{String(value)}</li>)}
            </ol> : <p>Empty at this step.</p>
            : label === 'Queue' && typeof variables?.queue?.value === 'string' && variables.queue.value.startsWith('deque(')
              ? <p><code>{variables.queue.value}</code></p>
              : <p>No list was recorded for this structure at this step.</p>}
        </div>
      ))}
    </div>
  }
  if (id !== 'binary-search-lab' && id !== 'sorting-bottleneck') return null
  const frame = frames.find(({ fn_name, variables }) =>
    (id === 'binary-search-lab' ? fn_name === 'binary_search' : ['bubble_sort', 'quick_sort', '_sort'].includes(fn_name)) &&
    scalarList(variables.arr?.value))
  const values = scalarList(frame?.variables.arr?.value)
  const midpoint = frame?.variables.mid?.value
  const target = frame?.variables.key?.value
  const comparedValue = values && typeof midpoint === 'number' && Number.isInteger(midpoint) && midpoint >= 0 ? values[midpoint] : undefined
  const comparison = id === 'binary-search-lab' && typeof comparedValue === 'number' && typeof target === 'number' &&
    /^(?:if arr\[mid\] == key:|elif arr\[mid\] < key:)$/.test(step.operation_label.trim())
    ? `The program compares ${comparedValue} at index ${midpoint} with the target ${target}.`
    : null
  if (!values) return <p>No array values were recorded at this step.</p>
  const indices = id === 'binary-search-lab' ? [
    ['low', 'Start'], ['mid', 'Middle'], ['high', 'End'],
  ] : []
  return <>
    {comparison && <p>{comparison}</p>}
    {id === 'sorting-bottleneck' && frame && <p>Recorded in {frame.fn_name === 'bubble_sort' ? 'Bubble Sort' : 'Quick Sort'}.</p>}
    <ol className="recorded-cells" aria-label="Recorded array">
      {values.map((value, index) => {
        const markers = indices.filter(([key]) => key && frame?.variables[key]?.value === index).map(([, label]) => label)
        return <li key={index} data-marked={markers.length > 0}>
          <small>Index {index}</small><strong>{String(value)}</strong>
          {markers.length > 0 && <small>{markers.join(' · ')}</small>}
        </li>
      })}
    </ol>
    {typeof frame?.variables.key?.value === 'number' && <p>Target {frame.variables.key.value}</p>}
  </>
}
