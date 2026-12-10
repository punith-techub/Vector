export const AUTO_RUN_DELAY_MS = 500
export const autoRunUnavailable = 'Auto-run requires verified sandbox isolation and completion reporting.'

interface SchedulerOptions {
  eligible: (revision: number) => boolean
  // Resolve true only when the server confirms completion.
  execute: () => Promise<boolean>
}

export function createInputScheduler({ eligible, execute }: SchedulerOptions) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let queued: number | undefined
  let inFlight = false
  let paused = false

  function cancel() {
    clearTimeout(timer)
    timer = undefined
    queued = undefined
  }

  function arm() {
    if (inFlight || paused || queued === undefined) return
    timer = setTimeout(async () => {
      const revision = queued
      cancel()
      if (revision === undefined || !eligible(revision)) return
      inFlight = true
      try {
        paused = !(await execute())
      } catch {
        paused = true
      } finally {
        inFlight = false
        if (paused) cancel()
        else if (!timer) arm()
      }
    }, AUTO_RUN_DELAY_MS)
  }

  return {
    schedule(revision: number) {
      cancel()
      if (paused || !eligible(revision)) return
      queued = revision
      arm()
    },
    cancel,
  }
}
