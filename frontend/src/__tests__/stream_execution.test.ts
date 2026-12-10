import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { streamExecution } from '../api/streamExecution'
import { executeRequest, trace } from './fixtures'

class Socket extends EventTarget {
  static readonly CLOSING = 2
  static latest: Socket
  readyState = 0
  send = vi.fn()
  close = vi.fn(() => { this.readyState = 3 })

  constructor(readonly url: URL) {
    super()
    Socket.latest = this
  }

  open() {
    this.readyState = 1
    this.dispatchEvent(new Event('open'))
  }

  event(value: unknown) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) }))
  }
}

beforeEach(() => vi.stubGlobal('WebSocket', Socket))
afterEach(() => vi.unstubAllGlobals())
const started = { type: 'started', entry_file: 'main.py', sandbox_mode: 'docker' }
const event = (index: number) => ({ type: 'trace_step', step: trace.steps[index] })

describe('published execution WebSocket protocol', () => {
  it('sends the request once, deduplicates repeated frames and validates completion metadata', async () => {
    const onStep = vi.fn()
    const signal = new AbortController().signal
    const wait = streamExecution(executeRequest, { signal, onStep })
    const socket = Socket.latest
    const remove = vi.spyOn(socket, 'removeEventListener')
    socket.open()
    expect(socket.url.pathname).toBe('/api/ws/execute')
    expect(socket.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify(executeRequest))
    socket.event(started)
    socket.event(event(0))
    socket.event(event(0))
    socket.event(event(1))
    socket.event({ type: 'complete', trace })
    await expect(wait).resolves.toEqual(trace)
    expect(onStep.mock.calls.map(([step]) => step)).toEqual(trace.steps)
    expect(socket.close).toHaveBeenCalledTimes(1)
    expect(remove.mock.calls.map(([type]) => type)).toEqual(['open', 'message', 'error', 'close'])
  })

  it('rejects out-of-order, malformed and inconsistent completion frames', async () => {
    for (const badFrame of [event(1), { type: 'trace_step', step: {} }, { type: 'complete', trace }]) {
      const signal = new AbortController().signal
      const failed = expect(streamExecution(executeRequest, { signal, onStep: vi.fn() }))
        .rejects.toMatchObject({ kind: 'stream' })
      Socket.latest.open()
      Socket.latest.event(started)
      Socket.latest.event(badFrame)
      await failed
    }
  })

  it('rejects disconnects and server errors without passing through raw error details', async () => {
    const signal = new AbortController().signal
    const disconnected = expect(streamExecution(executeRequest, { signal, onStep: vi.fn() }))
      .rejects.toMatchObject({ kind: 'network' })
    Socket.latest.dispatchEvent(new Event('close'))
    await disconnected
    const error = expect(streamExecution(executeRequest, { signal, onStep: vi.fn() }))
      .rejects.toMatchObject({ kind: 'stream', message: 'The backend rejected the execution request.' })
    Socket.latest.event({ type: 'error', code: 'validation_error', message: 'private error details' })
    await error
  })

  it('cleans up cancellation and ignores late frames when a newer socket is active', async () => {
    const controller = new AbortController()
    const prior = vi.fn()
    const first = expect(streamExecution(executeRequest, { signal: controller.signal, onStep: prior }))
      .rejects.toMatchObject({ kind: 'cancelled' })
    const oldSocket = Socket.latest
    oldSocket.open()
    oldSocket.event(started)
    controller.abort()
    await first
    const active = vi.fn()
    const newest = streamExecution(executeRequest, { signal: new AbortController().signal, onStep: active })
    const socket = Socket.latest
    socket.open()
    socket.event(started)
    oldSocket.event(event(0))
    socket.event(event(0))
    socket.event(event(1))
    socket.event({ type: 'complete', trace })
    await expect(newest).resolves.toEqual(trace)
    expect(prior).not.toHaveBeenCalled()
    expect(active).toHaveBeenCalledTimes(2)
  })
})
