import { create } from 'zustand'
import { api, ApiError, type AbstractionLevel, type CodeFile, type CodeGraph, type ExecuteRequest,
  type HealthResponse, type Preset, type Trace, type TraceStep } from '../api/client'
import { streamExecution } from '../api/streamExecution'
import { changedNodeIds, indexGraph } from '../components/canvas/graphModel'
import { validateInputs, type InputValidation } from '../components/controls/inputs/inputValidation'
import { flushPendingEdits } from '../components/editor/pendingEdits'

type Connection = 'checking' | 'connected' | 'degraded' | 'offline'
type Impact = 'off' | 'upstream' | 'downstream' | 'both'
type Inputs = Record<string, unknown>
type Transport = 'rest' | 'stream'
type State = {
  connection: Connection
  health: HealthResponse | null
  presets: Preset[]
  preset: Preset | null
  files: CodeFile[]
  originalFiles: CodeFile[]
  activeFile: string | null
  graph: CodeGraph | null
  graphInitialized: boolean
  trace: Trace | null
  baselineTrace: Trace | null
  streamedSteps: TraceStep[]
  currentStepIndex: number
  inspectionStepIndex: number | null
  isPlaying: boolean
  playbackEpoch: number
  playbackMotionIndex: number | null
  followExecution: boolean
  playbackSpeed: number
  expandedNodeIds: Set<string>
  recentlyChangedNodeIds: Set<string>
  abstractionLevel: AbstractionLevel
  selectedNodeId: string | null
  explodedNodeId: string | null
  impactFilter: Impact
  inputs: Inputs
  inputDraftPending: boolean
  workspaceRevision: number
  sourceRevision: number
  edited: boolean
  traceStale: boolean
  analyzing: boolean
  analysisPending: boolean
  running: boolean
  executionTransport: Transport | null
  streamStarted: boolean
  executionOutcome: 'cancelled' | 'failed' | 'timed-out' | null
  connectionError: string | null
  analysisError: string | null
  executionError: string | null
}

type Workspace = State & {
  connect: () => Promise<void>
  loadPreset: (id: string) => Promise<void>
  loadSource: (file: CodeFile & { language: Preset['language'] }) => Promise<void>
  setInput: (key: string, value: unknown) => void
  replaceInputs: (inputs: Inputs) => void
  setInputDraftPending: (presetId: string, pending: boolean) => void
  applyInputDraft: (presetId: string, input: unknown) => InputValidation
  resetInputs: () => void
  editFile: (path: string, content: string) => void
  setActiveFile: (path: string) => void
  analyze: (level?: AbstractionLevel) => Promise<void>
  cancelAnalysis: () => void
  run: (transport?: Transport) => Promise<void>
  cancelExecution: () => void
  receiveTraceStep: (session: AbortSignal, step: TraceStep) => void
  completeExecution: (session: AbortSignal, trace: Trace) => void
  selectNode: (id: string) => void
  selectStep: (index: number) => void
  navigateToStep: (index: number) => void
  advancePlayback: () => void
  restartPlayback: () => void
  setFollowExecution: (follow: boolean) => void
  setPlaybackSpeed: (speed: number) => void
  setPlaying: (playing: boolean) => void
  setAbstractionLevel: (level: AbstractionLevel) => Promise<void>
  toggleNode: (id: string) => void
  setExpandedNodes: (ids: ReadonlySet<string>) => void
  setImpactFilter: (filter: Impact) => void
  reset: () => void
  openExplodedView: (id: string) => void
  closeExplodedView: () => void
}

const emptyExecution = {
  trace: null, baselineTrace: null, streamedSteps: [] as TraceStep[], currentStepIndex: 0,
  inspectionStepIndex: null, isPlaying: false, playbackMotionIndex: null, executionError: null,
  executionTransport: null, streamStarted: false, executionOutcome: null,
}

const initialState = (): State => ({
  ...emptyExecution,
  connection: 'checking', health: null, presets: [], preset: null, files: [], originalFiles: [],
  activeFile: null, graph: null, graphInitialized: false, followExecution: false, playbackSpeed: 1,
  expandedNodeIds: new Set(), recentlyChangedNodeIds: new Set(), abstractionLevel: 3, selectedNodeId: null, explodedNodeId: null, impactFilter: 'off',
  inputs: {}, inputDraftPending: false, workspaceRevision: 0, sourceRevision: 0, edited: false, traceStale: false,
  analyzing: false, analysisPending: false, running: false, playbackEpoch: 0, connectionError: null, analysisError: null,
})

export const EDIT_ANALYSIS_DELAY_MS = 350
/** Trace step budget used when a preset does not declare its own max_steps. */
export const DEFAULT_MAX_STEPS = 400
/** Graphs at or below this size open fully expanded so every statement is visible at once. */
export const AUTO_EXPAND_NODE_LIMIT = 80
/** How long nodes added or changed by an edit keep their highlight. */
export const CHANGE_HIGHLIGHT_MS = 1600
export const selectSteps = (state: State) => state.trace?.steps ?? state.streamedSteps
export const selectActiveStep = (state: State) => selectSteps(state)[state.currentStepIndex] ?? null
export const selectActiveExecutionNodeId = (state: State) => selectActiveStep(state)?.node_id || null
export const selectPreviousExecutionNodeId = (state: State) => selectSteps(state)[state.currentStepIndex - 1]?.node_id || null
export const selectCanPlay = (state: State) => selectSteps(state).length > 1 ||
  (state.running && state.executionTransport === 'stream')
const visitedTraces = new WeakMap<TraceStep[], { index: number; nodes: Set<string> }>()
export function selectVisitedNode(state: State, nodeId: string): boolean {
  const steps = selectSteps(state)
  const index = Math.min(state.currentStepIndex, steps.length - 1)
  let visited = visitedTraces.get(steps)
  if (!visited || visited.index > index) {
    visited = { index: -1, nodes: new Set() }
    visitedTraces.set(steps, visited)
  }
  while (visited.index < index) {
    const node = steps[++visited.index]?.node_id
    if (node) visited.nodes.add(node)
  }
  return visited.nodes.has(nodeId)
}
export const selectEditorStep = (state: State) => state.followExecution ? selectActiveStep(state) :
  state.inspectionStepIndex === null ? null : selectSteps(state)[state.inspectionStepIndex] ?? null

export function runUnavailable(state: State): string | null {
  const { preset, health } = state
  if (!preset) return 'Select an executable preset first.'
  if (!preset.input_schema.executable || (preset.language !== 'python' && preset.language !== 'c')) {
    return 'This preset supports analysis only.'
  }
  if (state.inputDraftPending) return 'Apply or discard the input draft before running.'
  if (!health?.routes.execute) return 'The execution service is unavailable.'
  if (preset.language === 'python') {
    const startupOk = health.sandbox_startup_verified ?? health.docker_available
    const dockerReady = Boolean(health.docker_available && startupOk && health.sandbox_modes.includes('docker'))
    if (!dockerReady) {
      if (state.edited) {
        return 'Edited source requires a sandbox that guarantees Docker isolation.'
      }
      return health.docker_reason
        ? `Python execution requires verified Docker isolation: ${health.docker_reason}`
        : 'Python execution requires verified Docker isolation.'
    }
  }
  if (preset.language === 'c' && !health.sandbox_modes.includes('c_vm')) return 'The C simulator is unavailable.'
  return null
}

export function buildExecutionRequest({
  preset, files, inputs, graph,
}: Pick<State, 'preset' | 'files' | 'inputs' | 'graph'> & Partial<Pick<State, 'edited' | 'health'>>): ExecuteRequest | null {
  if (!preset?.input_schema.executable || (preset.language !== 'python' && preset.language !== 'c')) return null
  const mode: ExecuteRequest['mode'] = preset.language === 'c' ? 'auto' : 'docker'
  return {
    language: preset.language, files, entry_file: preset.entry_file, inputs, max_steps: preset.max_steps ?? DEFAULT_MAX_STEPS, mode,
    ...(graph ? { graph_nodes: graph.nodes } : {}),
  }
}

function inputKey(inputs: Inputs): string {
  return JSON.stringify(inputs, (_key, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : value)
}

type Execution = {
  controller: AbortController
  identity: string
  sourceRevision: number
  files: CodeFile[]
}
type SuccessfulRun = Omit<Execution, 'controller'> & { trace: Trace }
const message = (error: unknown, fallback: string) => error instanceof ApiError ? error.message : fallback

export function compatibleCodeBaseline(previous: SuccessfulRun | undefined, next: SuccessfulRun): Trace | null {
  if (!previous || previous.trace.status !== 'ok' || next.trace.status !== 'ok' ||
    previous.identity !== next.identity || previous.trace.sandbox_mode !== next.trace.sandbox_mode ||
    previous.sourceRevision === next.sourceRevision) return null
  const sameContent = previous.files.length === next.files.length && previous.files.every((file, index) => {
    const current = next.files[index]
    return current?.path === file.path && current.content === file.content && current.language === file.language
  })
  return sameContent ? null : previous.trace
}

export const useWorkspaceStore = create<Workspace>((set, get) => {
  let connection: AbortController | undefined
  let analysis: AbortController | undefined
  let execution: Execution | undefined
  let debounce: ReturnType<typeof setTimeout> | undefined
  let lastSuccess: SuccessfulRun | undefined
  let priorSource: SuccessfulRun | undefined
  let graphRevision: number | undefined
  let changeTimer: ReturnType<typeof setTimeout> | undefined

  function clearChangeHighlight() {
    clearTimeout(changeTimer)
    changeTimer = undefined
  }

  function stopAnalysis() {
    clearTimeout(debounce)
    debounce = undefined
    analysis?.abort()
    analysis = undefined
  }

  function stopExecution() {
    execution?.controller.abort()
    execution = undefined
  }

  function invalidateTrace(state: State) {
    stopExecution()
    return {
      ...emptyExecution, running: false,
      playbackEpoch: state.playbackEpoch + 1,
      traceStale: state.traceStale || !!state.trace || state.streamedSteps.length > 0,
    }
  }

  function fileForStep(state: State, index: number) {
    const path = selectSteps(state)[index]?.file_path
    return state.files.some((file) => file.path === path) ? path ?? state.activeFile : state.activeFile
  }

  async function activatePreset(preset: Preset) {
    const state = get()
    stopAnalysis()
    stopExecution()
    lastSuccess = undefined
    priorSource = undefined
    graphRevision = undefined
    clearChangeHighlight()
    const originalFiles = structuredClone(preset.files)
    set({
      ...emptyExecution, playbackEpoch: state.playbackEpoch + 1, preset, originalFiles, files: structuredClone(originalFiles),
      activeFile: preset.entry_file, inputs: structuredClone(preset.default_inputs), inputDraftPending: false,
      graph: null, graphInitialized: false,
      selectedNodeId: null, explodedNodeId: null, expandedNodeIds: new Set(), recentlyChangedNodeIds: new Set(), edited: false, traceStale: false,
      analyzing: false, analysisPending: false, running: false, analysisError: null,
      workspaceRevision: state.workspaceRevision + 1, sourceRevision: state.sourceRevision + 1,
    })
    await get().analyze()
  }

  return {
    ...initialState(),
    async connect() {
      connection?.abort()
      const controller = new AbortController()
      connection = controller
      const { signal } = controller
      set({ connection: 'checking', health: null, connectionError: null })
      let health: HealthResponse
      try {
        health = await api.ping({ signal })
      } catch (error) {
        if (connection === controller) set({ connection: 'offline', presets: [],
          connectionError: message(error, 'The backend is unavailable.') })
        return
      }
      if (connection !== controller) return
      try {
        const presets = await api.presets({ signal })
        if (connection === controller) set({ health, presets, connection: health.status === 'ok' ? 'connected' : 'degraded' })
      } catch {
        if (connection === controller) set({ health, presets: [], connection: health.status === 'ok' ? 'connected' : 'degraded',
          connectionError: 'The backend responded, but presets could not be loaded.' })
      }
    },
    async loadPreset(id) {
      const preset = get().presets.find((item) => item.id === id)
      if (preset) await activatePreset(preset)
    },
    loadSource(file) {
      return activatePreset({
        id: 'custom-source:' + (get().workspaceRevision + 1),
        title: file.path, category: 'Custom source', language: file.language,
        entry_file: file.path, files: [file], default_inputs: {},
        input_schema: { kind: 'analysis_only', executable: false, fields: [] },
        description: 'Pasted source for static analysis.',
      })
    },
    setInput(key, value) { get().replaceInputs({ ...get().inputs, [key]: value }) },
    setInputDraftPending(presetId, pending) {
      if (get().preset?.id === presetId && get().inputDraftPending !== pending) set({ inputDraftPending: pending })
    },
    applyInputDraft(presetId, input) {
      const preset = get().preset
      if (preset?.id !== presetId) return { inputs: null, errors: { '': 'The active preset changed.' } }
      const result = validateInputs(preset, input)
      if (result.inputs) {
        get().replaceInputs(result.inputs)
        set({ inputDraftPending: false })
      }
      return result
    },
    replaceInputs(inputs) {
      const state = get()
      if (inputKey(state.inputs) === inputKey(inputs)) return
      set({ ...invalidateTrace(state), inputs: structuredClone(inputs), workspaceRevision: state.workspaceRevision + 1 })
    },
    resetInputs() {
      get().replaceInputs(get().preset?.default_inputs ?? {})
      set({ inputDraftPending: false })
    },
    editFile(path, content) {
      const state = get()
      if (!state.files.some((file) => file.path === path && file.content !== content)) return
      stopAnalysis()
      const files = state.files.map((file) => file.path === path ? { ...file, content } : file)
      const edited = files.some((file, index) => file.content !== state.originalFiles[index]?.content)
      set({
        ...invalidateTrace(state), files, edited, analyzing: false,
        analysisPending: true, analysisError: null, sourceRevision: state.sourceRevision + 1,
        workspaceRevision: state.workspaceRevision + 1,
      })
      debounce = setTimeout(() => { void get().analyze() }, EDIT_ANALYSIS_DELAY_MS)
    },
    setActiveFile(path) {
      const state = get()
      if (state.activeFile !== path && state.files.some((file) => file.path === path)) {
        set({ activeFile: path, followExecution: false, inspectionStepIndex: null })
      }
    },
    async analyze(level = get().abstractionLevel) {
      flushPendingEdits()
      const { files, preset, sourceRevision } = get()
      if (!preset) return
      stopAnalysis()
      const controller = new AbortController()
      analysis = controller
      set({ analyzing: true, analysisPending: false, analysisError: null })
      try {
        const graph = await api.analyze({
          files, entry_file: preset.entry_file, language: 'auto', abstraction_level: level,
        }, { signal: controller.signal })
        if (analysis !== controller) return
        const { selectedNodeId, explodedNodeId, expandedNodeIds, graphInitialized, graph: previous } = get()
        const index = indexGraph(graph)
        const ids = index.nodes
        // Highlight only what a source edit changed, not what a level switch revealed.
        const changed = previous && graphRevision !== undefined && graphRevision !== sourceRevision
          ? changedNodeIds(previous, graph) : new Set<string>()
        graphRevision = sourceRevision
        clearChangeHighlight()
        if (changed.size) {
          changeTimer = setTimeout(() => {
            changeTimer = undefined
            if (get().graph === graph) set({ recentlyChangedNodeIds: new Set() })
          }, CHANGE_HIGHLIGHT_MS)
        }
        set({
          graph, graphInitialized: graphInitialized || ids.size > 0, abstractionLevel: level, analyzing: false,
          recentlyChangedNodeIds: changed,
          selectedNodeId: selectedNodeId && ids.has(selectedNodeId) ? selectedNodeId : null,
          explodedNodeId: explodedNodeId && ids.has(explodedNodeId) ? explodedNodeId : null,
          expandedNodeIds: ids.size <= AUTO_EXPAND_NODE_LIMIT ? new Set(index.children.keys()) :
            graphInitialized ? new Set([...expandedNodeIds].filter((id) => ids.has(id))) :
              new Set(ids.has(graph.root_node_id) ? [graph.root_node_id] : []),
        })
      } catch (error) {
        if (analysis === controller) set({ analyzing: false, analysisError: message(error, 'Analysis could not be loaded.') })
      } finally {
        if (analysis === controller) analysis = undefined
      }
    },
    cancelAnalysis() {
      stopAnalysis()
      set({ analyzing: false, analysisPending: false })
    },
    setAbstractionLevel(level) { return get().analyze(level) },
    async run(transport = 'rest') {
      flushPendingEdits()
      let state = get()
      if (state.running || state.analyzing) return
      const blockedReason = runUnavailable(state)
      if (blockedReason) {
        if (state.preset?.language === 'python') {
          set({ executionError: blockedReason })
        }
        return
      }
      if (state.analysisPending) {
        await get().analyze()
        state = get()
        if (state.running || state.analyzing || state.analysisPending || runUnavailable(state)) return
      }
      const body = buildExecutionRequest(state)
      if (!body) return
      const task: Execution = {
        controller: new AbortController(),
        sourceRevision: state.sourceRevision,
        files: body.files,
        identity: JSON.stringify([state.preset?.id, body.language, body.entry_file, inputKey(body.inputs),
          body.max_steps, body.mode, state.health?.version, body.graph_nodes ? state.abstractionLevel : null]),
      }
      execution = task
      const { signal } = task.controller
      set({ ...emptyExecution, playbackEpoch: state.playbackEpoch + 1, running: true, traceStale: false, executionTransport: transport })
      try {
        const trace = transport === 'stream'
          ? await streamExecution(body, {
            signal,
            onStarted: () => { if (execution === task && !signal.aborted) set({ streamStarted: true }) },
            onStep: (step) => get().receiveTraceStep(signal, step),
          })
          : await api.execute(body, { signal })
        get().completeExecution(signal, trace)
      } catch (error) {
        if (execution === task) {
          execution = undefined
          set({
            running: false, isPlaying: false, playbackMotionIndex: null,
            executionOutcome: error instanceof ApiError && error.kind === 'timeout' ? 'timed-out' : 'failed',
            executionError: message(error, 'Sandbox execution failed.'),
          })
        }
      }
    },
    cancelExecution() {
      if (!execution) return
      stopExecution()
      set((state) => ({
        running: false, isPlaying: false, playbackMotionIndex: null,
        playbackEpoch: state.playbackEpoch + 1, executionOutcome: 'cancelled',
      }))
    },
    receiveTraceStep(session, step) {
      if (execution?.controller.signal !== session || session.aborted) return
      const state = get()
      if (step.step_index !== state.streamedSteps.length) return
      set({
        streamedSteps: [...state.streamedSteps, step],
        ...(state.followExecution && step.step_index === state.currentStepIndex &&
          state.files.some((file) => file.path === step.file_path) ? { activeFile: step.file_path } : {}),
      })
    },
    completeExecution(session, trace) {
      if (execution?.controller.signal !== session || session.aborted) return
      const { identity, sourceRevision, files } = execution
      execution = undefined
      let baselineTrace = null
      if (trace.status === 'ok') {
        const current = { identity, sourceRevision, files, trace }
        if (compatibleCodeBaseline(lastSuccess, current)) priorSource = lastSuccess
        baselineTrace = compatibleCodeBaseline(priorSource, current)
        lastSuccess = current
      }
      const state = get()
      const first = trace.steps[0]
      const dockerLost = trace.status === 'error' && /^\[DOCKER_(UNAVAILABLE|STARTUP_FAILED)\]/.test(trace.stderr)
      const nextHealth = dockerLost && state.health ? {
        ...state.health,
        docker_available: false,
        sandbox_startup_verified: false,
        docker_reason: trace.stderr,
        sandbox_modes: state.health.sandbox_modes.filter((mode) => mode !== 'docker'),
      } : state.health
      set({
        trace, baselineTrace, streamedSteps: [], currentStepIndex: Math.min(state.currentStepIndex, Math.max(0, trace.steps.length - 1)),
        running: false, traceStale: false,
        ...(dockerLost ? { health: nextHealth, executionError: trace.stderr, executionOutcome: 'failed' as const } : {}),
        ...(trace.status !== 'ok' ? { isPlaying: false, playbackMotionIndex: null } : {}),
        ...(state.followExecution && state.streamedSteps.length === 0 && first &&
          state.files.some((file) => file.path === first.file_path) ? { activeFile: first.file_path } : {}),
      })
    },
    selectNode(id) {
      const state = get()
      const node = state.graph ? indexGraph(state.graph).nodes.get(id) : undefined
      if (node) set({
        selectedNodeId: id, followExecution: false, inspectionStepIndex: null,
        activeFile: state.files.some((file) => file.path === node.file_path) ? node.file_path : state.activeFile,
      })
    },
    selectStep(index) {
      const state = get()
      if (!Number.isInteger(index) || !selectSteps(state)[index]) return
      set({ currentStepIndex: index, playbackMotionIndex: null, ...(state.followExecution ? { activeFile: fileForStep(state, index) } : {}) })
    },
    navigateToStep(index) {
      const state = get()
      const count = selectSteps(state).length
      if (!Number.isFinite(index) || count === 0) return
      const step = Math.max(0, Math.min(Math.trunc(index), count - 1))
      set({ currentStepIndex: step, inspectionStepIndex: step, activeFile: fileForStep(state, step),
        isPlaying: false, playbackMotionIndex: null })
    },
    advancePlayback() {
      const state = get()
      if (!state.isPlaying) return
      const index = state.currentStepIndex + 1
      if (!selectSteps(state)[index]) {
        if (!state.running) get().setPlaying(false)
        return
      }
      set({ currentStepIndex: index, playbackMotionIndex: index,
        ...(state.followExecution ? { activeFile: fileForStep(state, index) } : {}) })
    },
    restartPlayback() {
      const state = get()
      if (selectSteps(state).length === 0) return
      set({
        currentStepIndex: 0, inspectionStepIndex: null, playbackMotionIndex: null, playbackEpoch: state.playbackEpoch + 1,
        isPlaying: selectCanPlay(state), ...(state.followExecution ? { activeFile: fileForStep(state, 0) } : {}),
      })
    },
    setFollowExecution(follow) {
      const state = get()
      set({ followExecution: follow, inspectionStepIndex: null,
        ...(follow ? { activeFile: fileForStep(state, state.currentStepIndex) } : {}) })
    },
    setPlaybackSpeed(speed) { if ([0.25, 0.5, 1, 2, 4].includes(speed)) set({ playbackSpeed: speed }) },
    setPlaying(playing) {
      const state = get()
      if (playing && selectCanPlay(state) && !state.running && state.currentStepIndex >= selectSteps(state).length - 1) {
        get().restartPlayback()
        return
      }
      const next = playing && selectCanPlay(state)
      if (state.isPlaying !== next || (!next && state.playbackMotionIndex !== null)) {
        set({ isPlaying: next, playbackMotionIndex: null })
      }
    },
    toggleNode(id) {
      set((state) => {
        const expandedNodeIds = new Set(state.expandedNodeIds)
        if (expandedNodeIds.has(id)) expandedNodeIds.delete(id)
        else expandedNodeIds.add(id)
        return { expandedNodeIds }
      })
    },
    setExpandedNodes(ids) { set({ expandedNodeIds: new Set(ids) }) },
    setImpactFilter(impactFilter) { set({ impactFilter }) },
    openExplodedView(id) {
      if (get().graph?.nodes.some((node) => node.id === id)) set({ explodedNodeId: id })
    },
    closeExplodedView() { if (get().explodedNodeId !== null) set({ explodedNodeId: null }) },
    reset() {
      const state = get()
      connection?.abort()
      connection = undefined
      stopAnalysis()
      stopExecution()
      lastSuccess = undefined
      priorSource = undefined
      graphRevision = undefined
      clearChangeHighlight()
      set({ ...initialState(), playbackEpoch: state.playbackEpoch + 1,
        workspaceRevision: state.workspaceRevision + 1, sourceRevision: state.sourceRevision + 1 })
    },
  }
})
