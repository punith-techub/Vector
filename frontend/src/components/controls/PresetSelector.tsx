import { useId, useRef, useState } from 'react'
import { Box, ChevronsUpDown } from 'lucide-react'
import type { Preset } from '../../api/contracts'
import { useShallow } from 'zustand/react/shallow'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'

export function PresetSelector({ flushEditor, onLoad }: {
  flushEditor?: () => Promise<void>
  onLoad?: (id: string) => Promise<void>
}) {
  const { preset, presets, connection, connectionError, inputDraftPending, edited, loadPreset, connect } =
    useWorkspaceStore(useShallow((state) => ({
      preset: state.preset, presets: state.presets, connection: state.connection,
      connectionError: state.connectionError, inputDraftPending: state.inputDraftPending, edited: state.edited,
      loadPreset: state.loadPreset, connect: state.connect,
    })))
  const lock = useRef(false)
  const [busy, setBusy] = useState(false)
  const [switchError, setSwitchError] = useState('')
  const [pending, setPending] = useState<string | null>(null)
  const target = presets.find((item) => item.id === pending)
  const prompt = useId()
  const grouped = new Map<string, Preset[]>()
  for (const item of presets) {
    const group = grouped.get(item.category)
    if (group) group.push(item)
    else grouped.set(item.category, [item])
  }
  const loading = connection === 'checking'

  async function switchTo(id: string, confirmed = false) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setSwitchError('')
    const original = useWorkspaceStore.getState().originalFiles
    try {
      await flushEditor?.()
      const current = useWorkspaceStore.getState()
      if (current.originalFiles !== original) return
      if (!confirmed && (current.inputDraftPending || current.edited)) {
        setPending(id)
        return
      }
      setPending(null)
      void (onLoad ?? loadPreset)(id)
    } catch (error) {
      setSwitchError(error instanceof Error ? error.message : 'Could not switch presets.')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return <div className="preset-selector">
    <label className="preset-picker" title={preset?.description}>
      <Box size={16} aria-hidden="true" />
      <select aria-label="Preset" value={preset?.id ?? ''} disabled={loading || busy || !presets.length || !!target}
        onChange={(event) => void switchTo(event.target.value)}>
        <option value="" disabled>{loading ? 'Loading presets…' : presets.length ? 'Select a preset' : 'No presets available'}</option>
        {preset && !presets.some((item) => item.id === preset.id) &&
          <option value={preset.id} disabled>{preset.title} · Analysis only</option>}
        {Array.from(grouped, ([category, group]) => <optgroup key={category} label={category}>
          {group.map((item) => <option value={item.id} key={item.id}>
            {item.title} · {item.language.toUpperCase()}{item.input_schema.executable ? '' : ' · Analysis only'}
          </option>)}
        </optgroup>)}
      </select>
      <ChevronsUpDown size={13} aria-hidden="true" />
    </label>
    {!loading && !presets.length && <div className="preset-feedback">
      <span role={connectionError && connection !== 'offline' ? 'alert' : undefined}>
        {connectionError ?? 'The service returned no presets.'}
      </span>
      <button type="button" className="button" onClick={() => void connect()}>Retry presets</button>
    </div>}
    {switchError && <p className="preset-feedback" role="alert">{switchError}</p>}
    {target && <div className="preset-confirm" role="group" aria-labelledby={prompt}>
      <p id={prompt}>Switch to {target.title}? This discards {inputDraftPending && edited
        ? 'unapplied inputs and source edits' : edited ? 'source edits' : 'unapplied inputs'}.</p>
      <button type="button" className="button" onClick={() => setPending(null)}>Stay here</button>
      <button type="button" className="button" disabled={busy} onClick={() => void switchTo(target.id, true)}>Discard and switch</button>
    </div>}
  </div>
}
