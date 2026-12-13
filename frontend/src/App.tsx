import { Component, useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  Activity, ArrowLeft, Box, ChevronDown, CircleAlert, Code2, Cpu, GitBranch, Moon, Sun,
  MessageSquare, Play, SquareTerminal,
} from 'lucide-react'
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

import { LearningHome, lessonFor } from './components/learning/LearningHome'

const tourSteps = [
  ['Choose a Learning Lab', 'Pick a topic to open a working example.'],
  ['Try your inputs', 'Change a value and apply your inputs.'],
  ['Run Code', 'Run a supported example to record what the program does.'],
  ['Watch execution', 'Use the timeline to inspect the recording one step at a time.'],
  ['Explore the details', 'Open Code, Memory or Ask Vector to look closer.'],
] as const

function preference(key: string) {
  try { return localStorage.getItem('vector-' + key) } catch { return null }
}

function remember(key: string, value: string) {
  try { localStorage.setItem('vector-' + key, value) } catch { /* Storage may be unavailable. */ }
}

const lessonGlossary: Record<string, string> = {
  'binary-search-lab': 'The target is the value to find. The start and end bound the part of the array the program is still searching.',
  'stack-queue-sim': 'LIFO means last in, first out. FIFO means first in, first out.',
  'c-dynamic-memory': 'The heap holds storage requested while a program runs. An allocation ID identifies a block so it can be resized or released later.',
  'sorting-bottleneck': 'Bubble Sort swaps neighboring values. Quick Sort partitions values around a pivot.',
  'order-transaction-app': 'A call is a request from one function to another. Follow the arrows to see where the request goes.',
  'enterprise-multilang': 'Static analysis reads code without executing it. A procedure is a named block of code that performs a task.',
}

const commands = createWorkspaceCommands(flushMountedEditor)
const tabs = [
  { id: 'source', label: 'Code', icon: Code2 },
  { id: 'assistant', label: 'Ask Vector', icon: MessageSquare },
  { id: 'bottlenecks', label: 'Make It Faster', icon: Activity },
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

export default function App() {
  const workspace = useWorkspaceStore()
  const { connect, preset, graph, trace, connection, running, analyzing, analysisPending,
    files, activeFile, selectedNodeId, currentStepIndex, baselineTrace, navigateToStep,
    editFile, setActiveFile, loadPreset, loadSource, originalFiles,
    cancelExecution, cancelAnalysis, analysisError, executionError, traceStale } = workspace
  const hardwareSteps = useWorkspaceStore(selectSteps)
  const [tab, setTab] = useState<Tab>('source')
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const [home, setHome] = useState(() => !useWorkspaceStore.getState().preset)
  const [advanced, setAdvanced] = useState(() => preference('mode') === 'advanced')
  const [theme, setTheme] = useState<'light' | 'dark'>(() => preference('theme') === 'light' ? 'light' : 'dark')
  const [tour, setTour] = useState(0)
  const [tourDone, setTourDone] = useState(() => preference('tour') === 'done')
  const tourDialog = useRef<HTMLDialogElement>(null)
  const tourReturnScroll = useRef<number | null>(null)
  const [graphTools, setGraphTools] = useState(false)
  const [homeTarget, setHomeTarget] = useState<string | null>(null)
  const [choosing, setChoosing] = useState(false)
  const choiceLock = useRef(false)
  const [choiceError, setChoiceError] = useState('')
  const lesson = preset ? lessonFor(preset) : null
  const showLessonFiles = preset?.id === 'order-transaction-app' || preset?.id === 'enterprise-multilang'
  const [visitedTools, setVisitedTools] = useState<Set<Tab>>(() => new Set())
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
  useEffect(() => { document.documentElement.dataset.theme = theme; remember('theme', theme) }, [theme])
  useEffect(() => {
    document.getElementById(home ? 'learning-home' : 'workspace')?.focus({ preventScroll: true })
  }, [home])
  useEffect(() => {
    if (!tourDialog.current?.open) return
    const target = ['labs', 'inputs', 'run', 'watch', 'tools'][tour]
    const section = document.querySelector<HTMLElement>('[data-tour-target="' + target + '"]')
    if (section?.getClientRects().length) section.scrollIntoView?.({ block: 'center' })
  }, [tour])
  const retryCanvasConnection = useCallback(() => { void connect() }, [connect])
  const openSource = useCallback(() => {
    setInspectorOpen(true)
    setTab('source')
  }, [])

  useEffect(() => {
    if (inspectorOpen) setVisitedTools((visited) => visited.has(tab) ? visited : new Set([...visited, tab]))
  }, [inspectorOpen, tab])

  const backendReady = connection === 'connected' || connection === 'degraded'
  const hasGraph = Boolean(graph?.nodes.length)
  const runReason = executionRestriction(workspace)
  const canRun = backendReady && !runReason && !running && !analyzing
  const activeStep = selectEditorStep(workspace)
  const selectedNode = graph?.nodes.find((node) => node.id === selectedNodeId) ?? null
  const connectionLabel = { checking: 'Connecting', connected: 'Connected',
    degraded: 'Connected with limited features', offline: 'Connection unavailable' }[connection]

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

  async function chooseLab(id: string, confirmed = false) {
    if (choiceLock.current) return
    choiceLock.current = true
    setChoosing(true)
    setChoiceError('')
    try {
      await commands.flush()
      const current = useWorkspaceStore.getState()
      if (current.preset?.id !== id) {
        if (!confirmed && (current.edited || current.inputDraftPending)) {
          setHomeTarget(id)
          return
        }
        await switchPreset(id)
      }
      setHomeTarget(null)
      setHome(false)
    } catch (error) {
      setChoiceError(error instanceof Error ? error.message : 'This Learning Lab could not be opened.')
    } finally {
      choiceLock.current = false
      setChoosing(false)
    }
  }

  function finishTour() {
    remember('tour', 'done')
    setTourDone(true)
    tourDialog.current?.close()
  }

  async function applySuggestion(path: string, content: string) {
    try {
      await commands.flush()
      const state = useWorkspaceStore.getState()
      if (!graph || state.graph !== graph || state.sourceRevision !== workspace.sourceRevision) {
        throw new Error('Source changed before the suggestion could be applied. Refresh the analysis and review it again.')
      }
      editFile(path, content)
    } catch (error) {
      setRunError(error instanceof Error ? error.message : 'The suggestion could not be applied.')
    }
  }

  const editorRunDisabledReason = runReason ?? (!backendReady ? connectionLabel :
    running ? 'Execution is in progress.' : analyzing ? 'Wait for source analysis to finish.' : null)
  const runHint = preset?.input_schema.executable === false
    ? 'This lab is for reading code and exploring relationships.'
    : !backendReady ? 'Connect to Vector to run this example.'
    : runReason && preset?.language === 'python' && !workspace.health?.sandbox_startup_verified
      ? 'Python runs need a verified Docker environment. You can still change inputs and explore the code.'
      : editorRunDisabledReason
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
    suggestedQuestion={lesson?.question} onApplySuggestedCode={(path, code) => void applySuggestion(path, code)} /> : <UnavailablePanel title="Assistant" />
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
    if (!advanced && target?.id === 'bottlenecks') {
      const fallback = event.key === 'ArrowLeft' || event.key === 'End' ? 1 : 0
      event.preventDefault()
      setTab(tabs[fallback].id)
      tabButtons.current[fallback]?.focus()
      return
    }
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

  const sourceImport = <SourceImport available={!!workspace.health?.routes.analyze} flush={commands.flush} load={async (file) => {
    resetWorkspacePanels()
    await loadSource(file)
    setHome(false)
  }} />

  return (
    <div className={'workbench vector-learning ' + (advanced ? 'advanced-mode' : 'learn-mode')} data-tour-step={tour}>
      <a href={home ? '#learning-home' : '#workspace'} className="skip-link">Skip to main content</a>
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark"><svg viewBox="0 0 32 32" aria-hidden="true"><path fill="currentColor" d="M1 5h7l8 16L24 5h7L19 28h-6z M12 5h8l-4 8z" /></svg></span>
          <span><strong>Vector</strong><small>by Team AURA</small></span>
        </div>
        {!home && <button className="button back-to-labs" onClick={() => { setChoiceError(''); setHomeTarget(null); setHome(true) }}><ArrowLeft size={15} /> Learning Labs</button>}
        <div className="top-actions">
          <span className={'connection ' + connection} role="status" title={workspace.connectionError ?? connectionLabel}><i />{connectionLabel}</span>
          {!home && <div className="learning-switch" role="group" aria-label="Playground mode">
            {[false, true].map((value) => <button key={String(value)} className="button" aria-pressed={advanced === value}
              onClick={() => { setAdvanced(value); remember('mode', value ? 'advanced' : 'learn'); if (!value && tab === 'bottlenecks') setTab('source') }}>
              {value ? 'Advanced' : 'Learn'}
            </button>)}
          </div>}
          <button className="icon-button" aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}</button>
          <button className="button" onClick={() => {
            tourReturnScroll.current = window.scrollY
            setTour(0)
            tourDialog.current?.showModal()
            const section = document.querySelector<HTMLElement>('[data-tour-target="labs"]')
            section?.scrollIntoView?.({ block: 'center' })
          }}>{tourDone ? 'Restart tour' : 'Help'}</button>
          {!home && <details className="playground-more">
            <summary className="button">More <ChevronDown size={14} /></summary>
            <div className="playground-menu">
              <ExportMenu hasGraph={hasGraph} canRequestHtml={!!(preset && workspace.health?.routes.export)}
                busy={exporting} onExport={(format) => void download(format)} />
              {advanced && <PresetSelector flushEditor={commands.flush} onLoad={switchPreset} />}
              {advanced && backendReady && !runReason && <label>Connection method
                <select className="speed" aria-label="Execution transport" value={transport} disabled={running}
                  onChange={(event) => setTransport(event.target.value === 'stream' ? 'stream' : 'rest')}>
                  <option value="rest">HTTP</option><option value="stream">WebSocket</option>
                </select></label>}
            </div>
          </details>}
        </div>
      </header>

      <dialog className="learning-dialog" ref={tourDialog} aria-labelledby="tour-title" aria-describedby="tour-description"
        onClose={() => {
          if (tourReturnScroll.current !== null) window.scrollTo({ top: tourReturnScroll.current })
          tourReturnScroll.current = null
        }}>
        <small>Learning tour · {tour + 1} of {tourSteps.length}</small>
        <h2 id="tour-title">{(tourSteps[tour] ?? tourSteps[0])[0]}</h2><p id="tour-description" aria-live="polite">{(tourSteps[tour] ?? tourSteps[0])[1]}</p>
        <div className="hero-actions">
          <button className="button" onClick={finishTour}>Skip tour</button>
          <button className="button run-button" onClick={() => tour + 1 === tourSteps.length ? finishTour() : setTour(tour + 1)}>
            {tour + 1 === tourSteps.length ? 'Finish' : 'Next'}
          </button>
        </div>
      </dialog>
      {home && <>
        <LearningHome presets={workspace.presets} loading={connection === 'checking'} error={workspace.connectionError}
          retry={retryCanvasConnection} source={sourceImport} busy={choosing} open={(id) => void chooseLab(id)}
          resume={preset ? () => setHome(false) : undefined} />
        {choiceError && <p className="learning-message" role="alert">{choiceError}</p>}
        {homeTarget && <div className="learning-message" role="alert">
          <p>Opening another lab discards unapplied inputs and source edits.</p>
          <button className="button" onClick={() => setHomeTarget(null)}>Keep my work</button>
          <button className="button" disabled={choosing} onClick={() => void chooseLab(homeTarget, true)}>Discard and open lab</button>
        </div>}
      </>}

      <main id="workspace" hidden={home} className="workspace" tabIndex={-1}>
        <section className="lesson-overview" data-tour-target="inputs">
          <p className="learning-kicker">{lesson?.category ?? 'Playground'}</p>
          <h1>{lesson?.title ?? 'Explore Your Code'}</h1>
          <p>{lesson?.concept}</p>
          {preset && <details className="learn-more"><summary>Learn more</summary><p>{advanced ? preset.description : lessonGlossary[preset.id] ?? preset.description}</p></details>}
          {(advanced || preset?.input_schema.executable !== false) && <InputTweakerPanel transport={transport} learning={!advanced} />}
          {!advanced && showLessonFiles && <div className="lesson-files" role="group" aria-label="Files in this lab">
            <strong>Files in this lab</strong>
            {files.map((file) => <button type="button" className="button" key={file.path} onClick={() => { setActiveFile(file.path); openSource() }}>
              {file.path}<small>{file.language?.toUpperCase()}</small>
            </button>)}
          </div>}
          <div className="lesson-run" data-tour-target="run">
            {preset?.input_schema.executable !== false &&
              <button className="button run-button" disabled={!canRun} onClick={() => void runCurrent()}>
                <Play size={15} aria-hidden="true" />{running ? 'Running…' : 'Run Code'}
              </button>}
            {running && <button className="button" onClick={cancelExecution}>Cancel run</button>}
            {!canRun && !running && <span role="status">{advanced ? editorRunDisabledReason : runHint}</span>}
          </div>
        </section>
        <section className="explorer" aria-label="Graph workspace">
          {analysisError && <div className="notice" role="alert">
            <CircleAlert size={16} aria-hidden="true" />{analysisError}
            {hasGraph && <button className="button" onClick={() => void workspace.analyze()}>Retry analysis</button>}
          </div>}
          {(executionError || runError || exportError) && <div className="notice" role="alert">
            <CircleAlert size={16} aria-hidden="true" />{[executionError, runError, exportError].filter(Boolean).join(' ')}
          </div>}
          {(analyzing || analysisPending) && <div className="operation-status" role="status">
            {analysisPending ? 'Waiting to analyze source' : 'Analyzing source'}
            <button className="button" onClick={cancelAnalysis}>Cancel analysis</button>
          </div>}
          {!!graph?.warnings.length && <details className="analysis-warnings">
            <summary>Analysis notes ({graph.warnings.length})</summary>
            <ul>{graph.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
          </details>}
          <div className="lesson-visuals">
          <div className="map-column">
          {!advanced && <button className="button graph-tools-toggle" aria-expanded={graphTools} onClick={() => setGraphTools(!graphTools)}>Graph options</button>}
          <div className={'lesson-map ' + (!advanced && !graphTools ? 'graph-simple' : '') + (preset?.id === 'order-transaction-app' ? ' order-lesson-map' : '')}>
            <SkillTreeCanvas key={preset?.id} viewport={viewport} onRetry={retryCanvasConnection} onOpenSource={jumpToSource} learning={!advanced} theme={theme} />
          </div>
          </div>
          <PlaybackBar openSource={openSource} learning={!advanced} runHint={!canRun && !running ? runHint : null} />
          </div>
          <details className="hardware" open={hardwareOpen} onToggle={(event) => setHardwareOpen(event.currentTarget.open)}>
            <summary><Cpu size={16} aria-hidden="true" /> <span>{advanced ? 'Inside the Computer' : 'Memory'}</span><small>{advanced ? 'Virtual memory and simulated CPU' : 'Inside the Computer'}</small><ChevronDown size={16} /></summary>
            {hardwareOpen && <div className="hardware-body">
              <PanelBoundary title="Hardware">
                {HardwarePanel ? <HardwarePanel trace={trace} steps={hardwareSteps} currentStepIndex={currentStepIndex}
                  onSelectStep={navigateToStep} onJumpToNode={jumpToSource} showCpu={advanced} /> : <UnavailablePanel title="Hardware" />}
              </PanelBoundary>
            </div>}
          </details>
        </section>
        <div className="learning-tools" data-tour-target="tools" aria-label="Learning tools">
          <button className="button" aria-expanded={inspectorOpen && tab === 'source'} aria-controls={panelId} onClick={openSource}><Code2 size={16} /> Code</button>
          <button className="button" aria-expanded={inspectorOpen && tab === 'assistant'} onClick={() => { setInspectorOpen(true); setTab('assistant') }}><MessageSquare size={16} /> Ask Vector</button>
          {advanced && <button className="button" aria-expanded={inspectorOpen && tab === 'bottlenecks'} onClick={() => { setInspectorOpen(true); setTab('bottlenecks') }}><Activity size={16} /> Make It Faster</button>}
          {inspectorOpen && <button className="button" aria-controls={panelId} onClick={() => setInspectorOpen(false)}>Close details</button>}
        </div>
        <aside id={panelId} hidden={!inspectorOpen} className="inspector" aria-label="Details">
          <div className="inspector-title"><SquareTerminal size={15} aria-hidden="true" /> Details</div>
          <div role="tablist" aria-label="Details tabs" className="inspector-tabs">
            {tabs.map(({ id, label, icon: Icon }, index) => (
              <button hidden={!advanced && id === 'bottlenecks'} key={id} id={panelId + '-' + id} type="button" role="tab" aria-selected={tab === id}
                aria-controls={panelId + '-panel-' + id} tabIndex={tab === id ? 0 : -1}
                ref={(button) => { tabButtons.current[index] = button }}
                onClick={() => setTab(id)} onKeyDown={(event) => navigateTabs(event, index)}>
                <Icon size={15} aria-hidden="true" />{label}
              </button>
            ))}
          </div>
          {tabs.map(({ id, label }) => <section key={id} hidden={id !== tab || !inspectorOpen || home}
            className="inspector-content" role="tabpanel" id={panelId + '-panel-' + id}
            aria-labelledby={panelId + '-' + id} tabIndex={0}>
            <PanelBoundary key={preset?.id ?? ''} title={label}>{visitedTools.has(id) || (inspectorOpen && id === tab) ? inspector[id] : null}</PanelBoundary>
          </section>)}
        </aside>
      </main>

      <footer className="statusbar" hidden={home || !advanced}>
        <span><GitBranch size={13} aria-hidden="true" /> {preset?.language.toUpperCase() ?? 'No preset selected'}</span>
        {graph && <span>{['Architecture', 'Functions', 'Statements'][workspace.abstractionLevel - 1]} · {graph.nodes.length} nodes in analysis</span>}
        <span className="status-file">{activeFile}</span>
        <span>{running ? 'Executing' : traceStale ? 'Run again to refresh the trace' :
          trace ? { ok: 'Execution completed', error: 'Execution failed', timeout: 'Execution timed out' }[trace.status] :
          preset && runReason ? runReason : backendReady ? (hasGraph ? 'Analysis ready' : 'Ready') :
            connection === 'checking' ? 'Checking API' : 'API disconnected'}</span>
        <small>Built by Team AURA</small>
      </footer>
    </div>
  )
}
