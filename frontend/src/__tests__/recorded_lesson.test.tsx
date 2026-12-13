import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RecordedLesson } from '../components/learning/RecordedLesson'
import { traceStep } from './fixtures'

describe('recorded learning explanations', () => {
  it('explains a binary search comparison from the captured line and variables', () => {
    const step = traceStep(0)
    const variable = (value: number | number[]) => ({ value, type: 'fixture', addr: '0x1200', points_to: null })
    step.operation_label = 'if arr[mid] == key:'
    step.ram.stack_frames[0]!.variables = { arr: variable([2, 5, 16]), mid: variable(1), key: variable(16) }
    const html = renderToStaticMarkup(<RecordedLesson id="binary-search-lab" step={step} />)
    expect(html).toContain('The program compares 5 at index 1 with the target 16.')
    step.operation_label = 'return mid'
    expect(renderToStaticMarkup(<RecordedLesson id="binary-search-lab" step={step} />)).not.toContain('The program compares')
  })

  it('reports missing array observations and labels memory as virtual', () => {
    const step = traceStep(0)
    expect(renderToStaticMarkup(<RecordedLesson id="binary-search-lab" step={step} />)).toContain('No array values were recorded')
    expect(renderToStaticMarkup(<RecordedLesson id="c-dynamic-memory" step={step} />)).toContain('Virtual C heap')
  })
})
