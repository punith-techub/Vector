import type { AbstractionLevel, CodeGraphResponse, GraphEdge, GraphNode } from '../../api/contracts'

type Topology = Pick<CodeGraphResponse, 'root_node_id' | 'nodes' | 'edges' | 'groups'>
export type ImpactFilter = 'off' | 'upstream' | 'downstream' | 'both'

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const order = <T extends { id: string }>(a: T, b: T) => compare(a.id, b.id)

function addToIndex<T>(index: Map<string, T[]>, key: string, value: T) {
  const entries = index.get(key)
  if (entries) entries.push(value)
  else index.set(key, [value])
}

/** The graph wire boundary checks hierarchy integrity, not dependency acyclicity. */
export function validGraphTopology(graph: Topology): boolean {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]))
  const groups = new Set(graph.groups.map((group) => group.id))
  if (nodes.size !== graph.nodes.length || groups.size !== graph.groups.length ||
    new Set(graph.edges.map((edge) => edge.id)).size !== graph.edges.length ||
    (nodes.size > 0 && (!nodes.has(graph.root_node_id) || nodes.get(graph.root_node_id)?.parent_id))) return false

  if (graph.edges.some((edge) => !nodes.has(edge.source) || !nodes.has(edge.target)) ||
    graph.groups.some((group) => group.node_ids.some((id) => !nodes.has(id)))) return false

  // Iterative traversal remains safe for deeply nested source hierarchies.
  const checked = new Set<string>()
  for (const node of graph.nodes) {
    if (node.group_id != null && !groups.has(node.group_id)) return false
    const path = new Set<string>()
    let next: string | null | undefined = node.id
    while (next != null && !checked.has(next)) {
      const parent = nodes.get(next)
      if (!parent || path.has(next)) return false
      path.add(next)
      next = parent.parent_id
    }
    for (const id of path) checked.add(id)
  }
  return true
}

function createGraphIndex(graph: CodeGraphResponse) {
  const nodes = new Map<string, GraphNode>()
  const parents = new Map<string, string>()
  const children = new Map<string, string[]>()
  const incoming = new Map<string, GraphEdge[]>()
  const outgoing = new Map<string, GraphEdge[]>()
  const byFile = new Map<string, GraphNode[]>()
  const memberships = new Map<string, Set<string>>()
  const groups = new Map(graph.groups.map((group) => [group.id, { group, members: new Set(group.node_ids) }]))
  const roots: string[] = []
  const searchText = new Map<string, string>()
  for (const node of [...graph.nodes].sort(order)) nodes.set(node.id, node)
  for (const node of nodes.values()) {
    if (node.parent_id != null && nodes.has(node.parent_id)) {
      parents.set(node.id, node.parent_id)
      addToIndex(children, node.parent_id, node.id)
    } else {
      roots.push(node.id)
    }
    if (node.group_id != null) groups.get(node.group_id)?.members.add(node.id)
    addToIndex(byFile, node.file_path, node)
    searchText.set(node.id, [node.label, node.id, node.file_path, node.kind, node.summary].join(' ').toLowerCase())
  }
  for (const { group, members } of groups.values()) {
    for (const member of members) {
      const existing = memberships.get(member)
      if (existing) existing.add(group.id)
      else memberships.set(member, new Set([group.id]))
    }
  }
  const edges = [...graph.edges].sort(order)
  for (const edge of edges) {
    addToIndex(incoming, edge.target, edge)
    addToIndex(outgoing, edge.source, edge)
  }
  for (const entries of byFile.values()) {
    entries.sort((a, b) => (a.end_line - a.start_line) - (b.end_line - b.start_line) || order(a, b))
  }
  return { graph, nodes, parents, children, incoming, outgoing, byFile, groups, memberships, edges, searchText,
    roots: roots.sort((a, b) => a === graph.root_node_id ? -1 : b === graph.root_node_id ? 1 : compare(a, b)) }
}

export type GraphIndex = ReturnType<typeof createGraphIndex>
const indexes = new WeakMap<CodeGraphResponse, GraphIndex>()
export function indexGraph(graph: CodeGraphResponse): GraphIndex {
  const cached = indexes.get(graph)
  if (cached) return cached
  const index = createGraphIndex(graph)
  indexes.set(graph, index)
  return index
}

export function sourceNode(index: GraphIndex, file: string, line: number) {
  return index.byFile.get(file)?.find((node) => node.start_line <= line && node.end_line >= line)
}

export function hierarchyPath(index: GraphIndex, id: string | null): string[] {
  const visited = new Set<string>()
  const path: string[] = []
  for (let next: string | undefined | null = id; next && index.nodes.has(next) && !visited.has(next);
    next = index.parents.get(next)) {
    path.push(next)
    visited.add(next)
  }
  return path.reverse()
}

export function searchGraph(index: GraphIndex, query: string): string[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!tokens.length) return []
  return [...index.searchText].filter(([, text]) => tokens.every((token) => text.includes(token))).map(([id]) => id)
}

export function atLevel(node: GraphNode, level: AbstractionLevel): boolean {
  if (level === 3) return true
  if (node.kind === 'module' || node.kind === 'external') return true
  return level === 2 && (node.kind === 'class' || node.kind === 'function' || node.kind === 'call' ||
    node.kind === 'loop' || node.kind === 'branch')
}

export function projectGraph(index: GraphIndex, expanded: ReadonlySet<string>, level: AbstractionLevel,
  revealed: readonly (string | null)[] = [], rootLimit = 12) {
  const visible = new Set<string>(index.roots.slice(0, rootLimit))
  for (const id of visible) {
    if (!expanded.has(id)) continue
    for (const child of index.children.get(id) ?? []) {
      const node = index.nodes.get(child)
      if (node && atLevel(node, level)) visible.add(child)
    }
  }
  for (const id of revealed) {
    for (const node of hierarchyPath(index, id)) visible.add(node)
  }
  return [...visible].sort(compare)
}

export function expandSubtree(index: GraphIndex, expanded: ReadonlySet<string>, nodeId: string, limit = 120) {
  const next = new Set(expanded)
  const queue = index.nodes.has(nodeId) ? [nodeId] : []
  let truncated = false
  for (const id of queue) {
    const children = index.children.get(id) ?? []
    if (children.length === 0) continue
    if (queue.length + children.length > limit) {
      truncated = true
      continue
    }
    next.add(id)
    queue.push(...children)
  }
  return { expanded: next, truncated }
}

export function impactView(index: GraphIndex, selected: string | null, filter: ImpactFilter) {
  const entry = selected && Object.hasOwn(index.graph.impact_map, selected) ? index.graph.impact_map[selected] : undefined
  const upstream = new Set(entry?.upstream)
  const downstream = new Set(entry?.downstream)
  const enabled = !!entry && filter !== 'off'
  const up = filter === 'upstream' || filter === 'both'
  const down = filter === 'downstream' || filter === 'both'
  const affected = new Set([...(up ? upstream : []), ...(down ? downstream : [])])
  const files = new Set<string>()
  for (const id of affected) {
    const node = index.nodes.get(id)
    if (node) files.add(node.file_path)
  }
  function relationship(edge: GraphEdge) {
    const within = (set: Set<string>) => (edge.source === selected || set.has(edge.source)) &&
      (edge.target === selected || set.has(edge.target))
    return (up && within(upstream)) || (down && within(downstream))
  }
  return { entry, enabled, upstream, downstream, affected, files: [...files].sort(compare), relationship }
}

export function executionEdge(index: GraphIndex, previous: string | null, current: string | null): string | undefined {
  if (!previous || !current || previous === current || !index.nodes.has(current)) return
  const matches = index.outgoing.get(previous)?.filter((edge) => edge.target === current)
  if (matches?.length === 1) return matches[0]?.id
}

/**
 * Node ids in `next` whose content did not exist in `previous`. Nodes are compared by file, kind, label and
 * snippet rather than by id, because statement ids embed line numbers: inserting one line would otherwise
 * flag every node below it as changed even though only the inserted code is new.
 */
export function changedNodeIds(previous: CodeGraphResponse, next: CodeGraphResponse): Set<string> {
  const signature = (node: GraphNode) => [node.file_path, node.kind, node.label, node.code_snippet].join('\u0000')
  const before = new Map<string, number>()
  for (const node of previous.nodes) before.set(signature(node), (before.get(signature(node)) ?? 0) + 1)
  const changed = new Set<string>()
  for (const node of next.nodes) {
    const key = signature(node)
    const remaining = before.get(key) ?? 0
    if (remaining > 0) before.set(key, remaining - 1)
    else changed.add(node.id)
  }
  return changed
}
