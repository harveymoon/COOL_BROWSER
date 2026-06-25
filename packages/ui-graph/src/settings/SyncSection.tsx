import { useCallback, useEffect, useState } from 'react'
import type { ApiClient, ApiSyncStatus } from '../api/useApi'

interface Props {
  api: ApiClient
}

/**
 * Settings → Sync. Shows this device's identity + paired peers, lets you pair a
 * new device (show a code, or enter another device's code + address), rename
 * this device, and trigger an immediate sync. All LAN-only; nothing leaves your
 * network.
 */
export function SyncSection({ api }: Props) {
  const [status, setStatus] = useState<ApiSyncStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  // Pairing — show-a-code side.
  const [pairCode, setPairCode] = useState<string | null>(null)
  // Pairing — enter-a-code side.
  const [joinHost, setJoinHost] = useState('')
  const [joinPort, setJoinPort] = useState('17745')
  const [joinCode, setJoinCode] = useState('')
  // Rename.
  const [nameDraft, setNameDraft] = useState('')

  const refresh = useCallback(async () => {
    try {
      const s = await api.syncStatus()
      setStatus(s)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [api])

  useEffect(() => {
    refresh()
    const id = window.setInterval(refresh, 3000)
    return () => window.clearInterval(id)
  }, [refresh])

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label)
    setError(null)
    try {
      await fn()
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  const showCode = () =>
    run('pairing', async () => {
      const { code } = await api.pairStart()
      setPairCode(code)
    })
  const stopShowingCode = () =>
    run('pairing', async () => {
      await api.pairCancel()
      setPairCode(null)
    })
  const join = () => {
    const port = Number(joinPort)
    if (!joinHost.trim() || !port || !/^\d{6}$/.test(joinCode.trim())) {
      setError('Enter the peer host, port, and the 6-digit code it is showing.')
      return
    }
    run('joining', async () => {
      await api.pairJoin(joinHost.trim(), port, joinCode.trim())
      setJoinHost('')
      setJoinCode('')
    })
  }
  const rename = () => {
    if (!nameDraft.trim()) return
    run('renaming', async () => {
      await api.setDeviceName(nameDraft.trim())
      setNameDraft('')
    })
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Muted>
        Keep your browsing graph, settings, and userscripts in sync across your devices over the
        local network — no cloud, no account. Devices reconcile whenever they're on the same
        network; changes merge conflict-free (CRDT), so editing on several devices at once is safe.
      </Muted>

      {error && (
        <div
          style={{
            padding: '8px 12px',
            background: '#3a1a22',
            border: '1px solid #ff7c8a',
            borderRadius: 6,
            color: '#ff9aab',
            fontSize: 12,
          }}
        >
          {error}
        </div>
      )}

      {/* This device */}
      <div>
        <SectionLabel>This device</SectionLabel>
        <div
          style={{
            background: 'var(--cool-surface, #141422)',
            border: '1px solid var(--cool-border, #20203a)',
            borderRadius: 6,
            padding: '10px 12px',
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 10,
            fontSize: 12,
            color: 'var(--cool-text-muted, #a0a0c0)',
          }}
        >
          <StatRow label="Name" value={status?.deviceName ?? '—'} />
          <StatRow label="Site id" value={status ? status.siteId.slice(0, 12) + '…' : '—'} />
          <StatRow label="Schema" value={status?.schemaVersion ?? '—'} />
          <StatRow label="Clock" value={status ? String(status.dbVersion) : '—'} />
        </div>
        <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
          <input
            placeholder="Rename this device…"
            value={nameDraft}
            onChange={(e) => setNameDraft(e.target.value)}
            style={inputStyle}
          />
          <button onClick={rename} disabled={busy != null || !nameDraft.trim()} style={btnStyle}>
            Rename
          </button>
          <button
            onClick={() => run('syncing', () => api.syncNow())}
            disabled={busy != null}
            style={btnStyle}
          >
            {busy === 'syncing' ? 'Syncing…' : 'Sync now'}
          </button>
        </div>
      </div>

      {/* Paired devices */}
      <div>
        <SectionLabel>Paired devices ({status?.peers.length ?? 0})</SectionLabel>
        {status && status.peers.length === 0 && (
          <Muted>No paired devices yet. Pair one below.</Muted>
        )}
        {status?.peers.map((p) => (
          <div
            key={p.siteId}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              background: 'var(--cool-surface, #141422)',
              border: '1px solid var(--cool-border, #20203a)',
              borderRadius: 6,
              padding: '8px 12px',
              marginBottom: 6,
              fontSize: 12,
            }}
          >
            <div>
              <div style={{ color: '#fff' }}>{p.name}</div>
              <div style={{ color: 'var(--cool-text-dim, #7a7a99)' }}>
                {p.address ?? 'address unknown'}
                {p.lastSeen
                  ? ` · last sync ${new Date(p.lastSeen).toLocaleTimeString()}`
                  : ' · never synced'}
              </div>
            </div>
            <button
              onClick={() => run('removing', () => api.removePeer(p.siteId))}
              disabled={busy != null}
              style={{ ...btnStyle, borderColor: '#ff7c8a', color: '#ff9aab' }}
            >
              Unpair
            </button>
          </div>
        ))}
      </div>

      {/* Pair a new device */}
      <div>
        <SectionLabel>Pair a new device</SectionLabel>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          {/* Show a code */}
          <div style={cardStyle}>
            <div style={{ color: '#fff', fontSize: 13, marginBottom: 6 }}>Show a code</div>
            <Muted>On THIS device, then enter the code on the other one.</Muted>
            {pairCode ? (
              <>
                <div
                  style={{
                    fontSize: 32,
                    letterSpacing: 6,
                    textAlign: 'center',
                    color: 'var(--cool-accent, #7c7cff)',
                    margin: '10px 0',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {pairCode}
                </div>
                <button onClick={stopShowingCode} disabled={busy != null} style={btnStyle}>
                  Cancel
                </button>
              </>
            ) : (
              <button
                onClick={showCode}
                disabled={busy != null}
                style={{ ...btnStyle, marginTop: 8 }}
              >
                Show pairing code
              </button>
            )}
          </div>

          {/* Enter a code */}
          <div style={cardStyle}>
            <div style={{ color: '#fff', fontSize: 13, marginBottom: 6 }}>Enter a code</div>
            <Muted>Connect to a device that is showing a code.</Muted>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
              <input
                placeholder="Peer host or IP (e.g. 192.168.1.5)"
                value={joinHost}
                onChange={(e) => setJoinHost(e.target.value)}
                style={inputStyle}
              />
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  placeholder="Port"
                  value={joinPort}
                  onChange={(e) => setJoinPort(e.target.value)}
                  style={{ ...inputStyle, width: 80 }}
                />
                <input
                  placeholder="6-digit code"
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value)}
                  style={{ ...inputStyle, flex: 1 }}
                />
              </div>
              <button onClick={join} disabled={busy != null} style={btnStyle}>
                {busy === 'joining' ? 'Pairing…' : 'Pair'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

const inputStyle: React.CSSProperties = {
  background: 'var(--cool-bg, #0e0e1a)',
  border: '1px solid var(--cool-border, #20203a)',
  borderRadius: 6,
  color: 'var(--cool-text, #e0e0f0)',
  fontSize: 12,
  padding: '6px 8px',
  flex: 1,
}

const btnStyle: React.CSSProperties = {
  background: 'var(--cool-surface, #141422)',
  border: '1px solid var(--cool-border, #20203a)',
  borderRadius: 6,
  color: 'var(--cool-text, #e0e0f0)',
  fontSize: 12,
  padding: '6px 12px',
  cursor: 'pointer',
}

const cardStyle: React.CSSProperties = {
  background: 'var(--cool-surface, #141422)',
  border: '1px solid var(--cool-border, #20203a)',
  borderRadius: 6,
  padding: '10px 12px',
}

function Muted({ children }: { children: React.ReactNode }) {
  return <div style={{ color: 'var(--cool-text-dim, #7a7a99)', fontSize: 12 }}>{children}</div>
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <h3
      style={{
        fontSize: 11,
        fontWeight: 700,
        color: 'var(--cool-text-dim, #7a7a99)',
        textTransform: 'uppercase',
        letterSpacing: 0.8,
        margin: '0 0 8px',
      }}
    >
      {children}
    </h3>
  )
}

function StatRow({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
      <span>{label}</span>
      <span style={{ color: 'var(--cool-text, #e0e0f0)' }}>{value}</span>
    </div>
  )
}
