import { describe, expect, it } from 'vitest'
import type { CodeGraphResponse } from '../api/contracts'
import {
  atLevel, changedNodeIds, executionEdge, expandSubtree, hierarchyPath, impactView, indexGraph, projectGraph, searchGraph, sourceNode, validGraphTopology,
} from '../components/canvas/graphModel'
import { dependencyRoutes, layoutGraph, relationshipPath } from '../components/canvas/graphLayout'
import { fixtureId as id, graphFixture } from './graphFixtures'

const graph = graphFixture(25)
const index = indexGraph(graph)
const initial = new Set([id(0)])

describe('canonical graph projection', () => {
  it('indexes stable source ranges, hierarchy, dependency directions and semantic membership', () => {
    expect(indexGraph(graph)).toBe(index)
    expect(index.children.get(id(1))).toEqual([id(5), id(6), id(7), id(8)])
    expect(index.parents.get(id(5))).toBe(id(1))
    expect(hierarchyPath(index, id(21))).toEqual([id(0), id(1), id(5), id(21)])
    expect(index.incoming.get(id(5))?.map((edge) => edge.id)).toContain('checkout-validates')
    expect(index.outgoing.get(id(1))?.map((edge) => edge.id)).toContain('checkout-validates')
    expect(sourceNode(index, 'fixture/orders.py', 5)?.id).toBe(id(4))
    expect(sourceNode(index, 'unknown.py', 2)).toBeUndefined()
    expect(index.memberships.get(id(5))).toEqual(new Set(['checkout-group']))
    expect(index.groups.get('checkout-group')?.group.label).toBe('Checkout flow')
  })

  it('opens only one level initially, expands nested branches and preserves collapsed descendants', () => {
    expect(projectGraph(index, initial, 3)).toEqual([0, 1, 2, 3, 4].map(id))
    const expanded = new Set([...initial, id(1), id(5)])
    expect(projectGraph(index, expanded, 3)).toContain(id(21))
    expanded.delete(id(1))
    expect(projectGraph(index, expanded, 3)).not.toContain(id(21))
    expect(projectGraph(index, new Set(), 3)).toEqual([id(0)])
  })

  it('applies abstraction using real kinds without generating edges or groups', () => {
    const opened = new Set([...initial, id(1)])
    expect(projectGraph(index, opened, 1)).toEqual([0, 1, 2, 3, 4].map(id))
    expect(projectGraph(index, opened, 2)).toContain(id(5))
    // Loops and branches are visible at the Functions level, matching the backend's level-2 kinds.
    expect(index.nodes.get(id(7))?.kind).toBe('branch')
    expect(projectGraph(index, opened, 2)).toContain(id(7))
    // Plain statements only appear at the Statements level.
    const withStatementParent = new Set([...initial, id(2)])
    expect(index.nodes.get(id(10))?.kind).toBe('statement')
    expect(projectGraph(index, withStatementParent, 2)).not.toContain(id(10))
    expect(projectGraph(index, withStatementParent, 3)).toContain(id(10))
    const withoutGroups = { ...graph, groups: [], nodes: graph.nodes.map((node) => ({ ...node, group_id: null })) }
    expect(validGraphTopology(withoutGroups)).toBe(true)
    expect(indexGraph(withoutGroups).groups.size).toBe(0)
    expect(projectGraph(indexGraph(withoutGroups), opened, 2)).toEqual(projectGraph(index, opened, 2))
  })

  it('searches metadata case-insensitively and reveals a hit with its ancestors without changing the saved expansion', () => {
    expect(searchGraph(index, 'PRoMotional ELIGIBILITY')).toEqual([id(6)])
    expect(searchGraph(index, 'fixture/checkout.py function')).toContain(id(5))
    expect(searchGraph(index, 'no source matches this')).toEqual([])
    const defaultIds = projectGraph(index, initial, 1)
    const discovered = projectGraph(index, initial, 1, [id(21)])
    expect(discovered).toEqual(expect.arrayContaining([id(0), id(1), id(5), id(21)]))
    expect(projectGraph(index, initial, 1, [])).toEqual(defaultIds)
    expect(initial).toEqual(new Set([id(0)]))
  })

  it('distinguishes transitive impact from direct relationships and preserves context without impact data', () => {
    const view = impactView(index, id(1), 'downstream')
    expect(view.affected).toContain(id(6))
    expect(view.files).toContain('fixture/pricing.py')
    expect(view.relationship(graph.edges.find((edge) => edge.id === 'checkout-validates')!)).toBe(true)
    expect(view.relationship(graph.edges.find((edge) => edge.id === 'call-7')!)).toBe(false)
    expect(impactView(index, id(8), 'both').enabled).toBe(false)
    expect(impactView(index, id(1), 'upstream').affected.size).toBe(0)
  })

  it('rejects duplicate identities, orphaned references and cyclic parents while allowing dependency cycles and loops', () => {
    expect(validGraphTopology(graph)).toBe(true)
    expect(validGraphTopology({ ...graph, nodes: [...graph.nodes, graph.nodes[0]!] })).toBe(false)
    expect(validGraphTopology({ ...graph, edges: [...graph.edges, { id: 'orphan', source: id(1), target: 'absent', kind: 'calls' }] })).toBe(false)
    const replacement = (parent: string) => graph.nodes.map((node) => node.id === id(1) ? { ...node, parent_id: parent } : node)
    expect(validGraphTopology({ ...graph, nodes: replacement(id(5)) })).toBe(false)
    expect(validGraphTopology({ ...graph, nodes: replacement('absent') })).toBe(false)
    expect(validGraphTopology({ ...graph, edges: [...graph.edges,
      { id: 'self', source: id(1), target: id(1), kind: 'loop_back' },
      { id: 'reverse', source: id(5), target: id(1), kind: 'calls' },
    ] })).toBe(true)
  })

  it('retains legitimate disconnected roots and bounds the initial number of displayed components', () => {
    const allRoots = { ...graph, nodes: graph.nodes.map((node) => ({ ...node, parent_id: null })) }
    const components = indexGraph(allRoots)
    expect(projectGraph(components, initial, 2, [], 12)).toHaveLength(12)
    expect(projectGraph(components, initial, 2, [id(24)], 12)).toContain(id(24))
    expect(projectGraph(components, initial, 2, [], 25)).toHaveLength(25)
    const empty = graphFixture(0)
    expect(validGraphTopology(empty)).toBe(true)
    expect(layoutGraph(indexGraph(empty), [], new Map(), 'TB').size).toBe(0)
  })

  it('maps only an unambiguous execution edge and keeps parallel routes distinct', () => {
    expect(executionEdge(index, id(1), id(5))).toBe('checkout-validates')
    expect(executionEdge(index, id(5), 'unmapped')).toBeUndefined()
    expect(executionEdge(index, id(1), id(1))).toBeUndefined()
    const parallel: CodeGraphResponse = { ...graph, edges: [...graph.edges,
      { id: 'parallel', source: id(1), target: id(5), kind: 'control_true' },
      { id: 'reverse', source: id(5), target: id(1), kind: 'loop_back' },
    ] }
    const routes = dependencyRoutes(indexGraph(parallel), new Set([id(1), id(5)]))
    expect(executionEdge(indexGraph(parallel), id(1), id(5))).toBeUndefined()
    expect(new Set(routes.map(({ offset }) => relationshipPath({
      sourceX: 0, sourceY: 102, targetX: 20, targetY: 250, direction: 'TB', offset,
    }))).size).toBe(3)
  })

  it('produces deterministic non-overlapping placement from measured dimensions in both orientations', () => {
    const expanded = expandSubtree(index, initial, id(0)).expanded
    const ids = projectGraph(index, expanded, 3)
    const sizes = new Map([[id(6), { width: 305, height: 126 }], [id(5), { width: 230, height: 93 }]])
    for (const direction of ['TB', 'LR'] as const) {
      const laidOut = layoutGraph(index, ids, sizes, direction)
      expect(laidOut).toEqual(layoutGraph(index, ids, sizes, direction))
      expect(laidOut.get(id(6))).toMatchObject({ width: 305, height: 126 })
      const boxes = [...laidOut.values()]
      expect(boxes.some((a, i) => boxes.slice(i + 1).some((b) =>
        a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y,
      ))).toBe(false)
    }
  })

  it('handles deep parent paths iteratively', () => {
    const deep = graphFixture(1000)
    deep.nodes = deep.nodes.map((node, i) => ({ ...node, parent_id: i ? id(i - 1) : null }))
    expect(validGraphTopology(deep)).toBe(true)
    expect(hierarchyPath(indexGraph(deep), id(999))).toHaveLength(1000)
  })

  it('measures progressive projection, bounded expansion, layout and indexed search at four graph sizes', () => {
    const median = <T>(action: () => T) => {
      const times = Array.from({ length: 7 }, () => {
        const started = performance.now()
        action()
        return performance.now() - started
      }).sort((a, b) => a - b)
      return Number(times[3]?.toFixed(2))
    }

    for (const size of [25, 100, 500, 1000]) {
      const candidate = indexGraph(graphFixture(size))
      const initialIds = projectGraph(candidate, initial, 3)
      const expanded = expandSubtree(candidate, initial, id(0))
      const expandedIds = projectGraph(candidate, expanded.expanded, 3)
      const edges = (ids: string[]) => dependencyRoutes(candidate, new Set(ids)).length
      const measurement = {
        size, initialNodes: initialIds.length, initialEdges: edges(initialIds),
        expandedNodes: expandedIds.length, expandedEdges: edges(expandedIds),
        initialLayoutMs: median(() => layoutGraph(candidate, initialIds, new Map(), 'TB')),
        expandMs: median(() => projectGraph(candidate, expandSubtree(candidate, initial, id(0)).expanded, 3)),
        expandedLayoutMs: median(() => layoutGraph(candidate, expandedIds, new Map(), 'TB')),
        searchMs: median(() => searchGraph(candidate, 'component 9')),
      }
      console.info('Graph benchmark median (7 samples)', JSON.stringify(measurement))
      expect(initialIds).toHaveLength(5)
      expect(expandedIds.length).toBeLessThanOrEqual(120)
      if (size > 120) expect(expanded.truncated).toBe(true)
    }
  }, 20_000)
})

describe('level kinds and edit diffs', () => {
  it('shows loops and branches at the Functions level', () => {
    const node = graph.nodes[0]!
    expect(atLevel({ ...node, kind: 'loop' }, 2)).toBe(true)
    expect(atLevel({ ...node, kind: 'branch' }, 2)).toBe(true)
    expect(atLevel({ ...node, kind: 'statement' }, 2)).toBe(false)
    expect(atLevel({ ...node, kind: 'loop' }, 1)).toBe(false)
  })

  it('flags new and edited nodes but not nodes that only moved', () => {
    const base = graph.nodes[5]!
    const before = { ...graph, nodes: [
      { ...base, id: 'm.py:L1:statement', label: 'total = 0', code_snippet: 'total = 0', start_line: 1, end_line: 1 },
      { ...base, id: 'm.py:L2:statement', label: 'print(total)', code_snippet: 'print(total)', start_line: 2, end_line: 2 },
    ] }
    const after = { ...graph, nodes: [
      { ...base, id: 'm.py:L1:statement', label: 'total = 1', code_snippet: 'total = 1', start_line: 1, end_line: 1 },
      { ...base, id: 'm.py:L2:statement', label: 'x = 2', code_snippet: 'x = 2', start_line: 2, end_line: 2 },
      { ...base, id: 'm.py:L3:statement', label: 'print(total)', code_snippet: 'print(total)', start_line: 3, end_line: 3 },
    ] }
    expect(changedNodeIds(before, after)).toEqual(new Set(['m.py:L1:statement', 'm.py:L2:statement']))
    expect(changedNodeIds(after, after).size).toBe(0)
  })
})
