/**
 * Shashank-owned session state for the AI panels.
 *
 * App.tsx remounts the Inspector panel on every tab switch (PanelBoundary key={tab}),
 * so chat history, AI group names and bottleneck advice live here instead of in
 * component state. Requests keep running across tab switches and land here.
 *
 * Every AI request is scoped: it records the workspace and source revision it was asked in.
 * Switching workspace (preset load, source import, reset) aborts in-flight requests and wipes
 * the session; a reply whose source changed while it was in flight is discarded with a note,
 * because its citations point at lines that may have moved. Runs/playback never reset it.
 */
import { create } from 'zustand'
import type { AIMode, Citation } from '../../../../contracts/types'
import { readWorkspaceScope, subscribeWorkspaceSwitch, type WorkspaceScope } from '../editor/workspaceBridge'
import type { BottleneckAdviceResponse, GroupResponse } from './aiApi'

export interface ChatMessage {
  id: number
  role: 'user' | 'assistant' | 'error'
  text: string
  citations?: Citation[]
  aiMode?: AIMode
  /** Node selected when the question was asked (target for "Apply suggested code"). */
  nodeId?: string | null
}

interface AiSession {
  revision: number
  scope: string | null
  messages: ChatMessage[]
  pending: boolean
  groups: GroupResponse | null
  groupsFor: string | null
  groupsPending: boolean
  advice: BottleneckAdviceResponse | null
  adviceFor: unknown
  advicePending: boolean
  adviceError: string | null
  push: (message: Omit<ChatMessage, 'id'>) => void
  syncScope: (nextScope: string | null) => void
  clearChat: () => void
}

let nextId = 1
const activeControllers = new Set<AbortController>()

function abortInFlightRequests() {
  for (const controller of activeControllers) controller.abort()
  activeControllers.clear()
}

export const STALE_SOURCE_NOTE =
  'The code changed while I was answering, so that reply was discarded. Ask again for an answer about the current code.'

/** 'current': show it. 'source-changed': discard with a note. 'cancelled': drop silently. */
export type AiRequestStatus = 'current' | 'source-changed' | 'cancelled'

export interface AiRequest {
  revision: number
  scope: WorkspaceScope
  signal: AbortSignal
  status: () => AiRequestStatus
  /** True while this request still belongs to the live session (it may reset its pending flag). */
  ownsSession: () => boolean
  finish: () => void
}

export function startAiRequest(): AiRequest {
  const controller = new AbortController()
  activeControllers.add(controller)
  const revision = useAiSession.getState().revision
  const scope = readWorkspaceScope()
  const ownsSession = () => useAiSession.getState().revision === revision
  return {
    revision,
    scope,
    signal: controller.signal,
    ownsSession,
    status: () => {
      if (controller.signal.aborted || !ownsSession()) return 'cancelled'
      const live = readWorkspaceScope()
      if (live.workspaceKey !== scope.workspaceKey) return 'cancelled'
      if (live.sourceRevision !== scope.sourceRevision) return 'source-changed'
      return 'current'
    },
    finish: () => {
      activeControllers.delete(controller)
    },
  }
}

export const useAiSession = create<AiSession>((set) => ({
  revision: 0,
  scope: null,
  messages: [],
  pending: false,
  groups: null,
  groupsFor: null,
  groupsPending: false,
  advice: null,
  adviceFor: null,
  advicePending: false,
  adviceError: null,
  push: (message) => set((state) => ({ messages: [...state.messages, { ...message, id: nextId++ }] })),
  syncScope: (nextScope) => {
    const current = useAiSession.getState()
    if (nextScope === null) return
    if (current.scope !== null && current.scope !== nextScope) {
      current.clearChat()
    }
    if (useAiSession.getState().scope !== nextScope) {
      set({ scope: nextScope })
    }
  },
  clearChat: () => {
    abortInFlightRequests()
    set((state) => ({
      revision: state.revision + 1,
      scope: null,
      messages: [],
      pending: false,
      groups: null,
      groupsFor: null,
      groupsPending: false,
      advice: null,
      adviceFor: null,
      advicePending: false,
      adviceError: null,
    }))
  },
}))

subscribeWorkspaceSwitch(() => {
  useAiSession.getState().clearChat()
})
