import { useRef, type KeyboardEvent } from 'react'
import type { CodeFile } from '../../../../contracts/types'
import { languageBadge, samePath } from './editorSync'

export interface FileTabBarProps {
  files: CodeFile[]
  activeFile: string | null
  dirtyPaths?: ReadonlySet<string>
  onSelect: (path: string) => void
}

/** Multi-file tab strip (WAI-ARIA tabs pattern: arrows / Home / End move focus + selection). */
export function FileTabBar({ files, activeFile, dirtyPaths, onSelect }: FileTabBarProps) {
  const refs = useRef<Array<HTMLButtonElement | null>>([])
  if (files.length === 0) return null

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = files.length - 1
    const next = { ArrowLeft: index === 0 ? last : index - 1, ArrowRight: index === last ? 0 : index + 1,
      Home: 0, End: last }[event.key]
    if (next === undefined) return
    event.preventDefault()
    const file = files[next]
    if (!file) return
    onSelect(file.path)
    refs.current[next]?.focus()
  }

  return (
    <div role="tablist" aria-label="Source files"
      className="flex shrink-0 overflow-x-auto border-b border-[var(--line)] bg-[var(--canvas)]">
      {files.map((file, index) => {
        const active = samePath(file.path, activeFile)
        const dirty = dirtyPaths?.has(file.path) ?? false
        return (
          <button key={file.path} type="button" role="tab" aria-selected={active} tabIndex={active ? 0 : -1}
            ref={(el) => { refs.current[index] = el }}
            title={file.path + (dirty ? ' (edited)' : '')}
            onClick={() => onSelect(file.path)} onKeyDown={(event) => onKeyDown(event, index)}
            className={'flex shrink-0 items-center gap-1.5 border-r border-[var(--line)] px-3 py-1.5 font-mono text-[11px] ' +
              (active ? 'bg-[var(--panel)] text-[var(--text)] shadow-[inset_0_-2px_0_var(--execution)]'
                : 'text-[var(--muted)] hover:text-[var(--text)]')}>
            <span className="rounded bg-[var(--surface)] px-1 text-[9px] font-semibold tracking-wide text-[var(--execution)]">
              {languageBadge(file)}
            </span>
            <span>{file.path}</span>
            {dirty && <span aria-label="edited" className="h-1.5 w-1.5 rounded-full bg-[var(--warning)]" />}
          </button>
        )
      })}
    </div>
  )
}

export default FileTabBar
