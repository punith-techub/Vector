import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../api/client'
import * as streaming from '../api/streamExecution'
import { attachPlaybackClock, stepDurationMs } from '../components/controls/playbackClock'
import { selectEditorStep, selectVisitedNode, useWorkspaceStore } from '../store/useWorkspaceStore'
import { binarySearch, deferred, graph, health, trace, traceStep } from './fixtures'

const store = useWorkspaceStore.getState
let detach: () => void
const steps = [traceStep(0, 'module'), traceStep(1, 'lookup'), traceStep(2, 'module')]

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  store().reset()
  detach = attachPlaybackClock()
})

afterEach(() => {
  detach()
  store().reset()
  vi.useRealTimers()
})

function recorded(count = steps.length) {
  useWorkspaceStore.setState({ trace: { ...trace, steps: steps.slice(0, count) } })
}

describe('single playback scheduler', () => {
  it('plays, pauses, restarts and stops after one finite final dwell', () => {
    recorded()
    store().setPlaying(true)
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(700)
    expect(store().currentStepIndex).toBe(1)
    expect(store().playbackMotionIndex).toBe(1)
    store().setPlaying(false)
    expect(vi.getTimerCount()).toBe(0)
    expect(store().playbackMotionIndex).toBeNull()
    vi.advanceTimersByTime(1000)
    expect(store().currentStepIndex).toBe(1)
    store().restartPlayback()
    expect(store().currentStepIndex).toBe(0)
    expect(store().playbackMotionIndex).toBeNull()
    vi.advanceTimersByTime(1400)
    expect(store().currentStepIndex).toBe(2)
    expect(store().playbackMotionIndex).toBe(2)
    vi.advanceTimersByTime(700)
    expect(store().isPlaying).toBe(false)
    expect(store().playbackMotionIndex).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('arms only one timer with multiple mounts and re-times the current dwell at the chosen speed', () => {
    recorded()
    const duplicate = attachPlaybackClock()
    try {
      store().setPlaying(true)
      vi.advanceTimersByTime(60)
      store().setPlaybackSpeed(4)
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(stepDurationMs(4) - 1)
      expect(store().currentStepIndex).toBe(0)
      vi.advanceTimersByTime(1)
      expect(store().currentStepIndex).toBe(1)
    } finally { duplicate() }
    expect(vi.getTimerCount()).toBe(1)
    detach()
    expect(vi.getTimerCount()).toBe(0)
    expect(store().isPlaying).toBe(false)
  })

  it('clamps manual seeks, pauses, and rebuilds visited history without inventing a reverse transition', () => {
    recorded()
    store().setPlaying(true)
    store().navigateToStep(1000)
    expect(store().currentStepIndex).toBe(2)
    expect(store().isPlaying).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    expect(selectVisitedNode(store(), 'lookup')).toBe(true)
    store().navigateToStep(-10)
    expect(store().currentStepIndex).toBe(0)
    expect(store().playbackMotionIndex).toBeNull()
    expect(selectVisitedNode(store(), 'lookup')).toBe(false)
    store().navigateToStep(Number.NaN)
    expect(store().currentStepIndex).toBe(0)
  })

  it('leaves empty and single-step traces unscheduled', () => {
    recorded(0)
    store().setPlaying(true)
    expect(store().isPlaying).toBe(false)
    recorded(1)
    store().restartPlayback()
    expect(store().currentStepIndex).toBe(0)
    expect(store().isPlaying).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('waits at a live buffer boundary, resumes on ordered frames, then replays the final recording locally', async () => {
    useWorkspaceStore.setState({ preset: binarySearch, files: binarySearch.files, health, connection: 'connected' })
    const response = deferred<typeof trace>()
    const execute = vi.spyOn(api, 'execute')
    const ws = vi.spyOn(streaming, 'streamExecution').mockReturnValue(response.promise)
    const run = store().run('stream')
    const client = ws.mock.calls[0]?.[1]
    expect(client).toBeDefined()
    client?.onStarted?.()
    expect(store().streamStarted).toBe(true)
    store().setPlaying(true)
    expect(store().isPlaying).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    client?.onStep(steps[1]!)
    expect(store().streamedSteps).toHaveLength(0)
    client?.onStep(steps[0]!)
    client?.onStep(steps[1]!)
    vi.advanceTimersByTime(700)
    expect(store().currentStepIndex).toBe(1)
    expect(store().isPlaying).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    client?.onStep(steps[2]!)
    vi.advanceTimersByTime(700)
    expect(store().currentStepIndex).toBe(2)
    response.resolve({ ...trace, steps })
    await run
    vi.advanceTimersByTime(700)
    expect(store().isPlaying).toBe(false)
    expect(store().trace?.steps).toEqual(steps)
    store().restartPlayback()
    vi.advanceTimersByTime(2100)
    expect(ws).toHaveBeenCalledTimes(1)
    expect(execute).not.toHaveBeenCalled()
  })

  it('clears active timers and historical highlighting on inputs, source edits, preset switches and reset', async () => {
    useWorkspaceStore.setState({ presets: [binarySearch], files: binarySearch.files, originalFiles: binarySearch.files })
    vi.spyOn(api, 'analyze').mockResolvedValue(graph)
    recorded()
    store().setPlaying(true)
    store().setInput('key', 9)
    expect(store().traceStale).toBe(true)
    expect(selectVisitedNode(store(), 'module')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    recorded()
    store().setPlaying(true)
    store().editFile('main.py', '# edited fixture')
    expect(store().trace).toBeNull()
    expect(store().isPlaying).toBe(false)
    store().cancelAnalysis()
    expect(vi.getTimerCount()).toBe(0)
    recorded()
    store().setPlaying(true)
    await store().loadPreset(binarySearch.id)
    expect(store().currentStepIndex).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    recorded()
    store().setPlaying(true)
    store().reset()
    vi.advanceTimersByTime(1400)
    expect(store().trace).toBeNull()
    expect(store().currentStepIndex).toBe(0)
  })

  it('retains a cancelled partial recording and safely reports a request timeout', async () => {
    useWorkspaceStore.setState({ preset: binarySearch, files: binarySearch.files, health, connection: 'connected' })
    const response = deferred<typeof trace>()
    const ws = vi.spyOn(streaming, 'streamExecution').mockReturnValue(response.promise)
    const run = store().run('stream')
    const client = ws.mock.calls[0]?.[1]
    client?.onStep(steps[0]!)
    client?.onStep(steps[1]!)
    store().setPlaying(true)
    store().cancelExecution()
    expect(client?.signal.aborted).toBe(true)
    expect(store().executionOutcome).toBe('cancelled')
    expect(store().streamedSteps).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
    response.resolve({ ...trace, steps })
    await run
    expect(store().trace).toBeNull()
    vi.spyOn(api, 'execute').mockRejectedValue(new ApiError('timeout', 'Timed out.'))
    await store().run()
    expect(store().executionOutcome).toBe('timed-out')
    expect(store().isPlaying).toBe(false)
  })

  it('keeps inspection independent and intentionally opens the trace source even with an unmapped node', () => {
    useWorkspaceStore.setState({
      graph, files: binarySearch.files, selectedNodeId: 'module', activeFile: 'main.py',
      trace: { ...trace, steps: [steps[0]!, traceStep(1, 'not-in-graph')] },
    })
    store().setPlaying(true)
    vi.advanceTimersByTime(700)
    expect(store().activeFile).toBe('main.py')
    expect(store().selectedNodeId).toBe('module')
    expect(selectEditorStep(store())).toBeNull()
    store().navigateToStep(1)
    expect(store().activeFile).toBe('helper.py')
    expect(selectEditorStep(store())?.node_id).toBe('not-in-graph')
    store().setFollowExecution(true)
    store().selectStep(0)
    expect(selectEditorStep(store())?.file_path).toBe('main.py')
    expect(store().selectedNodeId).toBe('module')
  })

  it('measures scheduler and cursor bookkeeping for deterministic recordings up to 400 steps', () => {
    let maxTraces = 0
    const unsubscribe = useWorkspaceStore.subscribe((state) => { if (state.playbackMotionIndex !== null) maxTraces += 1 })
    try {
      for (const size of [1, 25, 100, 400]) {
        const samples: number[] = []
        for (let sample = 0; sample < 7; sample += 1) {
          const recording = Array.from({ length: size }, (_, index) => traceStep(index, String(index % 19)))
          useWorkspaceStore.setState({ trace: { ...trace, steps: recording } })
          maxTraces = 0
          const started = performance.now()
          store().restartPlayback()
          vi.advanceTimersByTime(size * stepDurationMs(1))
          samples.push(performance.now() - started)
          expect(maxTraces).toBe(size - 1)
          expect(store().currentStepIndex).toBe(size - 1)
          expect(vi.getTimerCount()).toBe(0)
        }
        samples.sort((a, b) => a - b)
        console.info('Playback benchmark median (7 samples)', JSON.stringify({
          steps: size, cursorAdvances: size - 1, schedulerMs: Number(samples[3]?.toFixed(3)),
        }))
      }
    } finally { unsubscribe() }
  })
})
