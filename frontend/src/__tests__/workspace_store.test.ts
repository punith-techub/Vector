import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import * as streaming from '../api/streamExecution'
import {
  buildExecutionRequest, compatibleCodeBaseline, CHANGE_HIGHLIGHT_MS, EDIT_ANALYSIS_DELAY_MS, runUnavailable, selectActiveExecutionNodeId,
  selectEditorStep, selectPreviousExecutionNodeId, useWorkspaceStore,
} from '../store/useWorkspaceStore'
import { registerPendingEditFlusher } from '../components/editor/pendingEdits'
import { binarySearch, deferred, graph, health, trace, traceStep } from './fixtures'

const store = useWorkspaceStore.getState
const second = { ...binarySearch, id: 'second-preset', title: 'Second preset', default_inputs: { key: -1 } }

beforeEach(() => {
  store().reset()
  vi.spyOn(api, 'ping').mockResolvedValue(health)
  vi.spyOn(api, 'presets').mockResolvedValue([binarySearch, second])
})
afterEach(() => {
  store().reset()
  vi.useRealTimers()
})

async function load() {
  const analyze = vi.spyOn(api, 'analyze').mockResolvedValue(graph)
  await store().connect()
  await store().loadPreset(binarySearch.id)
  return analyze
}

describe('workspace revisions and execution lifecycle', () => {
  it('loads and switches presets with independent file and input snapshots', async () => {
    const analyze = await load()
    expect(store().files).toEqual(binarySearch.files)
    expect(store().files).not.toBe(binarySearch.files)
    expect(store().activeFile).toBe(binarySearch.entry_file)
    expect(store().graph).toEqual(graph)
    expect(store().expandedNodeIds.has(graph.root_node_id)).toBe(true)
    await store().loadPreset(second.id)
    expect(store().inputs).toEqual(second.default_inputs)
    expect(analyze).toHaveBeenCalledTimes(2)
  })

  it('debounces source edits, keeps original source and builds a request from the latest revision', async () => {
    vi.useFakeTimers()
    const analyze = await load()
    const previous = store().sourceRevision
    store().editFile('main.py', '# edit one')
    store().editFile('main.py', '# edit two')
    expect(store().sourceRevision).toBe(previous + 2)
    expect(store().originalFiles[0]?.content).toEqual(binarySearch.files[0]?.content)
    // The previous graph stays on the canvas while the edit is re-analyzed.
    expect(store().graph).toEqual(graph)
    expect(store().analysisPending).toBe(true)
    expect(buildExecutionRequest(store())?.files[0]?.content).toBe('# edit two')
    expect(buildExecutionRequest(store())?.mode).toBe('docker')
    await vi.advanceTimersByTimeAsync(EDIT_ANALYSIS_DELAY_MS - 1)
    expect(analyze).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(analyze).toHaveBeenCalledTimes(2)
    expect(analyze.mock.calls[1]?.[0].files[0]?.content).toBe('# edit two')
    expect(store().graph).toEqual(graph)
    expect(runUnavailable(store())).toBeNull()
    useWorkspaceStore.setState({ health: { ...health, docker_available: false, sandbox_modes: ['local_isolated', 'c_vm'] } })
    expect(runUnavailable(store())).toMatch(/guarantees Docker isolation/)
  })

  it('cancels pending debounce on preset change and rejects late analysis across operations', async () => {
    vi.useFakeTimers()
    const analyze = await load()
    store().editFile('main.py', '# pending')
    const old = deferred<typeof graph>()
    const current = deferred<typeof graph>()
    analyze.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
    const switchPreset = store().loadPreset(second.id)
    await vi.advanceTimersByTimeAsync(EDIT_ANALYSIS_DELAY_MS)
    expect(analyze).toHaveBeenCalledTimes(2)
    const replacement = store().setAbstractionLevel(3)
    expect(analyze.mock.calls[1]?.[1]?.signal?.aborted).toBe(true)
    old.resolve({ ...graph, project_id: 'late' })
    await switchPreset
    expect(store().analyzing).toBe(true)
    expect(store().graph).toBeNull()
    current.resolve({ ...graph, project_id: 'current' })
    await replacement
    expect(store().graph?.project_id).toBe('current')
    expect(store().abstractionLevel).toBe(3)
  })

  it('updates and resets inputs, clears stale traces, and preserves request identities during reruns', async () => {
    const initial = await load()
    const execute = vi.spyOn(api, 'execute').mockResolvedValueOnce(trace)
    await store().run()
    store().setPlaying(true)
    const revision = store().workspaceRevision
    store().setInput('key', 17)
    expect(store().workspaceRevision).toBe(revision + 1)
    expect(store().trace).toBeNull()
    expect(store().traceStale).toBe(true)
    expect(store().isPlaying).toBe(false)
    const late = deferred<typeof trace>()
    const newest = deferred<typeof trace>()
    execute.mockReturnValueOnce(late.promise).mockReturnValueOnce(newest.promise)
    const outdated = store().run()
    await store().run()
    expect(execute).toHaveBeenCalledTimes(2)
    store().resetInputs()
    expect(execute.mock.calls[1]?.[1]?.signal?.aborted).toBe(true)
    expect(store().inputs).toEqual(binarySearch.default_inputs)
    const current = store().run()
    late.resolve({ ...trace, stdout: 'stale' })
    await outdated
    expect(store().running).toBe(true)
    expect(store().trace).toBeNull()
    newest.resolve(trace)
    await current
    expect(execute.mock.calls[2]?.[0].inputs).toEqual({ arr: [2, 5, 8, 12, 16, 23], key: 16 })
    expect(store().trace).toEqual(trace)
    expect(store().baselineTrace).toBeNull()
    expect(initial).toHaveBeenCalledTimes(1)
  })

  it('cancels both work streams and discards queued work on reset', async () => {
    vi.useFakeTimers()
    const analyze = await load()
    const delayedAnalysis = deferred<typeof graph>()
    analyze.mockReturnValueOnce(delayedAnalysis.promise)
    const pending = store().analyze()
    store().cancelAnalysis()
    expect(analyze.mock.calls[1]?.[1]?.signal?.aborted).toBe(true)
    delayedAnalysis.resolve(graph)
    await pending
    expect(store().analyzing).toBe(false)
    const delayedRun = deferred<typeof trace>()
    const execute = vi.spyOn(api, 'execute').mockReturnValueOnce(delayedRun.promise)
    const run = store().run()
    store().cancelExecution()
    expect(execute.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    expect(store().running).toBe(false)
    store().editFile('main.py', '# queued')
    store().reset()
    delayedRun.resolve(trace)
    await run
    await vi.advanceTimersByTimeAsync(EDIT_ANALYSIS_DELAY_MS)
    expect(analyze).toHaveBeenCalledTimes(2)
    expect(store().preset).toBeNull()
    expect(store().trace).toBeNull()
    expect(store().presets).toEqual([])
  })

  it('keeps playback separate from inspection and supports intentional timeline navigation', async () => {
    await load()
    const execute = vi.spyOn(api, 'execute').mockResolvedValueOnce(trace)
      .mockResolvedValueOnce({ ...trace, steps: [] })
    await store().run()
    store().selectNode('module')
    store().selectStep(1)
    store().selectStep(-1)
    store().selectStep(1.5)
    store().selectStep(2)
    expect(store().currentStepIndex).toBe(1)
    expect(store().selectedNodeId).toBe('module')
    expect(store().activeFile).toBe('main.py')
    expect(selectActiveExecutionNodeId(store())).toBe('lookup')
    expect(selectPreviousExecutionNodeId(store())).toBe('module')
    expect(selectEditorStep(store())).toBeNull()
    store().navigateToStep(1)
    expect(store().activeFile).toBe('helper.py')
    expect(selectEditorStep(store())?.node_id).toBe('lookup')
    store().setFollowExecution(true)
    store().selectStep(0)
    expect(store().activeFile).toBe('main.py')
    expect(store().selectedNodeId).toBe('module')
    await store().run()
    store().setPlaying(true)
    expect(store().isPlaying).toBe(false)
    expect(selectActiveExecutionNodeId(store())).toBeNull()
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('blocks both unedited and edited Python without verified Docker, and enables Docker execution when verified', async () => {
    const ping = vi.mocked(api.ping).mockResolvedValueOnce({
      ...health, docker_available: false, sandbox_startup_verified: false,
      docker_reason: 'Docker CLI missing', sandbox_modes: ['local_isolated', 'c_vm'],
    })
    await load()
    const execute = vi.spyOn(api, 'execute').mockResolvedValue(trace)
    expect(runUnavailable(store())).toContain('verified Docker isolation')
    expect(buildExecutionRequest(store())?.mode).toBe('docker')
    await store().run()
    expect(execute).not.toHaveBeenCalled()

    // Edited Python is strictly blocked when Docker is unavailable.
    store().editFile('main.py', '# edited source')
    store().cancelAnalysis()
    expect(runUnavailable(store())).toBe('Edited source requires a sandbox that guarantees Docker isolation.')
    await store().run('stream')
    await store().run()
    expect(execute).not.toHaveBeenCalled()
    expect(store().running).toBe(false)

    // Once Docker is available, both unedited and edited Python run explicitly in Docker mode.
    ping.mockResolvedValue(health)
    await store().connect()
    expect(runUnavailable(store())).toBeNull()
    expect(buildExecutionRequest(store())?.mode).toBe('docker')
    execute.mockResolvedValueOnce(trace)
    await store().run()
    expect(execute).toHaveBeenCalledTimes(1)
    expect(execute.mock.calls[0]?.[0].mode).toBe('docker')

    // If Docker becomes unavailable mid-session, the workspace immediately fails closed.
    execute.mockResolvedValueOnce({
      ...trace, status: 'error', stdout: '', stderr: '[DOCKER_UNAVAILABLE] Docker daemon stopped', steps: [],
    })
    await store().run()
    expect(store().executionError).toContain('[DOCKER_UNAVAILABLE]')
    expect(store().health?.docker_available).toBe(false)
    expect(runUnavailable(store())).toContain('Docker')
  })

  it('flushes pending editor drafts and runs immediate analysis before executing', async () => {
    const analyze = await load()
    const execute = vi.spyOn(api, 'execute').mockResolvedValue(trace)
    const unregister = registerPendingEditFlusher(() => {
      store().editFile('main.py', '# flushed draft edit')
      return 1
    })
    try {
      await store().run()
      expect(analyze).toHaveBeenCalledTimes(2)
      expect(analyze.mock.calls[1]?.[0].files[0]?.content).toBe('# flushed draft edit')
      expect(execute).toHaveBeenCalledTimes(1)
      expect(execute.mock.calls[0]?.[0].files[0]?.content).toBe('# flushed draft edit')
      expect(execute.mock.calls[0]?.[0].mode).toBe('docker')
    } finally {
      unregister()
    }
  })

  it('keeps one transport per run and discards trace frames after a preset switch', async () => {
    await load()
    const old = deferred<typeof trace>()
    const execute = vi.spyOn(api, 'execute').mockResolvedValue(trace)
    const stream = vi.spyOn(streaming, 'streamExecution').mockReturnValueOnce(old.promise)
    const pending = store().run('stream')
    const options = stream.mock.calls[0]?.[1]
    expect(execute).not.toHaveBeenCalled()
    options?.onStep(traceStep(0))
    expect(selectActiveExecutionNodeId(store())).toBe('module')
    await store().loadPreset(second.id)
    expect(options?.signal.aborted).toBe(true)
    options?.onStep(traceStep(1))
    old.resolve(trace)
    await pending
    expect(store().streamedSteps).toEqual([])
    expect(store().trace).toBeNull()
    await store().run()
    expect(stream).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('sends absent-target and repeated-value inputs unchanged without treating them as code baselines', async () => {
    await load()
    const execute = vi.spyOn(api, 'execute').mockResolvedValue(trace)
    store().setInput('key', -1)
    await store().run()
    store().replaceInputs({ arr: [2, 5, 5, 5, 16, 23], key: 5 })
    await store().run()
    expect(execute.mock.calls.map(([body]) => body.inputs)).toEqual([
      { arr: [2, 5, 8, 12, 16, 23], key: -1 }, { arr: [2, 5, 5, 5, 16, 23], key: 5 },
    ])
    expect(store().baselineTrace).toBeNull()
  })

  it('preserves a compatible code baseline and rejects input, runtime, failed and same-source comparisons', () => {
    const initial = { identity: 'preset|python|same-input|docker|400', sourceRevision: 1, files: binarySearch.files, trace }
    const edited = { ...initial, sourceRevision: 2, files: [{ path: 'main.py', content: '# edited' }] }
    expect(compatibleCodeBaseline(initial, edited)).toBe(trace)
    expect(compatibleCodeBaseline(initial, { ...edited, identity: 'different inputs' })).toBeNull()
    expect(compatibleCodeBaseline(initial, { ...edited, trace: { ...trace, sandbox_mode: 'local_isolated' } })).toBeNull()
    expect(compatibleCodeBaseline(initial, { ...edited, trace: { ...trace, status: 'timeout' } })).toBeNull()
    expect(compatibleCodeBaseline({ ...initial, trace: { ...trace, status: 'error' } }, edited)).toBeNull()
    expect(compatibleCodeBaseline(initial, { ...edited, files: initial.files })).toBeNull()
  })
})

describe('live re-analysis after edits', () => {
  it('keeps the previous graph and selection while an edit is pending, then highlights what changed', async () => {
    vi.useFakeTimers()
    const analyze = await load()
    const kept = graph.nodes[1]!
    store().selectNode(kept.id)
    store().editFile('main.py', '# changed')
    expect(store().graph).toBe(graph)
    expect(store().selectedNodeId).toBe(kept.id)
    expect(store().analysisPending).toBe(true)

    const edited = { ...graph, nodes: [...graph.nodes, { ...kept, id: 'main.py:L99:statement', label: 'added = 1',
      code_snippet: 'added = 1', start_line: 99, end_line: 99, parent_id: graph.root_node_id }] }
    analyze.mockResolvedValueOnce(edited)
    await vi.advanceTimersByTimeAsync(EDIT_ANALYSIS_DELAY_MS)
    expect(store().graph).toBe(edited)
    expect(store().selectedNodeId).toBe(kept.id)
    expect(store().recentlyChangedNodeIds).toEqual(new Set(['main.py:L99:statement']))
    await vi.advanceTimersByTimeAsync(CHANGE_HIGHLIGHT_MS)
    expect(store().recentlyChangedNodeIds.size).toBe(0)
  })

  it('does not highlight nodes revealed by a level switch and defaults to the Statements level', async () => {
    const analyze = await load()
    expect(analyze.mock.calls[0]?.[0].abstraction_level).toBe(3)
    analyze.mockResolvedValueOnce({ ...graph, nodes: graph.nodes.slice(0, 2) })
    await store().setAbstractionLevel(1)
    analyze.mockResolvedValueOnce(graph)
    await store().setAbstractionLevel(3)
    expect(store().recentlyChangedNodeIds.size).toBe(0)
  })
})
