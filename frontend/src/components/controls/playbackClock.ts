import { useWorkspaceStore } from '../../store/useWorkspaceStore'

export const playbackSpeeds = [0.25, 0.5, 1, 2, 4] as const
export const stepDurationMs = (speed: number) => 700 / speed

type ClockState = {
  isPlaying: boolean
  currentStepIndex: number
  playbackMotionIndex: number | null
  playbackEpoch: number
  playbackSpeed: number
  running: boolean
  trace: { steps: readonly unknown[] } | null
  streamedSteps: readonly unknown[]
  advancePlayback: () => void
  setPlaying: (value: boolean) => void
}

type ClockSource<S extends ClockState> = {
  getState: () => S
  subscribe: (listener: (state: S, previous: S) => void) => () => void
}

/** One timer per attached clock. Buffer growth only arms a timer after a wait. */
export function createPlaybackClock<S extends ClockState>(source: ClockSource<S>): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let token = 0

  function clear() {
    token += 1
    clearTimeout(timer)
    timer = undefined
  }

  function synchronize(state: S, previous?: S) {
    const count = (state.trace?.steps ?? state.streamedSteps).length
    const canAdvance = state.currentStepIndex + 1 < count
    const finalDwell = !state.running && count > 0 && state.playbackMotionIndex === state.currentStepIndex
    if (!state.isPlaying || (!canAdvance && !finalDwell)) {
      clear()
      if (state.isPlaying && !state.running) state.setPlaying(false)
      return
    }

    // Appending steps to the current stream must not restart an in-flight dwell.
    if (timer !== undefined && previous && state.currentStepIndex === previous.currentStepIndex &&
      state.playbackSpeed === previous.playbackSpeed && state.playbackEpoch === previous.playbackEpoch &&
      (state.trace === previous.trace || (previous.running && !state.running))) return

    clear()
    const ticket = token
    const epoch = state.playbackEpoch
    const index = state.currentStepIndex
    timer = setTimeout(() => {
      if (ticket !== token) return
      timer = undefined
      const latest = source.getState()
      if (!latest.isPlaying || latest.playbackEpoch !== epoch || latest.currentStepIndex !== index) return
      latest.advancePlayback()
    }, stepDurationMs(state.playbackSpeed))
  }

  const unsubscribe = source.subscribe(synchronize)
  synchronize(source.getState())
  return () => {
    unsubscribe()
    clear()
  }
}

let owners = 0
let dispose: (() => void) | undefined

/** StrictMode or multiple controls still share the workspace's single clock. */
export function attachPlaybackClock() {
  owners += 1
  dispose ??= createPlaybackClock(useWorkspaceStore)
  let attached = true
  return () => {
    if (!attached) return
    attached = false
    owners -= 1
    if (owners > 0) return
    dispose?.()
    dispose = undefined
    if (useWorkspaceStore.getState().isPlaying) useWorkspaceStore.getState().setPlaying(false)
  }
}
