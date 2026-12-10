import { Component, useEffect, useId, useRef, useState, type ComponentType, type KeyboardEvent, type ReactNode } from 'react'
import {
  Activity, Box, ChevronDown, ChevronsUpDown, CircleAlert, Code2, Cpu, Download, GitBranch,
  Layers3, Network, Play, Search, Sparkles, SquareTerminal,
} from 'lucide-react'
import type { AbstractionLevel } from './api/client'
import { runUnavailable, selectEditorStep, useWorkspaceStore } from './store/useWorkspaceStore'
import { SkillTreeCanvas } from './components/canvas/SkillTreeCanvas'
import { InputTweakerPanel } from './components/controls/InputTweakerPanel'
import { PlaybackBar } from './components/controls/PlaybackBar'
import { exportGraph } from './utils/exportGraph'

const modules = import.meta.glob<Record<string, unknown>>('./components/{editor,ai,hardware}/*.tsx', { eager: true })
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
    if (import.meta.env.DEV) console.error('AURA panel failed to render:', this.props.title)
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
  const { connect, preset, graph, trace, presets, connection, running, analyzing, analysisPending,
    files, activeFile, selectedNodeId, currentStepIndex, baselineTrace, selectNode, navigateToStep,
    editFile, run, loadPreset, setAbstractionLevel, setImpactFilter, setActiveFile,
    cancelExecution, cancelAnalysis, connectionError, analysisError, executionError, traceStale } = workspace
  const [tab, setTab] = useState<Tab>('source')
  const [hardwareOpen, setHardwareOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const [transport, setTransport] = useState<'rest' | 'stream'>('rest')
  const viewport = useRef<HTMLDivElement>(null)
  const tabButtons = useRef<Array<HTMLButtonElement | null>>([])
  const panelId = useId()

  useEffect(() => { void connect() }, [connect])

  const backendReady = connection === 'connected' || connection === 'degraded'
  const hasGraph = Boolean(graph?.nodes.length)
  const runReason = runUnavailable(workspace)
  const canRun = backendReady && !runReason && !running && !analyzing && !analysisPending
  const activeStep = selectEditorStep(workspace)
  const selectedNode = graph?.nodes.find((node) => node.id === selectedNodeId) ?? null
  const connectionLabel = { checking: 'Connecting', connected: 'Backend connected',
    degraded: 'Backend degraded', offline: 'Backend offline' }[connection]
  const [folder, componentName] = panelNames[tab]
  const tabLabel = tabs.find((item) => item.id === tab)?.label ?? 'Inspector'
  const panelProps = {
    source: {
      files, activeFile, selectedNode: activeStep ? null : selectedNode, activeStep, onEditCode: editFile,
      onCursorSelectNode: (id: string) => {
        if (!selectEditorStep(useWorkspaceStore.getState())) selectNode(id)
      },
      onRunSandbox: () => void run(transport), onChangeFile: setActiveFile,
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

  async function download(format: 'svg' | 'png') {
    if (!viewport.current || exporting) return
    setExporting(true)
    setExportError(null)
    try {
      await exportGraph(viewport.current, format)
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
          <span><strong>AURA CodeViz</strong><small>Vector workbench</small></span>
        </div>
        <label className="preset-picker">
          <Box size={16} aria-hidden="true" />
          <select aria-label="Preset" value={preset?.id ?? ''} disabled={!backendReady || presets.length === 0}
            onChange={(event) => { setQuery(''); void loadPreset(event.target.value) }}>
            <option value="" disabled>{presets.length ? 'Select a preset' : 'No presets available'}</option>
            {presets.map((item) => <option value={item.id} key={item.id}>{item.title}</option>)}
          </select>
          <ChevronsUpDown size={13} aria-hidden="true" />
        </label>
        <div className="top-actions">
          <span className={'connection ' + connection} role="status"><i />{connectionLabel}</span>
          {backendReady && !runReason && <select className="speed" aria-label="Execution transport"
            value={transport} disabled={running} onChange={(event) =>
              setTransport(event.target.value === 'stream' ? 'stream' : 'rest')}>
            <option value="rest">HTTP</option><option value="stream">WebSocket</option>
          </select>}
          <button className="button run-button" disabled={!canRun} title={runReason ??
            (canRun ? 'Run the current workspace' : 'Wait for the current operation')}
            onClick={() => void run(transport)}><Play size={14} />{running ? 'Running…' : 'Run Sandbox'}</button>
          {running && <button className="button" onClick={cancelExecution}>Cancel run</button>}
          {hasGraph ? <details className="export-menu">
            <summary className="button"><Download size={15} /> Export <ChevronDown size={13} /></summary>
            <div className="export-options">
              <button disabled={exporting} onClick={() => void download('svg')}>Download SVG</button>
              <button disabled={exporting} onClick={() => void download('png')}>Download PNG</button>
              <button disabled title="Backend report download still needs integration verification">Interactive HTML</button>
            </div>
          </details> : <button className="button" title="Load a graph to export" disabled><Download size={15} /> Export</button>}
        </div>
      </header>

      <main id="workspace" className="workspace" tabIndex={-1}>
        <section className="explorer" aria-label="Graph workspace">
          <div className="canvas-heading">
            <div className="canvas-title"><GitBranch size={17} aria-hidden="true" /><h1>Skill Tree</h1></div>
            <div className="canvas-actions">
              <label className="canvas-search">
                <Search size={15} aria-hidden="true" />
                <input aria-label="Search graph" placeholder="Find a node" disabled={!hasGraph} value={query}
                  onChange={(event) => setQuery(event.target.value)} />
              </label>
              <label className="abstraction">
                <Layers3 size={15} aria-hidden="true" />
                <select aria-label="Abstraction level" value={workspace.abstractionLevel} disabled={!hasGraph || analyzing}
                  onChange={(event) => void setAbstractionLevel(Number(event.target.value) as AbstractionLevel)}>
                  <option value={1}>Modules</option><option value={2}>Functions</option><option value={3}>Statements</option>
                </select>
              </label>
              {hasGraph && <select className="impact" aria-label="Dependency impact" disabled={!selectedNode}
                value={workspace.impactFilter} onChange={(event) =>
                  setImpactFilter(event.target.value as typeof workspace.impactFilter)}>
                <option value="off">Impact off</option><option value="upstream">Upstream</option>
                <option value="downstream">Downstream</option><option value="both">Both</option>
              </select>}
            </div>
          </div>
          {backendReady && connectionError && <div className="notice" role="alert">
            <CircleAlert size={16} aria-hidden="true" />{connectionError}
            <button className="button" onClick={() => void connect()}>Retry presets</button>
          </div>}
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
          <SkillTreeCanvas query={query} viewport={viewport} onRetry={() => void connect()} />
          <InputTweakerPanel />
          <PlaybackBar />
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
            <PanelBoundary key={tab} title={tabLabel}>
              <TeammatePanel folder={folder} name={componentName} title={tabLabel} props={panelProps[tab]} />
            </PanelBoundary>
          </section>
        </aside>
      </main>

      <footer className="statusbar">
        <span><GitBranch size={13} aria-hidden="true" /> {preset?.title ?? 'No preset selected'}</span>
        <span>{running ? 'Executing' : traceStale ? 'Run again to refresh the trace' : trace ? 'Execution ' + trace.status :
          preset && runReason ? runReason : backendReady ? 'API connected' :
            connection === 'checking' ? 'Checking API' : 'API disconnected'}</span>
      </footer>
    </div>
  )
}
