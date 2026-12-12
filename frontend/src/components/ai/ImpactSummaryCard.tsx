import { ArrowDownRight, ArrowUpLeft, GitFork } from 'lucide-react'
import type { CodeGraphResponse, GraphNode } from '../../../../contracts/types'

export interface ImpactSummaryCardProps {
  graph: CodeGraphResponse | null
  selectedNodeId: string | null
  onJumpToNode: (nodeId: string) => void
  maxChips?: number
}

const KIND_ORDER: Record<string, number> = { function: 0, class: 1, module: 2, external: 3, loop: 4, branch: 5, call: 6, statement: 7 }

function ranked(ids: string[], byId: Map<string, GraphNode>): GraphNode[] {
  return ids.map((id) => byId.get(id)).filter((n): n is GraphNode => Boolean(n))
    .sort((a, b) => (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9))
}

/** "What breaks if I edit this?" at a glance, from the verified NetworkX impact_map. */
export function ImpactSummaryCard({ graph, selectedNodeId, onJumpToNode, maxChips = 6 }: ImpactSummaryCardProps) {
  if (!graph || !selectedNodeId) return null
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const node = byId.get(selectedNodeId)
  if (!node) return null
  const entry = Object.hasOwn(graph.impact_map, selectedNodeId) ? graph.impact_map[selectedNodeId] : undefined
  const upstream = ranked(entry?.upstream ?? [], byId)
  const downstream = ranked(entry?.downstream ?? [], byId)
  const files = [...new Set(upstream.map((n) => n.file_path).filter((f) => f !== node.file_path))]

  const chips = (nodes: GraphNode[], tone: string) => (
    <div className="mt-1 flex flex-wrap gap-1">
      {nodes.slice(0, maxChips).map((n) => (
        <button key={n.id} type="button" title={n.id} onClick={() => onJumpToNode(n.id)}
          className={'max-w-full truncate rounded border border-[var(--line)] px-1.5 py-0.5 font-mono text-[10px] hover:border-current ' + tone}>
          {n.label}
        </button>
      ))}
      {nodes.length > maxChips && <span className="px-1 text-[10px] text-[var(--muted)]">+{nodes.length - maxChips} more</span>}
    </div>
  )

  return (
    <section aria-label="Impact summary" className="rounded-md border border-[var(--line)] bg-[var(--canvas)] p-2.5 text-xs">
      <div className="flex items-center gap-1.5">
        <GitFork size={13} className="text-[var(--execution)]" aria-hidden="true" />
        <span className="min-w-0 truncate font-semibold" title={node.id}>{node.label}</span>
        <span className="ml-auto shrink-0 font-mono text-[10px] text-[var(--muted)]">
          {node.file_path}:{node.start_line}-{node.end_line}
        </span>
      </div>
      {!entry ? (
        <p className="mt-1.5 text-[var(--muted)]">No dependency data for this node.</p>
      ) : (
        <div className="mt-2 grid gap-2">
          <div>
            <div className="flex items-center gap-1 text-[var(--warning)]">
              <ArrowUpLeft size={12} aria-hidden="true" />
              <strong data-testid="impact-upstream-count">{upstream.length}</strong> upstream
              <span className="text-[var(--muted)]">— may break if you edit this</span>
            </div>
            {upstream.length > 0 && chips(upstream, 'text-[var(--warning)]')}
          </div>
          <div>
            <div className="flex items-center gap-1 text-[var(--execution)]">
              <ArrowDownRight size={12} aria-hidden="true" />
              <strong data-testid="impact-downstream-count">{downstream.length}</strong> downstream
              <span className="text-[var(--muted)]">— this relies on</span>
            </div>
            {downstream.length > 0 && chips(downstream, 'text-[var(--execution)]')}
          </div>
          {files.length > 0 && (
            <p className="text-[var(--muted)]">Other files affected: <span className="font-mono">{files.join(', ')}</span></p>
          )}
        </div>
      )}
    </section>
  )
}

export default ImpactSummaryCard
