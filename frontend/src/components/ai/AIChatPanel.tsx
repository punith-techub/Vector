import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Bot, Layers, Send, Trash2, User, Wand2 } from 'lucide-react'
import type {
  Citation,
  CodeGraphResponse,
  ExecutionTraceResponse,
  GraphNode,
} from '../../../../contracts/types'
import { findNarrowestNode, samePath, spliceLines } from '../editor/editorSync'
import {
  readWorkspaceScope, useWorkspaceEpoch, useWorkspaceFiles, useWorkspacePresetId,
} from '../editor/workspaceBridge'
import { aiApi } from './aiApi'
import { startAiRequest, useAiSession, type ChatMessage } from './aiSessionStore'
import { ImpactSummaryCard } from './ImpactSummaryCard'

export interface AIChatPanelProps {
  graph: CodeGraphResponse | null
  trace: ExecutionTraceResponse | null
  selectedNodeId: string | null
  onJumpToNode: (nodeId: string) => void
  onApplySuggestedCode: (path: string, content: string) => void
  workspaceRevision?: number
}

export const PROMPT_CHIPS = [
  'Explain customer-transaction flow',
  'What breaks if I edit this function?',
  'Why is this line slow or using high RAM?',
] as const

const CITE_RE = /\[([^\]\s:]+(?:\.[A-Za-z0-9]+)):(\d+)\]/g
const FENCE_RE = /```[\w+-]*\n([\s\S]*?)```/g

function resolveCitation(graph: CodeGraphResponse | null, citations: Citation[] | undefined, file: string, line: number): string | null {
  const cited = citations?.find((c) => samePath(c.file_path, file) && c.line === line && c.node_id)
  if (cited?.node_id) return cited.node_id
  return findNarrowestNode(graph?.nodes, file, line)?.id ?? null
}

function firstCodeBlock(text: string): string | null {
  FENCE_RE.lastIndex = 0
  const match = FENCE_RE.exec(text)
  return match?.[1]?.trimEnd() ?? null
}

/** Inline renderer: fenced code, `code`, and clickable [file:line] references (only if grounded). */
function MessageBody({ message, graph, onJump }: { message: ChatMessage; graph: CodeGraphResponse | null; onJump: (id: string) => void }) {
  const parts: ReactNode[] = []
  const text = message.text
  let cursor = 0
  let key = 0
  FENCE_RE.lastIndex = 0
  const inline = (segment: string) => {
    const out: ReactNode[] = []
    let last = 0
    for (const match of segment.matchAll(CITE_RE)) {
      const [whole, file = '', lineText = ''] = match
      const index = match.index ?? 0
      out.push(...codeSpans(segment.slice(last, index)))
      const nodeId = resolveCitation(graph, message.citations, file, Number(lineText))
      out.push(nodeId
        ? <button key={'c' + key++} type="button" onClick={() => onJump(nodeId)} title={'Jump to ' + nodeId}
            className="mx-0.5 rounded bg-[var(--surface)] px-1 font-mono text-[10px] text-[var(--execution)] hover:underline">{file}:{lineText}</button>
        : <span key={'c' + key++} className="font-mono text-[10px] text-[var(--muted)]">{whole}</span>)
      last = index + whole.length
    }
    out.push(...codeSpans(segment.slice(last)))
    return out
  }
  const codeSpans = (segment: string) => segment.split(/(`[^`\n]+`)/g).map((piece) =>
    piece.startsWith('`') && piece.endsWith('`') && piece.length > 2
      ? <code key={'k' + key++} className="rounded bg-[var(--surface)] px-1 font-mono text-[11px]">{piece.slice(1, -1)}</code>
      : <span key={'t' + key++}>{piece}</span>)

  for (const match of text.matchAll(FENCE_RE)) {
    const index = match.index ?? 0
    parts.push(<span key={'p' + key++}>{inline(text.slice(cursor, index))}</span>)
    parts.push(<pre key={'f' + key++} className="my-1.5 overflow-x-auto rounded bg-[var(--canvas)] p-2 font-mono text-[11px]">{match[1]}</pre>)
    cursor = index + match[0].length
  }
  parts.push(<span key={'p' + key++}>{inline(text.slice(cursor))}</span>)
  return <div className="whitespace-pre-wrap break-words">{parts}</div>
}

/** Natural-language Q&A grounded in the verified graph, with citation pills and impact summary. */
export function AIChatPanel({
  graph, trace, selectedNodeId, onJumpToNode, onApplySuggestedCode, workspaceRevision,
}: AIChatPanelProps) {
  const { messages, pending, groups, groupsFor, groupsPending, push, syncScope, clearChat } = useAiSession()
  const files = useWorkspaceFiles()
  const storePresetId = useWorkspacePresetId()
  const storeEpoch = useWorkspaceEpoch()
  const [question, setQuestion] = useState('')
  const [openGroup, setOpenGroup] = useState<string | null>(null)
  const listEnd = useRef<HTMLDivElement>(null)
  const nodesById = new Map((graph?.nodes ?? []).map((n) => [n.id, n]))
  const activeProject = storePresetId ?? graph?.project_id ?? null
  const scopeKey = activeProject !== null || workspaceRevision !== undefined
    ? `${activeProject ?? ''}:${storeEpoch}:${workspaceRevision ?? 0}`
    : null
  const latestScope = useRef(scopeKey)
  latestScope.current = scopeKey

  useEffect(() => { syncScope(scopeKey) }, [scopeKey, syncScope])
  useEffect(() => { listEnd.current?.scrollIntoView?.({ block: 'end' }) }, [messages.length, pending])

  function isRequestCurrent(req: ReturnType<typeof startAiRequest>, startedScope: {
    scopeKey: string | null
    presetId: string | null
    epoch: number
  }): boolean {
    if (req.signal.aborted || useAiSession.getState().revision !== req.revision) return false
    const live = readWorkspaceScope()
    if (live.presetId !== startedScope.presetId || live.epoch !== startedScope.epoch) return false
    if (latestScope.current !== null && startedScope.scopeKey !== null && latestScope.current !== startedScope.scopeKey) {
      return false
    }
    return true
  }

  async function ask(text: string) {
    const trimmed = text.trim()
    if (!trimmed || !graph || useAiSession.getState().pending) return
    const startedScope = { scopeKey, ...readWorkspaceScope() }
    const req = startAiRequest()
    push({ role: 'user', text: trimmed, nodeId: selectedNodeId })
    setQuestion('')
    useAiSession.setState({ pending: true })
    try {
      const response = await aiApi.chat({
        question: trimmed,
        graph,
        ...(trace ? { trace } : {}),
        ...(selectedNodeId ? { selected_node_id: selectedNodeId } : {}),
      }, req.signal)
      if (!isRequestCurrent(req, startedScope)) return
      push({ role: 'assistant', text: response.answer, citations: response.citations, aiMode: response.ai_mode, nodeId: selectedNodeId })
    } catch (error) {
      if (!isRequestCurrent(req, startedScope)) return
      push({ role: 'error', text: error instanceof Error ? error.message : 'The AI request failed.' })
    } finally {
      req.finish()
      if (isRequestCurrent(req, startedScope)) {
        useAiSession.setState({ pending: false })
      }
    }
  }

  async function nameGroups() {
    if (!graph || useAiSession.getState().groupsPending) return
    const startedScope = { scopeKey, ...readWorkspaceScope() }
    const req = startAiRequest()
    useAiSession.setState({ groupsPending: true })
    try {
      const result = await aiApi.group(graph, req.signal)
      if (!isRequestCurrent(req, startedScope)) return
      useAiSession.setState({ groups: result, groupsFor: graph.project_id + ':' + graph.root_node_id })
    } catch (error) {
      if (!isRequestCurrent(req, startedScope)) return
      push({ role: 'error', text: error instanceof Error ? error.message : 'Grouping failed.' })
    } finally {
      req.finish()
      if (isRequestCurrent(req, startedScope)) {
        useAiSession.setState({ groupsPending: false })
      }
    }
  }

  function applySuggestion(message: ChatMessage, code: string) {
    const node = message.nodeId ? nodesById.get(message.nodeId) : undefined
    const file = node && files?.find((f) => samePath(f.path, node.file_path))
    if (!node || !file) return
    onApplySuggestedCode(file.path, spliceLines(file.content, node.start_line, node.end_line, code))
    onJumpToNode(node.id)
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    void ask(question)
  }

  if (!graph) {
    return (
      <div className="module-state">
        <div className="module-icon"><Bot size={19} aria-hidden="true" /></div>
        <strong>Assistant ready</strong>
        <p>Load a preset so the assistant can read its verified code graph.</p>
      </div>
    )
  }

  const showGroups = groups && groupsFor === graph.project_id + ':' + graph.root_node_id
  return (
    <div className="flex h-full min-h-[360px] flex-col gap-2 p-2.5 text-xs" data-testid="ai-chat-panel">
      <ImpactSummaryCard graph={graph} selectedNodeId={selectedNodeId} onJumpToNode={onJumpToNode} />

      <div className="flex flex-wrap gap-1" aria-label="Suggested questions">
        {PROMPT_CHIPS.map((chip) => (
          <button key={chip} type="button" disabled={pending} onClick={() => void ask(chip)}
            className="rounded-full border border-[var(--line)] px-2 py-0.5 text-[11px] text-[var(--muted)] hover:border-[var(--execution)] hover:text-[var(--execution)] disabled:opacity-50">
            {chip}
          </button>
        ))}
        <button type="button" disabled={groupsPending} onClick={() => void nameGroups()}
          className="rounded-full border border-[var(--line)] px-2 py-0.5 text-[11px] text-[var(--muted)] hover:border-[var(--external)] hover:text-[var(--external)] disabled:opacity-50">
          <Layers size={11} className="mr-1 inline" aria-hidden="true" />{groupsPending ? 'Grouping…' : 'Name groups with AI'}
        </button>
      </div>

      {showGroups && (
        <section aria-label="Semantic groups" className="rounded-md border border-[var(--line)] bg-[var(--canvas)] p-2">
          <div className="mb-1 flex items-center gap-1.5 font-semibold">
            Semantic groups
            <ModeBadge mode={groups.ai_mode} />
          </div>
          <ul className="grid gap-1">
            {groups.groups.map((group) => (
              <li key={group.id}>
                <button type="button" className="w-full text-left" aria-expanded={openGroup === group.id}
                  onClick={() => setOpenGroup(openGroup === group.id ? null : group.id)}>
                  <span className="font-medium text-[var(--external)]">{group.label}</span>
                  <span className="ml-1 text-[var(--muted)]">({group.node_ids.length})</span>
                  <span className="block text-[11px] text-[var(--muted)]">{group.description}</span>
                </button>
                {openGroup === group.id && (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {group.node_ids.map((id) => nodesById.get(id)).filter((n): n is GraphNode => Boolean(n)).map((n) => (
                      <button key={n.id} type="button" onClick={() => onJumpToNode(n.id)}
                        className="rounded border border-[var(--line)] px-1.5 font-mono text-[10px] text-[var(--execution)]">{n.label}</button>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="min-h-[120px] flex-1 overflow-y-auto rounded-md border border-[var(--line)] bg-[var(--canvas)] p-2" aria-live="polite">
        {messages.length === 0 && !pending && (
          <p className="text-[var(--muted)]">Ask about workflows, dependencies, or performance. Answers cite exact files and lines from the analyzed graph.</p>
        )}
        <ul className="grid gap-2">
          {messages.map((message) => {
            const code = message.role === 'assistant' ? firstCodeBlock(message.text) : null
            const target = message.nodeId ? nodesById.get(message.nodeId) : undefined
            return (
              <li key={message.id} className={message.role === 'user' ? 'ml-6' : 'mr-2'} data-role={message.role}>
                <div className={'flex items-start gap-1.5 rounded p-2 ' + (message.role === 'user' ? 'bg-[var(--surface)]'
                  : message.role === 'error' ? 'border border-[var(--error)] text-[var(--error)]' : 'bg-[var(--panel)]')}>
                  {message.role === 'user' ? <User size={13} className="mt-0.5 shrink-0 text-[var(--muted)]" aria-hidden="true" />
                    : <Bot size={13} className="mt-0.5 shrink-0 text-[var(--execution)]" aria-hidden="true" />}
                  <div className="min-w-0 flex-1">
                    <MessageBody message={message} graph={graph} onJump={onJumpToNode} />
                    {message.role === 'assistant' && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1">
                        {message.aiMode && <ModeBadge mode={message.aiMode} />}
                        {message.citations?.map((c) => {
                          const nodeId = c.node_id ?? resolveCitation(graph, undefined, c.file_path, c.line)
                          return (
                            <button key={c.file_path + ':' + c.line + ':' + (c.node_id ?? '')} type="button" disabled={!nodeId}
                              data-testid="citation-pill" onClick={() => { if (nodeId) onJumpToNode(nodeId) }}
                              className="rounded border border-[var(--line)] px-1.5 font-mono text-[10px] text-[var(--execution)] hover:border-[var(--execution)] disabled:text-[var(--muted)]">
                              {c.file_path}:{c.line}
                            </button>
                          )
                        })}
                        {code && target && files?.some((f) => samePath(f.path, target.file_path)) && (
                          <button type="button" onClick={() => applySuggestion(message, code)}
                            className="ml-auto flex items-center gap-1 rounded border border-[var(--warning)] px-1.5 text-[10px] text-[var(--warning)]">
                            <Wand2 size={10} aria-hidden="true" /> Apply to {target.label}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </li>
            )
          })}
          {pending && <li className="text-[var(--muted)]" role="status">Thinking with the verified graph…</li>}
        </ul>
        <div ref={listEnd} />
      </div>

      <form onSubmit={submit} className="flex gap-1.5">
        <input aria-label="Ask the assistant" value={question} onChange={(event) => setQuestion(event.target.value)}
          placeholder="e.g. Which modules depend on pricing?" disabled={pending}
          className="min-w-0 flex-1 rounded border border-[var(--line)] bg-[var(--canvas)] px-2 py-1.5 text-xs outline-none focus:border-[var(--execution)]" />
        <button type="submit" className="button !min-h-[30px] !px-2" disabled={pending || !question.trim()} aria-label="Send question">
          <Send size={13} />
        </button>
        <button type="button" className="button !min-h-[30px] !px-2" disabled={messages.length === 0} onClick={clearChat} aria-label="Clear chat">
          <Trash2 size={13} />
        </button>
      </form>
    </div>
  )
}

export function ModeBadge({ mode }: { mode: 'gemini' | 'deterministic_fallback' }) {
  return (
    <span data-testid="ai-mode-badge" title={mode === 'gemini' ? 'Answered by Gemini, citations verified against the graph'
      : 'Answered offline from the verified graph and profiler (no Gemini key or Gemini unavailable)'}
      className={'rounded px-1.5 text-[10px] font-medium ' + (mode === 'gemini'
        ? 'bg-[rgba(167,139,250,0.15)] text-[var(--external)]' : 'bg-[var(--surface)] text-[var(--muted)]')}>
      {mode === 'gemini' ? 'Gemini' : 'Offline fallback'}
    </span>
  )
}

export default AIChatPanel
