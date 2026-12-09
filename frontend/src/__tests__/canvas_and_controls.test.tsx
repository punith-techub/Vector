import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App'
import { api } from '../api/client'
import { useWorkspaceStore } from '../store/useWorkspaceStore'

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
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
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

describe('AURA CodeViz foundation', () => {
  it('renders the workbench offline and disables graph and execution controls', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 503 }))
    vi.stubGlobal('fetch', fetch)
    await render()

    expect(container.querySelector('header')?.textContent).toContain('AURA CodeViz')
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

  it('switches missing inspector panels with the keyboard and mouse', async () => {
    vi.spyOn(api, 'ping').mockRejectedValue(new Error('offline'))
    await render()

    const content = container.querySelector('[role="tabpanel"]')
    expect(content?.textContent).toContain('Source unavailable')
    await act(async () => {
      button('Source').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(content?.textContent).toContain('Assistant unavailable')
    expect(button('Assistant').getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(button('Assistant'))

    await act(async () => button('Bottlenecks').click())
    expect(content?.textContent).toContain('Bottlenecks unavailable')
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
    expect(drawer?.textContent).toContain('Hardware unavailable')
  })

  it('recovers from an offline startup after Retry connection', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ status: 'ok' }))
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
      .mockResolvedValueOnce(Response.json({ status: 'ok' }))
      .mockResolvedValueOnce(Response.json({ presets: [{ id: 'invalid' }] })))
    await render()

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('presets could not be loaded')
    expect(container.querySelector('[role="status"]')?.textContent).toContain('Backend connected')
    await act(async () => button('Assistant').click())
    expect(container.querySelector('[role="tabpanel"]')?.textContent).toContain('Assistant unavailable')
  })

  it('uses a real API request for preset analysis and rejects execution after an edit', async () => {
    const files = [{ path: 'main.py', content: 'print(1)', language: 'python' }]
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ status: 'ok' }))
      .mockResolvedValueOnce(Response.json([{
        id: 'fixture', title: 'Test preset', category: 'test', language: 'python', files,
        entry_file: 'main.py', default_inputs: {}, input_schema: {}, description: 'Test-only fixture',
      }]))
      .mockResolvedValueOnce(Response.json({ root_node_id: 'root', nodes: [], edges: [], impact_map: {} }))
      .mockResolvedValueOnce(Response.json({ root_node_id: 'root', nodes: [], edges: [], impact_map: {} }))
    vi.stubGlobal('fetch', fetch)

    await useWorkspaceStore.getState().connect()
    await useWorkspaceStore.getState().loadPreset('fixture')
    expect(fetch.mock.calls[2]?.[0]).toBe('/api/analyze')
    expect(JSON.parse(String(fetch.mock.calls[2]?.[1]?.body))).toEqual({
      files, entry_file: 'main.py', language: 'auto', abstraction_level: 2,
    })
    useWorkspaceStore.getState().editFile('main.py', 'print(2)')
    await useWorkspaceStore.getState().run()
    expect(fetch.mock.calls.map((call) => call[0])).not.toContain('/api/execute')
  })
})
