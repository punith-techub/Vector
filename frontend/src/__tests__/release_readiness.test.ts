import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { api } from '../api/client'
import { resetAssistantConversation } from '../components/teammatePanels'
import { buildExecutionRequest, useWorkspaceStore } from '../store/useWorkspaceStore'
import { viewportFilename } from '../utils/exportGraph'
import { serializeViewport, type ViewportScene } from '../utils/viewportSvg'
import { graph, health } from './fixtures'

afterEach(() => useWorkspaceStore.getState().reset())

describe('Vector release behavior', () => {
  it('analyzes a pasted workspace separately from the published presets and never builds an execution request', async () => {
    const analyze = vi.spyOn(api, 'analyze').mockResolvedValue(graph)
    const file = { path: 'main.c', language: 'c' as const, content: 'int main(void) { return 0; }' }
    useWorkspaceStore.setState({ health })
    await useWorkspaceStore.getState().loadSource(file)
    const state = useWorkspaceStore.getState()
    expect(analyze).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ files: [file], entry_file: 'main.c' }),
      expect.any(Object))
    expect(state.presets).toEqual([])
    expect(state.preset?.input_schema.executable).toBe(false)
    expect(state.graph).toBe(graph)
    expect(buildExecutionRequest(state)).toBeNull()
  })

  it('clears messages that settle after a preset change before showing the next workspace', async () => {
    const session = createStore<{ pending: boolean; groupsPending: boolean; advicePending: boolean; messages: string[];
      clearChat: () => void }>((set) => ({
      pending: true, groupsPending: false, advicePending: true, messages: ['old question'],
      clearChat: () => set({ messages: [] }),
    }))
    const waiting = resetAssistantConversation(session)
    expect(waiting).toBeInstanceOf(Promise)
    expect(session.getState().messages).toEqual([])
    const ready = vi.fn()
    void waiting?.then(ready)
    session.setState({ messages: ['late reply from previous workspace'], pending: false })
    await Promise.resolve()
    expect(ready).not.toHaveBeenCalled()
    session.setState({ advicePending: false })
    await waiting
    expect(ready).toHaveBeenCalledOnce()
    expect(session.getState().messages).toEqual([])
  })

  it('serializes only graph primitives, preserves geometry and titles, and escapes code-like labels', () => {
    const label = '<img src="example"> & fn\'s code'
    const scene: ViewportScene = { width: 640, height: 360, background: '#0b0e14',
      cards: [{ x: 16, y: 21, width: 125, height: 50, radius: 3, border: '#123456', accent: '#abcdef',
        color: '#121212', strokeWidth: 1, opacity: 0.5, dashed: false, outline: 'none', impact: '#ffaa33', label,
        parts: [{ value: label, x: 20, y: 32, family: 'sans-serif', fill: 'white', size: 12, weight: '600' }] }],
      edges: [{ path: 'M 1 2 L 3 4', transform: [1, 0, 0, 1, 16, 21], title: 'Calls & imports', width: '2',
        color: '#abcdef', opacity: '0.8', dash: 'none', arrow: true }],
    }
    const svg = serializeViewport(scene)
    const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml')
    expect(parsed.querySelector('parsererror, foreignObject, img, script, button')).toBeNull()
    expect(parsed.querySelector('text')?.textContent).toBe(label)
    expect(parsed.querySelector('path[marker-end]')?.getAttribute('transform')).toBe('matrix(1 0 0 1 16 21)')
    expect(parsed.querySelector('path[marker-end] title')?.textContent).toBe('Calls & imports')
    expect(parsed.querySelector('g')?.getAttribute('opacity')).toBe('0.5')
    expect(parsed.querySelector('g path[stroke="#ffaa33"]')).not.toBeNull()
    expect(svg.length).toBeLessThan(2_500)
    expect(viewportFilename('svg')).toBe('vector-viewport.svg')
    expect(viewportFilename('png')).toBe('vector-viewport.png')
  })
})
