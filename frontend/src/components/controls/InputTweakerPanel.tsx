import { useId, useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'

export function InputTweakerPanel() {
  const preset = useWorkspaceStore((state) => state.preset)
  const title = useId()
  const disclosure = <><SlidersHorizontal size={15} aria-hidden="true" /> <span id={title}>Input Lab</span>
    {!preset && <small>Awaiting preset</small>}</>

  return <details className="input-lab">
    <summary>{disclosure}</summary>
    {preset ? <PresetInputs key={preset.id} /> : <p>Load a preset to view and edit its inputs.</p>}
  </details>
}

function PresetInputs() {
  const preset = useWorkspaceStore((state) => state.preset)
  const inputs = useWorkspaceStore((state) => state.inputs)
  const replaceInputs = useWorkspaceStore((state) => state.replaceInputs)
  const resetInputs = useWorkspaceStore((state) => state.resetInputs)
  const [draft, setDraft] = useState<string | null>(null)
  return <form onSubmit={(event) => {
    event.preventDefault()
    const field = event.currentTarget.elements.namedItem('inputs')
    if (!(field instanceof HTMLTextAreaElement)) return
    try {
      const value: unknown = JSON.parse(field.value)
      if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error()
      replaceInputs(value as Record<string, unknown>)
      setDraft(null)
      field.setCustomValidity('')
    } catch {
      field.setCustomValidity('Enter a valid JSON object.')
      field.reportValidity()
    }
  }}>
    <p>{preset?.description}</p>
    <label>Preset inputs (JSON)
      <textarea name="inputs" rows={4} spellCheck={false} value={draft ?? JSON.stringify(inputs, null, 2)}
        onChange={(event) => {
          event.target.setCustomValidity('')
          setDraft(event.target.value)
        }} />
    </label>
    <div className="input-actions">
      <button className="button" type="submit" disabled={draft === null}>Apply inputs</button>
      <button className="button" type="button" onClick={(event) => {
        const field = event.currentTarget.form?.elements.namedItem('inputs')
        if (field instanceof HTMLTextAreaElement) field.setCustomValidity('')
        setDraft(null)
        resetInputs()
      }}>Reset inputs</button>
    </div>
  </form>
}
