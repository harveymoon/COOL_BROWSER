import { useCallback, useEffect, useState } from 'react'
import type { ApiClient, ApiDiscoveredPeer, ApiSyncStatus } from '../api/useApi'

interface Props {
  api: ApiClient
}

/**
 * Settings → Sync. Three sections:
 *   1. This device — name (auto-set to OS hostname; click pencil to override) +
 *      site id / schema / clock, plus Sync now.
 *   2. Paired devices — list of trusted peers with Unpair.
 *   3. Pair a new device — left card shows a 6-digit code; right card lists
 *      mDNS-discovered devices on the LAN so you can pair without typing IPs.
 *      A collapsible "Manual" fallback keeps the old host/port flow available
 *      for cross-subnet pairing.
 */
export function SyncSection({ api }: Props) {
  const [status, setStatus] = useState<ApiSyncStatus | null>(null)
  const [discovered, setDiscovered] = useState<ApiDiscoveredPeer[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const [pairCode, setPairCode] = useState<string | null>(null)
  const [pickerSiteId, setPickerSiteId] = useState<string | null>(null)
  const [pickerCode, setPickerCode] = useState('')

  const [manualOpen, setManualOpen] = useState(false)
  const [joinHost, setJoinHost] = useState('')
  const [joinPort, setJoinPort] = useState('17745')
  const [joinCode, setJoinCode] = useState('')

  const [editingName, setEditingName] = useState(false)
  const [nameDraft, setNameDraft] = useState('')

  const refresh = useCallback(async () => {
    try {
      const [s, d] = await Promise.all([api.syncStatus(), api.pairDiscover().catch(() => [])])
      setStatus(s)
      setDiscovered(d)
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

  const pairPicked = (peer: ApiDiscoveredPeer) => {
    const code = pickerCode.trim()
    if (!/^\d{6}$/.test(code)) {
      setError(`Enter the 6-digit code shown on ${peer.name}.`)
      return
    }
    run('joining', async () => {
      await api.pairJoin(peer.host, peer.port, code)
      setPickerSiteId(null)
      setPickerCode('')
    })
  }
  const pairManual = () => {
    const port = Number(joinPort)
    if (!joinHost.trim() || !port || !/^\d{6}$/.test(joinCode.trim())) {
      setError('Enter peer host, port, and the 6-digit code it is showing.')
      return
    }
    run('joining', async () => {
      await api.pairJoin(joinHost.trim(), port, joinCode.trim())
      setJoinHost('')
      setJoinCode('')
    })
  }

  const startEditName = () => {
    setEditingName(true)
    setNameDraft(status?.deviceName ?? '')
  }
  const cancelEditName = () => {
    setEditingName(false)
    setNameDraft('')
  }
  const saveName = () => {
    const name = nameDraft.trim()
    if (!name || name === status?.deviceName) {
      cancelEditName()
      return
    }
    run('renaming', async () => {
      await api.setDeviceName(name)
      setEditingName(false)
      setNameDraft('')
    })
  }

  // Discovered devices to actually show in the picker: skip already-paired ones
  // (they're in the "Paired devices" section above), and skip self if it ever
  // appears (the SyncManager filter should prevent this, but defense in depth).
  const pickable = discovered.filter((d) => !d.paired && d.siteId !== status?.siteId)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Muted>
        Keep your browsing graph, settings, and userscripts in sync across your devices over the
        local network -- no cloud, no account. Devices reconcile whenever they're on the same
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
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <span>Name</span>
            {editingName ? (
              <span style={{ display: 'flex', gap: 4 }}>
                <input
                  autoFocus
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') saveName()
                    else if (e.key === 'Escape') cancelEditName()
                  }}
                  style={{ ...inputStyle, padding: '2px 6px', width: 130 }}
                />
                <button
                  onClick={saveName}
                  disabled={busy != null}
                  style={{ ...btnStyle, padding: '2px 8px' }}
                  title="Save"
                >
                  ✓
                </button>
                <button
                  onClick={cancelEditName}
                  disabled={busy != null}
                  style={{ ...btnStyle, padding: '2px 8px' }}
                  title="Cancel"
                >
                  ✕
                </button>
              </span>
            ) : (
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ color: 'var(--cool-text, #e0e0f0)' }}>
                  {status?.deviceName ?? '-'}
                </span>
                <button
                  onClick={startEditName}
                  disabled={busy != null || !status}
                  style={{
                    ...btnStyle,
                    padding: '0 6px',
                    fontSize: 10,
                    color: 'var(--cool-text-dim, #7a7a99)',
                  }}
                  title="Rename this device"
                >
                  ✎
                </button>
              </span>
            )}
          </div>
          <StatRow label="Site id" value={status ? status.siteId.slice(0, 12) + '…' : '-'} />
          <StatRow label="Schema" value={status?.schemaVersion ?? '-'} />
          <StatRow label="Clock" value={status ? String(status.dbVersion) : '-'} />
        </div>
        <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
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
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                onClick={() =>
                  run('resetting', async () => {
                    await api.resetPeerSync(p.siteId)
                    // Immediately trigger a fresh sync so the user sees the
                    // result instead of waiting for the next 30s tick.
                    await api.syncNow()
                  })
                }
                disabled={busy != null}
                style={btnStyle}
                title="Re-pull everything from this peer (clears sync watermark, then triggers sync)"
              >
                {busy === 'resetting' ? 'Re-fetching…' : 'Re-fetch all'}
              </button>
              <button
                onClick={() => run('removing', () => api.removePeer(p.siteId))}
                disabled={busy != null}
                style={{ ...btnStyle, borderColor: '#ff7c8a', color: '#ff9aab' }}
              >
                Unpair
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Pair a new device */}
      <div>
        <SectionLabel>Pair a new device</SectionLabel>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          {/* Show a code (left) */}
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

          {/* Pick a discovered device (right) */}
          <div style={cardStyle}>
            <div style={{ color: '#fff', fontSize: 13, marginBottom: 6 }}>Discovered nearby</div>
            <Muted>Pick a device showing a code on its screen.</Muted>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
              {pickable.length === 0 && (
                <div
                  style={{
                    color: 'var(--cool-text-dim, #7a7a99)',
                    fontSize: 12,
                    padding: '8px 0',
                    fontStyle: 'italic',
                  }}
                >
                  Searching for cool devices on this network...
                </div>
              )}
              {pickable.map((d) => (
                <div
                  key={d.siteId}
                  style={{
                    border: '1px solid var(--cool-border, #20203a)',
                    borderRadius: 6,
                    padding: '8px 10px',
                    background: 'var(--cool-bg, #0e0e1a)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <div>
                      <div style={{ color: '#fff', fontSize: 12 }}>{d.name}</div>
                      <div style={{ color: 'var(--cool-text-dim, #7a7a99)', fontSize: 11 }}>
                        {d.host}:{d.port}
                      </div>
                    </div>
                    {pickerSiteId === d.siteId ? (
                      <button
                        onClick={() => {
                          setPickerSiteId(null)
                          setPickerCode('')
                        }}
                        disabled={busy != null}
                        style={btnStyle}
                      >
                        Cancel
                      </button>
                    ) : (
                      <button
                        onClick={() => {
                          setPickerSiteId(d.siteId)
                          setPickerCode('')
                        }}
                        disabled={busy != null}
                        style={btnStyle}
                      >
                        Pair
                      </button>
                    )}
                  </div>
                  {pickerSiteId === d.siteId && (
                    <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                      <input
                        autoFocus
                        placeholder="6-digit code"
                        value={pickerCode}
                        onChange={(e) => setPickerCode(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') pairPicked(d)
                        }}
                        style={{ ...inputStyle, flex: 1, letterSpacing: 4 }}
                      />
                      <button
                        onClick={() => pairPicked(d)}
                        disabled={busy != null}
                        style={btnStyle}
                      >
                        {busy === 'joining' ? 'Pairing…' : 'Pair'}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Manual host/port fallback for cross-subnet cases mDNS can't reach. */}
        <div style={{ marginTop: 10 }}>
          <button
            onClick={() => setManualOpen((v) => !v)}
            style={{
              ...btnStyle,
              fontSize: 11,
              color: 'var(--cool-text-dim, #7a7a99)',
              padding: '4px 8px',
            }}
          >
            {manualOpen ? '▾' : '▸'} Pair by IP (manual fallback)
          </button>
          {manualOpen && (
            <div style={{ ...cardStyle, marginTop: 6 }}>
              <Muted>
                Use when the other device isn't showing up above (different subnet, VPN, etc.).
              </Muted>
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
                <button onClick={pairManual} disabled={busy != null} style={btnStyle}>
                  {busy === 'joining' ? 'Pairing…' : 'Pair'}
                </button>
              </div>
            </div>
          )}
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
