import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExecutionTraceResponse } from '../../../contracts/types'
import { CpuPipelineVisualizer } from '../components/hardware/CpuPipelineVisualizer'
import { HardwareVizPanel } from '../components/hardware/HardwareVizPanel'
import { MemoryTimelineChart } from '../components/hardware/MemoryTimelineChart'
import { RamVisualizer } from '../components/hardware/RamVisualizer'

let container: HTMLDivElement
let root: Root

const SAMPLE_TRACE: ExecutionTraceResponse = {
  status: 'ok',
  stdout: 'heap ok\n',
  stderr: '',
  duration_ms: 2.1,
  sandbox_mode: 'c_vm',
  bottlenecks: [],
  steps: [
    {
      step_index: 0,
      node_id: 'heap.c:L4:call',
      file_path: 'heap.c',
      line: 4,
      event: 'alloc',
      operation_label: 'malloc(32) -> 0x1000',
      ram: {
        stack_frames: [
          {
            fn_name: 'main',
            frame_id: 1,
            variables: {
              p: { value: '0x1000', type: 'int*', addr: '0x7ff010', points_to: '0x1000' },
            },
          },
        ],
        heap_blocks: [
          { addr: '0x1000', size_bytes: 32, label: 'p', status: 'allocated', alloc_step: 0 },
        ],
        current_bytes: 32,
        peak_bytes: 32,
        fragmentation_pct: 0.0,
      },
      cpu: {
        pc_line: 4,
        cycle_count: 6,
        stage: 'MEMORY',
        instruction: 'ALLOC p, 32',
        registers: { PC: 4, SP: '0x7ff010', R0: '0x1000' },
        flags: { ZF: false, LT: false, GT: false },
        line_time_us: 12.5,
      },
    },
    {
      step_index: 1,
      node_id: 'heap.c:L6:branch',
      file_path: 'heap.c',
      line: 6,
      event: 'realloc',
      operation_label: 'realloc(p, 64) + free(tmp)',
      ram: {
        stack_frames: [
          {
            fn_name: 'main',
            frame_id: 1,
            variables: {
              p: { value: '0x1040', type: 'int*', addr: '0x7ff010', points_to: '0x1040' },
              key: { value: 16, type: 'int', addr: '0x7ff018' },
            },
          },
        ],
        heap_blocks: [
          { addr: '0x1000', size_bytes: 32, label: 'tmp', status: 'freed', alloc_step: 0 },
          { addr: '0x1040', size_bytes: 64, label: 'p', status: 'reallocated', alloc_step: 1 },
        ],
        current_bytes: 64,
        peak_bytes: 96,
        fragmentation_pct: 25.0,
      },
      cpu: {
        pc_line: 6,
        cycle_count: 14,
        stage: 'EXECUTE',
        instruction: 'CMP arr[mid], key',
        registers: { PC: 6, SP: '0x7ff010', R0: 16 },
        flags: { ZF: true, LT: false, GT: false },
        line_time_us: 18.0,
      },
    },
  ],
}

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
})

describe('Hardware visualizers', () => {
  it('renders empty state when trace is null', async () => {
    await act(async () => {
      root.render(
        <HardwareVizPanel
          trace={null}
          currentStepIndex={0}
          onSelectStep={vi.fn()}
          onJumpToNode={vi.fn()}
        />,
      )
    })
    expect(container.querySelector('[data-testid="hardware-viz-empty"]')).not.toBeNull()
  })

  it('renders RamVisualizer with 0x1000 blocks, reallocated badge, freed slot, and fragmentation %', async () => {
    const step = SAMPLE_TRACE.steps[1]!
    await act(async () => {
      root.render(<RamVisualizer ram={step.ram} />)
    })
    const text = container.textContent ?? ''
    expect(text).toContain('0x1000')
    expect(text).toContain('reallocated')
    expect(text).toContain('freed')
    expect(text).toContain('Frag: 25.0%')
    expect(text).toContain('ptr -> 0x1040')
  })

  it('renders CpuPipelineVisualizer with active stage and ZF/LT/GT flags', async () => {
    const step = SAMPLE_TRACE.steps[1]!
    await act(async () => {
      root.render(
        <CpuPipelineVisualizer cpu={step.cpu} steps={SAMPLE_TRACE.steps} currentStepIndex={1} />,
      )
    })
    const activeStage = container.querySelector('[data-active="true"]')
    expect(activeStage?.textContent).toBe('EXECUTE')
    expect(container.querySelector('[data-flag="ZF"]')?.getAttribute('data-set')).toBe('true')
    expect(container.querySelector('[data-flag="LT"]')?.getAttribute('data-set')).toBe('false')
    expect(container.querySelector('[data-flag="GT"]')?.getAttribute('data-set')).toBe('false')
    expect(container.textContent).toContain('PC: line 6')
  })

  it('invokes onSelectStep when clicking MemoryTimelineChart and onJumpToNode on node button', async () => {
    const onSelectStep = vi.fn()
    const onJumpToNode = vi.fn()
    await act(async () => {
      root.render(
        <HardwareVizPanel
          trace={SAMPLE_TRACE}
          currentStepIndex={0}
          onSelectStep={onSelectStep}
          onJumpToNode={onJumpToNode}
        />,
      )
    })

    const point = container.querySelector('[data-testid="timeline-point-1"]')
    expect(point).not.toBeNull()
    await act(async () => {
      point?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onSelectStep).toHaveBeenCalledWith(1)

    const jumpBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('heap.c:L4'),
    )
    expect(jumpBtn).not.toBeNull()
    await act(async () => {
      jumpBtn?.click()
    })
    expect(onJumpToNode).toHaveBeenCalledWith('heap.c:L4:call')
  })

  it('renders incremental streamed steps when trace is still null', async () => {
    await act(async () => {
      root.render(
        <HardwareVizPanel
          trace={null}
          steps={[SAMPLE_TRACE.steps[0]!]}
          currentStepIndex={0}
          onSelectStep={vi.fn()}
          onJumpToNode={vi.fn()}
        />,
      )
    })
    expect(container.querySelector('[data-testid="hardware-viz-empty"]')).toBeNull()
    expect(container.querySelector('[data-testid="hardware-viz-panel"]')).not.toBeNull()
    expect(container.textContent).toContain('Step 1/1')
    expect(container.textContent).toContain('malloc(32) -> 0x1000')
  })

  it('renders MemoryTimelineChart standalone and handles click', async () => {
    const onSelectStep = vi.fn()
    await act(async () => {
      root.render(
        <MemoryTimelineChart
          steps={SAMPLE_TRACE.steps}
          currentStepIndex={0}
          onSelectStep={onSelectStep}
        />,
      )
    })
    const pt = container.querySelector('[data-testid="timeline-point-0"]')
    await act(async () => {
      pt?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onSelectStep).toHaveBeenCalledWith(0)
  })
})
