import { runUnavailable, useWorkspaceStore } from '../store/useWorkspaceStore'

export type FlushEditor = () => void | Promise<void>
export type Transport = 'rest' | 'stream'

export function executionRestriction(state: ReturnType<typeof useWorkspaceStore.getState>) {
  return runUnavailable(state) ?? (state.preset?.language === 'python'
    ? 'Python execution is blocked until the sandbox guarantees Docker isolation.' : null)
}

export function createWorkspaceCommands(flushEditor: FlushEditor) {
  let runPending = false

  async function flush() {
    try {
      await flushEditor()
    } catch {
      throw new Error('Editor changes could not be saved to the workspace. Try again before continuing.')
    }
  }

  async function currentGraph(state: ReturnType<typeof useWorkspaceStore.getState>) {
    if (!state.preset) throw new Error('Select a preset first.')
    if (!state.graph || state.analysisPending || state.analyzing) await state.analyze()
    const current = useWorkspaceStore.getState()
    if (current.sourceRevision !== state.sourceRevision || current.originalFiles !== state.originalFiles) {
      throw new Error('The workspace changed during analysis. Try again with the current source.')
    }
    if (!current.graph || current.analyzing || current.analysisPending) {
      throw new Error(current.analysisError ?? 'The current source needs a successful analysis.')
    }
    return { ...current, graph: current.graph }
  }

  return {
    flush,
    async run(transport: Transport) {
      if (runPending || useWorkspaceStore.getState().running) return
      runPending = true
      const original = useWorkspaceStore.getState().originalFiles
      try {
        await flush()
        const flushed = useWorkspaceStore.getState()
        if (original !== flushed.originalFiles) throw new Error('The preset changed before execution.')
        const blocked = executionRestriction(flushed)
        if (blocked) throw new Error(blocked)
        const ready = await currentGraph(flushed)
        const lateBlock = executionRestriction(ready)
        if (lateBlock) throw new Error(lateBlock)
        if (ready.workspaceRevision !== flushed.workspaceRevision) {
          throw new Error('The inputs changed while preparing execution. Run again to use the current inputs.')
        }
        await ready.run(transport)
      } finally {
        runPending = false
      }
    },
    async exportSnapshot() {
      const original = useWorkspaceStore.getState().originalFiles
      await flush()
      const state = useWorkspaceStore.getState()
      if (original !== state.originalFiles) throw new Error('The preset changed before export.')
      if (state.inputDraftPending) throw new Error('Apply or discard pending inputs before exporting.')
      if (!state.health?.routes.export) throw new Error('The backend export service is unavailable.')
      const ready = await currentGraph(state)
      if (ready.inputDraftPending) throw new Error('Apply or discard pending inputs before exporting.')
      return {
        title: ready.preset?.title,
        graph: ready.graph,
        files: ready.files,
        trace: ready.traceStale || ready.running ? null : ready.trace,
      }
    },
  }
}
