import { useEffect, useRef } from 'react'
import { EditorState } from '@codemirror/state'
import { EditorView, keymap, lineNumbers, highlightActiveLine } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { bracketMatching, defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { javascript } from '@codemirror/lang-javascript'

interface Props {
  initial: string
  onSave: (source: string) => void
  /**
   * If provided, the editor swaps its contents to `external` whenever it
   * changes — used when the watched file is edited externally. We only do
   * this if the editor isn't dirty (user wasn't mid-edit), to avoid
   * clobbering local work.
   */
  external?: string
}

/**
 * CodeMirror 6 editor for a userscript. Ctrl+S → onSave with current text.
 * Theme tokens (background, borders) intentionally use the same CSS vars
 * as the rest of the chrome so the Appearance picker drives this too.
 */
export function UserscriptEditor({ initial, onSave, external }: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const dirtyRef = useRef(false)
  const initialRef = useRef(initial)

  useEffect(() => {
    if (!hostRef.current) return
    const state = EditorState.create({
      doc: initialRef.current,
      extensions: [
        lineNumbers(),
        history(),
        bracketMatching(),
        highlightActiveLine(),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        javascript(),
        keymap.of([
          {
            key: 'Mod-s',
            preventDefault: true,
            run: (view) => {
              dirtyRef.current = false
              onSave(view.state.doc.toString())
              return true
            },
          },
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) dirtyRef.current = true
        }),
        EditorView.theme({
          '&': {
            height: '100%',
            background: 'var(--cool-bg, #0d0d14)',
            color: 'var(--cool-text, #d8d8e6)',
            fontSize: '12.5px',
            fontFamily: 'Consolas, "Courier New", monospace',
          },
          '.cm-scroller': { overflow: 'auto' },
          '.cm-gutters': {
            background: 'var(--cool-surface-muted, #0f0f1a)',
            border: 'none',
            color: 'var(--cool-text-dim, #7a7a99)',
          },
          '.cm-activeLine': { backgroundColor: 'var(--cool-hover, #1c1c33)' },
          '.cm-activeLineGutter': { backgroundColor: 'var(--cool-hover, #1c1c33)' },
          '.cm-cursor': { borderLeftColor: 'var(--cool-accent, #7c7cff)' },
          '.cm-content': { caretColor: 'var(--cool-accent, #7c7cff)' },
          '.cm-selectionBackground, ::selection': {
            background: 'var(--cool-active, #26264d) !important',
          },
        }),
      ],
    })
    const view = new EditorView({ state, parent: hostRef.current })
    viewRef.current = view
    return () => {
      view.destroy()
      viewRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Apply external updates (e.g. file changed in VS Code → WS event)
  // without clobbering an unsaved edit.
  useEffect(() => {
    if (external == null) return
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current === external) return
    if (dirtyRef.current) return // user is editing; let them save first
    view.dispatch({
      changes: { from: 0, to: current.length, insert: external },
    })
  }, [external])

  return (
    <div
      ref={hostRef}
      style={{
        height: 360,
        border: '1px solid var(--cool-border, #20203a)',
        borderRadius: 6,
        overflow: 'hidden',
      }}
    />
  )
}
