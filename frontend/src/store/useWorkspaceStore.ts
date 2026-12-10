import { create } from 'zustand'
import { api, type AbstractionLevel, type CodeFile, type CodeGraph, type Preset, type Trace } from '../api/client'

type Connection = 'checking' | 'connected' | 'offline'
type Workspace = {
  connection: Connection
  presets: Preset[]
  preset: Preset | null
  files: CodeFile[]
  activeFile: string | null
  graph: CodeGraph | null
  trace: Trace | null
  baselineTrace: Trace | null
  currentStepIndex: number
  isPlaying: boolean
  playbackSpeed: number
  expandedNodeIds: Set<string>
  abstractionLevel: AbstractionLevel
  selectedNodeId: string | null
  impactFilter: 'off' | 'upstream' | 'downstream' | 'both'
  inputs: Record<string, unknown>
  edited: boolean
  analyzing: boolean
  running: boolean
  error: string | null
  connect: () => Promise<void>
  loadPreset: (id: string) => Promise<void>
  analyze: (level?: AbstractionLevel) => Promise<void>
  run: () => Promise<void>
  editFile: (path: string, content: string) => void
  selectNode: (id: string, expandAncestors?: boolean) => void
  selectStep: (index: number) => void
}

const initialState = {
  connection: 'checking' as Connection,
  presets: [],
  preset: null,
  files: [],
  activeFile: null,
  graph: null,
  trace: null,
  baselineTrace: null,
  currentStepIndex: 0,
  isPlaying: false,
  playbackSpeed: 1,
  expandedNodeIds: new Set<string>(),
  abstractionLevel: 2 as AbstractionLevel,
  selectedNodeId: null,
  impactFilter: 'off' as const,
  inputs: {},
  edited: false,
  analyzing: false,
  running: false,
  error: null,
}

function withExpandedAncestors(
  graph: CodeGraph | null,
  expandedNodeIds: Set<string>,
  targetNodeId: string,
): Set<string> {
  if (!graph) return expandedNodeIds
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const next = new Set(expandedNodeIds)
  let current = byId.get(targetNodeId)
  const visited = new Set<string>()
  while (current?.parent_id && !visited.has(current.parent_id)) {
    visited.add(current.parent_id)
    next.add(current.parent_id)
    current = byId.get(current.parent_id)
  }
  return next
}

export const useWorkspaceStore = create<Workspace>((set, get) => {
  let connectionRequest = 0
  let analysisRequest = 0
  let executionRequest = 0

  return {
    ...initialState,
    async connect() {
      const request = ++connectionRequest
      set({ connection: 'checking', error: null })
      try {
        await api.ping()
      } catch {
        if (request === connectionRequest) set({ connection: 'offline', presets: [] })
        return
      }
      try {
        const presets = await api.presets()
        if (request === connectionRequest) set({ presets, connection: 'connected' })
      } catch {
        if (request === connectionRequest) {
          set({ connection: 'connected', presets: [], error: 'The backend responded, but presets could not be loaded.' })
        }
      }
    },
    async loadPreset(id) {
      const preset = get().presets.find((item) => item.id === id)
      if (!preset) return
      executionRequest += 1
      set({
        preset,
        files: preset.files,
        activeFile: preset.entry_file,
        inputs: preset.default_inputs,
        graph: null,
        trace: null,
        baselineTrace: null,
        currentStepIndex: 0,
        isPlaying: false,
        selectedNodeId: null,
        edited: false,
        running: false,
      })
      await get().analyze()
    },
    async analyze(level = get().abstractionLevel) {
      const { files, preset } = get()
      if (!preset) return
      const request = ++analysisRequest
      set({ analyzing: true, error: null })
      try {
        const graph = await api.analyze(files, preset.entry_file, level)
        if (request !== analysisRequest) return
        const selectedNodeId = get().selectedNodeId
        set({
          graph,
          abstractionLevel: level,
          analyzing: false,
          selectedNodeId: graph.nodes.some((node) => node.id === selectedNodeId) ? selectedNodeId : null,
          expandedNodeIds: new Set([graph.root_node_id]),
        })
      } catch {
        if (request === analysisRequest) set({ analyzing: false, error: 'Analysis could not be loaded.' })
      }
    },
    async run() {
      const { preset, inputs, edited, connection, running, graph } = get()
      if (
        !preset ||
        edited ||
        running ||
        connection !== 'connected' ||
        (preset.language !== 'python' && preset.language !== 'c')
      ) {
        return
      }
      const request = ++executionRequest
      set({ running: true, isPlaying: false, error: null })
      try {
        const trace = await api.execute(preset, inputs, graph?.nodes)
        if (request === executionRequest) {
          const prevTrace = get().trace
          const firstStep = trace.steps[0]
          const nextExpanded = firstStep
            ? withExpandedAncestors(get().graph, get().expandedNodeIds, firstStep.node_id)
            : get().expandedNodeIds
          const firstNode = firstStep
            ? get().graph?.nodes.find((n) => n.id === firstStep.node_id)
            : undefined
          set({
            trace,
            baselineTrace: prevTrace,
            currentStepIndex: 0,
            running: false,
            expandedNodeIds: nextExpanded,
            selectedNodeId: firstNode ? firstNode.id : get().selectedNodeId,
          })
        }
      } catch {
        if (request === executionRequest) set({ running: false, error: 'Sandbox execution failed.' })
      }
    },
    editFile(path, content) {
      const { files, trace } = get()
      if (!files.some((file) => file.path === path && file.content !== content)) return
      executionRequest += 1
      set({
        files: files.map((file) => (file.path === path ? { ...file, content } : file)),
        edited: true,
        baselineTrace: trace ?? get().baselineTrace,
        trace: null,
        currentStepIndex: 0,
        isPlaying: false,
        running: false,
      })
      void get().analyze()
    },
    selectNode(id, expandAncestors = false) {
      const { graph, expandedNodeIds, files, activeFile } = get()
      const node = graph?.nodes.find((candidate) => candidate.id === id)
      if (!node) return
      set({
        selectedNodeId: id,
        expandedNodeIds: expandAncestors ? withExpandedAncestors(graph, expandedNodeIds, id) : expandedNodeIds,
        activeFile: files.some((file) => file.path === node.file_path) ? node.file_path : activeFile,
      })
    },
    selectStep(index) {
      const step = get().trace?.steps[index]
      if (!step) return
      set({ currentStepIndex: index })
      get().selectNode(step.node_id, true)
    },
  }
})
