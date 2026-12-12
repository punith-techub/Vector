import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BottleneckReport,
  CodeFile,
  CodeGraphResponse,
  ExecutionTraceResponse,
  GraphNode,
  TraceStep,
} from '../../../contracts/types'

// ---------------------------------------------------------------------------
// Monaco mock: a fake editor exposing spies for the sync assertions.
// ---------------------------------------------------------------------------
const monaco = vi.hoisted(() => {
  type Listener = (event: { source: string; position: { lineNumber: number } }) => void
  const state = {
    collections: [] as Array<{ set: ReturnType<typeof vi.fn>; clear: ReturnType<typeof vi.fn> }>,
    cursorListener: null as Listener | null,
    blurListener: null as null | (() => void),
    editor: null as null | Record<string, ReturnType<typeof vi.fn>>,
    reset() {
      state.collections = []
      state.cursorListener = null
      state.blurListener = null
      state.editor = {
        onDidBlurEditorWidget: vi.fn((listener: () => void) => {
          state.blurListener = listener
          return { dispose() {} }
        }),
        revealLineInCenter: vi.fn(),
        revealLineInCenterIfOutsideViewport: vi.fn(),
        setSelection: vi.fn(),
        focus: vi.fn(),
        createDecorationsCollection: vi.fn(() => {
          const collection = { set: vi.fn(), clear: vi.fn() }
          state.collections.push(collection)
          return collection
        }),
        onDidChangeCursorPosition: vi.fn((listener: Listener) => {
          state.cursorListener = listener
          return { dispose() {} }
        }),
      }
    },
  }
  return state
})

vi.mock('@monaco-editor/react', async () => {
  const { createElement, useEffect } = await import('react')
  function Editor(props: { value?: string; onMount?: (editor: unknown, m: unknown) => void; onChange?: (v: string) => void }) {
    useEffect(() => { props.onMount?.(monaco.editor, {}) }, [])
    return createElement('textarea', {
      'data-testid': 'monaco', value: props.value ?? '',
      onChange: (event: { target: { value: string } }) => props.onChange?.(event.target.value),
    })
  }
  function DiffEditor(props: { original?: string; modified?: string }) {
    return createElement('div', { 'data-testid': 'monaco-diff', 'data-original': props.original, 'data-modified': props.modified })
  }
  return { default: Editor, Editor, DiffEditor }
})

import { CodeEditorPanel, flushPendingEdits } from '../components/editor/CodeEditorPanel'
import { findNarrowestNode, normalizePath, spliceLines } from '../components/editor/editorSync'
import { AIChatPanel } from '../components/ai/AIChatPanel'
import { BottleneckPanel } from '../components/ai/BottleneckPanel'
import { useAiSession } from '../components/ai/aiSessionStore'
import { useWorkspaceStore } from '../store/useWorkspaceStore'

// ---------------------------------------------------------------------------
// Fixtures (mirrors the 4-file Order App shape produced by the analyzer)
// ---------------------------------------------------------------------------
const lines = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => prefix + ' line ' + (i + 1)).join('\n')
const files: CodeFile[] = [
  { path: 'api.py', content: lines(25, '# api'), language: 'python' },
  { path: 'pricing.py', content: lines(21, '# pricing'), language: 'python' },
]
const node = (id: string, kind: GraphNode['kind'], file_path: string, start_line: number, end_line: number, parent_id?: string): GraphNode =>
  ({ id, label: id.split('.').pop() ?? id, kind, file_path, start_line, end_line, parent_id, complexity: 1, summary: '', code_snippet: '' })
const nodes: GraphNode[] = [
  node('api.py', 'module', 'api.py', 1, 25),
  node('api.handle_create_order', 'function', 'api.py', 6, 17, 'api.py'),
  node('api.py:L8:branch', 'branch', 'api.py', 8, 9, 'api.handle_create_order'),
  node('pricing.py', 'module', 'pricing.py', 1, 21, 'api.py'),
  node('pricing.compute_order_total', 'function', 'pricing.py', 8, 21, 'pricing.py'),
]
const graph: CodeGraphResponse = {
  project_id: 'order-app', language: 'python', root_node_id: 'api.py', nodes,
  edges: [{ id: 'e1', source: 'api.handle_create_order', target: 'pricing.compute_order_total', kind: 'calls' }],
  groups: [],
  impact_map: {
    'pricing.compute_order_total': { upstream: ['api.handle_create_order', 'api.py'], downstream: [] },
    'api.handle_create_order': { upstream: ['api.py'], downstream: ['pricing.compute_order_total'] },
  },
  warnings: [],
}
const fnNode = nodes[1] as GraphNode
const pricingFn = nodes[4] as GraphNode

function step(index: number, file_path: string, line: number): TraceStep {
  return {
    step_index: index, node_id: 'api.handle_create_order', file_path, line, event: 'line', operation_label: 'op ' + index,
    ram: { stack_frames: [], heap_blocks: [], current_bytes: 100 * index, peak_bytes: 100 * index, fragmentation_pct: 0 },
    cpu: { pc_line: line, cycle_count: index, stage: 'EXECUTE', instruction: 'NOP', registers: {}, flags: { ZF: false, LT: false, GT: false }, line_time_us: 1 },
  }
}
const report = (file_path: string, line: number, severity: BottleneckReport['severity'], node_id: string, avg = 10): BottleneckReport =>
  ({ node_id, file_path, line, severity, reason: 'Executed 3 times', avg_time_us: avg, peak_alloc_bytes: 0 })
function trace(bottlenecks: BottleneckReport[], stepCount = 3): ExecutionTraceResponse {
  return {
    status: 'ok', stdout: '', stderr: '', duration_ms: 5, sandbox_mode: 'local_isolated',
    steps: Array.from({ length: stepCount }, (_, i) => step(i, 'api.py', 6 + i)), bottlenecks,
  }
}

// ---------------------------------------------------------------------------
let container: HTMLDivElement
let root: Root

async function render(element: React.ReactElement) {
  await act(async () => { root.render(element) })
}
const byTestId = (id: string) => [...container.querySelectorAll('[data-testid="' + id + '"]')] as HTMLElement[]
function buttonByText(text: string) {
  const found = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(text))
  if (!found) throw new Error('Missing button: ' + text)
  return found
}
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
  monaco.reset()
  useAiSession.setState(useAiSession.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
})

function editorProps(overrides: Partial<Parameters<typeof CodeEditorPanel>[0]> = {}) {
  return {
    files, activeFile: 'api.py', selectedNode: null, activeStep: null, graph,
    onChangeFile: vi.fn(), onEditCode: vi.fn(), onCursorSelectNode: vi.fn(), onRunSandbox: vi.fn(),
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
describe('editorSync helpers', () => {
  it('finds the narrowest node exactly like resolve_node_for_line', () => {
    expect(findNarrowestNode(nodes, 'api.py', 8)?.id).toBe('api.py:L8:branch')
    expect(findNarrowestNode(nodes, 'api.py', 12)?.id).toBe('api.handle_create_order')
    expect(findNarrowestNode(nodes, 'api.py', 2)?.id).toBe('api.py')
    expect(findNarrowestNode(nodes, './api.py', 12)?.id).toBe('api.handle_create_order')
    expect(findNarrowestNode(nodes, 'api.py', 99)).toBeNull()
    expect(findNarrowestNode(nodes, 'missing.py', 1)).toBeNull()
    expect(normalizePath('.\\src\\db.py')).toBe('src/db.py')
  })

  it('splices replacement code into a 1-based inclusive line range', () => {
    expect(spliceLines('a\nb\nc\nd', 2, 3, 'X\nY\nZ\n')).toBe('a\nX\nY\nZ\nd')
  })
})

describe('CodeEditorPanel bidirectional sync', () => {
  it('Node -> Code: reveals the exact start_line and highlights the node range', async () => {
    await render(<CodeEditorPanel {...editorProps({ selectedNode: fnNode })} />)
    expect(monaco.editor?.revealLineInCenter).toHaveBeenCalledWith(6)
    const nodeDecorations = monaco.collections[0]
    expect(nodeDecorations?.set).toHaveBeenCalledWith([expect.objectContaining({
      range: expect.objectContaining({ startLineNumber: 6, endLineNumber: 17 }),
      options: expect.objectContaining({ isWholeLine: true, className: 'vx-node-range' }),
    })])
  })

  it('Node -> Code: switches to the node file tab when the node lives in another file', async () => {
    const props = editorProps({ selectedNode: pricingFn })
    await render(<CodeEditorPanel {...props} />)
    expect(props.onChangeFile).toHaveBeenCalledWith('pricing.py')
    expect(monaco.editor?.revealLineInCenter).not.toHaveBeenCalled()
  })

  it('Code -> Node: a user cursor move inside function lines emits onCursorSelectNode(fn.id)', async () => {
    const onCursorSelectNode = vi.fn()
    await render(<CodeEditorPanel {...editorProps({ onCursorSelectNode })} />)
    await act(async () => monaco.cursorListener?.({ source: 'mouse', position: { lineNumber: 12 } }))
    expect(onCursorSelectNode).toHaveBeenCalledWith('api.handle_create_order')
    await act(async () => monaco.cursorListener?.({ source: 'keyboard', position: { lineNumber: 8 } }))
    expect(onCursorSelectNode).toHaveBeenLastCalledWith('api.py:L8:branch')
    onCursorSelectNode.mockClear()
    await act(async () => monaco.cursorListener?.({ source: 'api', position: { lineNumber: 12 } }))
    expect(onCursorSelectNode).not.toHaveBeenCalled() // programmatic moves never feed back
  })

  it('does not re-emit the node that is already selected', async () => {
    const props = editorProps({ selectedNode: fnNode })
    await render(<CodeEditorPanel {...props} />)
    await act(async () => monaco.cursorListener?.({ source: 'mouse', position: { lineNumber: 12 } }))
    expect(props.onCursorSelectNode).not.toHaveBeenCalled()
  })

  it('Playback: decorates the active step line with the amber execution marker', async () => {
    await render(<CodeEditorPanel {...editorProps({ activeStep: step(4, 'api.py', 9) })} />)
    const execDecorations = monaco.collections[1]
    expect(execDecorations?.set).toHaveBeenCalledWith([expect.objectContaining({
      range: expect.objectContaining({ startLineNumber: 9, endLineNumber: 9 }),
      options: expect.objectContaining({ className: 'vx-exec-line', glyphMarginClassName: 'vx-exec-glyph' }),
    })])
    expect(monaco.editor?.revealLineInCenterIfOutsideViewport).toHaveBeenCalledWith(9)
  })

  it('propagates edits (debounced), marks the tab dirty and shows them in the diff modal', async () => {
    const props = editorProps({ editDebounceMs: 0 })
    await render(<CodeEditorPanel {...props} />)
    const textarea = byTestId('monaco')[0] as HTMLTextAreaElement
    const edited = files[0]!.content.replace('# api line 7', 'total = qty * 2')
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
      setter?.call(textarea, edited)
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flush()
    expect(props.onEditCode).toHaveBeenCalledWith('api.py', edited)
    expect(container.querySelector('[aria-label="edited"]')).not.toBeNull()

    await act(async () => buttonByText('Diff').click())
    const diff = byTestId('monaco-diff')[0]
    expect(diff?.getAttribute('data-original')).toBe(files[0]!.content)
    expect(diff?.getAttribute('data-modified')).toBe(edited)
  })

  it('opts the editor out of React Flow hotkeys (Space/Backspace must reach Monaco)', async () => {
    await render(<CodeEditorPanel {...editorProps()} />)
    const panel = byTestId('code-editor-panel')[0]
    expect(panel?.classList.contains('nokey')).toBe(true)
    // React Flow's isInputDOMNode() treats anything inside `.nokey` as a text input.
    expect(byTestId('monaco')[0]?.closest('.nokey')).toBe(panel)
  })

  it('Test Edit in Sandbox calls onRunSandbox', async () => {
    const props = editorProps()
    await render(<CodeEditorPanel {...props} />)
    await act(async () => buttonByText('Test Edit in Sandbox').click())
    expect(props.onRunSandbox).toHaveBeenCalledTimes(1)
  })
})

// ---------------------------------------------------------------------------
// Integration contract with Jeevan's workspace (debounces, flushing, presets, loops)
// ---------------------------------------------------------------------------
async function typeInto(content: string) {
  const textarea = byTestId('monaco')[0] as HTMLTextAreaElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(textarea, content)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const editedApi = files[0]!.content.replace('# api line 7', 'total = qty * 2')

describe('CodeEditorPanel ↔ workspace integration', () => {
  it('flushes a pending draft when the editor loses focus (e.g. top-bar Run Sandbox click)', async () => {
    const onEditCode = vi.fn()
    await render(<CodeEditorPanel {...editorProps({ onEditCode, editDebounceMs: 10_000 })} />)
    await typeInto(editedApi)
    expect(onEditCode).not.toHaveBeenCalled()
    await act(async () => monaco.blurListener?.())
    expect(onEditCode).toHaveBeenCalledExactlyOnceWith('api.py', editedApi)
  })

  it('flushPendingEdits() pushes drafts synchronously so Run never executes stale source', async () => {
    const onEditCode = vi.fn()
    await render(<CodeEditorPanel {...editorProps({ onEditCode, editDebounceMs: 10_000 })} />)
    await typeInto(editedApi)
    let flushed = 0
    await act(async () => { flushed = flushPendingEdits() })
    expect(flushed).toBe(1)
    expect(onEditCode).toHaveBeenCalledExactlyOnceWith('api.py', editedApi)
    expect(flushPendingEdits()).toBe(0) // nothing left: no duplicate emit
  })

  it('flushes instead of dropping a pending draft when the panel unmounts (Inspector tab switch)', async () => {
    const onEditCode = vi.fn()
    await render(<CodeEditorPanel {...editorProps({ onEditCode, editDebounceMs: 10_000 })} />)
    await typeInto(editedApi)
    await act(async () => root.render(<div />))
    expect(onEditCode).toHaveBeenCalledExactlyOnceWith('api.py', editedApi)
  })

  it('never applies an old draft to a new workspace after a preset switch', async () => {
    const onEditCode = vi.fn()
    const props = editorProps({ onEditCode, editDebounceMs: 30 })
    await render(<CodeEditorPanel {...props} />)
    await typeInto(editedApi)
    const nextPreset: CodeFile[] = [{ path: 'api.py', content: '# a different preset\nprint(1)', language: 'python' }]
    await render(<CodeEditorPanel {...props} files={nextPreset} activeFile="api.py" />)
    await act(async () => { await new Promise((r) => setTimeout(r, 90)) }) // well past the 30 ms debounce
    expect(onEditCode).not.toHaveBeenCalled()
    expect((byTestId('monaco')[0] as HTMLTextAreaElement).value).toBe(nextPreset[0]!.content)
  })

  it('checks the live store at flush time, so a preset switch that has not re-rendered yet is still safe', async () => {
    const onEditCode = vi.fn()
    useWorkspaceStore.setState({ files })
    await render(<CodeEditorPanel {...editorProps({ onEditCode, editDebounceMs: 10_000 })} />)
    await typeInto(editedApi)
    // The store already holds the next preset, but React has not re-rendered the panel yet.
    useWorkspaceStore.setState({ files: [{ path: 'api.py', content: 'x = 1', language: 'python' }] })
    expect(flushPendingEdits()).toBe(0)
    expect(onEditCode).not.toHaveBeenCalled()
  })

  it('uses a short edit debounce by default (workspace analysis debounces separately)', async () => {
    const onEditCode = vi.fn()
    await render(<CodeEditorPanel {...editorProps({ onEditCode })} />)
    await typeInto(editedApi)
    await act(async () => { await new Promise((r) => setTimeout(r, 200)) })
    expect(onEditCode).toHaveBeenCalledExactlyOnceWith('api.py', editedApi)
  })

  it('keeps the true originals for the diff across a remount (Inspector tab switch after editing)', async () => {
    await render(<CodeEditorPanel {...editorProps()} />)
    await act(async () => root.render(<div />)) // tab switch unmounts the editor
    const editedFiles = files.map((f) => (f.path === 'api.py' ? { ...f, content: editedApi } : f))
    await render(<CodeEditorPanel {...editorProps({ files: editedFiles })} />)
    expect(container.querySelector('[aria-label="edited"]')).not.toBeNull()
    await act(async () => buttonByText('Diff').click())
    const diff = byTestId('monaco-diff')[0]
    expect(diff?.getAttribute('data-original')).toBe(files[0]!.content)
    expect(diff?.getAttribute('data-modified')).toBe(editedApi)
  })

  it('does not select nodes from a stale graph while an edit is pending', async () => {
    const onCursorSelectNode = vi.fn()
    await render(<CodeEditorPanel {...editorProps({ onCursorSelectNode, editDebounceMs: 10_000 })} />)
    await typeInto(editedApi)
    await act(async () => monaco.cursorListener?.({ source: 'keyboard', position: { lineNumber: 12 } }))
    expect(onCursorSelectNode).not.toHaveBeenCalled()
  })

  it('does not select nodes while the workspace is re-analyzing', async () => {
    const onCursorSelectNode = vi.fn()
    useWorkspaceStore.setState({ analyzing: true } as never)
    await render(<CodeEditorPanel {...editorProps({ onCursorSelectNode })} />)
    await act(async () => monaco.cursorListener?.({ source: 'mouse', position: { lineNumber: 12 } }))
    expect(onCursorSelectNode).not.toHaveBeenCalled()
  })

  it('Code → Node → Code does not bounce: a node selected from the editor is highlighted without scrolling', async () => {
    const onCursorSelectNode = vi.fn()
    const props = editorProps({ onCursorSelectNode })
    await render(<CodeEditorPanel {...props} />)
    await act(async () => monaco.cursorListener?.({ source: 'mouse', position: { lineNumber: 12 } }))
    expect(onCursorSelectNode).toHaveBeenCalledExactlyOnceWith('api.handle_create_order')
    // The workspace echoes the selection back as selectedNode.
    await render(<CodeEditorPanel {...props} selectedNode={fnNode} />)
    expect(monaco.editor?.revealLineInCenter).not.toHaveBeenCalled()
    expect(monaco.collections[0]?.set).toHaveBeenCalled() // still highlighted
    expect(onCursorSelectNode).toHaveBeenCalledTimes(1) // and no re-emit
    // A selection from elsewhere (Skill Tree, chat citation) still reveals its code.
    await render(<CodeEditorPanel {...props} selectedNode={nodes[2] as GraphNode} />)
    expect(monaco.editor?.revealLineInCenter).toHaveBeenCalledWith(8)
  })

  it('respects the central workspace canRunSandbox gate in both toolbar and Diff modal', async () => {
    const onRunSandbox = vi.fn()
    const editedFiles = files.map((f) => (f.path === 'api.py' ? { ...f, content: editedApi } : f))
    await render(
      <CodeEditorPanel
        {...editorProps({
          files: editedFiles,
          originalFiles: files,
          onRunSandbox,
          canRunSandbox: false,
          runDisabledReason: 'Edited source requires a sandbox that guarantees Docker isolation.',
        })}
      />,
    )
    const toolbarRun = buttonByText('Test Edit in Sandbox')
    expect(toolbarRun.disabled).toBe(true)
    expect(toolbarRun.title).toContain('Docker isolation')
    await act(async () => toolbarRun.click())
    expect(onRunSandbox).not.toHaveBeenCalled()

    await act(async () => buttonByText('Diff').click())
    const runButtons = [...container.querySelectorAll('button')].filter((b) =>
      b.textContent?.includes('Test Edit in Sandbox'),
    )
    expect(runButtons.length).toBe(2)
    runButtons.forEach((btn) => {
      expect(btn.disabled).toBe(true)
      expect(btn.title).toContain('Docker isolation')
    })

    await render(
      <CodeEditorPanel
        {...editorProps({
          files: editedFiles,
          originalFiles: files,
          onRunSandbox,
          canRunSandbox: true,
        })}
      />,
    )
    await act(async () => buttonByText('Test Edit in Sandbox').click())
    expect(onRunSandbox).toHaveBeenCalledTimes(1)
  })
})

describe('AIChatPanel', () => {
  const answer = {
    answer: 'Orders start in `handle_create_order` [api.py:12] and totals come from [pricing.py:8].',
    citations: [{ file_path: 'pricing.py', line: 8, node_id: 'pricing.compute_order_total' }],
    ai_mode: 'deterministic_fallback',
  }

  it('sends a prompt chip and shows grounded, clickable citations with the fallback badge', async () => {
    const fetch = vi.fn().mockResolvedValue(jsonResponse(answer))
    vi.stubGlobal('fetch', fetch)
    const onJumpToNode = vi.fn()
    await render(<AIChatPanel graph={graph} trace={null} selectedNodeId="api.handle_create_order"
      onJumpToNode={onJumpToNode} onApplySuggestedCode={vi.fn()} />)

    await act(async () => buttonByText('Explain customer-transaction flow').click())
    await flush()

    const [url, init] = fetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/ai/chat')
    const body = JSON.parse(String(init.body))
    expect(body).toMatchObject({ question: 'Explain customer-transaction flow', selected_node_id: 'api.handle_create_order' })
    expect(body).not.toHaveProperty('trace')
    expect(byTestId('ai-mode-badge').map((b) => b.textContent)).toContain('Offline fallback')

    await act(async () => byTestId('citation-pill')[0]?.click())
    expect(onJumpToNode).toHaveBeenLastCalledWith('pricing.compute_order_total')
    await act(async () => buttonByText('api.py:12').click()) // inline reference resolved via the graph
    expect(onJumpToNode).toHaveBeenLastCalledWith('api.handle_create_order')
  })

  it('shows the impact summary for the selected node with clickable dependents', async () => {
    const onJumpToNode = vi.fn()
    await render(<AIChatPanel graph={graph} trace={null} selectedNodeId="pricing.compute_order_total"
      onJumpToNode={onJumpToNode} onApplySuggestedCode={vi.fn()} />)
    expect(byTestId('impact-upstream-count')[0]?.textContent).toBe('2')
    expect(byTestId('impact-downstream-count')[0]?.textContent).toBe('0')
    await act(async () => buttonByText('handle_create_order').click())
    expect(onJumpToNode).toHaveBeenCalledWith('api.handle_create_order')
  })

  it('applies a suggested code block to the node it was asked about', async () => {
    useWorkspaceStore.setState({ files })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({
      answer: 'Use a dict lookup:\n```python\ndef compute_order_total():\n    return 1\n```',
      citations: [{ file_path: 'pricing.py', line: 8, node_id: 'pricing.compute_order_total' }],
      ai_mode: 'gemini',
    })))
    const onApply = vi.fn()
    await render(<AIChatPanel graph={graph} trace={null} selectedNodeId="pricing.compute_order_total"
      onJumpToNode={vi.fn()} onApplySuggestedCode={onApply} />)
    await act(async () => buttonByText('Why is this line slow').click())
    await flush()
    expect(byTestId('ai-mode-badge').map((b) => b.textContent)).toContain('Gemini')
    await act(async () => buttonByText('Apply to').click())
    const expected = spliceLines(files[1]!.content, 8, 21, 'def compute_order_total():\n    return 1')
    expect(onApply).toHaveBeenCalledWith('pricing.py', expected)
  })

  it('reports backend errors instead of failing silently', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 503 })))
    await render(<AIChatPanel graph={graph} trace={null} selectedNodeId={null} onJumpToNode={vi.fn()} onApplySuggestedCode={vi.fn()} />)
    await act(async () => buttonByText('Explain customer-transaction flow').click())
    await flush()
    expect(container.querySelector('[data-role="error"]')?.textContent).toContain('offline')
  })

  it('keeps the conversation when the panel remounts (inspector tab switch)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(answer)))
    const element = <AIChatPanel graph={graph} trace={null} selectedNodeId={null} onJumpToNode={vi.fn()} onApplySuggestedCode={vi.fn()} />
    await render(element)
    await act(async () => buttonByText('Explain customer-transaction flow').click())
    await flush()
    await act(async () => root.render(<div />))
    await render(element)
    expect(container.querySelectorAll('[data-role="assistant"]').length).toBe(1)
  })

  it('renders a ready state without a graph', async () => {
    await render(<AIChatPanel graph={null} trace={null} selectedNodeId={null} onJumpToNode={vi.fn()} onApplySuggestedCode={vi.fn()} />)
    expect(container.textContent).toContain('Load a preset')
  })

  it('cancels and discards in-flight AI replies when switching presets or workspace revisions', async () => {
    let resolveStale!: (value: Response) => void
    let capturedSignal: AbortSignal | undefined
    const fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      if (!capturedSignal) {
        capturedSignal = init?.signal as AbortSignal | undefined
        return new Promise<Response>((resolve) => {
          resolveStale = resolve
        })
      }
      return Promise.resolve(jsonResponse({ ...answer, answer: 'Fresh workspace reply [api.py:12].' }))
    })
    vi.stubGlobal('fetch', fetch)

    await render(
      <AIChatPanel
        graph={graph}
        trace={null}
        selectedNodeId="api.handle_create_order"
        workspaceRevision={1}
        onJumpToNode={vi.fn()}
        onApplySuggestedCode={vi.fn()}
      />,
    )
    await act(async () => buttonByText('Explain customer-transaction flow').click())
    expect(useAiSession.getState().pending).toBe(true)
    expect(capturedSignal?.aborted).toBe(false)
    expect(container.querySelectorAll('[data-role="user"]').length).toBe(1)

    // Switch to a different preset/revision before the old AI request settles.
    const nextGraph: CodeGraphResponse = { ...graph, project_id: 'c-dynamic-memory' }
    await render(
      <AIChatPanel
        graph={nextGraph}
        trace={null}
        selectedNodeId={null}
        workspaceRevision={2}
        onJumpToNode={vi.fn()}
        onApplySuggestedCode={vi.fn()}
      />,
    )
    expect(capturedSignal?.aborted).toBe(true)
    expect(useAiSession.getState().pending).toBe(false)
    expect(container.querySelectorAll('[data-role]').length).toBe(0)

    // Late resolution from the old workspace must never leak into the new workspace.
    resolveStale(jsonResponse({ ...answer, answer: 'STALE_OLD_PRESET_ANSWER' }))
    await flush()
    expect(container.textContent).not.toContain('STALE_OLD_PRESET_ANSWER')
    expect(useAiSession.getState().messages).toEqual([])

    // The new workspace can send AI questions cleanly.
    await act(async () => buttonByText('Explain customer-transaction flow').click())
    await flush()
    expect(container.textContent).toContain('Fresh workspace reply')
  })
})

describe('BottleneckPanel', () => {
  const current = trace([
    report('api.py', 9, 'low', 'api.py:L8:branch', 5),
    report('pricing.py', 10, 'high', 'pricing.compute_order_total', 400),
    report('api.py', 12, 'medium', 'api.handle_create_order', 50),
  ], 3)
  const baseline = trace([
    report('pricing.py', 10, 'high', 'pricing.compute_order_total', 900),
    report('api.py', 20, 'high', 'api.py', 300),
  ], 5)

  it('ranks rows by severity and jumps to the node on click', async () => {
    const onJumpToNode = vi.fn()
    await render(<BottleneckPanel bottlenecks={current.bottlenecks} baselineTrace={null} currentTrace={current} onJumpToNode={onJumpToNode} />)
    const rows = byTestId('bottleneck-row')
    expect(rows.map((r) => r.textContent?.match(/(high|medium|low)/)?.[1])).toEqual(['high', 'medium', 'low'])
    await act(async () => rows[0]?.click())
    expect(onJumpToNode).toHaveBeenCalledWith('pricing.compute_order_total')
  })

  it('compares baseline vs current per line and lists resolved hotspots', async () => {
    await render(<BottleneckPanel bottlenecks={current.bottlenecks} baselineTrace={baseline} currentTrace={current} onJumpToNode={vi.fn()} />)
    const rows = byTestId('bottleneck-row')
    expect(rows[0]?.textContent).toContain('was 900 µs')
    expect(rows[1]?.textContent).toContain('new since baseline')
    expect(container.textContent).toContain('Resolved since baseline')
    expect(container.textContent).toContain('api.py:20')
    expect(container.querySelector('[aria-label="Runtime and memory delta"]')?.textContent).toContain('5 → 3')
  })

  it('fetches AI advice and lets advice rows jump to nodes', async () => {
    const fetch = vi.fn().mockResolvedValue(jsonResponse({
      summary: '1 finding',
      items: [{ node_id: 'pricing.compute_order_total', file_path: 'pricing.py', line: 10, severity: 'high',
        title: 'Quadratic nested loop', explanation: 'Nested scan.', suggestion: 'Use a set.' }],
      citations: [], ai_mode: 'deterministic_fallback',
    }))
    vi.stubGlobal('fetch', fetch)
    const onJumpToNode = vi.fn()
    await render(<BottleneckPanel bottlenecks={current.bottlenecks} baselineTrace={null} currentTrace={current} onJumpToNode={onJumpToNode} />)
    await act(async () => buttonByText('Explain with AI').click())
    await flush()
    expect(fetch.mock.calls[0]?.[0]).toBe('/api/ai/bottlenecks')
    expect(container.textContent).toContain('Fix: Use a set.')
    await act(async () => byTestId('advice-row')[0]?.click())
    expect(onJumpToNode).toHaveBeenCalledWith('pricing.compute_order_total')
  })

  it('asks for a run when there is no trace', async () => {
    await render(<BottleneckPanel bottlenecks={[]} baselineTrace={null} currentTrace={null} onJumpToNode={vi.fn()} />)
    expect(container.textContent).toContain('Run the sandbox')
  })

  it('cancels in-flight AI bottleneck advice requests when session resets', async () => {
    let resolveStale!: (value: Response) => void
    let capturedSignal: AbortSignal | undefined
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        capturedSignal = init?.signal as AbortSignal | undefined
        return new Promise<Response>((resolve) => {
          resolveStale = resolve
        })
      }),
    )
    await render(
      <BottleneckPanel bottlenecks={current.bottlenecks} baselineTrace={null} currentTrace={current} onJumpToNode={vi.fn()} />,
    )
    await act(async () => buttonByText('Explain with AI').click())
    expect(useAiSession.getState().advicePending).toBe(true)
    expect(capturedSignal?.aborted).toBe(false)

    await act(async () => {
      useAiSession.getState().clearChat()
    })
    expect(capturedSignal?.aborted).toBe(true)
    expect(useAiSession.getState().advicePending).toBe(false)

    resolveStale(
      jsonResponse({
        summary: 'STALE_BOTTLENECK_ADVICE',
        items: [],
        citations: [],
        ai_mode: 'deterministic_fallback',
      }),
    )
    await flush()
    expect(useAiSession.getState().advice).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Revision-scoped AI requests and the central Run gate (Phase 7 integration review)
// ---------------------------------------------------------------------------
describe('AI requests are scoped to the workspace, not to runs or playback', () => {
  const answer = {
    answer: 'Orders start in `handle_create_order` [api.py:12].',
    citations: [{ file_path: 'api.py', line: 12, node_id: 'api.handle_create_order' }],
    ai_mode: 'deterministic_fallback',
  }
  const groups = { groups: [{ id: 'g1', label: 'Checkout', description: 'd', node_ids: ['api.py'], abstraction_level: 1 }], ai_mode: 'deterministic_fallback' }
  const advice = { summary: 'ADVICE_FOR_RUN', items: [], citations: [], ai_mode: 'deterministic_fallback' }

  /** fetch stub whose replies are released by the test, one per call, in call order. */
  function deferredFetch() {
    const calls: Array<{ url: string; signal: AbortSignal; resolve: (r: Response) => void }> = []
    vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string, init?: RequestInit) =>
      new Promise<Response>((resolve) => { calls.push({ url, signal: init?.signal as AbortSignal, resolve }) })))
    return calls
  }
  function loadWorkspace(id: string) {
    const preset = { id, title: id, category: 'x', language: 'python', files, entry_file: 'api.py',
      default_inputs: {}, input_schema: { fields: [] }, description: '' }
    act(() => {
      useWorkspaceStore.setState({ preset, originalFiles: structuredClone(files), files } as never)
    })
  }
  type Counters = { playbackEpoch: number; workspaceRevision: number; sourceRevision: number }
  const bump = (patch: (s: Counters) => Partial<Counters>) => act(() => {
    useWorkspaceStore.setState(patch(useWorkspaceStore.getState() as never) as never)
  })
  const chat = () => <AIChatPanel graph={graph} trace={null} selectedNodeId={null}
    workspaceRevision={useWorkspaceStore.getState().playbackEpoch} onJumpToNode={vi.fn()} onApplySuggestedCode={vi.fn()} />

  it('keeps the conversation and in-flight answer across Run / Restart / input changes', async () => {
    const calls = deferredFetch()
    loadWorkspace('order-transaction-app')
    await render(chat())
    await act(async () => buttonByText('Explain customer-transaction flow').click())
    expect(useAiSession.getState().pending).toBe(true)

    // What a run, a restart and an input change do to the store (playbackEpoch/workspaceRevision bump).
    bump((s) => ({ playbackEpoch: s.playbackEpoch + 1, workspaceRevision: s.workspaceRevision + 1 }))
    await render(chat()) // App re-renders with the new epoch as workspaceRevision
    bump((s) => ({ playbackEpoch: s.playbackEpoch + 1 }))
    await render(chat())

    expect(calls[0]!.signal.aborted).toBe(false)
    expect(container.querySelectorAll('[data-role="user"]').length).toBe(1)
    await act(async () => calls[0]!.resolve(jsonResponse(answer)))
    await flush()
    expect(container.textContent).toContain('Orders start in')
    expect(useAiSession.getState().pending).toBe(false)
  })

  it('switching preset aborts chat and grouping in flight and drops their late replies', async () => {
    const calls = deferredFetch()
    loadWorkspace('order-transaction-app')
    await render(chat())
    await act(async () => buttonByText('Explain customer-transaction flow').click())
    await act(async () => buttonByText('Name groups with AI').click())
    expect(calls.map((c) => c.url)).toEqual(['/api/ai/chat', '/api/ai/group'])

    loadWorkspace('c-dynamic-memory')
    expect(calls.every((c) => c.signal.aborted)).toBe(true)
    expect(useAiSession.getState()).toMatchObject({ messages: [], pending: false, groupsPending: false, groups: null })

    await act(async () => {
      calls[0]!.resolve(jsonResponse({ ...answer, answer: 'STALE_CHAT' }))
      calls[1]!.resolve(jsonResponse(groups))
    })
    await flush()
    expect(container.textContent).not.toContain('STALE_CHAT')
    expect(useAiSession.getState()).toMatchObject({ messages: [], groups: null })
  })

  it('reloading the same preset is a new workspace too (edits were discarded)', async () => {
    const calls = deferredFetch()
    loadWorkspace('order-transaction-app')
    await render(chat())
    await act(async () => buttonByText('Explain customer-transaction flow').click())
    loadWorkspace('order-transaction-app') // same id, fresh originalFiles
    expect(calls[0]!.signal.aborted).toBe(true)
    expect(useAiSession.getState().messages).toEqual([])
  })

  it('discards a reply whose source changed in flight, says so, and does not get stuck', async () => {
    const calls = deferredFetch()
    loadWorkspace('order-transaction-app')
    await render(chat())
    await act(async () => buttonByText('Explain customer-transaction flow').click())
    bump((s) => ({ sourceRevision: s.sourceRevision + 1 })) // the user edited the code meanwhile
    await act(async () => calls[0]!.resolve(jsonResponse({ ...answer, answer: 'OLD_SOURCE_ANSWER' })))
    await flush()
    expect(container.textContent).not.toContain('OLD_SOURCE_ANSWER')
    expect(container.textContent).toContain('The code changed while I was answering')
    expect(useAiSession.getState().pending).toBe(false)

    await act(async () => buttonByText('Explain customer-transaction flow').click())
    await act(async () => calls[1]!.resolve(jsonResponse(answer)))
    await flush()
    expect(container.textContent).toContain('Orders start in')
  })

  const run1 = trace([report('pricing.py', 10, 'high', 'pricing.compute_order_total', 400)], 3)
  const run2 = trace([report('pricing.py', 10, 'high', 'pricing.compute_order_total', 200)], 3)
  const bottleneckPanel = (t: ExecutionTraceResponse) =>
    <BottleneckPanel bottlenecks={t.bottlenecks} baselineTrace={null} currentTrace={t} onJumpToNode={vi.fn()} />

  it('bottleneck advice survives a playback restart', async () => {
    const calls = deferredFetch()
    loadWorkspace('order-transaction-app')
    await render(bottleneckPanel(run1))
    await act(async () => buttonByText('Explain with AI').click())
    bump((s) => ({ playbackEpoch: s.playbackEpoch + 1 }))
    expect(calls[0]!.signal.aborted).toBe(false)
    await act(async () => calls[0]!.resolve(jsonResponse(advice)))
    await flush()
    expect(container.textContent).toContain('ADVICE_FOR_RUN')
  })

  it('advice for an older run is dropped and the button is released', async () => {
    const calls = deferredFetch()
    loadWorkspace('order-transaction-app')
    await render(bottleneckPanel(run1))
    await act(async () => buttonByText('Explain with AI').click())
    await render(bottleneckPanel(run2)) // a new run finished while the advice was in flight
    await act(async () => calls[0]!.resolve(jsonResponse(advice)))
    await flush()
    expect(container.textContent).not.toContain('ADVICE_FOR_RUN')
    expect(useAiSession.getState().advicePending).toBe(false)
    expect(buttonByText('Explain with AI').disabled).toBe(false)
  })
})

describe('CodeEditorPanel reflects the central Run gate', () => {
  const editedApi2 = files[0]!.content.replace('# api line 7', 'total = qty * 3')
  const edited = files.map((f) => (f.path === 'api.py' ? { ...f, content: editedApi2 } : f))
  const runButtons = () => [...container.querySelectorAll('button')].filter((b) => b.textContent?.includes('Test Edit in Sandbox'))

  it('announces the reason (toolbar + visible in the Diff modal) and re-enables when the gate opens', async () => {
    const onRunSandbox = vi.fn()
    const reason = 'Edited source requires a sandbox that guarantees Docker isolation.'
    await render(<CodeEditorPanel {...editorProps({ files: edited, originalFiles: files, onRunSandbox,
      canRunSandbox: false, runDisabledReason: reason })} />)
    const toolbar = runButtons()[0]!
    expect(toolbar.dataset.runGate).toBe('closed')
    const describedBy = toolbar.getAttribute('aria-describedby')
    expect(describedBy && document.getElementById(describedBy)?.textContent).toContain(reason)

    await act(async () => buttonByText('Diff').click())
    const note = byTestId('run-gate-reason')
    expect(note).toHaveLength(1)
    expect(note[0]!.textContent).toContain(reason)
    const modalRun = runButtons()[1]!
    expect(modalRun.getAttribute('aria-describedby')).toBe(note[0]!.id)
    await act(async () => modalRun.click())
    expect(onRunSandbox).not.toHaveBeenCalled()

    await render(<CodeEditorPanel {...editorProps({ files: edited, originalFiles: files, onRunSandbox, canRunSandbox: true })} />)
    expect(byTestId('run-gate-reason')).toHaveLength(0)
    runButtons().forEach((b) => {
      expect(b.disabled).toBe(false)
      expect(b.dataset.runGate).toBe('open')
      expect(b.hasAttribute('aria-describedby')).toBe(false)
    })
    await act(async () => runButtons()[1]!.click())
    expect(onRunSandbox).toHaveBeenCalledTimes(1)
  })

  it('falls back to a generic reason when the host gives none', async () => {
    await render(<CodeEditorPanel {...editorProps({ canRunSandbox: false, runDisabledReason: '  ' })} />)
    expect(runButtons()[0]!.title).toBe('Execution is disabled by the workspace safety gate.')
  })
})
