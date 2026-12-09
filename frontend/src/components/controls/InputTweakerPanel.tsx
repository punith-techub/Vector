import { useId } from 'react'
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
  const running = useWorkspaceStore((state) => state.running)
  return <form onSubmit={(event) => {
    event.preventDefault()
    const field = event.currentTarget.elements.namedItem('inputs')
    if (!(field instanceof HTMLTextAreaElement)) return
    try {
      const value: unknown = JSON.parse(field.value)
      if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error()
      useWorkspaceStore.setState({ inputs: value as Record<string, unknown>, error: null })
      field.setCustomValidity('')
    } catch {
      field.setCustomValidity('Enter a valid JSON object.')
      field.reportValidity()
    }
  }}>
    <p>{preset?.description}</p>
    <label>Preset inputs (JSON)
      <textarea name="inputs" rows={4} spellCheck={false} defaultValue={JSON.stringify(inputs, null, 2)}
        onChange={(event) => event.target.setCustomValidity('')} />
    </label>
    <button className="button" type="submit" disabled={running}>Apply inputs</button>
  </form>
}
