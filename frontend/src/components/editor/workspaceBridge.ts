/**
 * Read-only bridge into Jeevan's workspace store.
 *
 * App.tsx passes the frozen prop contracts only (no graph/trace to CodeEditorPanel, no
 * files to AIChatPanel). These selectors read the few extra fields the Shashank panels need.
 * The store is viewed through a minimal structural type so this keeps compiling when the
 * store's own types evolve (e.g. Jeevan's branch adds originalFiles / nullable fields).
 * Each selector returns a stable reference, which zustand needs to avoid re-render loops.
 */
import { useWorkspaceStore } from '../../store/useWorkspaceStore'
import type {
  CodeFile,
  CodeGraphResponse,
  ExecutionTraceResponse,
} from '../../../../contracts/types'

interface WorkspaceView {
  graph?: CodeGraphResponse | null
  trace?: ExecutionTraceResponse | null
  baselineTrace?: ExecutionTraceResponse | null
  files?: CodeFile[]
  originalFiles?: CodeFile[]
  analyzing?: boolean
  analysisPending?: boolean // Jeevan's debounced-analysis flag (absent on main's store)
}

function view(state: unknown): WorkspaceView {
  return (state ?? {}) as WorkspaceView
}

export const useWorkspaceGraph = () => useWorkspaceStore((s) => view(s).graph ?? null)
export const useWorkspaceTrace = () => useWorkspaceStore((s) => view(s).trace ?? null)
export const useWorkspaceBaselineTrace = () => useWorkspaceStore((s) => view(s).baselineTrace ?? null)
export const useWorkspaceFiles = () => useWorkspaceStore((s) => view(s).files)
export const useWorkspaceOriginalFiles = () => useWorkspaceStore((s) => view(s).originalFiles)

// Non-hook reads of the live store, for event handlers and timers that must not act on
// props from an older render (e.g. a debounce firing after a preset switch).
export function readWorkspaceFiles(): CodeFile[] | undefined {
  return view(useWorkspaceStore.getState()).files
}

/** True while the workspace is (re-)analyzing, i.e. graph line ranges may not match the editor. */
export function isWorkspaceAnalyzing(): boolean {
  const state = view(useWorkspaceStore.getState())
  return Boolean(state.analyzing || state.analysisPending)
}
