import type { CodeGraphResponse, GraphEdge, GraphNode } from '../api/contracts'

export const fixtureId = (index: number) => 'fixture-' + String(index).padStart(4, '0')
const kinds = ['function', 'function', 'branch', 'loop', 'call', 'statement', 'class'] as const
const names = [
  'Order Service', 'Checkout Controller', 'Pricing Engine', 'Persistence Adapter', 'External Billing Gateway',
  'validateCart', 'calculatePromotionsForEveryEligibleRegionalCheckoutAndSubscriptionRule',
  'if cart requires shipping', 'for each item', 'fetchCurrentPrices', 'applyDiscount',
]

/** Deterministic synthetic hierarchy for tests and the expressly labelled local browser preview. */
export function graphFixture(size: number): CodeGraphResponse {
  const nodes: GraphNode[] = Array.from({ length: size }, (_, index) => ({
    id: fixtureId(index), label: names[index] ?? 'Component ' + index,
    kind: index < 4 ? 'module' : index === 4 ? 'external' : kinds[(index - 5) % kinds.length] ?? 'function',
    file_path: 'fixture/' + ['orders.py', 'checkout.py', 'pricing.py', 'persistence.py'][index % 4],
    start_line: index + 1, end_line: index === 0 ? Math.max(1, size) : index + 1,
    parent_id: index === 0 ? null : fixtureId(Math.floor((index - 1) / 4)),
    group_id: index % 2 ? 'checkout-group' : 'pricing-group',
    complexity: 1 + index % 6, summary: index === 6 ? 'Promotional eligibility' : 'Synthetic component ' + index,
    code_snippet: '',
  }))
  const edges: GraphEdge[] = []
  for (let node = 1; node < size - 1; node += 2) {
    edges.push({ id: 'call-' + node, source: fixtureId(node), target: fixtureId(node + 1), kind: 'calls' })
  }
  if (size > 5) {
    edges.push({ id: 'checkout-validates', source: fixtureId(1), target: fixtureId(5), kind: 'calls' })
    edges.push({ id: 'pricing-persistence', source: fixtureId(2), target: fixtureId(3), kind: 'uses_db' })
  }
  const impact_map: CodeGraphResponse['impact_map'] = {}
  if (size > 5) {
    impact_map[fixtureId(1)] = { upstream: [], downstream: [fixtureId(2), fixtureId(3), fixtureId(4), fixtureId(5), fixtureId(6)].filter((id) =>
      nodes.some((node) => node.id === id)) }
  }
  return {
    project_id: 'synthetic-' + size, language: 'python', root_node_id: fixtureId(0), nodes, edges, impact_map,
    groups: ['checkout-group', 'pricing-group'].filter((id) => nodes.some((node) => node.group_id === id)).map((id) => ({
      id, label: id === 'checkout-group' ? 'Checkout flow' : 'Pricing and persistence',
      description: 'Synthetic source group for verification.',
      node_ids: nodes.filter((node) => node.group_id === id).map((node) => node.id),
      abstraction_level: 2,
    })),
    warnings: [],
  }
}
