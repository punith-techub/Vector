import { useEffect } from 'react'
import { Pause, Play, SkipBack, SkipForward, Terminal } from 'lucide-react'
import { selectSteps, useWorkspaceStore } from '../../store/useWorkspaceStore'

export function PlaybackBar() {
  const trace = useWorkspaceStore((state) => state.trace)
  const index = useWorkspaceStore((state) => state.currentStepIndex)
  const playing = useWorkspaceStore((state) => state.isPlaying)
  const speed = useWorkspaceStore((state) => state.playbackSpeed)
  const selectStep = useWorkspaceStore((state) => state.selectStep)
  const navigateToStep = useWorkspaceStore((state) => state.navigateToStep)
  const setPlaying = useWorkspaceStore((state) => state.setPlaying)
  const setPlaybackSpeed = useWorkspaceStore((state) => state.setPlaybackSpeed)
  const follow = useWorkspaceStore((state) => state.followExecution)
  const setFollow = useWorkspaceStore((state) => state.setFollowExecution)
  const stale = useWorkspaceStore((state) => state.traceStale)
  const running = useWorkspaceStore((state) => state.running)
  const count = useWorkspaceStore((state) => selectSteps(state).length)
  const playingAtEnd = index >= count - 1

  useEffect(() => {
    if (!playing) return
    if (playingAtEnd) {
      if (!running) setPlaying(false)
      return
    }
    const timer = window.setTimeout(() => selectStep(index + 1), 700 / speed)
    return () => window.clearTimeout(timer)
  }, [index, playing, playingAtEnd, running, selectStep, setPlaying, speed])

  return (
    <section className="playback" aria-label="Playback controls">
      <div className="playback-label"><Terminal size={15} aria-hidden="true" /> Playback</div>
      <div className="transport">
        <button className="icon-button" title="Previous step" aria-label="Previous step" disabled={index === 0}
          onClick={() => navigateToStep(index - 1)}><SkipBack size={15} /></button>
        <button className="icon-button play-button" title={playing ? 'Pause' : 'Play'} aria-label={playing ? 'Pause' : 'Play'}
          disabled={count < 2} onClick={() => {
            if (!playing && playingAtEnd) selectStep(0)
            setPlaying(!playing)
          }}>{playing ? <Pause size={15} /> : <Play size={15} />}</button>
        <button className="icon-button" title="Next step" aria-label="Next step" disabled={count === 0 || playingAtEnd}
          onClick={() => navigateToStep(index + 1)}><SkipForward size={15} /></button>
      </div>
      <input type="range" aria-label="Execution step" className="timeline" min={0} max={Math.max(0, count - 1)}
        value={index} disabled={count < 2} onChange={(event) => navigateToStep(Number(event.target.value))} />
      <span className="playback-count">{count ? (index + 1) + ' / ' + count :
        stale ? 'Trace stale' : running ? 'Awaiting trace' : 'No trace'}</span>
      <select className="speed" aria-label="Playback speed" disabled={count < 2} value={speed}
        onChange={(event) => setPlaybackSpeed(Number(event.target.value))}>
        {[0.25, 0.5, 1, 2, 4].map((value) => <option key={value} value={value}>{value}×</option>)}
      </select>
      {count > 0 && <label className="playback-follow">
        <input type="checkbox" checked={follow} onChange={(event) => setFollow(event.target.checked)} /> Follow execution
      </label>}
      {trace && <details className="stdout">
        <summary>Output</summary>
        <pre>{[trace.stdout, trace.stderr].filter(Boolean).join('\n') || 'No output.'}</pre>
      </details>}
    </section>
  )
}
