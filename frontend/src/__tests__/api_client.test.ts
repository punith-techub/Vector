import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { binarySearch, executeRequest, graph, health, trace } from './fixtures'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function respond(value: unknown) {
  const fetch = vi.fn().mockResolvedValue(Response.json(value))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

const analyze = () => api.analyze({ files: binarySearch.files, entry_file: 'main.py', language: 'auto', abstraction_level: 2 })

describe('HTTP compatibility boundary', () => {
  it('accepts canonical health, including an explicit degraded status', async () => {
    const fetch = respond(health)
    fetch.mockResolvedValueOnce(Response.json({ ...health, status: 'degraded' }))
    await expect(api.ping()).resolves.toMatchObject({ status: 'degraded' })
    await expect(api.ping()).resolves.toEqual(health)
  })

  it('rejects impostor health and malformed or duplicate preset records', async () => {
    const fetch = respond({ status: 'ok' })
    await expect(api.ping()).rejects.toMatchObject({ kind: 'response' })
    fetch.mockResolvedValueOnce(Response.json([binarySearch]))
    await expect(api.presets()).resolves.toEqual([binarySearch])
    fetch.mockResolvedValueOnce(Response.json([binarySearch, binarySearch]))
    await expect(api.presets()).rejects.toMatchObject({ kind: 'response' })
    fetch.mockResolvedValueOnce(Response.json([{ ...binarySearch, entry_file: 'missing.py' }]))
    await expect(api.presets()).rejects.toMatchObject({ kind: 'response' })
  })

  it('validates graph references and source ranges and preserves semantic metadata', async () => {
    const fetch = respond(graph)
    await expect(analyze()).resolves.toEqual(graph)
    for (const invalid of [
      { ...graph, edges: [{ ...graph.edges[0], target: 'missing' }] },
      { ...graph, nodes: [graph.nodes[0], graph.nodes[0]] },
      { ...graph, root_node_id: 'missing' },
      { ...graph, nodes: [{ ...graph.nodes[0], end_line: 0 }, graph.nodes[1]] },
    ]) {
      fetch.mockResolvedValueOnce(Response.json(invalid))
      await expect(analyze()).rejects.toMatchObject({ kind: 'response' })
    }
  })

  it('serializes the explicit edited snapshot and preserves the complete trace payload', async () => {
    const fetch = respond(trace)
    const body = { ...executeRequest, files: [{ path: 'main.py', content: '# edited test body' }] }
    await expect(api.execute(body)).resolves.toEqual(trace)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0]?.[0]).toBe('/api/execute')
    expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).toEqual(body)
  })

  it('rejects wrong sandbox modes, invalid CPU snapshots, and duplicate or skipped trace indices', async () => {
    const fetch = respond({ ...trace, sandbox_mode: 'local_isolated' })
    await expect(api.execute(executeRequest)).rejects.toMatchObject({ kind: 'policy' })
    fetch.mockResolvedValueOnce(Response.json({ ...trace, sandbox_mode: 'local_isolated' }))
    await expect(api.execute({ ...executeRequest, mode: 'auto' })).resolves.toMatchObject({ sandbox_mode: 'local_isolated' })
    for (const steps of [
      [trace.steps[0], trace.steps[0]],
      [trace.steps[1]],
      [{ ...trace.steps[0], cpu: { ...trace.steps[0]?.cpu, stage: 'INVALID' } }],
    ]) {
      fetch.mockResolvedValueOnce(Response.json({ ...trace, steps }))
      await expect(api.execute(executeRequest)).rejects.toMatchObject({ kind: 'response' })
    }
    fetch.mockResolvedValueOnce(Response.json({ ...trace, steps: [{ ...trace.steps[0], node_id: '' }] }))
    await expect(api.execute(executeRequest)).resolves.toMatchObject({ status: 'ok' })
  })

  it('rejects unsupported languages and Python host modes before sending a request', async () => {
    const fetch = respond(trace)
    // @ts-expect-error Check runtime rejection of an untyped caller.
    await expect(api.execute({ ...executeRequest, language: 'java' })).rejects.toMatchObject({ kind: 'policy' })
    await expect(api.execute({ ...executeRequest, mode: 'local' })).rejects.toMatchObject({ kind: 'policy' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('surfaces 422 counts, 500, invalid JSON and network failures without leaking request data', async () => {
    const fetch = respond(health)
    fetch.mockResolvedValueOnce(Response.json({ detail: [{ msg: 'private source echoed' }] }, { status: 422 }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(new Response('not JSON'))
      .mockRejectedValueOnce(new Error('sensitive transport detail'))
    await expect(analyze()).rejects.toMatchObject({ kind: 'validation', status: 422, validationCount: 1 })
    await expect(api.execute(executeRequest)).rejects.toMatchObject({ kind: 'http', status: 500 })
    await expect(api.ping()).rejects.toMatchObject({ kind: 'json' })
    await expect(api.ping()).rejects.toMatchObject({ kind: 'network', message: 'Could not reach the backend.' })
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it('distinguishes deadline expiry from caller cancellation', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn((_url: string, { signal }: RequestInit) =>
      new Promise<Response>((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true }))))
    const timed = expect(api.ping({ timeoutMs: 15 })).rejects.toMatchObject({ kind: 'timeout' })
    await vi.advanceTimersByTimeAsync(15)
    await timed
    const caller = new AbortController()
    const aborted = expect(api.ping({ signal: caller.signal })).rejects.toMatchObject({ kind: 'cancelled' })
    caller.abort()
    await aborted
    expect(vi.getTimerCount()).toBe(0)
  })
})
