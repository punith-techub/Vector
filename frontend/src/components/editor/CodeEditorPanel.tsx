import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Editor, { type OnMount } from '@monaco-editor/react'
import { Crosshair, FileDiff, FileCode2, FlaskConical } from 'lucide-react'
import type {
  CodeFile,
  CodeGraphResponse,
  ExecutionTraceResponse,
  GraphNode,
  TraceStep,
} from '../../../../contracts/types'
import { CodeDiffModal } from './CodeDiffModal'
import { FileTabBar } from './FileTabBar'
import { ensureEditorStyles, findNarrowestNode, monacoLanguage, samePath } from './editorSync'
import {
  useWorkspaceBaselineTrace, useWorkspaceGraph, useWorkspaceOriginalFiles, useWorkspaceTrace,
} from './workspaceBridge'

type MonacoEditor = Parameters<OnMount>[0]
type Decorations = ReturnType<MonacoEditor['createDecorationsCollection']>

export interface CodeEditorPanelProps {
  files: CodeFile[]
  activeFile: string | null
  onChangeFile: (path: string) => void
  onEditCode: (path: string, content: string) => void
  selectedNode: GraphNode | null
  activeStep: TraceStep | null
  onCursorSelectNode: (nodeId: string) => void
  onRunSandbox: () => void | Promise<void>
  /** Optional overrides; when omitted they are read from the workspace store. */
  graph?: CodeGraphResponse | null
  trace?: ExecutionTraceResponse | null
  baselineTrace?: ExecutionTraceResponse | null
  originalFiles?: CodeFile[]
  /** Debounce for propagating edits (the workspace re-analyzes on every edit). */
  editDebounceMs?: number
}

const NODE_DECORATION = { isWholeLine: true, className: 'vx-node-range', linesDecorationsClassName: 'vx-node-gutter' }

/**
 * Monaco editor with strict 2-way sync:
 *  Node -> Code: selectedNode reveals + highlights its line range (switching file tabs first).
 *  Playback:     activeStep gets an amber line + ▶ glyph in its file.
 *  Code -> Node: user cursor moves select the narrowest GraphNode containing the line.
 */
export function CodeEditorPanel({
  files, activeFile, onChangeFile, onEditCode, selectedNode, activeStep, onCursorSelectNode, onRunSandbox,
  graph: graphProp, trace: traceProp, baselineTrace: baselineProp, originalFiles: originalFilesProp,
  editDebounceMs = 400,
}: CodeEditorPanelProps) {
  const storeGraph = useWorkspaceGraph()
  const storeTrace = useWorkspaceTrace()
  const storeBaseline = useWorkspaceBaselineTrace()
  const storeOriginals = useWorkspaceOriginalFiles()
  const graph = graphProp !== undefined ? graphProp : storeGraph
  const trace = traceProp !== undefined ? traceProp : storeTrace
  const baselineTrace = baselineProp !== undefined ? baselineProp : storeBaseline
  const originalFiles = originalFilesProp ?? storeOriginals

  const [editor, setEditor] = useState<MonacoEditor | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [diffOpen, setDiffOpen] = useState(false)
  const [running, setRunning] = useState(false)
  const nodeDecorations = useRef<Decorations | null>(null)
  const execDecorations = useRef<Decorations | null>(null)
  const pending = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const snapshot = useRef<{ key: string; contents: Record<string, string> }>({ key: '', contents: {} })

  const activePath = useMemo(() => {
    const match = files.find((f) => samePath(f.path, activeFile))
    return match?.path ?? files[0]?.path ?? null
  }, [files, activeFile])
  const active = files.find((f) => f.path === activePath) ?? null

  // Latest values for Monaco event listeners registered once on mount.
  const latest = useRef({ graph, activePath, selectedId: selectedNode?.id ?? null, onCursorSelectNode })
  latest.current = { graph, activePath, selectedId: selectedNode?.id ?? null, onCursorSelectNode }

  // ---- Original snapshot (for dirty markers + diff) -------------------------------------
  const pathKey = files.map((f) => f.path).sort().join('\n')
  if (snapshot.current.key !== pathKey) {
    // A new preset/file set: its current contents are the originals.
    snapshot.current = { key: pathKey, contents: Object.fromEntries(files.map((f) => [f.path, f.content])) }
  }
  const originals = useMemo<Record<string, string>>(() => {
    const fromStore = originalFiles?.length ? Object.fromEntries(originalFiles.map((f) => [f.path, f.content])) : {}
    return { ...snapshot.current.contents, ...fromStore }
  }, [originalFiles, pathKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const dirtyPaths = useMemo(
    () => new Set(files.filter((f) => originals[f.path] !== undefined && (drafts[f.path] ?? f.content) !== originals[f.path]).map((f) => f.path)),
    [files, drafts, originals],
  )

  // ---- Edits: local drafts + debounced propagation ---------------------------------------
  useEffect(() => {
    // Drop drafts once the store caught up, or when the store changed the file externally
    // (revert / applied AI suggestion) while no local edit is pending.
    setDrafts((current) => {
      let changed = false
      const next: Record<string, string> = {}
      for (const [path, draft] of Object.entries(current)) {
        const file = files.find((f) => f.path === path)
        if (!file || file.content === draft || !pending.current.has(path)) { changed = true; continue }
        next[path] = draft
      }
      return changed ? next : current
    })
  }, [files])

  const flush = useCallback(() => {
    for (const [path, timer] of pending.current) {
      clearTimeout(timer)
      const content = drafts[path]
      if (content !== undefined) onEditCode(path, content)
    }
    pending.current.clear()
  }, [drafts, onEditCode])

  useEffect(() => () => {
    for (const timer of pending.current.values()) clearTimeout(timer)
  }, [])

  function handleChange(value: string | undefined) {
    if (!activePath || value === undefined) return
    const path = activePath
    setDrafts((current) => ({ ...current, [path]: value }))
    const existing = pending.current.get(path)
    if (existing) clearTimeout(existing)
    pending.current.set(path, setTimeout(() => {
      pending.current.delete(path)
      onEditCode(path, value)
    }, editDebounceMs))
  }

  // ---- Mount: decorations + Code -> Node listener ----------------------------------------
  const handleMount: OnMount = (instance) => {
    ensureEditorStyles()
    nodeDecorations.current = instance.createDecorationsCollection()
    execDecorations.current = instance.createDecorationsCollection()
    instance.onDidChangeCursorPosition((event) => {
      if (event.source !== 'mouse' && event.source !== 'keyboard') return // ignore programmatic moves
      const { graph: g, activePath: path, selectedId, onCursorSelectNode: select } = latest.current
      const node = findNarrowestNode(g?.nodes, path, event.position.lineNumber)
      if (node && node.id !== selectedId) select(node.id)
    })
    setEditor(instance)
  }

  // ---- Node -> Code ------------------------------------------------------------------------
  const selectedFile = selectedNode?.file_path ?? null
  const selectedStart = selectedNode?.start_line ?? 0
  const selectedEnd = selectedNode?.end_line ?? 0
  const nodeKey = selectedNode ? selectedNode.id + '@' + selectedFile + ':' + selectedStart + '-' + selectedEnd : null
  const switchedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!nodeKey || !selectedFile) {
      switchedFor.current = null
      nodeDecorations.current?.clear()
      return
    }
    if (!samePath(selectedFile, activePath)) {
      nodeDecorations.current?.clear()
      // Switch tabs once per newly selected node, so users can still browse other files.
      const target = files.find((f) => samePath(f.path, selectedFile))
      if (target && switchedFor.current !== nodeKey) {
        switchedFor.current = nodeKey
        onChangeFile(target.path) // effect re-runs once the tab switched
      }
      return
    }
    switchedFor.current = nodeKey
    if (!editor) return
    editor.revealLineInCenter(selectedStart)
    nodeDecorations.current?.set([{
      range: { startLineNumber: selectedStart, startColumn: 1, endLineNumber: Math.max(selectedStart, selectedEnd), endColumn: 1 },
      options: NODE_DECORATION,
    }])
  }, [editor, nodeKey, activePath]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Execution playback (amber PC line) -------------------------------------------------
  const stepKey = activeStep ? activeStep.step_index + '@' + activeStep.file_path + ':' + activeStep.line : null
  // Initialised to the step current at mount: the panel remounts on every Inspector tab switch,
  // and re-following that same step would override an explicit jump (e.g. a bottleneck row click).
  const followed = useRef<string | null>(stepKey)
  useEffect(() => {
    if (!activeStep) {
      followed.current = null
      execDecorations.current?.clear()
      return
    }
    if (!samePath(activeStep.file_path, activePath)) {
      execDecorations.current?.clear()
      // Follow execution into another file once per step (users can still switch tabs manually).
      const target = files.find((f) => samePath(f.path, activeStep.file_path))
      if (target && followed.current !== stepKey) {
        followed.current = stepKey
        onChangeFile(target.path)
      }
      return
    }
    followed.current = stepKey
    if (!editor) return
    execDecorations.current?.set([{
      range: { startLineNumber: activeStep.line, startColumn: 1, endLineNumber: activeStep.line, endColumn: 1 },
      options: {
        isWholeLine: true,
        className: 'vx-exec-line',
        glyphMarginClassName: 'vx-exec-glyph',
        glyphMarginHoverMessage: { value: 'Step ' + activeStep.step_index + ': ' + activeStep.operation_label },
      },
    }])
    editor.revealLineInCenterIfOutsideViewport(activeStep.line)
  }, [editor, stepKey, activePath]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Actions ----------------------------------------------------------------------------
  function focusNode() {
    if (!editor || !selectedNode || !samePath(selectedNode.file_path, activePath)) return
    editor.setSelection({ startLineNumber: selectedNode.start_line, startColumn: 1,
      endLineNumber: selectedNode.end_line + 1, endColumn: 1 })
    editor.revealLineInCenter(selectedNode.start_line)
    editor.focus()
  }

  async function runSandbox() {
    flush()
    setRunning(true)
    try {
      await onRunSandbox()
    } finally {
      setRunning(false)
    }
  }

  function revertFile(path: string, content: string) {
    const timer = pending.current.get(path)
    if (timer) clearTimeout(timer)
    pending.current.delete(path)
    setDrafts((current) => {
      const next = { ...current }
      delete next[path]
      return next
    })
    onEditCode(path, content)
  }

  if (files.length === 0) {
    return (
      <div className="module-state">
        <div className="module-icon"><FileCode2 size={19} aria-hidden="true" /></div>
        <strong>No source loaded</strong>
        <p>Pick a preset to open its files here.</p>
      </div>
    )
  }

  const filesWithDrafts = files.map((f) => (drafts[f.path] !== undefined ? { ...f, content: drafts[f.path] as string } : f))
  const value = active ? (drafts[active.path] ?? active.content) : ''
  const nodeHere = selectedNode && samePath(selectedNode.file_path, activePath)

  return (
    // `nokey`: React Flow's window keydown handler preventDefaults Space (pan) and Backspace (delete)
    // unless the target is an input/contenteditable or inside `.nokey`. Monaco's EditContext <div>
    // is neither, so without this class users could not type spaces or delete in the editor.
    <div className="nokey flex h-full min-h-[360px] flex-col" data-testid="code-editor-panel">
      <FileTabBar files={files} activeFile={activePath} dirtyPaths={dirtyPaths} onSelect={onChangeFile} />
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--line)] px-2 py-1.5 text-[11px]">
        {selectedNode ? (
          <span className="min-w-0 truncate font-mono text-[var(--execution)]" title={selectedNode.id}>
            {selectedNode.label} · L{selectedNode.start_line}-{selectedNode.end_line}
          </span>
        ) : activeStep ? (
          <span className="font-mono text-[var(--warning)]">▶ step {activeStep.step_index} · L{activeStep.line}</span>
        ) : (
          <span className="text-[var(--muted)]">Click a line to select its node</span>
        )}
        <span className="ml-auto flex gap-1">
          <button type="button" className="button !min-h-[26px] !px-2" disabled={!nodeHere} onClick={focusNode}
            title="Select the node's lines to edit them"><Crosshair size={12} /> Focus</button>
          <button type="button" className="button !min-h-[26px] !px-2" onClick={() => { flush(); setDiffOpen(true) }}
            title="Compare original vs edited code"><FileDiff size={12} /> Diff{dirtyPaths.size ? ' (' + dirtyPaths.size + ')' : ''}</button>
          <button type="button" className="button !min-h-[26px] !px-2" disabled={running} onClick={() => void runSandbox()}
            title="Run the current code in the sandbox"><FlaskConical size={12} /> {running ? 'Running…' : 'Test Edit in Sandbox'}</button>
        </span>
      </div>
      <div className="min-h-0 flex-1">
        <Editor
          height="100%"
          theme="vs-dark"
          path={'vector://' + (activePath ?? 'untitled')}
          language={monacoLanguage(active)}
          value={value}
          onChange={handleChange}
          onMount={handleMount}
          options={{
            fontSize: 12,
            minimap: { enabled: false },
            glyphMargin: true,
            scrollBeyondLastLine: false,
            automaticLayout: true,
            renderLineHighlight: 'line',
            tabSize: 4,
          }}
        />
      </div>
      <CodeDiffModal
        open={diffOpen}
        onClose={() => setDiffOpen(false)}
        files={filesWithDrafts}
        originals={originals}
        initialPath={activePath}
        graph={graph}
        baselineTrace={baselineTrace}
        currentTrace={trace}
        running={running}
        onRunSandbox={() => void runSandbox()}
        onRevertFile={revertFile}
        onJumpToNode={onCursorSelectNode}
      />
    </div>
  )
}

export default CodeEditorPanel
