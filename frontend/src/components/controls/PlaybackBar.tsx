import { useEffect } from 'react'
import { Pause, Play, SkipBack, SkipForward, Terminal } from 'lucide-react'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'

export function PlaybackBar() {
  const trace = useWorkspaceStore((state) => state.trace)
  const baselineTrace = useWorkspaceStore((state) => state.baselineTrace)
  const index = useWorkspaceStore((state) => state.currentStepIndex)
  const playing = useWorkspaceStore((state) => state.isPlaying)
  const speed = useWorkspaceStore((state) => state.playbackSpeed)
  const selectStep = useWorkspaceStore((state) => state.selectStep)
  const count = trace?.steps.length ?? 0
  const playingAtEnd = index >= count - 1
  const currentStep = trace?.steps[index] ?? null

  const peakRam = trace ? Math.max(0, ...trace.steps.map((s) => s.ram?.peak_bytes ?? 0)) : 0
  const basePeakRam = baselineTrace ? Math.max(0, ...baselineTrace.steps.map((s) => s.ram?.peak_bytes ?? 0)) : 0
  const stepDelta = baselineTrace && trace ? trace.steps.length - baselineTrace.steps.length : null
  const ramDelta = baselineTrace && trace ? peakRam - basePeakRam : null

  useEffect(() => {
    if (!playing) return
    if (playingAtEnd) {
      useWorkspaceStore.setState({ isPlaying: false })
      return
    }
    const timer = window.setTimeout(() => selectStep(index + 1), 700 / speed)
    return () => window.clearTimeout(timer)
  }, [index, playing, playingAtEnd, selectStep, speed])

  return (
    <section className="playback" aria-label="Playback controls">
      <div className="playback-label">
        <Terminal size={15} aria-hidden="true" /> Playback
      </div>
      <div className="transport">
        <button
          className="icon-button"
          title="Previous step"
          aria-label="Previous step"
          disabled={index === 0}
          onClick={() => selectStep(index - 1)}
        >
          <SkipBack size={15} />
        </button>
        <button
          className="icon-button play-button"
          title={playing ? 'Pause' : 'Play'}
          aria-label={playing ? 'Pause' : 'Play'}
          disabled={count < 2}
          onClick={() => {
            if (!playing && playingAtEnd) selectStep(0)
            useWorkspaceStore.setState({ isPlaying: !playing })
          }}
        >
          {playing ? <Pause size={15} /> : <Play size={15} />}
        </button>
        <button
          className="icon-button"
          title="Next step"
          aria-label="Next step"
          disabled={count === 0 || playingAtEnd}
          onClick={() => selectStep(index + 1)}
        >
          <SkipForward size={15} />
        </button>
      </div>
      <input
        type="range"
        aria-label="Execution step"
        className="timeline"
        min={0}
        max={Math.max(0, count - 1)}
        value={index}
        disabled={count < 2}
        onChange={(event) => selectStep(Number(event.target.value))}
      />
      <span className="playback-count">{count ? index + 1 + ' / ' + count : 'No trace'}</span>
      {currentStep?.cpu && currentStep?.ram && (
        <span
          className="telemetry-pill"
          title={`${currentStep.operation_label} (${currentStep.file_path}:${currentStep.line})`}
        >
          L{currentStep.line} · {currentStep.cpu.stage} · {currentStep.ram.current_bytes}B
          {currentStep.ram.fragmentation_pct > 0 ? ` · ${currentStep.ram.fragmentation_pct}% frag` : ''}
        </span>
      )}
      {stepDelta !== null && ramDelta !== null && (
        <span className="delta-pill" title="Delta vs previous run">
          Δ {stepDelta >= 0 ? `+${stepDelta}` : stepDelta} steps · {ramDelta >= 0 ? `+${ramDelta}` : ramDelta}B
        </span>
      )}
      <select
        className="speed"
        aria-label="Playback speed"
        disabled={count < 2}
        value={speed}
        onChange={(event) => useWorkspaceStore.setState({ playbackSpeed: Number(event.target.value) })}
      >
        {[0.25, 0.5, 1, 2, 4].map((value) => (
          <option key={value} value={value}>
            {value}×
          </option>
        ))}
      </select>
      {trace && (
        <details className="stdout">
          <summary>Output</summary>
          <pre>{[trace.stdout, trace.stderr].filter(Boolean).join('\n') || 'No output.'}</pre>
        </details>
      )}
    </section>
  )
}
