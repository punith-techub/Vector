import dagre from 'dagre'
import type { GraphIndex } from './graphModel'

export type Direction = 'TB' | 'LR'
export type Size = { width: number; height: number }
export type Placement = Size & { x: number; y: number }
export const estimatedSize: Size = { width: 242, height: 102 }

/** Use source containment as the rank constraint. Dependencies never change source hierarchy. */
export function layoutGraph(index: GraphIndex, visibleIds: readonly string[], sizes: ReadonlyMap<string, Size>,
  direction: Direction): Map<string, Placement> {
  const engine = new dagre.graphlib.Graph()
  engine.setGraph({ rankdir: direction, nodesep: 46, ranksep: 100, marginx: 24, marginy: 24 })
  engine.setDefaultEdgeLabel(() => ({}))
  for (const id of visibleIds) engine.setNode(id, { ...(sizes.get(id) ?? estimatedSize) })
  for (const child of visibleIds) {
    const parent = index.parents.get(child)
    if (parent && engine.hasNode(parent)) engine.setEdge(parent, child, { weight: 5 })
  }
  if (visibleIds.length) dagre.layout(engine)
  return new Map(visibleIds.map((id) => {
    const { x, y, width, height } = engine.node(id)
    return [id, { x: x - width / 2, y: y - height / 2, width, height }]
  }))
}

export function dependencyRoutes(index: GraphIndex, visible: ReadonlySet<string>) {
  const pairs = new Map<string, number>()
  return index.edges.filter((edge) => visible.has(edge.source) && visible.has(edge.target)).map((edge) => {
    const key = JSON.stringify([edge.source, edge.target].sort())
    const lane = pairs.get(key) ?? 0
    pairs.set(key, lane + 1)
    const containment = index.parents.get(edge.target) === edge.source || index.parents.get(edge.source) === edge.target
    const offset = (lane + Number(containment)) * 23
    return { edge, offset: lane % 2 ? -offset : offset }
  })
}

export function relationshipPath({ sourceX, sourceY, targetX, targetY, direction, offset, selfSize }: {
  sourceX: number; sourceY: number; targetX: number; targetY: number;
  direction: Direction; offset: number; selfSize?: Size
}): string {
  // Work in coordinates where v is the rank axis, then transpose for LR.
  const horizontal = direction === 'LR'
  const [s, v, t, w] = horizontal ? [sourceY, sourceX, targetY, targetX] : [sourceX, sourceY, targetX, targetY]
  const point = (u: number, rank: number) => horizontal ? rank + ' ' + u : u + ' ' + rank
  if (selfSize || w <= v) {
    const halfWidth = selfSize ? (horizontal ? selfSize.height : selfSize.width) / 2 : 128
    const bend = Math.max(s, t) + halfWidth + 44 + Math.abs(offset) + (offset < 0 ? 12 : 0)
    return 'M ' + point(s, v) + ' C ' + point(s, v + 28) + ', ' + point(bend, v + 28) + ', ' +
      point(bend, (v + w) / 2) + ' C ' + point(bend, w - 28) + ', ' + point(t, w - 28) + ', ' + point(t, w)
  }
  const mid = (v + w) / 2
  return 'M ' + point(s, v) + ' C ' + point(s + offset, mid) + ', ' +
    point(t + offset, mid) + ', ' + point(t, w)
}
