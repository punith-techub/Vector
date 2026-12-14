import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { buildExecutionRequest, DEFAULT_MAX_STEPS } from '../store/useWorkspaceStore'
import { binarySearch } from './fixtures'

afterEach(() => vi.unstubAllGlobals())

const request = (preset: typeof binarySearch) => buildExecutionRequest({
  preset, files: preset.files, inputs: preset.default_inputs, graph: null,
})

describe('per-preset trace step budget', () => {
  it('sends the preset max_steps with each run', () => {
    expect(request({ ...binarySearch, max_steps: 1500 })?.max_steps).toBe(1500)
  })

  it('falls back to the default budget when the preset declares none', () => {
    const { max_steps: _unused, ...legacy } = { ...binarySearch, max_steps: 1 }
    expect(DEFAULT_MAX_STEPS).toBe(400)
    expect(request(legacy)?.max_steps).toBe(400)
  })

  it('accepts presets with a valid budget and rejects out-of-range budgets', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    fetch.mockResolvedValueOnce(Response.json([{ ...binarySearch, max_steps: 1500 }]))
    await expect(api.presets()).resolves.toMatchObject([{ max_steps: 1500 }])
    for (const bad of [0, 6000, 2.5, '1500']) {
      fetch.mockResolvedValueOnce(Response.json([{ ...binarySearch, max_steps: bad }]))
      await expect(api.presets()).rejects.toMatchObject({ kind: 'response' })
    }
  })
})
