import { act, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { SkillTreeCanvas } from '../components/canvas/SkillTreeCanvas'
import * as layout from '../components/canvas/graphLayout'
import { api } from '../api/client'
import { AUTO_EXPAND_NODE_LIMIT, useWorkspaceStore } from '../store/useWorkspaceStore'
import { binarySearch, trace, traceStep } from './fixtures'
import { fixtureId as id, graphFixture } from './graphFixtures'

afterEach(() => {
  useWorkspaceStore.getState().reset()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
})

it('navigates real hierarchy and preserves layout during ordinary execution ticks', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  const graph = graphFixture(25)
  const graphLayout = vi.spyOn(layout, 'layoutGraph')
  const store = useWorkspaceStore.getState
  useWorkspaceStore.setState({
    graph, graphInitialized: true, preset: binarySearch, expandedNodeIds: new Set([id(0)]),
    trace: { ...trace, steps: [traceStep(0, id(1)), traceStep(1, id(2)), traceStep(2, 'not-in-graph')] },
  })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const openSource = vi.fn((key: string) => store().selectNode(key))
  try {
    await act(async () => root.render(<SkillTreeCanvas viewport={createRef()} onRetry={() => {}} onOpenSource={openSource} />))
    const node = (key: string) => container.querySelector('.react-flow__node[data-id="' + key + '"]')
    const button = (label: string) => [...container.querySelectorAll('button')].find((target) =>
      target.getAttribute('aria-label') === label || target.textContent === label)
    expect(node(id(0))).not.toBeNull()
    expect(node(id(5))).toBeNull()
    await act(async () => button('Expand Checkout Controller')?.click())
    expect(node(id(5))).not.toBeNull()
    expect(button('Collapse Checkout Controller')?.textContent).toContain('4')
    const labelControl = node(id(5))?.querySelector<HTMLButtonElement>('.node-label')
    expect(labelControl).toBeDefined()
    await act(async () => labelControl?.click())
    expect(openSource).toHaveBeenCalledExactlyOnceWith(id(5))
    expect(container.querySelector('[aria-current="location"]')?.textContent).toBe('validateCart')
    await act(async () => button('Parent')?.click())
    expect(store().selectedNodeId).toBe(id(1))
    const calls = graphLayout.mock.calls.length
    await act(async () => store().selectStep(1))
    expect(graphLayout).toHaveBeenCalledTimes(calls)
    expect(node(id(2))?.classList.contains('execution-node')).toBe(true)
    expect(node(id(1))?.classList.contains('selected')).toBe(true)
    await act(async () => store().selectStep(2))
    expect(container.textContent).toContain('Unmapped execution step')
    expect(graphLayout).toHaveBeenCalledTimes(calls)
    await act(async () => button('Collapse all')?.click())
    expect(store().expandedNodeIds.size).toBe(0)
    expect(node(id(1))).toBeNull()
    await act(async () => button('Reset tree')?.click())
    expect(node(id(1))).not.toBeNull()
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})

it('preserves valid expansion and selection across reanalysis of a large graph, including a deliberately collapsed tree', async () => {
  // Above AUTO_EXPAND_NODE_LIMIT the saved expansion is kept rather than everything opening.
  const graph = graphFixture(AUTO_EXPAND_NODE_LIMIT + 10)
  const store = useWorkspaceStore.getState
  useWorkspaceStore.setState({
    graph, graphInitialized: true, preset: binarySearch, selectedNodeId: id(1), expandedNodeIds: new Set([id(3), 'removed']),
  })
  vi.spyOn(api, 'analyze').mockResolvedValue({ ...graph })
  await store().analyze()
  expect(store().expandedNodeIds).toEqual(new Set([id(3)]))
  expect(store().selectedNodeId).toBe(id(1))
  store().setExpandedNodes(new Set())
  await store().setAbstractionLevel(1)
  expect(store().expandedNodeIds.size).toBe(0)
  expect(store().selectedNodeId).toBe(id(1))
})

it('opens a small graph fully expanded after analysis', async () => {
  const graph = graphFixture(25)
  useWorkspaceStore.setState({ graph: null, graphInitialized: false, preset: binarySearch, expandedNodeIds: new Set() })
  vi.spyOn(api, 'analyze').mockResolvedValue(graph)
  await useWorkspaceStore.getState().analyze()
  const parents = new Set(graph.nodes.flatMap((node) => node.parent_id ? [node.parent_id] : []))
  expect(useWorkspaceStore.getState().expandedNodeIds).toEqual(parents)
})

it('opens only the root of a large graph on first analysis', async () => {
  const graph = graphFixture(AUTO_EXPAND_NODE_LIMIT + 1)
  useWorkspaceStore.setState({ graph: null, graphInitialized: false, preset: binarySearch, expandedNodeIds: new Set() })
  vi.spyOn(api, 'analyze').mockResolvedValue(graph)
  await useWorkspaceStore.getState().analyze()
  expect(useWorkspaceStore.getState().expandedNodeIds).toEqual(new Set([graph.root_node_id]))
})
