import { Component, useCallback, useEffect, useId, useRef, useState, type ComponentType, type KeyboardEvent, type ReactNode } from 'react'
import {
  Activity, Box, ChevronDown, CircleAlert, Code2, Cpu, Download, GitBranch,
  Network, Play, Sparkles, SquareTerminal,
} from 'lucide-react'
import { runUnavailable, selectEditorStep, useWorkspaceStore } from './store/useWorkspaceStore'
import { SkillTreeCanvas } from './components/canvas/SkillTreeCanvas'
import { InputTweakerPanel } from './components/controls/InputTweakerPanel'
import { PresetSelector } from './components/controls/PresetSelector'
import { PlaybackBar } from './components/controls/PlaybackBar'
import { exportGraph, exportReport } from './utils/exportGraph'

const modules = import.meta.glob<Record<string, unknown>>('./components/{editor,ai,hardware}/*.tsx', { eager: true })

function flushEditorDrafts() {
  const editorMod = modules['./components/editor/CodeEditorPanel.tsx']
  const flush = editorMod?.flushPendingEdits
  if (typeof flush === 'function') (flush as () => number)()
}
const tabs = [
  { id: 'source', label: 'Source', icon: Code2 },
  { id: 'assistant', label: 'Assistant', icon: Sparkles },
  { id: 'bottlenecks', label: 'Bottlenecks', icon: Activity },
] as const
type Tab = (typeof tabs)[number]['id']
const panelNames = {
  source: ['editor', 'CodeEditorPanel'],
  assistant: ['ai', 'AIChatPanel'],
  bottlenecks: ['ai', 'BottleneckPanel'],
} as const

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

function TeammatePanel({ folder, name, title, props }: {
  folder: string; name: string; title: string; props: Record<string, unknown>
}) {
  const file = modules['./components/' + folder + '/' + name + '.tsx']
  if (!file) return <div className="module-state">
    <div className="module-icon"><Box size={19} aria-hidden="true" /></div>
    <strong>{title} unavailable</strong>
    <p>This workspace module has not been integrated yet.</p>
  </div>

  const panel = file[name] ?? file.default
  if (!panel) throw new Error(name + ' has no named or default component export.')
  const Panel = panel as ComponentType<Record<string, unknown>>
  return <Panel {...props} />
}

export default function App() {
  const workspace = useWorkspaceStore()
  const { connect, preset, graph, trace, connection, running, analyzing, analysisPending,
    files, originalFiles, activeFile, selectedNodeId, currentStepIndex, baselineTrace, selectNode, navigateToStep,
    editFile, run, setActiveFile,
    cancelExecution, cancelAnalysis, analysisError, executionError, traceStale } = workspace
  const [tab, setTab] = useState<Tab>('source')
  const [hardwareOpen, setHardwareOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const [transport, setTransport] = useState<'rest' | 'stream'>('rest')
  const viewport = useRef<HTMLDivElement>(null)
  const exportMenu = useRef<HTMLDetailsElement>(null)
  const tabButtons = useRef<Array<HTMLButtonElement | null>>([])
  const panelId = useId()

  useEffect(() => { void connect() }, [connect])
  const retryCanvasConnection = useCallback(() => { void connect() }, [connect])
  const openSource = useCallback(() => setTab('source'), [])

  const backendReady = connection === 'connected' || connection === 'degraded'
  const hasGraph = Boolean(graph?.nodes.length)
  const runReason = runUnavailable(workspace)
  const canRun = backendReady && !runReason && !running && !analyzing
  const activeStep = selectEditorStep(workspace)
  const selectedNode = graph?.nodes.find((node) => node.id === selectedNodeId) ?? null
  const connectionLabel = { checking: 'Connecting', connected: 'Backend connected',
    degraded: 'Backend degraded', offline: 'Backend offline' }[connection]
  const [folder, componentName] = panelNames[tab]
  const tabLabel = tabs.find((item) => item.id === tab)?.label ?? 'Inspector'
  const panelProps = {
    source: {
      files, originalFiles, graph, trace, baselineTrace,
      activeFile, selectedNode: activeStep ? null : selectedNode, activeStep, onEditCode: editFile,
      onCursorSelectNode: (id: string) => {
        if (!selectEditorStep(useWorkspaceStore.getState())) selectNode(id)
      },
      onRunSandbox: () => {
        flushEditorDrafts()
        return run(transport)
      },
      onChangeFile: setActiveFile,
    },
    assistant: { graph, trace, selectedNodeId, onJumpToNode: selectNode, onApplySuggestedCode: editFile },
    bottlenecks: { bottlenecks: trace?.bottlenecks ?? [], baselineTrace, currentTrace: trace, onJumpToNode: selectNode },
  }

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

  async function download(format: 'svg' | 'png' | 'html' | 'json') {
    if (exporting) return
    if (exportMenu.current) exportMenu.current.open = false
    setExporting(true)
    setExportError(null)
    try {
      if (format === 'svg' || format === 'png') {
        if (!viewport.current) return
        await exportGraph(viewport.current, format)
      } else {
        flushEditorDrafts()
        let latest = useWorkspaceStore.getState()
        if (latest.analysisPending) {
          await latest.analyze()
          latest = useWorkspaceStore.getState()
        }
        const exportGraphData = latest.graph ?? graph
        if (!exportGraphData) return
        await exportReport(format, exportGraphData, latest.trace, latest.files, latest.preset?.title)
      }
    } catch {
      setExportError('Graph export failed.')
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="workbench">
      <a href="#workspace" className="skip-link">Skip to workspace</a>
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark"><Network size={19} aria-hidden="true" /></span>
          <span><strong>Vector</strong><small>Code, Memory &amp; CPU Workbench</small></span>
        </div>
        <PresetSelector />
        <div className="top-actions">
          <span className={'connection ' + connection} role="status"><i />{connectionLabel}</span>
          {backendReady && !runReason && <select className="speed" aria-label="Execution transport"
            value={transport} disabled={running} onChange={(event) =>
              setTransport(event.target.value === 'stream' ? 'stream' : 'rest')}>
            <option value="rest">HTTP</option><option value="stream">WebSocket</option>
          </select>}
          {preset?.input_schema.executable === false ? <span className="lab-analysis-badge">Analysis only</span> :
            <button className="button run-button" disabled={!canRun} title={runReason ??
            (canRun ? 'Run the current workspace' : 'Wait for the current operation')}
            onClick={() => { flushEditorDrafts(); void run(transport) }}><Play size={14} />{running ? 'Running…' : 'Run Sandbox'}</button>}
          {running && <button className="button" onClick={cancelExecution}>Cancel run</button>}
          {hasGraph ? <details className="export-menu" ref={exportMenu}>
            <summary className="button"><Download size={15} /> Export <ChevronDown size={13} /></summary>
            <div className="export-options">
              <button disabled={exporting} onClick={() => void download('svg')}>Download SVG</button>
              <button disabled={exporting} onClick={() => void download('png')}>Download PNG</button>
              <button disabled={exporting} onClick={() => void download('html')}>Interactive HTML</button>
              <button disabled={exporting} onClick={() => void download('json')}>Download JSON</button>
            </div>
          </details> : <button className="button" title="Load a graph to export" disabled><Download size={15} /> Export</button>}
        </div>
      </header>

      <main id="workspace" className="workspace" tabIndex={-1}>
        <section className="explorer" aria-label="Graph workspace">
          {analysisError && <div className="notice" role="alert">
            <CircleAlert size={16} aria-hidden="true" />{analysisError}
            {hasGraph && <button className="button" onClick={() => void workspace.analyze()}>Retry analysis</button>}
          </div>}
          {(executionError || exportError) && <div className="notice" role="alert">
            <CircleAlert size={16} aria-hidden="true" />{[executionError, exportError].filter(Boolean).join(' ')}
          </div>}
          {(analyzing || analysisPending) && <div className="operation-status" role="status">
            {analysisPending ? 'Waiting to analyze source' : 'Analyzing source'}
            <button className="button" onClick={cancelAnalysis}>Cancel analysis</button>
          </div>}
          <SkillTreeCanvas key={preset?.id} viewport={viewport} onRetry={retryCanvasConnection} />
          <InputTweakerPanel transport={transport} />
          <PlaybackBar openSource={openSource} />
          <details className="hardware" onToggle={(event) => setHardwareOpen(event.currentTarget.open)}>
            <summary><Cpu size={16} aria-hidden="true" /> <span>Hardware</span><small>RAM &amp; CPU</small><ChevronDown size={16} /></summary>
            {hardwareOpen && <div className="hardware-body">
              <PanelBoundary title="Hardware">
                <TeammatePanel folder="hardware" name="HardwareVizPanel" title="Hardware"
                  props={{ trace, currentStepIndex, onSelectStep: navigateToStep, onJumpToNode: selectNode }} />
              </PanelBoundary>
            </div>}
          </details>
        </section>

        <aside className="inspector" aria-label="Inspector">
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
              <TeammatePanel folder={folder} name={componentName} title={tabLabel} props={panelProps[tab]} />
            </PanelBoundary>
          </section>
        </aside>
      </main>

      <footer className="statusbar">
        <span><GitBranch size={13} aria-hidden="true" /> {preset?.title ?? 'No preset selected'}</span>
        <span>{running ? 'Executing' : traceStale ? 'Run again to refresh the trace' :
          trace ? { ok: 'Execution completed', error: 'Execution failed', timeout: 'Execution timed out' }[trace.status] :
          preset && runReason ? runReason : backendReady ? 'API connected' :
            connection === 'checking' ? 'Checking API' : 'API disconnected'}</span>
      </footer>
    </div>
  )
}
