import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { buildHtmlExport, exportHtml } from '../utils/exportGraph'
import { createWorkspaceCommands } from '../utils/workspaceCommands'
import { binarySearch, graph, health } from './fixtures'
import { lab } from './input_lab_fixtures'

const store = useWorkspaceStore.getState
const originalRun = store().run
const cLab = lab('c-dynamic-memory')

function setup(preset = cLab) {
  store().reset()
  useWorkspaceStore.setState({
    preset, health, originalFiles: structuredClone(preset.files), files: structuredClone(preset.files),
    inputs: structuredClone(preset.default_inputs), graph,
  })
}

afterEach(() => {
  useWorkspaceStore.setState({ run: originalRun })
  store().reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('central workspace commands', () => {
  it('flushes before checking edited-source safety and rejects pending input drafts', async () => {
    setup(binarySearch)
    useWorkspaceStore.setState({ health: { ...health, docker_available: false, sandbox_modes: ['local_isolated', 'c_vm'] } })
    const run = vi.fn()
    useWorkspaceStore.setState({ run })
    const commands = createWorkspaceCommands(() => store().editFile(binarySearch.entry_file, '# revised'))
    await expect(commands.run('rest')).rejects.toThrow('Edited source')
    expect(store().files[0]?.content).toBe('# revised')
    expect(run).not.toHaveBeenCalled()
    setup()
    store().setInputDraftPending(cLab.id, true)
    await expect(createWorkspaceCommands(() => {}).run('stream')).rejects.toThrow('input draft')
    expect(run).not.toHaveBeenCalled()
  })

  it('awaits current analysis and coalesces duplicate Run commands into one transport', async () => {
    setup()
    const run = vi.fn(async () => {})
    const currentGraph = { ...graph, project_id: 'confirmed-current' }
    const analyze = vi.spyOn(api, 'analyze').mockResolvedValue(currentGraph)
    useWorkspaceStore.setState({ run, graph: null })
    let done: () => void = () => {}
    const commands = createWorkspaceCommands(() => new Promise<void>((resolve) => { done = resolve }))
    const first = commands.run('stream')
    await commands.run('rest')
    expect(run).not.toHaveBeenCalled()
    done()
    await first
    expect(analyze).toHaveBeenCalledWith(expect.objectContaining({ files: store().files }), expect.anything())
    expect(store().graph).toBe(currentGraph)
    expect(run).toHaveBeenCalledExactlyOnceWith('stream')
  })

  it('allows Python with verified Docker, blocks unedited and edited Python without Docker, and blocks flush failures', async () => {
    setup(binarySearch)
    const commands = createWorkspaceCommands(async () => { throw new Error('lost editor') })
    await expect(commands.run('stream')).rejects.toThrow('Editor changes')

    const run = vi.fn(async () => {})
    useWorkspaceStore.setState({ run })
    await createWorkspaceCommands(() => {}).run('rest')
    expect(run).toHaveBeenCalledExactlyOnceWith('rest')

    useWorkspaceStore.setState({
      health: { ...health, docker_available: false, sandbox_modes: ['local_isolated', 'c_vm'] },
      edited: false,
    })
    await expect(createWorkspaceCommands(() => {}).run('rest')).rejects.toThrow('verified Docker isolation')

    useWorkspaceStore.setState({ edited: true })
    await expect(createWorkspaceCommands(() => {}).run('rest')).rejects.toThrow('guarantees Docker isolation')
  })

  it('exports reanalyzed source after an editor flush and excludes an invalidated trace', async () => {
    setup()
    const fresh = { ...graph, project_id: 'revised' }
    const analyze = vi.spyOn(api, 'analyze').mockResolvedValue(fresh)
    const commands = createWorkspaceCommands(() => store().editFile(cLab.entry_file, '// revised'))
    const snapshot = await commands.exportSnapshot()
    expect(snapshot.graph).toBe(fresh)
    expect(snapshot.trace).toBeNull()
    expect(snapshot.files[0]?.content).toBe('// revised')
    expect(analyze).toHaveBeenCalledWith(expect.objectContaining({ files: snapshot.files }), expect.anything())
  })

  it('does not attach graph data from an intervening workspace after an async flush', async () => {
    setup()
    const commands = createWorkspaceCommands(async () => {
      useWorkspaceStore.setState({ originalFiles: [] })
    })
    await expect(commands.exportSnapshot()).rejects.toThrow('preset changed')
  })
})

describe('HTML export boundary', () => {
  it('uses safe consistent graph references and treats label and source strings as data', () => {
    const root = "module'with quotes"
    const payload = buildHtmlExport({ title: 'Export', files: [{ path: 'm.py', content: '<b>Text</b>' }], trace: null,
      graph: { ...graph, root_node_id: root,
        nodes: [{ ...graph.nodes[0]!, id: root, label: '<strong>Lesson</strong>' }, { ...graph.nodes[1]!, parent_id: root }],
        edges: [{ ...graph.edges[0]!, source: root }], impact_map: { [root]: { upstream: [], downstream: ['lookup'] } },
      },
    })
    expect(payload.svg_markup).toBeUndefined()
    expect(payload.graph.root_node_id).toBe('node-1')
    expect(payload.graph.nodes[1]?.parent_id).toBe('node-1')
    expect(payload.graph.edges[0]?.source).toBe('node-1')
    expect(payload.graph.impact_map['node-1']?.downstream).toEqual(['node-2'])
    expect(payload.graph.nodes[0]?.label).toBe('<strong>Lesson</strong>')
    expect(payload.files?.[0]?.content).toBe('<b>Text</b>')
  })

  it('honors the backend attachment filename and rejects invalid MIME or inline responses', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const request = buildHtmlExport({ graph, trace: null })
    fetch.mockResolvedValueOnce(new Response('<!DOCTYPE html><html><head></head></html>', {
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Disposition': 'attachment; filename="vector-report.html"' },
    }))
    await expect(api.export(request)).resolves.toMatchObject({ filename: 'vector-report.html' })
    expect(fetch).toHaveBeenCalledWith('/api/export', expect.objectContaining({ method: 'POST' }))
    fetch.mockResolvedValueOnce(new Response('{}', { headers: { 'Content-Type': 'application/json' } }))
    await expect(api.export(request)).rejects.toThrow('invalid export response')
  })

  it('adds an offline resource policy and downloads the attachment as HTML', async () => {
    class ReadableBlob extends Blob {
      constructor(private readonly parts: string[], options?: BlobPropertyBag) { super(parts, options) }
      async text() { return this.parts.join('') }
    }
    vi.stubGlobal('Blob', ReadableBlob)
    const report = new ReadableBlob(['<!DOCTYPE html><html><head></head></html>'])
    vi.spyOn(api, 'export').mockResolvedValue({
      filename: 'vector-report.html', blob: report,
    })
    vi.useFakeTimers()
    const hadCreate = 'createObjectURL' in URL
    const hadRevoke = 'revokeObjectURL' in URL
    if (!hadCreate) Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: () => '' })
    if (!hadRevoke) Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: () => {} })
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fixture')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    try {
      await exportHtml({ graph, trace: null })
      const downloaded = create.mock.calls[0]?.[0]; if (!(downloaded instanceof Blob)) throw new Error("Missing export"); expect(await downloaded.text()).toContain("default-src 'none'")
      expect((click.mock.instances[0] as unknown as HTMLAnchorElement).download).toBe('vector-report.html')
      await vi.advanceTimersByTimeAsync(1000)
      expect(revoke).toHaveBeenCalledWith('blob:fixture')
    } finally {
      vi.useRealTimers()
      if (!hadCreate) Reflect.deleteProperty(URL, 'createObjectURL')
      if (!hadRevoke) Reflect.deleteProperty(URL, 'revokeObjectURL')
    }
  })
})
