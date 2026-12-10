/**
 * Shashank-owned session state for the AI panels.
 *
 * App.tsx remounts the Inspector panel on every tab switch (PanelBoundary key={tab}),
 * so chat history, AI group names and bottleneck advice live here instead of in
 * component state. Requests keep running across tab switches and land here.
 */
import { create } from 'zustand'
import type { AIMode, Citation } from '../../../../contracts/types'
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
  clearChat: () => void
}

let nextId = 1

export const useAiSession = create<AiSession>((set) => ({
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
  clearChat: () => set({ messages: [] }),
}))
