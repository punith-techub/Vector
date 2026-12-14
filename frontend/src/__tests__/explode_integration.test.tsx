import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { binarySearch, graph, health } from './fixtures'

// Isolate the host wiring from the exploded view's own model and rendering.
vi.mock('../components/explode/nodeMemoryModel', () => ({
  buildExplodedModel: (node: { id: string }, steps: readonly unknown[] | null | undefined) => ({
    node, access: { reads: [], writes: [], calls: [], allocations: [] }, visits: [], hasTrace: !!steps?.length,
  }),
}))
vi.mock('../components/explode/NodeExplodedView', () => ({
  NodeExplodedView: ({ model, onClose }: { model: { node: { id: string } }; onClose: () => void }) =>
    <div data-testid="exploded-view" data-node-id={model.node.id}><button onClick={onClose}>Close exploded view</button></div>,
}))

const store = useWorkspaceStore.getState
const second = { ...binarySearch, id: 'second-preset', title: 'Second preset' }

beforeEach(() => {
  store().reset()
  vi.spyOn(api, 'ping').mockResolvedValue(health)
  vi.spyOn(api, 'presets').mockResolvedValue([binarySearch, second])
})
afterEach(() => { store().reset() })

async function load() {
  const analyze = vi.spyOn(api, 'analyze').mockResolvedValue(graph)
  await store().connect()
  await store().loadPreset(binarySearch.id)
  return analyze
}

describe('exploded view store state', () => {
  it('opens for an existing node, ignores unknown ids, and closes', async () => {
    await load()
    expect(store().explodedNodeId).toBeNull()
    store().openExplodedView('missing-node')
    expect(store().explodedNodeId).toBeNull()
    store().openExplodedView('lookup')
    expect(store().explodedNodeId).toBe('lookup')
    store().closeExplodedView()
    expect(store().explodedNodeId).toBeNull()
  })

  it('is cleared when a preset is loaded, source is pasted, or the workspace resets', async () => {
    await load()
    store().openExplodedView('lookup')
    await store().loadPreset(second.id)
    expect(store().explodedNodeId).toBeNull()

    store().openExplodedView('lookup')
    await store().loadSource({ path: 'pasted.py', content: 'x = 1\n', language: 'python' })
    expect(store().explodedNodeId).toBeNull()

    store().openExplodedView('lookup')
    store().reset()
    expect(store().explodedNodeId).toBeNull()
  })

  it('survives re-analysis while the node exists and clears when it disappears', async () => {
    const analyze = await load()
    store().openExplodedView('lookup')
    await store().analyze()
    expect(store().explodedNodeId).toBe('lookup')

    analyze.mockResolvedValue({ ...graph, nodes: graph.nodes.filter((node) => node.id !== 'lookup'),
      edges: [], impact_map: {} })
    await store().analyze()
    expect(store().explodedNodeId).toBeNull()
  })
})

describe('exploded view host', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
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

  it('renders the view for the exploded node and closes it', async () => {
    const { default: App } = await import('../App')
    await load()
    await act(async () => { root.render(<App />) })
    expect(container.querySelector('[data-testid="exploded-view"]')).toBeNull()

    await act(async () => { store().openExplodedView('lookup') })
    const view = container.querySelector('[data-testid="exploded-view"]')
    expect(view?.getAttribute('data-node-id')).toBe('lookup')

    await act(async () => { view?.querySelector('button')?.click() })
    expect(store().explodedNodeId).toBeNull()
    expect(container.querySelector('[data-testid="exploded-view"]')).toBeNull()
  })
})
