import { ApiError, assertExecutionRequest, isTraceStep, parseExecutionTrace, serializeRequest } from './client'
import type { ExecuteRequest, ExecutionTraceResponse, TraceStep } from './contracts'

type StreamOptions = {
  signal: AbortSignal
  onStarted?: () => void
  onStep: (step: TraceStep) => void
  timeoutMs?: number
}

/** One request per socket. The server buffers execution before emitting steps. */
export async function streamExecution(
  request: ExecuteRequest,
  { signal, onStarted, onStep, timeoutMs = 20000 }: StreamOptions,
): Promise<ExecutionTraceResponse> {
  assertExecutionRequest(request)
  if (signal.aborted) throw new ApiError('cancelled', 'Request cancelled.')
  const payload = serializeRequest(request)
  const url = new URL('/api/ws/execute', window.location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'

  return new Promise((resolve, reject) => {
    let socket: WebSocket
    try {
      socket = new WebSocket(url)
    } catch {
      reject(new ApiError('network', 'Could not open the execution stream.'))
      return
    }

    let started = false
    let startedMode: string | null = null
    let settled = false
    let timer: ReturnType<typeof setTimeout>
    const steps: TraceStep[] = []
    const malformed = () => new ApiError('stream', 'The backend returned an invalid execution stream.')
    const requestedMode = request.mode ?? 'auto'
    const allowedModes = request.language === 'c'
      ? ['c_vm']
      : requestedMode === 'docker'
        ? ['docker']
        : ['docker', 'local_isolated']

    function finish(result: ExecutionTraceResponse | ApiError) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      socket.removeEventListener('open', open)
      socket.removeEventListener('message', message)
      socket.removeEventListener('error', disconnect)
      socket.removeEventListener('close', disconnect)
      if (socket.readyState < WebSocket.CLOSING) socket.close()
      if (result instanceof ApiError) reject(result)
      else resolve(result)
    }

    function resetTimeout() {
      clearTimeout(timer)
      timer = setTimeout(() => finish(new ApiError('timeout', 'The execution stream timed out.')), timeoutMs)
    }

    function abort() { finish(new ApiError('cancelled', 'Request cancelled.')) }
    function disconnect() { finish(new ApiError('network', 'The execution stream disconnected before completion.')) }
    function open() {
      try {
        socket.send(payload)
        resetTimeout()
      } catch {
        disconnect()
      }
    }

    function message(event: MessageEvent<unknown>) {
      try {
        if (typeof event.data !== 'string') throw malformed()
        const value: unknown = JSON.parse(event.data)
        if (typeof value !== 'object' || !value || !('type' in value)) throw malformed()
        switch (value.type) {
          case 'started':
            if (started || !('entry_file' in value) || value.entry_file !== request.entry_file) throw malformed()
            if (!('sandbox_mode' in value) || typeof value.sandbox_mode !== 'string' || !allowedModes.includes(value.sandbox_mode)) {
              throw new ApiError('policy', 'The backend reported an unexpected sandbox mode.')
            }
            started = true
            startedMode = value.sandbox_mode
            onStarted?.()
            break
          case 'trace_step': {
            if (!started || !('step' in value) || !isTraceStep(value.step)) throw malformed()
            const step = value.step
            if (step.step_index < steps.length) {
              if (JSON.stringify(steps[step.step_index]) !== JSON.stringify(step)) throw malformed()
              return
            }
            if (step.step_index !== steps.length) throw malformed()
            steps.push(step)
            onStep(step)
            break
          }
          case 'complete': {
            if (!started || !('trace' in value)) throw malformed()
            const result = parseExecutionTrace(value.trace, request.language, requestedMode)
            if (startedMode && result.sandbox_mode !== startedMode) {
              throw new ApiError('policy', 'The backend reported an unexpected sandbox mode.')
            }
            if (result.steps.length !== steps.length ||
              steps.some((step, index) => JSON.stringify(step) !== JSON.stringify(result.steps[index]))) throw malformed()
            finish(result)
            return
          }
          case 'error':
            if (!('code' in value) || typeof value.code !== 'string' ||
              !('message' in value) || typeof value.message !== 'string') throw malformed()
            throw new ApiError('stream', value.code === 'validation_error'
              ? 'The backend rejected the execution request.' : 'The backend reported a stream error.')
          default:
            throw malformed()
        }
        resetTimeout()
      } catch (error) {
        finish(error instanceof ApiError ? error : malformed())
      }
    }

    socket.addEventListener('open', open)
    socket.addEventListener('message', message)
    socket.addEventListener('error', disconnect)
    socket.addEventListener('close', disconnect)
    signal.addEventListener('abort', abort, { once: true })
    resetTimeout()
  })
}
