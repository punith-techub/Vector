import { Position, type EdgeProps } from '@xyflow/react'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FlowingEdge, type SkillFlowEdge } from '../components/canvas/FlowingEdge'
import { executionEdge, indexGraph } from '../components/canvas/graphModel'
import { PlaybackBar } from '../components/controls/PlaybackBar'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { binarySearch, graph, trace, traceStep } from './fixtures'

let root: Root
let container: HTMLDivElement
const store = useWorkspaceStore.getState

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
  store().reset()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  store().reset()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
})

const render = async (value: ReactNode) => act(async () => root.render(value))
const getButton = (label: string) => [...container.querySelectorAll('button')].find((button) =>
  button.getAttribute('aria-label') === label || button.textContent?.trim() === label)
async function click(label: string) {
  const control = getButton(label)
  if (!control) throw new Error('Missing control ' + label)
  await act(async () => control.click())
}

function edge(data: SkillFlowEdge['data']): EdgeProps<SkillFlowEdge> {
  return {
    id: 'relationship:calls', source: 'module', target: 'lookup', type: 'flowing',
    sourceX: 20, sourceY: 100, targetX: 90, targetY: 200,
    sourcePosition: Position.Bottom, targetPosition: Position.Top, data,
  }
}

describe('execution graph pulse', () => {
  it('renders a finite SVG pulse only for autoplay arrival and updates its speed', async () => {
    const relation = executionEdge(indexGraph(graph), 'module', 'lookup')
    expect(relation).toBe('calls')
    const data = { direction: 'TB', offset: 0, label: 'Calls', active: !!relation } as const
    useWorkspaceStore.setState({ trace, currentStepIndex: 1 })
    await render(<svg><FlowingEdge {...edge(data)} /></svg>)
    expect(container.querySelector('.flow-pulse')).toBeNull()
    await act(async () => {
      useWorkspaceStore.setState({ isPlaying: true, playbackMotionIndex: 1 })
    })
    let circle = container.querySelector<SVGCircleElement>('.flow-pulse')
    expect(circle?.style.animationDuration).toBe('700ms')
    expect(circle?.querySelector('animateMotion')?.getAttribute('path')).toContain('M 20 100')
    expect(circle?.querySelector('animateMotion')?.getAttribute('begin')).toBe('indefinite')
    expect(circle?.querySelector('animateMotion')?.getAttribute('repeatCount')).toBe('1')
    await act(async () => store().setPlaybackSpeed(2))
    circle = container.querySelector<SVGCircleElement>('.flow-pulse')
    expect(circle?.style.animationDuration).toBe('350ms')
    expect(circle?.querySelector('animateMotion')?.getAttribute('dur')).toBe('350ms')
    await act(async () => store().setPlaying(false))
    expect(container.querySelector('.flow-pulse')).toBeNull()
    await act(async () => store().navigateToStep(0))
    expect(container.querySelector('.flow-pulse')).toBeNull()
  })

  it('suppresses containment and stationary edges, honors reduced motion, and keeps graph ambiguity unresolved', async () => {
    useWorkspaceStore.setState({ trace, currentStepIndex: 1, isPlaying: true, playbackMotionIndex: 1 })
    const data = { direction: 'TB', offset: 0, label: 'Edge', active: true } as const
    await render(<svg><FlowingEdge {...edge({ ...data, containment: true })} /></svg>)
    expect(container.querySelector('.flow-pulse')).toBeNull()
    await render(<svg><FlowingEdge {...edge({ ...data, active: false })} /></svg>)
    expect(container.querySelector('.flow-pulse')).toBeNull()
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })))
    await render(<svg><FlowingEdge {...edge(data)} /></svg>)
    expect(container.querySelector('.flow-pulse')).toBeNull()
    const duplicate = graph.edges[0]!
    const parallel = indexGraph({ ...graph, edges: [duplicate, { ...duplicate, id: 'another-edge' }] })
    expect(executionEdge(parallel, 'module', 'lookup')).toBeUndefined()
    expect(executionEdge(indexGraph(graph), 'module', 'module')).toBeUndefined()
    expect(executionEdge(indexGraph(graph), 'lookup', 'module')).toBeUndefined()
    expect(executionEdge(indexGraph(graph), 'module', 'unknown')).toBeUndefined()
  })
})

describe('execution playback controls', () => {
  it('steps, jumps and opens actual source while retaining independent inspection', async () => {
    useWorkspaceStore.setState({
      graph, files: binarySearch.files, activeFile: 'main.py', selectedNodeId: 'module',
      trace: { ...trace, steps: [traceStep(0), { ...traceStep(1, 'unmapped'), operation_label: 'Throw recorded error', event: 'exception' }] },
    })
    const openSource = vi.fn()
    await render(<PlaybackBar openSource={openSource} />)
    await click('Next step')
    expect(store().currentStepIndex).toBe(1)
    expect(container.textContent).toContain('Throw recorded error')
    expect(container.textContent).toContain('Unmapped node')
    await click('Inspect source helper.py:1')
    expect(openSource).toHaveBeenCalledTimes(1)
    expect(store().activeFile).toBe('helper.py')
    expect(store().selectedNodeId).toBe('module')
    await click('Previous step')
    await click('Last available step')
    expect(store().currentStepIndex).toBe(1)
    await click('First step')
    expect(store().currentStepIndex).toBe(0)
    await click('Play')
    await act(async () => vi.advanceTimersByTime(700))
    expect(store().currentStepIndex).toBe(1)
    await click('Pause')
    expect(store().isPlaying).toBe(false)
    await click('Restart playback')
    expect(store().currentStepIndex).toBe(0)
  })

  it('renders a bounded chronological history and seeks the selected repeated source event', async () => {
    const steps = Array.from({ length: 95 }, (_, index) => traceStep(index, 'lookup'))
    useWorkspaceStore.setState({ trace: { ...trace, steps }, files: binarySearch.files })
    await render(<PlaybackBar />)
    expect(container.querySelector('.execution-event-list')).toBeNull()
    await click('History')
    expect(container.querySelectorAll('.execution-event-list li')).toHaveLength(40)
    await click('Next events')
    const event = container.querySelector<HTMLButtonElement>('.execution-event-list button')
    await act(async () => event?.click())
    expect(store().currentStepIndex).toBe(40)
    expect(container.querySelector('.execution-event-list button[aria-current="step"]')).toBe(event)
    expect(container.textContent).toContain('helper.py:1')
  })

  it('reports lifecycle states and distinguishes missing from measured metrics', async () => {
    await render(<PlaybackBar />)
    expect(container.textContent).toContain('Idle')
    expect(getButton('Play')?.disabled).toBe(true)
    await act(async () => useWorkspaceStore.setState({ running: true, executionTransport: 'stream', streamStarted: false }))
    expect(container.textContent).toContain('Starting sandbox')
    await act(async () => useWorkspaceStore.setState({ streamStarted: true }))
    expect(container.textContent).toContain('Receiving trace')
    await click('Play')
    expect(container.textContent).toContain('Waiting for next trace step')
    await act(async () => useWorkspaceStore.setState({ running: false, isPlaying: false, trace: { ...trace, status: 'timeout', steps: [] } }))
    expect(container.textContent).toContain('Timed out')
    expect(container.textContent).toContain('0 recorded steps')
    expect(container.textContent).not.toContain('Peak tracked allocations')
    await act(async () => useWorkspaceStore.setState({ trace: { ...trace, status: 'error', steps: trace.steps.slice(0, 1) } }))
    expect(container.textContent).toContain('Failed')
    expect(container.textContent).toContain('Peak tracked allocations 16 B')
    expect(getButton('Play')?.disabled).toBe(true)
    await act(async () => useWorkspaceStore.setState({ trace: null, executionOutcome: 'cancelled' }))
    expect(container.textContent).toContain('Server worker termination was not confirmed')
  })

  it('renders stdout and stderr separately as text and copies the whole selected stream', async () => {
    const output = '<img src="marker">\n' + 'x'.repeat(33_000)
    const writeText = vi.fn().mockResolvedValue(undefined)
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    try {
      useWorkspaceStore.setState({ trace: { ...trace, stdout: output, stderr: 'fixture error\nsecond line' } })
      await render(<PlaybackBar />)
      await click('Output')
      const stdout = container.querySelector('[aria-label="Standard output"] pre')
      const stderr = container.querySelector('[aria-label="Standard error"] pre')
      expect(stdout?.textContent).toHaveLength(32000)
      expect(stdout?.textContent).toContain('<img src="marker">\n')
      expect(stdout?.querySelector('img')).toBeNull()
      expect(stderr?.textContent).toBe('fixture error\nsecond line')
      await click('Copy standard output')
      expect(writeText).toHaveBeenCalledExactlyOnceWith(output)
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
      else Reflect.deleteProperty(navigator, 'clipboard')
    }
  })

  it('shows compatible baseline deltas and handles mismatched modes and zero denominators', async () => {
    useWorkspaceStore.setState({ trace, baselineTrace: { ...trace, duration_ms: 0, bottlenecks: [] } })
    await render(<PlaybackBar />)
    await click('Compare')
    expect(container.textContent).toContain('Compatible runs')
    expect(container.textContent).toContain('Higher by 1.5 ms')
    expect(container.textContent).toContain('percentage unavailable')
    await act(async () => useWorkspaceStore.setState({ baselineTrace: { ...trace, sandbox_mode: 'c_vm' } }))
    expect(container.textContent).toContain('No compatible baseline')
    await act(async () => useWorkspaceStore.setState({ baselineTrace: { ...trace, status: 'timeout' } }))
    expect(container.textContent).toContain('No compatible baseline')
  })
})
