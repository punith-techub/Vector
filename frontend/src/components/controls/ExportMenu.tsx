import { useRef } from 'react'
import { ChevronDown, Download } from 'lucide-react'

export type ExportFormat = 'svg' | 'png' | 'html' | 'json'

export function ExportMenu({ hasGraph, canRequestHtml, busy, onExport }: {
  hasGraph: boolean
  canRequestHtml: boolean
  busy: boolean
  onExport: (format: ExportFormat) => void
}) {
  const menuRef = useRef<HTMLDetailsElement>(null)

  if (!hasGraph && !canRequestHtml) {
    return <button className="button" title="Load a graph to export" disabled><Download size={15} /> Save &amp; Share</button>
  }

  function trigger(format: ExportFormat) {
    if (menuRef.current) menuRef.current.open = false
    onExport(format)
  }

  return <details className="export-menu" ref={menuRef}>
    <summary className="button"><Download size={15} /> {busy ? 'Exporting…' : 'Save & Share'} <ChevronDown size={13} /></summary>
    <div className="export-options">
      <p>Current graph viewport</p>
      <button type="button" disabled={busy || !hasGraph} onClick={() => trigger('svg')}>SVG · Scalable diagram</button>
      <button type="button" disabled={busy || !hasGraph} onClick={() => trigger('png')}>PNG · Image for slides</button>
      <p>Analyzed graph and source</p>
      <button type="button" disabled={busy || !canRequestHtml}
        title={canRequestHtml ? 'Include the current workspace source and any completed trace' : 'Backend export is unavailable'}
        onClick={() => trigger('html')}>Interactive HTML · Share in a browser</button>
      <button type="button" disabled={busy || !canRequestHtml}
        title={canRequestHtml ? 'Download full JSON bundle for graph, trace, and source' : 'Backend export is unavailable'}
        onClick={() => trigger('json')}>JSON · Structured data</button>
    </div>
  </details>
}
