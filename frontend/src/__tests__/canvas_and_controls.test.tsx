import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App'
import { AssistantPanel, BottlenecksPanel, HardwarePanel, SourcePanel } from '../components/teammatePanels'
import { api } from '../api/client'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { binarySearch, graph, health, trace } from './fixtures'

let container: HTMLDivElement
let root: Root

async function render() {
  await act(async () => { root.render(<App />) })
}

function button(label: string) {
  const result = [...container.querySelectorAll('button')].find(
    (element) => element.textContent?.trim() === label || element.getAttribute('aria-label') === label,
  )
  if (!result) throw new Error('Missing button: ' + label)
  return result
}

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
  useWorkspaceStore.getState().reset()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
})

describe('Vector foundation', () => {
  it('renders the workbench offline and disables graph and execution controls', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 503 }))
    vi.stubGlobal('fetch', fetch)
    await render()

    expect(container.querySelector('.brand strong')?.textContent).toBe('Vector')
    expect(container.querySelector('.brand')?.textContent).toContain('Interactive Code Intelligence')
    expect(container.querySelector('.brand')?.textContent).toContain('Built by Team AURA')
    expect(container.querySelector('h1')?.textContent).toBe('Skill Tree')
    expect(container.querySelector('[role="status"]')?.textContent).toContain('Backend offline')
    expect(container.querySelector('[aria-label="Skill tree canvas"]')?.textContent).toContain('No graph loaded')
    expect(container.querySelector('[aria-label="Preset"]')).toHaveProperty('disabled', true)
    expect(container.querySelector('[aria-label="Search graph"]')).toHaveProperty('disabled', true)
    expect(button('Run Sandbox').disabled).toBe(true)
    expect(button('Export').disabled).toBe(true)
    expect(button('Play').disabled).toBe(true)
    expect(fetch).toHaveBeenCalledWith('/api/health', expect.any(Object))
  })

  it('switches inspector panels with the keyboard and mouse', async () => {
    vi.spyOn(api, 'ping').mockRejectedValue(new Error('offline'))
    await render()

    const content = container.querySelector('[role="tabpanel"]')
    expect(content?.textContent).toContain(SourcePanel ? 'No source loaded' : 'Source unavailable')
    await act(async () => {
      button('Source').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(content?.textContent).toContain(AssistantPanel ? 'Assistant ready' : 'Assistant unavailable')
    expect(button('Assistant').getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(button('Assistant'))

    await act(async () => button('Bottlenecks').click())
    expect(content?.textContent).toContain(BottlenecksPanel ? 'No profile yet' : 'Bottlenecks unavailable')
    expect(button('Source').tabIndex).toBe(-1)
  })

  it('renders the hardware integration state when its drawer opens', async () => {
    vi.spyOn(api, 'ping').mockRejectedValue(new Error('offline'))
    await render()
    const drawer = container.querySelector<HTMLDetailsElement>('.hardware')
    expect(drawer?.open).toBe(false)
    expect(container.textContent).not.toContain('Hardware unavailable')
    await act(async () => {
      if (!drawer) throw new Error('Hardware drawer missing')
      drawer.open = true
      drawer.dispatchEvent(new Event('toggle'))
    })
    expect(drawer?.textContent).toContain(HardwarePanel ? 'Run the sandbox to inspect' : 'Hardware unavailable')
  })

  it('recovers from an offline startup after Retry connection', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json(health))
      .mockResolvedValueOnce(Response.json([]))
    vi.stubGlobal('fetch', fetch)
    await render()
    await act(async () => button('Retry connection').click())

    expect(container.querySelector('[role="status"]')?.textContent).toContain('Backend connected')
    expect(container.textContent).not.toContain('Retry connection')
    expect(fetch.mock.calls.map((call) => call[0])).toEqual(['/api/health', '/api/health', '/api/presets'])
  })

  it('reports a malformed preset response while keeping the workbench usable', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json(health))
      .mockResolvedValueOnce(Response.json([{ id: 'invalid' }])))
    await render()

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('presets could not be loaded')
    expect(container.querySelector('[role="status"]')?.textContent).toContain('Backend connected')
    await act(async () => button('Assistant').click())
    expect(container.querySelector('[role="tabpanel"]')?.textContent).toContain(AssistantPanel ? 'Assistant ready' : 'Assistant unavailable')
  })

  it('uses real API requests for analysis and blocks edited Python without Docker while enabling Docker execution', async () => {
    const files = binarySearch.files
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ ...health, docker_available: false, sandbox_modes: ['local_isolated', 'c_vm'] }))
      .mockResolvedValueOnce(Response.json([binarySearch]))
      .mockResolvedValueOnce(Response.json(graph))
    vi.stubGlobal('fetch', fetch)

    await useWorkspaceStore.getState().connect()
    await useWorkspaceStore.getState().loadPreset(binarySearch.id)
    expect(fetch.mock.calls[2]?.[0]).toBe('/api/analyze')
    expect(JSON.parse(String(fetch.mock.calls[2]?.[1]?.body))).toEqual({
      files, entry_file: 'main.py', language: 'auto', abstraction_level: 2,
    })

    // Without Docker, edited Python is rejected without sending /api/execute.
    useWorkspaceStore.getState().editFile('main.py', '# edited test-only source')
    await useWorkspaceStore.getState().run()
    expect(fetch.mock.calls.map((call) => call[0])).not.toContain('/api/execute')
    useWorkspaceStore.getState().cancelAnalysis()

    // With Docker available, edited Python analyzes and executes via Docker mode.
    fetch
      .mockResolvedValueOnce(Response.json(health))
      .mockResolvedValueOnce(Response.json([binarySearch]))
      .mockResolvedValueOnce(Response.json(graph))
      .mockResolvedValueOnce(Response.json(trace))
    await useWorkspaceStore.getState().connect()
    await useWorkspaceStore.getState().run()
    expect(fetch.mock.calls.map((call) => call[0])).toContain('/api/execute')
  })

  it('forwards the central workspace safety gate to the editor Test Edit in Sandbox button', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((input: string) => {
        if (input === '/api/health') {
          return Promise.resolve(Response.json({ ...health, docker_available: false, sandbox_modes: ['local_isolated', 'c_vm'] }))
        }
        if (input === '/api/presets') return Promise.resolve(Response.json([binarySearch]))
        if (input === '/api/analyze') return Promise.resolve(Response.json(graph))
        return Promise.resolve(new Response(null, { status: 404 }))
      }),
    )
    await useWorkspaceStore.getState().connect()
    await useWorkspaceStore.getState().loadPreset(binarySearch.id)
    useWorkspaceStore.getState().editFile(binarySearch.entry_file, '# edited python without docker')
    useWorkspaceStore.getState().cancelAnalysis()

    await act(async () => {
      root.render(<App />)
      await Promise.resolve()
    })
    expect(button('Run Sandbox').disabled).toBe(true)
    const editorRun = button('Test Edit in Sandbox')
    expect(editorRun.disabled).toBe(true)
    expect(editorRun.title).toContain('Docker isolation')
  })
})
