import type { ComponentType } from 'react'
import type { BottleneckReport, CodeFile, CodeGraphResponse, ExecutionTraceResponse, GraphNode, TraceStep } from '../api/contracts'

type Graph = CodeGraphResponse | null
type Trace = ExecutionTraceResponse | null
type Jump = (id: string) => void
type Edit = (path: string, code: string) => void

export interface EditorProps {
  files: CodeFile[]
  originalFiles: CodeFile[]
  activeFile: string | null
  selectedNode: GraphNode | null
  activeStep: TraceStep | null
  graph: Graph
  trace: Trace
  baselineTrace: Trace
  theme?: 'vs' | 'vs-dark'
  editDebounceMs: number
  onChangeFile: (path: string) => void
  onEditCode: Edit
  onCursorSelectNode: Jump
  onRunSandbox: () => Promise<void>
  canRunSandbox?: boolean
  runDisabledReason?: string | null
}
export interface AssistantProps {
  graph: Graph
  trace: Trace
  selectedNodeId: string | null
  onJumpToNode: Jump
  onApplySuggestedCode: Edit
  suggestedQuestion?: string
  workspaceRevision?: number
}
export interface BottleneckProps {
  bottlenecks: BottleneckReport[]
  baselineTrace: Trace
  currentTrace: Trace
  onJumpToNode: Jump
}
export interface HardwareProps {
  trace: Trace
  showCpu?: boolean
  steps?: TraceStep[]
  currentStepIndex: number
  onSelectStep: (index: number) => void
  onJumpToNode: Jump
}

const files = import.meta.glob<Record<string, unknown>>('./{editor,ai,hardware}/*.tsx', { eager: true })
interface AiSessionState {
  pending: boolean
  groupsPending: boolean
  advicePending: boolean
  clearChat: () => void
}
interface AiSessionStore {
  getState: () => AiSessionState
  subscribe: (listener: (state: AiSessionState) => void) => () => void
}
const sessions = import.meta.glob<{ useAiSession: AiSessionStore }>(
  './ai/aiSessionStore.ts', { eager: true },
)

function panel<Props>(folder: string, name: string) {
  const file = files['./' + folder + '/' + name + '.tsx']
  const component = file?.[name] ?? file?.default
  return typeof component === 'function' ? component as ComponentType<Props> : null
}

export const SourcePanel = panel<EditorProps>('editor', 'CodeEditorPanel')
export const AssistantPanel = panel<AssistantProps>('ai', 'AIChatPanel')
export const BottlenecksPanel = panel<BottleneckProps>('ai', 'BottleneckPanel')
export const HardwarePanel = panel<HardwareProps>('hardware', 'HardwareVizPanel')

export async function flushMountedEditor() {
  const editor = files['./editor/CodeEditorPanel.tsx']
  if (!editor) return
  if (typeof editor.flushPendingEdits !== 'function') throw new Error('The editor does not expose a draft flush.')
  await editor.flushPendingEdits()
}

export function resetAssistantConversation(session?: AiSessionStore) {
  if (!session) return
  session.getState().clearChat()
  const pending = (state: AiSessionState) => state.pending || state.groupsPending || state.advicePending
  if (!pending(session.getState())) return
  // The published module has a global session and no cancellation API. Keep
  // the next workspace's panels unmounted until all previous writes finish.
  return new Promise<void>((resolve) => {
    const unsubscribe = session.subscribe((state) => {
      if (pending(state)) return
      unsubscribe()
      state.clearChat()
      resolve()
    })
  })
}

export function clearAssistantConversation() {
  return resetAssistantConversation(sessions['./ai/aiSessionStore.ts']?.useAiSession)
}
