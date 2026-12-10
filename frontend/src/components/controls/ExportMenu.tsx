import { ChevronDown, Download } from 'lucide-react'

export type ExportFormat = 'svg' | 'png' | 'html'

export function ExportMenu({ hasGraph, canRequestHtml, busy, onExport }: {
  hasGraph: boolean
  canRequestHtml: boolean
  busy: boolean
  onExport: (format: ExportFormat) => void
}) {
  if (!hasGraph && !canRequestHtml) {
    return <button className="button" title="Load a graph to export" disabled><Download size={15} /> Export</button>
  }
  return <details className="export-menu">
    <summary className="button"><Download size={15} /> {busy ? 'Exporting…' : 'Export'} <ChevronDown size={13} /></summary>
    <div className="export-options">
      <p>Current graph viewport</p>
      <button type="button" disabled={busy || !hasGraph} onClick={() => onExport('svg')}>Download SVG</button>
      <button type="button" disabled={busy || !hasGraph} onClick={() => onExport('png')}>Download PNG</button>
      <p>Analyzed graph and source</p>
      <button type="button" disabled={busy || !canRequestHtml}
        title={canRequestHtml ? 'Include the current workspace source and any completed trace' : 'Backend export is unavailable'}
        onClick={() => onExport('html')}>Interactive HTML</button>
    </div>
  </details>
}
