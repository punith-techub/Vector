/**
 * Shashank-owned session state for the AI panels.
 *
 * App.tsx remounts the Inspector panel on every tab switch (PanelBoundary key={tab}),
 * so chat history, AI group names and bottleneck advice live here instead of in
 * component state. Requests keep running across tab switches and land here.
 */
import { create } from 'zustand'
import type { AIMode, Citation } from '../../../../contracts/types'
import { subscribeWorkspaceSessionReset } from '../editor/workspaceBridge'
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

export function startAiRequest(): { revision: number; signal: AbortSignal; finish: () => void } {
  const controller = new AbortController()
  activeControllers.add(controller)
  return {
    revision: useAiSession.getState().revision,
    signal: controller.signal,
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

subscribeWorkspaceSessionReset(() => {
  useAiSession.getState().clearChat()
})
