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
  preset?: { id?: string | null } | null
  graph?: CodeGraphResponse | null
  trace?: ExecutionTraceResponse | null
  baselineTrace?: ExecutionTraceResponse | null
  files?: CodeFile[]
  originalFiles?: CodeFile[]
  analyzing?: boolean
  analysisPending?: boolean // Jeevan's debounced-analysis flag (absent on main's store)
  sourceRevision?: number // bumps on every source edit (not on runs or playback)
}

function view(state: unknown): WorkspaceView {
  return (state ?? {}) as WorkspaceView
}

// Workspace identity. The store replaces `originalFiles` (a fresh clone) exactly when a preset
// is loaded, a source file is imported or the workspace is reset; edits, runs, restarts and
// playback never touch it. `playbackEpoch` / `workspaceRevision` are NOT usable here: they also
// bump on every run, restart, edit and input change, which would wipe the chat mid-session.
const workspaceIds = new WeakMap<object, number>()
let nextWorkspaceId = 1

function workspaceKeyOf(state: WorkspaceView): string | null {
  if (!state.preset) return null
  const anchor: object = state.originalFiles ?? state.preset
  let id = workspaceIds.get(anchor)
  if (id === undefined) {
    id = nextWorkspaceId++
    workspaceIds.set(anchor, id)
  }
  return (state.preset.id ?? '') + '#' + id
}

export const useWorkspaceKey = () => useWorkspaceStore((s) => workspaceKeyOf(view(s)))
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

/** What an AI response is valid for: the workspace it was asked in and the source revision. */
export interface WorkspaceScope {
  workspaceKey: string | null
  sourceRevision: number
}

export function readWorkspaceScope(): WorkspaceScope {
  const state = view(useWorkspaceStore.getState())
  return { workspaceKey: workspaceKeyOf(state), sourceRevision: state.sourceRevision ?? 0 }
}

/** Fires when the user switches workspace (preset load, source import, reset) - not on runs. */
export function subscribeWorkspaceSwitch(onSwitch: () => void): () => void {
  let last = workspaceKeyOf(view(useWorkspaceStore.getState()))
  return useWorkspaceStore.subscribe((nextState) => {
    const next = workspaceKeyOf(view(nextState))
    if (next === last) return
    last = next
    onSwitch()
  })
}

/** True while the workspace is (re-)analyzing, i.e. graph line ranges may not match the editor. */
export function isWorkspaceAnalyzing(): boolean {
  const state = view(useWorkspaceStore.getState())
  return Boolean(state.analyzing || state.analysisPending)
}
