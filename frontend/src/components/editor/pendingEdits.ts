/**
 * Registry of mounted editors that hold debounced (not yet propagated) drafts.
 *
 * Workspace code that is about to act on the source — Run Sandbox, export, preset
 * switch — can call `flushPendingEdits()` first so it never acts on stale content.
 * It is also re-exported from CodeEditorPanel.tsx, so App.tsx can reach it through the
 * existing `import.meta.glob('./components/{editor,ai,hardware}/*.tsx')` slot without a
 * hard import:  modules['./components/editor/CodeEditorPanel.tsx']?.flushPendingEdits?.()
 */

type Flusher = () => number

const flushers = new Set<Flusher>()

export function registerPendingEditFlusher(flusher: Flusher): () => void {
  flushers.add(flusher)
  return () => { flushers.delete(flusher) }
}

/**
 * Synchronously push every pending editor draft into the workspace via onEditCode.
 * Drafts whose file changed underneath them (preset switch, reload, revert) are discarded,
 * never applied. Returns the number of files flushed; 0 means nothing was pending.
 */
export function flushPendingEdits(): number {
  let flushed = 0
  for (const flush of [...flushers]) flushed += flush()
  return flushed
}
