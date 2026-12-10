import { useId, useState } from 'react'
import { Box, ChevronsUpDown } from 'lucide-react'
import type { Preset } from '../../api/contracts'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'

export function PresetSelector() {
  const { preset, presets, connection, connectionError, inputDraftPending, edited, loadPreset, connect } = useWorkspaceStore()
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
  return <div className="preset-selector">
    <label className="preset-picker" title={preset?.description}>
      <Box size={16} aria-hidden="true" />
      <select aria-label="Preset" value={preset?.id ?? ''} disabled={loading || !presets.length || !!target}
        onChange={(event) => {
          const id = event.target.value
          if (inputDraftPending || edited) setPending(id)
          else void loadPreset(id)
        }}>
        <option value="" disabled>{loading ? 'Loading presets…' : presets.length ? 'Select a preset' : 'No presets available'}</option>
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
    {target && <div className="preset-confirm" role="group" aria-labelledby={prompt}>
      <p id={prompt}>Switch to {target.title}? This discards {inputDraftPending && edited
        ? 'unapplied inputs and source edits' : edited ? 'source edits' : 'unapplied inputs'}.</p>
      <button type="button" className="button" onClick={() => setPending(null)}>Stay here</button>
      <button type="button" className="button" onClick={() => {
        setPending(null)
        void loadPreset(target.id)
      }}>Discard and switch</button>
    </div>}
  </div>
}
