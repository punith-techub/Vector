import { api, type CodeFile, type CodeGraph, type Trace } from '../api/client'

function triggerDownload(href: string, filename: string, revokeAfter = false) {
  const link = document.createElement('a')
  link.href = href
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  if (revokeAfter) {
    window.setTimeout(() => URL.revokeObjectURL(href), 1500)
  }
}

export async function exportGraph(viewport: HTMLElement, format: 'svg' | 'png') {
  const { toSvg, toPng } = await import('html-to-image')
  const options = { backgroundColor: '#0B0E14', skipFonts: true }
  const url = format === 'svg' ? await toSvg(viewport, options) : await toPng(viewport, options)
  triggerDownload(url, 'aura-codeviz.' + format)
}

export async function exportReport(
  format: 'html' | 'json',
  graph: CodeGraph,
  trace: Trace | null,
  files: CodeFile[],
  title?: string,
) {
  const blob = await api.exportReport({
    format,
    title: title || graph.project_id || 'AURA CodeViz Report',
    graph,
    trace: trace ?? undefined,
    files,
  })
  const objectUrl = URL.createObjectURL(blob)
  triggerDownload(objectUrl, 'aura-codeviz.' + format, true)
}
