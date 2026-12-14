import { Component, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  Activity, Box, ChevronDown, CircleAlert, Code2, Cpu, GitBranch,
  MessageSquare, PanelRight, Play, SquareTerminal,
} from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { selectEditorStep, selectSteps, useWorkspaceStore } from './store/useWorkspaceStore'
import { SkillTreeCanvas } from './components/canvas/SkillTreeCanvas'
import { InputTweakerPanel } from './components/controls/InputTweakerPanel'
import { PresetSelector } from './components/controls/PresetSelector'
import { PlaybackBar } from './components/controls/PlaybackBar'
import { exportGraph, exportHtml, exportJson } from './utils/exportGraph'
import { ExportMenu, type ExportFormat } from './components/controls/ExportMenu'
import { SourceImport } from './components/controls/SourceImport'
import { createWorkspaceCommands, executionRestriction } from './utils/workspaceCommands'
import {
  AssistantPanel,
  BottlenecksPanel,
  HardwarePanel,
  SourcePanel,
  clearAssistantConversation,
  flushMountedEditor,
} from './components/teammatePanels'
import { buildExplodedModel } from './components/explode/nodeMemoryModel'
import { NodeExplodedView } from './components/explode/NodeExplodedView'

const commands = createWorkspaceCommands(flushMountedEditor)
const tabs = [
  { id: 'source', label: 'Source', icon: Code2 },
  { id: 'assistant', label: 'Assistant', icon: MessageSquare },
  { id: 'bottlenecks', label: 'Bottlenecks', icon: Activity },
] as const
type Tab = (typeof tabs)[number]['id']

class PanelBoundary extends Component<{ title: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch() {
    if (import.meta.env.DEV) console.error('Vector panel failed to render:', this.props.title)
  }

  render() {
    return this.state.failed ? <div className="module-error" role="alert">{this.props.title} failed to load.</div>
      : this.props.children
  }
}

function UnavailablePanel({ title }: { title: string }) {
  return <div className="module-state">
    <div className="module-icon"><Box size={19} aria-hidden="true" /></div>
    <strong>{title} unavailable</strong>
    <p>This workspace module has not been integrated yet.</p>
  </div>
}

function HardwareSection({ onJumpToNode }: { onJumpToNode: (id: string) => void }) {
  const trace = useWorkspaceStore((state) => state.trace)
  const steps = useWorkspaceStore(selectSteps)
  const currentStepIndex = useWorkspaceStore((state) => state.currentStepIndex)
  const navigateToStep = useWorkspaceStore((state) => state.navigateToStep)
  return HardwarePanel ? <HardwarePanel trace={trace} steps={steps} currentStepIndex={currentStepIndex}
    onSelectStep={navigateToStep} onJumpToNode={onJumpToNode} /> : <UnavailablePanel title="Hardware" />
}

function ExplodedViewHost() {
  const explodedNodeId = useWorkspaceStore((state) => state.explodedNodeId)
  const graph = useWorkspaceStore((state) => state.graph)
  const steps = useWorkspaceStore(selectSteps)
  const currentStepIndex = useWorkspaceStore((state) => state.currentStepIndex)
  const navigateToStep = useWorkspaceStore((state) => state.navigateToStep)
  const closeExplodedView = useWorkspaceStore((state) => state.closeExplodedView)
  // The C VM snapshots RAM after each line runs; the Python tracer snapshots it before.
  const timing = useWorkspaceStore((state) => (state.trace?.sandbox_mode ?? (state.preset?.language === 'c' ? 'c_vm' : null)) === 'c_vm'
    ? 'after' as const : 'before' as const)
  const node = useMemo(() => explodedNodeId ? graph?.nodes.find((item) => item.id === explodedNodeId) ?? null : null,
    [explodedNodeId, graph])
  const model = useMemo(() => node ? buildExplodedModel(node, steps, timing) : null, [node, steps, timing])
  if (!model) return null
  return <PanelBoundary key={model.node.id} title="Exploded view">
    <NodeExplodedView model={model} onClose={closeExplodedView}
      onJumpToStep={(index) => navigateToStep(index)} activeStepIndex={steps.length ? currentStepIndex : null} />
  </PanelBoundary>
}

export default function App() {
  const { connect, preset, graph, trace, connection, running, analyzing, analysisPending,
    files, activeFile, selectedNodeId, baselineTrace,
    editFile, setActiveFile, loadPreset, loadSource, originalFiles,
    cancelExecution, cancelAnalysis, analysisError, executionError, traceStale,
    health, abstractionLevel, sourceRevision, analyze } = useWorkspaceStore(useShallow((state) => ({
    connect: state.connect, preset: state.preset, graph: state.graph, trace: state.trace,
    connection: state.connection, running: state.running, analyzing: state.analyzing,
    analysisPending: state.analysisPending, files: state.files, activeFile: state.activeFile,
    selectedNodeId: state.selectedNodeId, baselineTrace: state.baselineTrace, editFile: state.editFile,
    setActiveFile: state.setActiveFile, loadPreset: state.loadPreset, loadSource: state.loadSource,
    originalFiles: state.originalFiles, cancelExecution: state.cancelExecution,
    cancelAnalysis: state.cancelAnalysis, analysisError: state.analysisError,
    executionError: state.executionError, traceStale: state.traceStale, health: state.health,
    abstractionLevel: state.abstractionLevel, sourceRevision: state.sourceRevision, analyze: state.analyze,
  })))
  const [tab, setTab] = useState<Tab>('source')
  const [inspectorOpen, setInspectorOpen] = useState(true)
  const [hardwareOpen, setHardwareOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const exportLock = useRef(false)
  const assistantScope = useRef(0)
  const [assistantResetting, setAssistantResetting] = useState(false)
  const [runError, setRunError] = useState<string | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)
  const [transport, setTransport] = useState<'rest' | 'stream'>('rest')
  const viewport = useRef<HTMLDivElement>(null)
  const tabButtons = useRef<Array<HTMLButtonElement | null>>([])
  const panelId = useId()

  useEffect(() => { void connect() }, [connect])
  const retryCanvasConnection = useCallback(() => { void connect() }, [connect])
  const openSource = useCallback(() => {
    setInspectorOpen(true)
    setTab('source')
  }, [])

  const backendReady = connection === 'connected' || connection === 'degraded'
  const hasGraph = Boolean(graph?.nodes.length)
  const runReason = useWorkspaceStore(executionRestriction)
  const canRun = backendReady && !runReason && !running && !analyzing
  const activeStep = useWorkspaceStore(selectEditorStep)
  const selectedNode = graph?.nodes.find((node) => node.id === selectedNodeId) ?? null
  const connectionLabel = { checking: 'Connecting', connected: 'Backend connected',
    degraded: 'Backend degraded', offline: 'Backend offline' }[connection]
  const tabLabel = tabs.find((item) => item.id === tab)?.label ?? 'Inspector'
  const jumpToSource = useCallback((id: string) => {
    const state = useWorkspaceStore.getState()
    if (state.analysisPending || state.analyzing || !state.graph?.nodes.some((node) => node.id === id)) return
    state.selectNode(id)
    openSource()
  }, [openSource])

  async function runCurrent() {
    setRunError(null)
    try { await commands.run(transport) }
    catch (error) { setRunError(error instanceof Error ? error.message : 'Execution could not start.') }
  }

  function resetWorkspacePanels() {
    setRunError(null)
    setExportError(null)
    const scope = ++assistantScope.current
    const pending = clearAssistantConversation()
    setAssistantResetting(!!pending)
    void pending?.then(() => {
      if (scope === assistantScope.current) setAssistantResetting(false)
    })
  }

  function switchPreset(id: string) {
    resetWorkspacePanels()
    return loadPreset(id)
  }

  async function applySuggestion(path: string, content: string) {
    try {
      await commands.flush()
      const state = useWorkspaceStore.getState()
      if (!graph || state.graph !== graph || state.sourceRevision !== sourceRevision) {
        throw new Error('Source changed before the suggestion could be applied. Refresh the analysis and review it again.')
      }
      editFile(path, content)
    } catch (error) {
      setRunError(error instanceof Error ? error.message : 'The suggestion could not be applied.')
    }
  }

  const editorRunDisabledReason = runReason ?? (!backendReady ? connectionLabel :
    running ? 'Execution is in progress.' : analyzing ? 'Wait for source analysis to finish.' : null)
  const sourcePanel = SourcePanel ? <>{preset && runReason && <p className="editor-run-status" role="status">{runReason}</p>}
    <SourcePanel files={files} originalFiles={originalFiles} activeFile={activeFile}
    selectedNode={activeStep || analyzing || analysisPending ? null : selectedNode} activeStep={activeStep}
    graph={analyzing || analysisPending ? null : graph} trace={trace} baselineTrace={baselineTrace}
    editDebounceMs={150} onChangeFile={setActiveFile} onEditCode={editFile}
    onCursorSelectNode={(id) => {
      const state = useWorkspaceStore.getState()
      if (!state.analyzing && !state.analysisPending && !state.followExecution) state.selectNode(id)
    }}
    canRunSandbox={canRun} runDisabledReason={editorRunDisabledReason}
    onRunSandbox={runCurrent} /></> : <UnavailablePanel title="Source" />
  const assistantPanel = AssistantPanel ? <AssistantPanel graph={analyzing || analysisPending ? null : graph}
    trace={traceStale ? null : trace} selectedNodeId={selectedNode?.id ?? null} onJumpToNode={jumpToSource}
    onApplySuggestedCode={(path, code) => void applySuggestion(path, code)} /> : <UnavailablePanel title="Assistant" />
  const bottleneckPanel = BottlenecksPanel ? <BottlenecksPanel bottlenecks={trace?.bottlenecks ?? []}
    baselineTrace={baselineTrace} currentTrace={trace} onJumpToNode={jumpToSource} /> : <UnavailablePanel title="Bottlenecks" />
  const waitingForAssistant = <p className="editor-run-status" role="status">Waiting for the previous workspace’s assistant request to finish.</p>
  const inspector = { source: sourcePanel, assistant: assistantResetting ? waitingForAssistant : assistantPanel,
    bottlenecks: assistantResetting ? waitingForAssistant : bottleneckPanel }

  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = { ArrowLeft: (index + tabs.length - 1) % tabs.length,
      ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key]
    if (next === undefined) return
    const target = tabs[next]
    if (!target) return
    event.preventDefault()
    setTab(target.id)
    tabButtons.current[next]?.focus()
  }

  async function download(format: ExportFormat) {
    if (exportLock.current) return
    exportLock.current = true
    setExporting(true)
    setExportError(null)
    try {
      if (format === 'html') await exportHtml(await commands.exportSnapshot())
      else if (format === 'json') await exportJson(await commands.exportSnapshot())
      else if (viewport.current) await exportGraph(viewport.current, format)
      else throw new Error('Load a graph before exporting.')
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Graph export failed.')
    } finally {
      exportLock.current = false
      setExporting(false)
    }
  }

  return (
    <div className="workbench">
      <a href="#workspace" className="skip-link">Skip to workspace</a>
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark"><svg viewBox="0 0 32 32" aria-hidden="true"><path fill="currentColor" d="M1 5h7l8 16L24 5h7L19 28h-6z M12 5h8l-4 8z" /></svg></span>
          <span><strong>Vector</strong><small>Interactive Code Intelligence</small><small className="sr-only" aria-hidden="true">Built by Team AURA</small></span>
        </div>
        <PresetSelector flushEditor={commands.flush} onLoad={switchPreset} />
        <div className="top-actions">
          <span className={'connection ' + connection} role="status"><i />{connectionLabel}</span>
          <SourceImport available={!!health?.routes.analyze} flush={commands.flush} load={(file) => {
            resetWorkspacePanels()
            return loadSource(file)
          }} />
          {backendReady && !runReason && <select className="speed" aria-label="Execution transport"
            value={transport} disabled={running} onChange={(event) =>
              setTransport(event.target.value === 'stream' ? 'stream' : 'rest')}>
            <option value="rest">HTTP</option><option value="stream">WebSocket</option>
          </select>}
          {preset?.input_schema.executable === false ? <span className="lab-analysis-badge">Analysis only</span> :
            <button className="button run-button" disabled={!canRun} title={runReason ??
            (canRun ? 'Run the current workspace' : 'Wait for the current operation')}
            onClick={() => void runCurrent()}><Play size={14} />{running ? 'Running…' : 'Run Sandbox'}</button>}
          {running && <button className="button" onClick={cancelExecution}>Cancel run</button>}
          <ExportMenu hasGraph={hasGraph} canRequestHtml={!!(preset && health?.routes.export)}
            busy={exporting} onExport={(format) => void download(format)} />
          <button className="icon-button inspector-switch" aria-label="Toggle inspector" aria-expanded={inspectorOpen}
            aria-controls={panelId} title={inspectorOpen ? 'Hide inspector' : 'Show inspector'}
            onClick={() => setInspectorOpen(!inspectorOpen)}><PanelRight size={16} /></button>
        </div>
      </header>

      <main id="workspace" className="workspace" tabIndex={-1}>
        <section className="explorer" aria-label="Graph workspace">
          {analysisError && <div className="notice" role="alert">
            <CircleAlert size={16} aria-hidden="true" />{analysisError}
            {hasGraph && <button className="button" onClick={() => void analyze()}>Retry analysis</button>}
          </div>}
          {(executionError || runError || exportError) && <div className="notice" role="alert">
            <CircleAlert size={16} aria-hidden="true" />{[executionError, runError, exportError].filter(Boolean).join(' ')}
          </div>}
          {/* With a graph on screen the canvas shows its own non-blocking "Updating…" badge instead. */}
          {(analyzing || analysisPending) && !hasGraph && <div className="operation-status" role="status">
            {analysisPending ? 'Waiting to analyze source' : 'Analyzing source'}
            <button className="button" onClick={cancelAnalysis}>Cancel analysis</button>
          </div>}
          <SkillTreeCanvas key={preset?.id} viewport={viewport} onRetry={retryCanvasConnection} onOpenSource={jumpToSource} />
          <InputTweakerPanel transport={transport} />
          <PlaybackBar openSource={openSource} />
          <details className="hardware" onToggle={(event) => setHardwareOpen(event.currentTarget.open)}>
            <summary><Cpu size={16} aria-hidden="true" /> <span>Hardware</span><small>Tracked RAM &amp; simulated CPU</small><ChevronDown size={16} /></summary>
            {hardwareOpen && <div className="hardware-body">
              <PanelBoundary title="Hardware">
                <HardwareSection onJumpToNode={jumpToSource} />
              </PanelBoundary>
            </div>}
          </details>
        </section>

        <aside id={panelId} hidden={!inspectorOpen} className="inspector" aria-label="Inspector">
          <div className="inspector-title"><SquareTerminal size={15} aria-hidden="true" /> Inspector</div>
          <div role="tablist" aria-label="Inspector tabs" className="inspector-tabs">
            {tabs.map(({ id, label, icon: Icon }, index) => (
              <button key={id} id={panelId + '-' + id} type="button" role="tab" aria-selected={tab === id}
                aria-controls={panelId + '-panel'} tabIndex={tab === id ? 0 : -1}
                ref={(button) => { tabButtons.current[index] = button }}
                onClick={() => setTab(id)} onKeyDown={(event) => navigateTabs(event, index)}>
                <Icon size={15} aria-hidden="true" />{label}
              </button>
            ))}
          </div>
          <section className="inspector-content" role="tabpanel" id={panelId + '-panel'}
            aria-labelledby={panelId + '-' + tab} tabIndex={0}>
            <PanelBoundary key={tab + ':' + (preset?.id ?? '')} title={tabLabel}>
              {inspector[tab]}
            </PanelBoundary>
          </section>
        </aside>
      </main>

      <footer className="statusbar">
        <span><GitBranch size={13} aria-hidden="true" /> {preset?.language.toUpperCase() ?? 'No preset selected'}</span>
        {graph && <span>{['Architecture', 'Functions', 'Statements'][abstractionLevel - 1]} · {graph.nodes.length} nodes in analysis</span>}
        <span className="status-file">{activeFile}</span>
        <span>{running ? 'Executing' : traceStale ? 'Run again to refresh the trace' :
          trace ? { ok: 'Execution completed', error: 'Execution failed', timeout: 'Execution timed out' }[trace.status] :
          preset && runReason ? runReason : backendReady ? (hasGraph ? 'Analysis ready' : 'Ready') :
            connection === 'checking' ? 'Checking API' : 'API disconnected'}</span>
        <small>Built by Team AURA</small>
      </footer>
      <ExplodedViewHost />
    </div>
  )
}
