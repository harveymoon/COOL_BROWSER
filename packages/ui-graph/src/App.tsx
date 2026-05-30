import { useEffect, useState } from 'react'
import { GraphView } from './graph/GraphView'
import { LensPicker } from './graph/LensPicker'
import { ALL_LENSES, type Lens, DEFAULT_LENS } from './graph/lens'
import { useApi } from './api/useApi'
import { useAccent } from './hooks/useAccent'
import { SettingsView } from './settings/SettingsView'

type Route = 'graph' | 'settings'

function parseRoute(hash: string): Route {
  return hash === '#/settings' ? 'settings' : 'graph'
}

const initialParams = new URLSearchParams(location.search)

// Overlay mode is set by the chrome UI when the URL bar pops the graph as a
// dropdown — render compact (no header, no settings gear, no filter bar) so
// every pixel is the graph.
const overlayMode = initialParams.get('overlay') === '1'

// Embedded mode: graph is hosted inside the chrome's full-window overlay
// panel. The chrome toolbar owns the lens picker + close button, so we hide
// our internal header. Otherwise the graph runs in full Constellation mode.
const embeddedMode = initialParams.get('embedded') === '1'

function lensFromParam(): Lens {
  const v = initialParams.get('lens')
  if (v && ALL_LENSES.some((l) => l.id === v)) return v as Lens
  return DEFAULT_LENS
}

export function App() {
  const [lens, setLens] = useState<Lens>(lensFromParam)
  const api = useApi()
  useAccent(api)
  const [status, setStatus] = useState<string>('connecting…')
  const [route, setRoute] = useState<Route>(parseRoute(location.hash))

  // In embedded mode, chrome's consolidated toolbar drives the lens. Listen
  // for `cool:lens` updates pushed from the parent window.
  useEffect(() => {
    if (!embeddedMode) return
    const onMessage = (e: MessageEvent) => {
      const d = e.data
      if (!d || typeof d !== 'object') return
      if (d.type === 'cool:lens' && typeof d.lens === 'string') {
        if (ALL_LENSES.some((l) => l.id === d.lens)) setLens(d.lens as Lens)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  useEffect(() => {
    const onHash = () => setRoute(parseRoute(location.hash))
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    api
      .status()
      .then((s) => setStatus(`ok · ${s.counts.pages} pages · ${s.counts.visits} visits`))
      .catch((e: Error) => setStatus(`api error: ${e.message}`))
  }, [api])

  if (overlayMode) {
    return (
      <div style={{ height: '100%', position: 'relative', background: 'var(--cool-bg, #0d0d14)' }}>
        <GraphView lens={lens} api={api} overlay />
      </div>
    )
  }

  if (embeddedMode) {
    // Same full-canvas treatment as overlayMode but in full Constellation
    // (not bunch) mode — chrome's toolbar surrounds us with brand + lens
    // picker + close button, so we don't render our own header here.
    // Respects the hash route, so the chrome's gear button can open this
    // iframe directly into Settings via `&hash=#/settings`.
    return (
      <div style={{ height: '100%', position: 'relative', background: 'var(--cool-bg, #0d0d14)' }}>
        {route === 'settings' ? <SettingsView api={api} /> : <GraphView lens={lens} api={api} />}
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          padding: '0.4rem 1rem',
          background: 'var(--cool-surface, #141422)',
          borderBottom: '1px solid var(--cool-border, #20203a)',
          gap: '1rem',
          fontSize: 13,
        }}
      >
        <a
          href="#"
          onClick={(e) => {
            e.preventDefault()
            location.hash = ''
          }}
          style={{ fontWeight: 600, color: 'var(--cool-text, #d8d8e6)', textDecoration: 'none' }}
        >
          cool
        </a>
        {route === 'graph' && <LensPicker active={lens} onChange={setLens} />}
        <span style={{ flex: 1 }} />
        <span style={{ color: 'var(--cool-text-dim, #7a7a99)', fontSize: 11 }}>{status}</span>
        <a
          href={route === 'settings' ? '#' : '#/settings'}
          title={route === 'settings' ? 'Back to graph' : 'Settings'}
          onClick={(e) => {
            e.preventDefault()
            location.hash = route === 'settings' ? '' : '/settings'
          }}
          style={{
            color:
              route === 'settings'
                ? 'var(--cool-accent, #9d7cff)'
                : 'var(--cool-text-muted, #a0a0c0)',
            textDecoration: 'none',
            fontSize: 16,
            padding: '2px 6px',
          }}
        >
          ⚙
        </a>
      </header>
      <main style={{ flex: 1, position: 'relative' }}>
        {route === 'settings' ? <SettingsView api={api} /> : <GraphView lens={lens} api={api} />}
      </main>
    </div>
  )
}
