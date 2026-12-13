import { useState } from 'react'
import { FileCode2, FolderTree, ArrowDown, ArrowLeft, ArrowRight, ChevronRight, Focus, GitBranch, Layers3, Map, Maximize, Minus, Plus, RotateCcw, Search, X } from 'lucide-react'
import { atLevel, type GraphIndex, type ImpactFilter } from './graphModel'
import type { Direction } from './graphLayout'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'

type Props = {
  learning?: boolean
  index: GraphIndex | null
  direction: Direction
  setDirection: (direction: Direction) => void
  query: string
  setQuery: (query: string) => void
  resultIndex: number
  resultCount: number
  advanceSearch: (offset: number) => void
  path: string[]
  selected: string | null
  focus: (id: string) => void
  navigate: (id: string) => void
  openSymbol: (id: string) => void
  zoom: (amount: number) => void
  fit: () => void
  resetViewport: () => void
  showMinimap: boolean
  toggleMinimap: () => void
  expand: (id: string) => void
  collapse: () => void
  resetExploration: () => void
  impact: ReturnType<typeof import('./graphModel').impactView> | null
  visibleCount: number
  visibleRelationships: number
  moreComponents: boolean
  revealComponents: () => void
  notice: string | null
}

const impactOptions: Array<[ImpactFilter, string]> = [
  ['off', 'Impact off'], ['upstream', 'Upstream'], ['downstream', 'Downstream'], ['both', 'Both directions'],
]

export function CanvasToolbar(props: Props) {
  const impactLabel = (key: ImpactFilter, label: string) => props.learning
    ? ({ upstream: 'What Uses This?', downstream: 'What Does This Use?', both: 'Both directions', off: 'Highlight relationships' })[key]
    : label
  const level = useWorkspaceStore((state) => state.abstractionLevel)
  const setLevel = useWorkspaceStore((state) => state.setAbstractionLevel)
  const filter = useWorkspaceStore((state) => state.impactFilter)
  const setFilter = useWorkspaceStore((state) => state.setImpactFilter)
  const analyzing = useWorkspaceStore((state) => state.analyzing || state.analysisPending)
  const selectedNode = props.selected ? props.index?.nodes.get(props.selected) : undefined
  const hasExpandableChildren = selectedNode && props.index?.children.get(selectedNode.id)?.some((id) => {
    const child = props.index?.nodes.get(id)
    return child ? atLevel(child, level) : false
  })
  const parent = props.path.at(-2)
  const hasGraph = Boolean(props.index?.nodes.size)

  return <div className="canvas-tools">
    <div className="canvas-heading">
      <div className="canvas-title"><GitBranch size={17} aria-hidden="true" /><h2>Program map</h2></div>
      <div className="canvas-actions">
        <form role="search" className="graph-find" onSubmit={(event) => event.preventDefault()}>
          <label className="canvas-search">
            <Search size={15} aria-hidden="true" />
            <input aria-label="Search graph" placeholder="Find a symbol" disabled={!hasGraph} value={props.query}
              onChange={(event) => props.setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') props.setQuery('')
                if (event.key === 'Enter') {
                  event.preventDefault()
                  props.advanceSearch(event.shiftKey ? -1 : 1)
                }
              }} />
          </label>
          {props.query.trim() && <>
            <output aria-live="polite">{props.resultCount ? (props.resultIndex + 1) + ' / ' + props.resultCount : '0 matches'}</output>
            <button type="button" className="icon-button" aria-label="Previous search result" title="Previous result (Shift+Enter)"
              disabled={!props.resultCount} onClick={() => props.advanceSearch(-1)}><ArrowLeft size={14} /></button>
            <button type="button" className="icon-button" aria-label="Next search result" title="Next result (Enter)"
              disabled={!props.resultCount} onClick={() => props.advanceSearch(1)}><ArrowRight size={14} /></button>
            <button type="button" className="icon-button" aria-label="Clear search" title="Clear search (Escape)"
              onClick={() => props.setQuery('')}><X size={14} /></button>
          </>}
        </form>
        <label className="abstraction">
          <Layers3 size={15} aria-hidden="true" />
          <select aria-label={props.learning ? 'Detail level' : 'Abstraction level'} disabled={!hasGraph || analyzing} value={level}
            onChange={(event) => {
              const level = Number(event.target.value)
              if (level === 1 || level === 2 || level === 3) void setLevel(level)
            }}>
            <option value={1}>Overview</option><option value={2}>Functions</option><option value={3}>Step by Step</option>
          </select>
        </label>
        {hasGraph && <select className="impact" aria-label="Dependency impact" disabled={!selectedNode}
          value={filter} onChange={(event) => {
            const value = impactOptions.find(([key]) => key === event.target.value)
            if (value) setFilter(value[0])
          }}>{impactOptions.map(([key, label]) => <option key={key} value={key}>{impactLabel(key, label)}</option>)}</select>}
      </div>
    </div>
    {hasGraph && props.index && <>
      <div className="exploration-bar" aria-label="Canvas navigation">
        <Symbols index={props.index} openSymbol={props.openSymbol} />
        <div className="viewport-actions">
          <button className="icon-button" title="Zoom out" aria-label="Zoom out" onClick={() => props.zoom(-1)}><Minus size={15} /></button>
          <button className="icon-button" title="Zoom in" aria-label="Zoom in" onClick={() => props.zoom(1)}><Plus size={15} /></button>
          <button className="icon-button" title="Fit Graph" aria-label="Fit visible graph" onClick={props.fit}><Maximize size={14} /></button>
          <button className="icon-button" title="Reset viewport" aria-label="Reset viewport" onClick={props.resetViewport}><RotateCcw size={14} /></button>
          <button className="icon-button" title="Toggle minimap" aria-label="Minimap" aria-pressed={props.showMinimap}
            onClick={props.toggleMinimap}><Map size={14} /></button>
          <button className="icon-button" title="Focus selected node" aria-label="Focus selected node" disabled={!props.selected}
            onClick={() => props.selected && props.focus(props.selected)}><Focus size={14} /></button>
          <button className="icon-button" title="Change layout direction" aria-label="Horizontal layout" aria-pressed={props.direction === 'LR'}
            onClick={() => props.setDirection(props.direction === 'TB' ? 'LR' : 'TB')}>
            {props.direction === 'TB' ? <ArrowDown size={14} /> : <ArrowRight size={14} />}
          </button>
        </div>
        <div className="branch-actions">
          <button className="button" onClick={() => props.navigate(props.index!.graph.root_node_id)}>Root</button>
          <button className="button" disabled={!parent} onClick={() => parent && props.navigate(parent)}>Parent</button>
          <button className="button" disabled={!hasExpandableChildren}
            onClick={() => props.selected && props.expand(props.selected)}>Expand subtree</button>
          <button className="button" onClick={props.collapse}>Collapse all</button>
          <button className="button" onClick={props.resetExploration}>Reset tree</button>
        </div>
        {props.index.groups.size > 0 && <GroupDirectory learning={props.learning} index={props.index} navigate={props.navigate} />}
        <details className="graph-popover graph-legend">
          <summary className="button">Legend</summary>
          <div className="graph-popup">
            <p><strong>Source nodes</strong> Module, class, function, branch, loop, call, statement, external</p>
            <p><span className="legend-containment" /> Source containment · dashed</p>
            <p><strong>Relationships</strong> Solid arrows, with labels for calls, imports, control, data flow, databases and APIs.</p>
            <p><strong>Execution</strong> Active badge and moving pulse on a verified transition.</p>
          </div>
        </details>
      </div>
      <div className="graph-context">
        <nav aria-label="Source hierarchy" className="graph-breadcrumb">
          {props.path.length > 6 && <span aria-label="Earlier source ancestors">…</span>}
          {props.path.slice(-6).map((id, position, path) => <span key={id}>
            {position > 0 && <ChevronRight size={11} aria-hidden="true" />}
            <button onClick={() => props.navigate(id)} aria-current={position === path.length - 1 ? 'location' : undefined}
              title={props.index?.nodes.get(id)?.label}>{props.index?.nodes.get(id)?.label}</button>
          </span>)}
        </nav>
        {props.moreComponents && <button className="button" onClick={props.revealComponents}>Show more roots</button>}
        <span className="graph-count">{props.visibleCount} nodes · {props.visibleRelationships} {props.visibleRelationships === 1 ? 'relationship' : 'relationships'}</span>
      </div>
      {props.notice && <div className="graph-insight" role="status">{props.notice}</div>}
      {selectedNode && filter !== 'off' && <div className="graph-insight">
        <strong>{selectedNode.label}</strong>
        {props.impact?.entry
          ? <> · Transitive impact: {props.impact.upstream.size} upstream · {props.impact.downstream.size} downstream
            {props.impact.files.length > 0 && <span title={props.impact.files.join('\n')}>
              {' · '}{props.impact.files.slice(0, 3).join(', ')}
              {props.impact.files.length > 3 && (' +' + (props.impact.files.length - 3))}
            </span>}</>
          : ' · Impact data unavailable'}
      </div>}
    </>}
  </div>
}

function Symbols({ index, openSymbol }: { index: GraphIndex; openSymbol: Props['openSymbol'] }) {
  const files = useWorkspaceStore((state) => state.files)
  const active = useWorkspaceStore((state) => state.activeFile)
  const selectFile = useWorkspaceStore((state) => state.setActiveFile)
  const [open, setOpen] = useState(false)
  return <details className="graph-popover symbols" open={open}
    onToggle={(event) => setOpen(event.currentTarget.open)}
    onKeyDown={(event) => {
      if (event.key === 'Escape') {
        setOpen(false)
        event.currentTarget.querySelector('summary')?.focus()
      }
    }}>
    <summary className="button"><FolderTree size={15} /> Symbols</summary>
    {open && <div className="graph-popup">
      {files.map((file) => <section key={file.path}>
        <button className="symbol-file" aria-current={file.path === active ? 'page' : undefined}
          onClick={() => {
            const module = index.graph.nodes.find((node) => node.file_path === file.path && node.kind === 'module')
            if (module) openSymbol(module.id)
            else selectFile(file.path)
            setOpen(false)
          }}><FileCode2 size={14} />{file.path}<small>{file.language}</small></button>
        {index.graph.nodes.filter((node) => node.file_path === file.path &&
          (node.kind === 'function' || node.kind === 'class')).map((node) =>
          <button key={node.id} onClick={() => { openSymbol(node.id); setOpen(false) }}>
            <small>{node.kind}</small> {node.label}
          </button>)}
      </section>)}
    </div>}
  </details>
}

function GroupDirectory({ index, navigate, learning }: { index: GraphIndex; navigate: Props['navigate']; learning?: boolean }) {
  const [active, setActive] = useState<string | null>(null)
  const [limit, setLimit] = useState(40)
  return <details className="graph-popover">
    <summary className="button">{learning ? 'Related Code' : 'Groups'}</summary>
    <div className="graph-popup" aria-label="Analyzer semantic groups">
      {[...index.groups.values()].map(({ group, members }) => <section key={group.id}>
        <button className="group-toggle" aria-expanded={active === group.id} onClick={() => {
          setActive(active === group.id ? null : group.id)
          setLimit(40)
        }}>{group.label} <small>{members.size} components</small></button>
        {active === group.id && <>
          {group.description && <p>{group.description}</p>}
          <ul>{[...members].slice(0, limit).map((id) => <li key={id}>
            <button onClick={() => navigate(id)}>{index.nodes.get(id)?.label}</button>
          </li>)}</ul>
          {members.size > limit && <button className="button" onClick={() => setLimit(limit + 40)}>More group members</button>}
        </>}
      </section>)}
    </div>
  </details>
}
