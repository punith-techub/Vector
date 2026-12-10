import type { Language, Preset } from '../api/contracts'
import { binarySearch } from './fixtures'

function files(paths: string[], languages: Language[]) {
  return paths.map((path, index) => ({ path, content: '', language: languages[index] ?? null }))
}

// Contract fixtures mirror the published catalog. They contain no executable source.
export const labs: Preset[] = [
  { ...binarySearch, category: 'Algorithms', entry_file: 'binary_search.py',
    files: files(['binary_search.py'], ['python']),
    description: 'Explore how binary search narrows a sorted array.',
    default_inputs: { arr: [2, 5, 8, 12, 16, 23, 38, 56, 72, 91], key: 16 },
    input_schema: { ...binarySearch.input_schema, fields: [
      { name: 'arr', label: 'Sorted Array', widget: 'number_array' },
      { name: 'key', label: 'Target Key', widget: 'number_slider', min: 0, max: 100, step: 1 },
    ] } },
  { id: 'stack-queue-sim', title: 'Stack & Queue Simulator', category: 'Data Structures', language: 'python',
    entry_file: 'stack_queue.py', files: files(['stack_queue.py'], ['python']),
    description: 'Explore stack and queue operations and inspect recorded data.',
    default_inputs: { ops: ['push:10', 'push:25', 'pop', 'enqueue:7', 'enqueue:14', 'dequeue'] },
    input_schema: { kind: 'stack_queue', executable: true, fields: [
      { name: 'ops', label: 'Operations Sequence', widget: 'stack_queue_ops', item_format: 'op[:value]',
        allowed_ops: ['push', 'pop', 'enqueue', 'dequeue'] },
    ] } },
  { id: 'c-dynamic-memory', title: 'C Dynamic Memory Lab', category: 'Memory & CPU VM', language: 'c',
    entry_file: 'heap_lab.c', files: files(['heap_lab.c'], ['c']),
    description: 'Explore allocation and fragmentation in a deterministic virtual heap.',
    default_inputs: { heap_ops: [
      { op: 'malloc', id: 'p1', bytes: 64 }, { op: 'malloc', id: 'p2', bytes: 128 },
      { op: 'malloc', id: 'p3', bytes: 64 }, { op: 'free', id: 'p2' },
      { op: 'realloc', id: 'p1', bytes: 256 }, { op: 'calloc', id: 'p4', count: 4, elem_bytes: 8 },
      { op: 'free', id: 'p3' },
    ] },
    input_schema: { kind: 'heap_lab', executable: true, fields: [
      { name: 'heap_ops', label: 'Heap Operations', widget: 'heap_ops', allowed_ops: ['malloc', 'calloc', 'realloc', 'free'] },
    ] } },
  { id: 'sorting-bottleneck', title: 'Sorting Bottleneck Lab', category: 'Performance & Bottlenecks', language: 'python',
    entry_file: 'sorting_lab.py', files: files(['sorting_lab.py'], ['python']),
    description: 'Explore BubbleSort and QuickSort hotspots.',
    default_inputs: { arr: [64, 34, 25, 12, 22, 11, 90, 5], algorithm: 'both' },
    input_schema: { kind: 'sorting', executable: true, fields: [
      { name: 'arr', label: 'Unsorted Array', widget: 'number_array' },
      { name: 'algorithm', label: 'Algorithm Mode', widget: 'select', options: ['both', 'bubble', 'quick'] },
    ] } },
  { id: 'order-transaction-app', title: 'Customer Order Transaction Mini-App', category: 'Multi-File Architecture', language: 'python',
    entry_file: 'api.py', files: files(['api.py', 'auth.py', 'pricing.py', 'db.py'], Array(4).fill('python')),
    description: 'Explore a four-module transaction workflow.',
    default_inputs: { user_token: 'tok_alice_pro', item_id: 'SKU-402', qty: 3, coupon: 'AURA20' },
    input_schema: { kind: 'order_app', executable: true, fields: [
      { name: 'user_token', label: 'Auth Token', widget: 'select', options: ['tok_alice_pro', 'tok_bob_std'] },
      { name: 'item_id', label: 'Item SKU', widget: 'select', options: ['SKU-402', 'SKU-101', 'SKU-999'] },
      { name: 'qty', label: 'Quantity', widget: 'number', min: 1, max: 100, step: 1 },
      { name: 'coupon', label: 'Coupon Code', widget: 'string' },
    ] } },
  { id: 'enterprise-multilang', title: 'Enterprise Multi-Lang Samples', category: 'Legacy & Extensibility', language: 'java',
    entry_file: 'OrderService.java', files: files(['OrderService.java', 'payroll.cob', 'matrix.f90'], ['java', 'cobol', 'fortran']),
    description: 'Analyze Java, COBOL, and FORTRAN modules.',
    default_inputs: {}, input_schema: { kind: 'analysis_only', executable: false, fields: [] } },
]

export function lab(id: string) {
  const match = labs.find((preset) => preset.id === id)
  if (!match) throw new Error('Missing fixture: ' + id)
  return match
}
