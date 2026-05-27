import { useEffect, useState } from 'react'
import { tokens } from '../styles/tokens'

declare const chrome: any

/**
 * Linux-only window controls (Windows + macOS get system-rendered overlay).
 * Mirrors the original webui.js behavior — added here in React form.
 */
export function WindowControls() {
  const [show, setShow] = useState(false)

  useEffect(() => {
    const platform = (navigator as any).userAgentData?.platform?.toLowerCase() ?? ''
    setShow(platform === 'linux')
  }, [])

  if (!show) return null

  return (
    <div style={{ display: 'flex' }}>
      <Control
        title="Minimize"
        onClick={() =>
          chrome.windows.get(chrome.windows.WINDOW_ID_CURRENT, (w: any) =>
            chrome.windows.update(w.id, {
              state: w.state === 'minimized' ? 'normal' : 'minimized',
            }),
          )
        }
      >
        🗕
      </Control>
      <Control
        title="Maximize"
        onClick={() =>
          chrome.windows.get(chrome.windows.WINDOW_ID_CURRENT, (w: any) =>
            chrome.windows.update(w.id, {
              state: w.state === 'maximized' ? 'normal' : 'maximized',
            }),
          )
        }
      >
        🗖
      </Control>
      <Control title="Close" onClick={() => chrome.windows.remove()}>
        🗙
      </Control>
    </div>
  )
}

function Control({
  onClick,
  title,
  children,
}: {
  onClick: () => void
  title: string
  children: React.ReactNode
}) {
  return (
    <button
      onClick={onClick}
      title={title}
      style={{
        width: 40,
        height: '100%',
        color: tokens.text,
      }}
      onMouseEnter={(e) => (e.currentTarget.style.background = tokens.hover)}
      onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
    >
      {children}
    </button>
  )
}
