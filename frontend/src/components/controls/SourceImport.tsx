import { useState, type FormEvent } from 'react'
import { FileCode2 } from 'lucide-react'
import { languages, type CodeFile, type Language } from '../../api/contracts'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'

type SourceFile = CodeFile & { language: Language }
const filenames: Record<Language, string> = {
  python: 'main.py', c: 'main.c', java: 'Main.java', cobol: 'main.cob', fortran: 'main.f90',
}
const examples: Record<Language, string> = {
  python: 'def square(number):\n    return number * number\n\nprint(square(4))',
  c: 'int square(int number) {\n    return number * number;\n}\n\nint main(void) {\n    return square(4);\n}',
  java: 'class Main {\n    static int square(int number) {\n        return number * number;\n    }\n}',
  cobol: '       IDENTIFICATION DIVISION.\n       PROGRAM-ID. HELLO.\n       PROCEDURE DIVISION.\n           DISPLAY "HELLO".\n           STOP RUN.',
  fortran: 'program hello\n  print *, "Hello"\nend program hello',
}
const maxSourceLength = 100_000

export function SourceImport({ available, flush, load }: {
  available: boolean; flush: () => Promise<void>; load: (file: SourceFile) => Promise<void>
}) {
  const [language, setLanguage] = useState<Language>('python')
  const [content, setContent] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)

  async function analyze(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!available || busy) return
    const details = event.currentTarget.closest('details')
    if (!content.trim() || content.length > maxSourceLength) {
      setError('Paste source code up to 100,000 characters.')
      return
    }
    setError('')
    setBusy(true)
    const before = useWorkspaceStore.getState().originalFiles
    try {
      await flush()
      const current = useWorkspaceStore.getState()
      if (before !== current.originalFiles) throw new Error('The workspace changed. Review the current source and try again.')
      if (!confirm && (current.edited || current.inputDraftPending)) {
        setConfirm(true)
        return
      }
      const task = load({ path: filenames[language], language, content })
      setContent('')
      setConfirm(false)
      if (details) details.open = false
      await task
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Source could not be loaded.')
    } finally {
      setBusy(false)
    }
  }

  return <details className="export-menu source-import">
    <summary className="button"><FileCode2 size={15} aria-hidden="true" /> Paste code</summary>
    <form className="export-options source-import-form" onSubmit={(event) => void analyze(event)}>
      <label>Source language
        <select value={language} onChange={(event) => {
          setLanguage(event.target.value as Language)
          setConfirm(false)
        }}>
          {languages.map((item) => <option value={item} key={item}>{item.toUpperCase()}</option>)}
        </select>
      </label>
      <label>Source code
        <textarea value={content} rows={10} spellCheck={false} maxLength={maxSourceLength}
          onChange={(event) => { setContent(event.target.value); setConfirm(false) }} />
      </label>
      {!content && <button className="button" type="button" disabled={busy} onClick={() => setContent(examples[language])}>Use sample code</button>}
      <button className="button" type="button" disabled={busy || !content} onClick={() => { setContent(''); setConfirm(false); setError('') }}>Clear code</button>
      {error && <p role="alert">{error}</p>}
      {confirm && <p role="status">Loading custom source discards edits and unapplied inputs in this workspace.</p>}
      {!available && <p role="status">Connect the Vector analysis service to continue.</p>}
      <button className="button" type="submit" disabled={!available || busy}>
        {confirm ? 'Discard changes and analyze' : 'Explore Code'}
      </button>
    </form>
  </details>
}
