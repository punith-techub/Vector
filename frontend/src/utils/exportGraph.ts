import { api } from '../api/client'
import type { CodeGraphResponse, ExecutionTraceResponse, ExportRequest } from '../api/contracts'

function save(href: string, name: string) {
  const link = document.createElement('a')
  link.href = href
  link.download = name
  document.body.append(link)
  try { link.click() } finally { link.remove() }
}

function intersects(node: Element, viewport: DOMRect) {
  const bounds = node.getBoundingClientRect()
  return bounds.width > 0 && bounds.height > 0 && bounds.left < viewport.right &&
    bounds.right > viewport.left && bounds.top < viewport.bottom && bounds.bottom > viewport.top
}

export async function exportGraph(viewport: HTMLElement, format: 'svg' | 'png') {
  const bounds = viewport.getBoundingClientRect()
  if (![...viewport.querySelectorAll('.react-flow__node')].some((node) => intersects(node, bounds))) {
    throw new Error('No graph nodes are in the viewport. Fit the visible graph and try again.')
  }
  const { toSvg, toPng } = await import('html-to-image')
  const options = {
    backgroundColor: '#0B0E14',
    skipFonts: true,
    filter: (node: HTMLElement) => !node.matches?.(
      '.react-flow__panel, .react-flow__attribution, .react-flow__selection, .react-flow__node-toolbar',
    ),
  }
  const url = format === 'svg' ? await toSvg(viewport, options) : await toPng(viewport, options)
  if (!url.startsWith('data:image/')) throw new Error('The current viewport could not be rendered.')
  save(url, 'vector-viewport.' + format)
}

type Snapshot = Pick<ExportRequest, 'title' | 'files'> & {
  graph: CodeGraphResponse
  trace: ExecutionTraceResponse | null
}

export function buildHtmlExport({ title, graph, files, trace }: Snapshot): ExportRequest {
  // The backend template uses impact IDs inside inline event handlers. Assign safe,
  // consistent identifiers to graph and trace references solely in this report.
  const ids = new Map(graph.nodes.map((node, i) => [node.id, 'node-' + (i + 1)]))
  const id = (value: string) => ids.get(value) ?? ''
  return {
    format: 'html', title, files,
    graph: {
      ...graph,
      root_node_id: id(graph.root_node_id),
      nodes: graph.nodes.map((node) => ({ ...node, id: id(node.id), parent_id: node.parent_id ? id(node.parent_id) : null })),
      edges: graph.edges.map((edge) => ({ ...edge, source: id(edge.source), target: id(edge.target) })),
      groups: graph.groups.map((group) => ({ ...group, node_ids: group.node_ids.map(id).filter(Boolean) })),
      impact_map: Object.fromEntries(Object.entries(graph.impact_map).filter(([key]) => ids.has(key))
        .map(([key, { upstream, downstream }]) => [id(key), {
          upstream: upstream.map(id).filter(Boolean), downstream: downstream.map(id).filter(Boolean),
        }])),
    },
    trace: trace && {
      ...trace, steps: trace.steps.map((step) => ({ ...step, node_id: id(step.node_id) })),
      bottlenecks: trace.bottlenecks.map((item) => ({ ...item, node_id: id(item.node_id) })),
    },
    // Use only the backend's graph renderer. Never submit a captured DOM or custom SVG markup.
  }
}

export async function exportHtml(snapshot: Snapshot) {
  const { blob, filename } = await api.export(buildHtmlExport(snapshot))
  const html = await blob.text()
  if (!/^\s*<!doctype html>\s*<html\b[^>]*>\s*<head>\s*/i.test(html)) {
    throw new Error('The export service returned an unexpected report document.')
  }
  const policy = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data:; base-uri \'none\'; form-action \'none\'">'
  const output = html.replace(/<head>/i, '<head>' + policy)
  const url = URL.createObjectURL(new Blob([output], { type: 'text/html' }))
  try { save(url, filename) } finally { setTimeout(() => URL.revokeObjectURL(url), 1000) }
}

export async function exportJson(snapshot: Snapshot) {
  const { blob, filename } = await api.export({
    format: 'json',
    title: snapshot.title || snapshot.graph.project_id || 'Vector Report',
    graph: snapshot.graph,
    trace: snapshot.trace ?? undefined,
    files: snapshot.files,
  })
  const url = URL.createObjectURL(blob)
  try { save(url, filename) } finally { setTimeout(() => URL.revokeObjectURL(url), 1000) }
}
