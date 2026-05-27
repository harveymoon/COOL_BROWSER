import { useEffect } from 'react'

export interface KeyHandlers {
  /** Ctrl+Shift+N. Other window-shortcut chords are handled in the main
   * process via before-input-event so they fire from any focus state. */
  newPrivateWindow: () => void
}

export function useKeybindings(h: KeyHandlers): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      if (!mod) return
      const k = e.key.toLowerCase()
      const shift = e.shiftKey
      if (k === 'n' && shift) {
        e.preventDefault()
        h.newPrivateWindow()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [h])
}
