import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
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
import { ensureEditorStyles, findNarrowestNode, monacoLanguage, runBlockedReason, samePath } from './editorSync'
import { registerPendingEditFlusher } from './pendingEdits'
import {
  isWorkspaceAnalyzing, readWorkspaceFiles, useWorkspaceBaselineTrace, useWorkspaceGraph,
  useWorkspaceOriginalFiles, useWorkspaceTrace,
} from './workspaceBridge'

// Workspace hook for App.tsx: flush editor drafts before Run Sandbox / export / preset switch.
export { flushPendingEdits } from './pendingEdits'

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
  /** Central workspace Run-availability gate (false disables the editor's Run buttons). */
  canRunSandbox?: boolean
  /** Optional explanation shown on hover when `canRunSandbox` is false. */
  runDisabledReason?: string | null
  /** Optional overrides; when omitted they are read from the workspace store. */
  graph?: CodeGraphResponse | null
  trace?: ExecutionTraceResponse | null
  baselineTrace?: ExecutionTraceResponse | null
  originalFiles?: CodeFile[]
  /**
   * Debounce before a draft is sent through onEditCode (default 150 ms). Kept short because the
   * workspace debounces analysis itself; drafts are also flushed on blur, unmount, Diff, Test
   * Edit in Sandbox and flushPendingEdits(), so no action ever sees stale source.
   */
  theme?: 'vs' | 'vs-dark'
  editDebounceMs?: number
}

let originalsSnapshot: { key: string; contents: Record<string, string> } = { key: '', contents: {} }

const NODE_DECORATION ={ isWholeLine: true, className: 'vx-node-range', linesDecorationsClassName: 'vx-node-gutter' }

/**
 * Monaco editor with strict 2-way sync:
 *  Node -> Code: selectedNode reveals + highlights its line range (switching file tabs first).
 *  Playback:     activeStep gets an amber line + ▶ glyph in its file.
 *  Code -> Node: user cursor moves select the narrowest GraphNode containing the line.
 */
export function CodeEditorPanel({
  files, activeFile, onChangeFile, onEditCode, selectedNode, activeStep, onCursorSelectNode, onRunSandbox,
  canRunSandbox = true, runDisabledReason,
  graph: graphProp, trace: traceProp, baselineTrace: baselineProp, originalFiles: originalFilesProp,
  theme = 'vs-dark',
  editDebounceMs = 150,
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
  const pending = useRef(new Map<string, { timer: ReturnType<typeof setTimeout>; base: string; content: string }>())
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
  // Kept at module level: the panel remounts on every Inspector tab switch, and a per-mount
  // snapshot would be retaken from already-edited files (the diff would then show no changes).
  const pathKey = files.map((f) => f.path).sort().join('\n')
  if (originalsSnapshot.key !== pathKey) {
    // A new preset/file set: its current contents are the originals.
    originalsSnapshot = { key: pathKey, contents: Object.fromEntries(files.map((f) => [f.path, f.content])) }
  }
  snapshot.current = originalsSnapshot
  const originals = useMemo<Record<string, string>>(() => {
    const fromStore = originalFiles?.length ? Object.fromEntries(originalFiles.map((f) => [f.path, f.content])) : {}
    return { ...snapshot.current.contents, ...fromStore }
  }, [originalFiles, pathKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const dirtyPaths = useMemo(
    () => new Set(files.filter((f) => originals[f.path] !== undefined && (drafts[f.path] ?? f.content) !== originals[f.path]).map((f) => f.path)),
    [files, drafts, originals],
  )

  // ---- Edits: local drafts + debounced propagation ---------------------------------------
  // Every pending draft remembers the workspace content it was typed on top of (`base`).
  // If the workspace's content for that file changes for any other reason — preset switch,
  // reload, revert, applied AI suggestion — the draft is stale and is discarded, never applied.
  const filesRef = useRef(files)
  filesRef.current = files
  const onEditCodeRef = useRef(onEditCode)
  onEditCodeRef.current = onEditCode

  /** What the workspace holds for `path` right now: the live store, or props when it has none. */
  const workspaceContent = useCallback((path: string): string | undefined => {
    const live = readWorkspaceFiles()
    const source = live && live.length ? live : filesRef.current
    return source.find((f) => f.path === path)?.content
  }, [])

  const dropDraft = useCallback((path: string) => {
    setDrafts((current) => {
      if (!(path in current)) return current
      const next = { ...current }
      delete next[path]
      return next
    })
  }, [])

  /** Propagate one pending draft now. Returns 1 when emitted, 0 when nothing was pending or it was stale. */
  const emit = useCallback((path: string): number => {
    const entry = pending.current.get(path)
    if (!entry) return 0
    clearTimeout(entry.timer)
    pending.current.delete(path)
    if (workspaceContent(path) !== entry.base) {
      dropDraft(path)
      return 0
    }
    onEditCodeRef.current(path, entry.content)
    return 1
  }, [workspaceContent, dropDraft])

  const flushAll = useCallback((): number => {
    let flushed = 0
    for (const path of [...pending.current.keys()]) flushed += emit(path)
    return flushed
  }, [emit])
  const flushRef = useRef(flushAll)
  flushRef.current = flushAll

  // Reachable by the workspace (Run Sandbox, export, preset switch) via flushPendingEdits().
  useEffect(() => registerPendingEditFlusher(() => flushRef.current()), [])
  // Unmount (e.g. Inspector tab switch) flushes typed code instead of silently dropping it.
  useEffect(() => () => { flushRef.current() }, [])

  useEffect(() => {
    // Discard pending drafts whose file changed underneath them, then drop every draft that
    // is no longer pending (the workspace has caught up or replaced it).
    for (const [path, entry] of [...pending.current]) {
      const file = files.find((f) => f.path === path)
      if (!file || file.content !== entry.base) {
        clearTimeout(entry.timer)
        pending.current.delete(path)
      }
    }
    setDrafts((current) => {
      let changed = false
      const next: Record<string, string> = {}
      for (const [path, draft] of Object.entries(current)) {
        if (pending.current.has(path)) next[path] = draft
        else changed = true
      }
      return changed ? next : current
    })
  }, [files])

  function handleChange(value: string | undefined) {
    if (!activePath || value === undefined) return
    const path = activePath
    setDrafts((current) => ({ ...current, [path]: value }))
    const existing = pending.current.get(path)
    if (existing) clearTimeout(existing.timer)
    const base = existing?.base ?? workspaceContent(path) ?? ''
    const timer = setTimeout(() => { emit(path) }, editDebounceMs)
    pending.current.set(path, { timer, base, content: value })
  }

  // ---- Mount: decorations + Code -> Node listener ----------------------------------------
  const selfSelected = useRef<{ id: string; at: number } | null>(null)
  const handleMount: OnMount = (instance) => {
    ensureEditorStyles()
    nodeDecorations.current = instance.createDecorationsCollection()
    execDecorations.current = instance.createDecorationsCollection()
    // Leaving the editor (e.g. clicking the top-bar Run Sandbox) pushes pending drafts first,
    // so the workspace never runs or analyzes stale source.
    instance.onDidBlurEditorWidget(() => { flushRef.current() })
    instance.onDidChangeCursorPosition((event) => {
      if (event.source !== 'mouse' && event.source !== 'keyboard') return // ignore programmatic moves
      const { graph: g, activePath: path, selectedId, onCursorSelectNode: select } = latest.current
      // While an edit is pending or being re-analyzed, graph line ranges don't match the editor.
      if ((path && pending.current.has(path)) || isWorkspaceAnalyzing()) return
      const node = findNarrowestNode(g?.nodes, path, event.position.lineNumber)
      if (node && node.id !== selectedId) {
        selfSelected.current = { id: node.id, at: Date.now() }
        select(node.id)
      }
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
    // A selection that came from this editor (Code -> Node) is only highlighted: scrolling to
    // the node's first line would yank the view away from where the user just clicked.
    const echo = selfSelected.current
    selfSelected.current = null
    const fromEditor = echo !== null && echo.id === selectedNode?.id && Date.now() - echo.at < 2000
    if (!fromEditor) editor.revealLineInCenter(selectedStart)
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
        glyphMarginHoverMessage: { value: 'Step ' + (activeStep.step_index + 1) + ': ' + activeStep.operation_label },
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

  const blockedReason = runBlockedReason(canRunSandbox, runDisabledReason)
  const runReasonId = useId()

  async function runSandbox() {
    if (blockedReason || running) return
    flushAll()
    setRunning(true)
    try {
      await onRunSandbox()
    } finally {
      setRunning(false)
    }
  }

  function revertFile(path: string, content: string) {
    const entry = pending.current.get(path)
    if (entry) clearTimeout(entry.timer)
    pending.current.delete(path)
    dropDraft(path)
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
          <span className="font-mono text-[var(--warning)]">▶ step {activeStep.step_index + 1} · L{activeStep.line}</span>
        ) : (
          <span className="text-[var(--muted)]">Click a line to select its node</span>
        )}
        <span className="ml-auto flex gap-1">
          <button type="button" className="button !min-h-[26px] !px-2" disabled={!nodeHere} onClick={focusNode}
            title="Select the node's lines to edit them"><Crosshair size={12} /> Focus</button>
          <button type="button" className="button !min-h-[26px] !px-2" onClick={() => { flushAll(); setDiffOpen(true) }}
            title="Compare original vs edited code"><FileDiff size={12} /> Diff{dirtyPaths.size ? ' (' + dirtyPaths.size + ')' : ''}</button>
          <button type="button" className="button !min-h-[26px] !px-2" disabled={running || !!blockedReason} onClick={() => void runSandbox()}
            data-run-gate={blockedReason ? 'closed' : 'open'} aria-describedby={blockedReason ? runReasonId : undefined}
            title={blockedReason ?? 'Run the current code in the sandbox'}><FlaskConical size={12} /> {running ? 'Running…' : 'Test Edit in Sandbox'}</button>
          {blockedReason && <span id={runReasonId} className="sr-only">Run unavailable: {blockedReason}</span>}
        </span>
      </div>
      <div className="min-h-0 flex-1">
        <Editor
          height="100%"
          theme={theme}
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
      <CodeDiffModal theme={theme}
        open={diffOpen}
        onClose={() => setDiffOpen(false)}
        files={filesWithDrafts}
        originals={originals}
        initialPath={activePath}
        graph={graph}
        baselineTrace={baselineTrace}
        currentTrace={trace}
        running={running}
        canRunSandbox={canRunSandbox}
        runDisabledReason={runDisabledReason}
        onRunSandbox={() => void runSandbox()}
        onRevertFile={revertFile}
        onJumpToNode={onCursorSelectNode}
      />
    </div>
  )
}

export default CodeEditorPanel
