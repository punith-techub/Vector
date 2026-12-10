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
}

function view(state: unknown): WorkspaceView {
  return (state ?? {}) as WorkspaceView
}

export const useWorkspaceGraph = () => useWorkspaceStore((s) => view(s).graph ?? null)
export const useWorkspaceTrace = () => useWorkspaceStore((s) => view(s).trace ?? null)
export const useWorkspaceBaselineTrace = () => useWorkspaceStore((s) => view(s).baselineTrace ?? null)
export const useWorkspaceFiles = () => useWorkspaceStore((s) => view(s).files)
export const useWorkspaceOriginalFiles = () => useWorkspaceStore((s) => view(s).originalFiles)
