import { useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, FileCode, Pause, Play, RotateCcw, SkipBack, SkipForward, Terminal } from 'lucide-react'
import { selectActiveStep, selectCanPlay, selectSteps, useWorkspaceStore } from '../../store/useWorkspaceStore'
import { indexGraph } from '../canvas/graphModel'
import { attachPlaybackClock, playbackSpeeds } from './playbackClock'
import { eventIcons, ExecutionComparison, ExecutionHistory, ExecutionOutput, formatMetric, peakTrackedBytes } from './ExecutionDetails'

import { RecordedLesson } from '../learning/RecordedLesson'

type Drawer = 'history' | 'output' | 'comparison'

export function PlaybackBar({ openSource, learning = false, runHint }: { openSource?: () => void; learning?: boolean; runHint?: string | null }) {
  const lessonId = useWorkspaceStore((state) => state.preset?.id)
  const trace = useWorkspaceStore((state) => state.trace)
  const baseline = useWorkspaceStore((state) => state.baselineTrace)
  const steps = useWorkspaceStore(selectSteps)
  const active = useWorkspaceStore(selectActiveStep)
  const index = useWorkspaceStore((state) => state.currentStepIndex)
  const playing = useWorkspaceStore((state) => state.isPlaying)
  const canPlay = useWorkspaceStore(selectCanPlay)
  const speed = useWorkspaceStore((state) => state.playbackSpeed)
  const seek = useWorkspaceStore((state) => state.navigateToStep)
  const restart = useWorkspaceStore((state) => state.restartPlayback)
  const setPlaying = useWorkspaceStore((state) => state.setPlaying)
  const setSpeed = useWorkspaceStore((state) => state.setPlaybackSpeed)
  const follow = useWorkspaceStore((state) => state.followExecution)
  const setFollow = useWorkspaceStore((state) => state.setFollowExecution)
  const running = useWorkspaceStore((state) => state.running)
  const epoch = useWorkspaceStore((state) => state.playbackEpoch)
  const phase = useWorkspaceStore((state) => {
    if (state.analyzing || state.analysisPending) return 'Analyzing'
    if (state.traceStale) return 'Trace stale'
    if (state.running) return state.streamStarted || state.streamedSteps.length ? 'Receiving trace' : 'Starting sandbox'
    if (state.trace?.status === 'timeout' || state.executionOutcome === 'timed-out') return 'Timed out'
    if (state.trace?.status === 'error' || state.executionOutcome === 'failed') return 'Failed'
    if (state.executionOutcome === 'cancelled') return 'Cancelled locally'
    return state.trace ? 'Completed' : 'Idle'
  })
  const activeNode = useWorkspaceStore((state) => {
    const step = selectActiveStep(state)
    return step?.node_id && state.graph ? indexGraph(state.graph).nodes.get(step.node_id)?.label : undefined
  })
  const sourceAvailable = useWorkspaceStore((state) => {
    const path = selectActiveStep(state)?.file_path
    return !!path && state.files.some((file) => file.path === path)
  })
  const [drawer, setDrawer] = useState<Drawer | null>(null)

  useEffect(attachPlaybackClock, [])

  const count = steps.length
  const atEnd = count === 0 || index >= count - 1
  const playback = playing ? (running && atEnd ? 'Waiting for next trace step' :
    running ? 'Playing buffered trace' : 'Replaying recorded trace') : count > 0 ? 'Paused' : null
  const sortingObservations = useMemo(() => {
    if (lessonId !== 'sorting-bottleneck' || !trace || trace.status !== 'ok') return null
    let bubble = 0
    let quick = 0
    for (const step of trace.steps) {
      const name = step.ram.stack_frames.at(-1)?.fn_name
      if (name === 'bubble_sort') bubble++
      if (name === 'quick_sort' || name === '_sort') quick++
    }
    return bubble > 0 && quick > 0 ? { bubble, quick } : null
  }, [lessonId, trace])
  const EventIcon = active ? eventIcons[active.event] : null
  const peak = trace ? peakTrackedBytes(trace) : null
  const learningStatus = running && !active ? 'Waiting for the first recorded step…'
    : phase === 'Trace stale' ? 'Run again to see steps for your latest changes.'
    : phase === 'Failed' ? 'The run stopped with an error. Review the message above or try again.'
    : phase === 'Timed out' ? 'The run reached its time limit.'
    : phase === 'Cancelled locally' ? 'Playback stopped receiving new steps.'
    : runHint ?? 'Run the program to watch what happens.'

  function inspectStep(target: number) {
    seek(target)
    openSource?.()
  }

  function toggleDrawer(name: Drawer) {
    setDrawer((current) => current === name ? null : name)
  }

  return <section className="execution-workbench" data-tour-target="watch" aria-label="Execution playback">
    <div className="playback" role="group" aria-label="Playback controls">
      <div className="playback-label"><Terminal size={15} aria-hidden="true" /> {learning ? 'Watch Execution' : 'Playback'}</div>
      <div className="transport">
        <button className="icon-button" hidden={learning} title="First step" aria-label="First step" disabled={index === 0}
          onClick={() => seek(0)}><SkipBack size={14} /></button>
        <button className="icon-button" title="Previous step" aria-label="Previous step" disabled={index === 0}
          onClick={() => seek(index - 1)}><ChevronLeft size={16} /></button>
        <button className="icon-button play-button" title={playing ? 'Pause' : 'Play'} aria-label={playing ? 'Pause' : 'Play'}
          disabled={!canPlay && !playing} onClick={() => setPlaying(!playing)}>{playing ? <Pause size={15} /> : <Play size={15} />}</button>
        <button className="icon-button" title="Next step" aria-label="Next step" disabled={atEnd}
          onClick={() => seek(index + 1)}><ChevronRight size={16} /></button>
        <button className="icon-button" hidden={learning} title="Last available step" aria-label="Last available step" disabled={atEnd}
          onClick={() => seek(count - 1)}><SkipForward size={14} /></button>
        <button className="icon-button" title="Restart playback" aria-label="Restart playback" disabled={!count}
          onClick={restart}><RotateCcw size={14} /></button>
      </div>
      <input type="range" aria-label="Execution step" className="timeline" min={0} max={Math.max(0, count - 1)}
        value={index} aria-valuetext={count ? 'Step ' + (index + 1) + ' of ' + count : 'No recorded steps'}
        disabled={count < 2} onChange={(event) => seek(Number(event.target.value))} />
      <span className="playback-count">{count ? (index + 1) + ' / ' + count : learning ? 'No steps yet' : 'No trace'}</span>
      <select className="speed" aria-label="Playback speed" disabled={!canPlay} value={speed}
        onChange={(event) => setSpeed(Number(event.target.value))}>
        {playbackSpeeds.map((value) => <option key={value} value={value}>{learning && value === 0.5 ? 'Slow (0.5×)' : learning && value === 1 ? 'Normal' : learning && value === 2 ? 'Fast (2×)' : value + '×'}</option>)}
      </select>
      {count > 0 && <label className="playback-follow">
        <input type="checkbox" checked={follow} onChange={(event) => setFollow(event.target.checked)} /> {learning ? 'Follow the Code' : 'Follow execution'}
      </label>}
    </div>

    {learning && <section className="step-explanation" aria-label="What is happening?">
      <h3>What is happening?</h3>
      {active ? <>
        <p><strong>{active.operation_label}</strong></p>
        <RecordedLesson id={lessonId} step={active} />
        <small>Step {index + 1} of {count} · {active.file_path}, line {active.line}</small>
        {sourceAvailable && <button className="button" onClick={() => inspectStep(index)}>Open this line</button>}
      </> : <p role="status">{learningStatus}</p>}
    </section>}
    <div className="execution-info" hidden={learning}>
      <div className="execution-indicators" data-phase={phase} role="status"><strong>{phase}</strong>{playback && <span>{playback}</span>}</div>
      {active && EventIcon && <div className="execution-operation" role="group" aria-label="Current operation" data-event={active.event}>
        <EventIcon size={15} aria-hidden="true" />
        <span className="execution-event-kind">{active.event}</span>
        <strong title={active.operation_label}>{active.operation_label}</strong>
        <button className="execution-source" disabled={!sourceAvailable} onClick={() => inspectStep(index)}
          aria-label={'Inspect source ' + active.file_path + ':' + active.line}
          title={sourceAvailable ? active.file_path + ':' + active.line : 'Unavailable source file · ' + active.file_path + ':' + active.line}>
          <FileCode size={13} aria-hidden="true" /><span>{active.file_path}:{active.line}</span>
        </button>
        <small title={activeNode ?? 'No matching graph node'}>{activeNode ?? 'Unmapped node'}</small>
        <small title="Simulated CPU stage" aria-label={'Simulated CPU · ' + active.cpu.stage}>CPU sim. · {active.cpu.stage}</small>
      </div>}
      <div className="execution-inspectors">
        {count > 0 && <button className="button" aria-expanded={drawer === 'history'} onClick={() => toggleDrawer('history')}>History</button>}
        {trace && <>
          <button className="button" aria-expanded={drawer === 'output'} onClick={() => toggleDrawer('output')}>Output</button>
          <button className="button" aria-expanded={drawer === 'comparison'} onClick={() => toggleDrawer('comparison')}>Compare</button>
        </>}
      </div>
    </div>

    {learning && sortingObservations && count > 0 && <details className="learning-output">
      <summary className="button">Compare recorded steps</summary>
      <p>Bubble Sort recorded {sortingObservations.bubble} steps. Quick Sort recorded {sortingObservations.quick} steps.</p>
      <p>These counts describe this recording. They do not measure which algorithm is always faster.</p>
    </details>}
    {learning && trace && <details className="learning-output">
      <summary className="button">Program output</summary>
      <ExecutionOutput key={epoch} trace={trace} />
    </details>}
    {phase === 'Cancelled locally' && <p className="execution-summary">The client stopped listening. Server worker termination was not confirmed.</p>}
    {trace && <div hidden={learning} className="execution-summary" aria-label="Execution summary">
      <span>{formatMetric(count)} recorded {count === 1 ? 'step' : 'steps'}</span>
      <span>Reported duration {formatMetric(trace.duration_ms)} ms</span>
      {peak !== null && <span>{trace.sandbox_mode === 'c_vm' ? 'Peak virtual heap' : 'Peak tracked allocations'} {formatMetric(peak)} B</span>}
      <span>Sandbox {trace.sandbox_mode === 'c_vm' ? 'C VM · virtual addresses' : trace.sandbox_mode}</span>
      <span>{formatMetric(trace.bottlenecks.length)} {trace.bottlenecks.length === 1 ? 'bottleneck' : 'bottlenecks'}</span>
    </div>}
    {!learning && drawer === 'history' && count > 0 && <ExecutionHistory key={epoch} current={index} steps={steps} seek={inspectStep} />}
    {!learning && drawer === 'output' && trace && <ExecutionOutput key={epoch} trace={trace} />}
    {!learning && drawer === 'comparison' && trace && <ExecutionComparison trace={trace} baseline={baseline} />}
  </section>
}
