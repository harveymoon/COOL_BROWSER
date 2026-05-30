import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { ApiAdBlockStats, ApiClient, ApiSettings } from '../api/useApi'

interface Props {
  api: ApiClient
}

/**
 * Settings → Ad block. Master toggle (on by default), allowlist of
 * hostnames where blocking is suppressed, and a stats panel showing
 * lifetime + session block counts and the top blocked tracker domains.
 */
export function AdBlockSection({ api }: Props) {
  const [settings, setSettings] = useState<ApiSettings | null>(null)
  const [stats, setStats] = useState<ApiAdBlockStats | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [newHost, setNewHost] = useState('')

  const reload = useCallback(async () => {
    try {
      const [s, st] = await Promise.all([
        api.getSettings(),
        api.adBlockStats().catch(
          () =>
            ({
              enabled: false,
              lifetimeBlocked: 0,
              sessionBlocked: 0,
              since: 0,
              topDomains: [],
            }) as ApiAdBlockStats,
        ),
      ])
      setSettings(s)
      setStats(st)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [api])

  useEffect(() => {
    reload()
  }, [reload])

  // Live-poll stats while open so the user sees the lifetime + session
  // counters tick up as they browse.
  useEffect(() => {
    const id = window.setInterval(() => {
      api
        .adBlockStats()
        .then(setStats)
        .catch(() => {})
    }, 3000)
    return () => window.clearInterval(id)
  }, [api])

  const update = async (patch: Partial<ApiSettings>) => {
    try {
      const next = await api.updateSettings(patch)
      setSettings(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  if (!settings || !stats) return <Muted>Loading…</Muted>

  const enabled = settings.ad_block_enabled === '1'
  const allowlist = settings.ad_block_allowlist
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  const toggle = () => update({ ad_block_enabled: enabled ? '0' : '1' })

  const addHost = (e: FormEvent) => {
    e.preventDefault()
    const v = newHost.trim().toLowerCase()
    if (!v) return
    if (allowlist.includes(v)) {
      setNewHost('')
      return
    }
    update({ ad_block_allowlist: [...allowlist, v].join(',') })
    setNewHost('')
  }

  const removeHost = (host: string) => {
    update({ ad_block_allowlist: allowlist.filter((h) => h !== host).join(',') })
  }

  return (
    <>
      {error && (
        <div
          style={{
            padding: '8px 12px',
            background: '#3a1a22',
            border: '1px solid #ff7c8a',
            borderRadius: 6,
            color: '#ff9aab',
            fontSize: 12,
            marginBottom: 12,
          }}
        >
          {error}
        </div>
      )}

      <label
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          cursor: 'pointer',
          marginBottom: 8,
        }}
      >
        <input type="checkbox" checked={enabled} onChange={toggle} />
        <span style={{ fontSize: 13, color: 'var(--cool-text, #d8d8e6)', fontWeight: 600 }}>
          Enable built-in ad blocker
        </span>
      </label>
      <Muted>
        Uses EasyList + EasyPrivacy via{' '}
        <code style={{ background: '#1c1c33', padding: '0 4px', borderRadius: 3 }}>
          @ghostery/adblocker-electron
        </code>
        . Blocks network requests AND injects cosmetic CSS to hide ad containers — comprehensive
        ad/tracker suppression without a separate extension. Filter lists cache to disk; updates on
        next launch when the cache expires.
      </Muted>

      <label
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          cursor: enabled ? 'pointer' : 'not-allowed',
          marginTop: 14,
          marginBottom: 4,
          opacity: enabled ? 1 : 0.5,
        }}
      >
        <input
          type="checkbox"
          checked={settings.cookie_banner_killer === '1'}
          disabled={!enabled}
          onChange={() =>
            update({
              cookie_banner_killer: settings.cookie_banner_killer === '1' ? '0' : '1',
            })
          }
        />
        <span style={{ fontSize: 13, color: 'var(--cool-text, #d8d8e6)', fontWeight: 600 }}>
          Kill cookie consent banners
        </span>
      </label>
      <Muted>
        Adds the "I don't care about cookies" + Fanboy Cookiemonster filter lists so EU-style cookie
        banners disappear automatically — no more clicking "Accept" 30 times a day. Engine rebuilds
        when you toggle this; takes a moment to take effect.
      </Muted>

      <SectionLabel>Stats</SectionLabel>
      <div style={statsGrid}>
        <Stat label="Lifetime blocked" value={stats.lifetimeBlocked.toLocaleString()} />
        <Stat label="This session" value={stats.sessionBlocked.toLocaleString()} />
        <Stat label="Status" value={stats.enabled ? '◉ Active' : '◌ Off'} />
        <Stat
          label="Since"
          value={stats.since > 0 ? new Date(stats.since).toLocaleDateString() : '—'}
        />
      </div>

      {stats.topDomains.length > 0 && (
        <>
          <SectionLabel>Top blocked (this session)</SectionLabel>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {stats.topDomains.map((d) => (
              <li
                key={d.host}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '5px 0',
                  borderBottom: '1px solid var(--cool-border, #20203a)',
                  fontSize: 12,
                }}
              >
                <code
                  style={{
                    flex: 1,
                    color: 'var(--cool-text, #d8d8e6)',
                    fontFamily: 'Consolas, "Courier New", monospace',
                  }}
                >
                  {d.host}
                </code>
                <span style={{ color: 'var(--cool-text-dim, #7a7a99)', fontSize: 11 }}>
                  {d.count.toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      <SectionLabel>Allowlist</SectionLabel>
      <Muted>
        Hostnames listed here have blocking suppressed entirely — useful for sites whose layout
        depends on ad iframes (some news outlets, e-commerce checkout flows) or sites where you want
        to support the operator. Matches as suffix, so adding{' '}
        <code style={{ background: '#1c1c33', padding: '0 4px', borderRadius: 3 }}>
          example.com
        </code>{' '}
        also frees{' '}
        <code style={{ background: '#1c1c33', padding: '0 4px', borderRadius: 3 }}>
          ads.example.com
        </code>
        .
      </Muted>
      <form onSubmit={addHost} style={{ marginTop: 10, display: 'flex', gap: 6 }}>
        <input
          value={newHost}
          onChange={(e) => setNewHost(e.target.value)}
          placeholder="e.g. example.com"
          spellCheck={false}
          disabled={!enabled}
          style={{
            flex: 1,
            padding: '6px 10px',
            background: 'var(--cool-bg, #0d0d14)',
            color: 'var(--cool-text, #d8d8e6)',
            border: '1px solid var(--cool-border-strong, #2c2c52)',
            borderRadius: 6,
            fontSize: 12,
            outline: 'none',
            opacity: enabled ? 1 : 0.5,
          }}
        />
        <button
          type="submit"
          disabled={!enabled || !newHost.trim()}
          style={{
            padding: '6px 14px',
            background: 'var(--cool-accent, #7c7cff)',
            color: '#fff',
            border: 'none',
            borderRadius: 6,
            fontSize: 12,
            fontWeight: 600,
            cursor: enabled && newHost.trim() ? 'pointer' : 'not-allowed',
            opacity: enabled && newHost.trim() ? 1 : 0.5,
          }}
        >
          Add
        </button>
      </form>
      <ul style={{ listStyle: 'none', padding: 0, margin: '12px 0 0' }}>
        {allowlist.length === 0 && <Muted>No sites allowlisted — every site is blocked.</Muted>}
        {allowlist.map((host) => (
          <li
            key={host}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '6px 0',
              borderBottom: '1px solid var(--cool-border, #20203a)',
            }}
          >
            <code
              style={{
                flex: 1,
                fontSize: 12,
                fontFamily: 'Consolas, "Courier New", monospace',
                color: 'var(--cool-text, #d8d8e6)',
              }}
            >
              {host}
            </code>
            <button
              onClick={() => removeHost(host)}
              style={{
                padding: '3px 8px',
                background: 'transparent',
                border: '1px solid var(--cool-border-strong, #2c2c52)',
                borderRadius: 4,
                color: '#ff9aab',
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
    </>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div
      style={{
        padding: '10px 12px',
        background: 'var(--cool-surface, #141422)',
        border: '1px solid var(--cool-border, #20203a)',
        borderRadius: 6,
      }}
    >
      <div
        style={{
          fontSize: 10,
          fontWeight: 600,
          color: 'var(--cool-text-dim, #7a7a99)',
          textTransform: 'uppercase',
          letterSpacing: 0.5,
        }}
      >
        {label}
      </div>
      <div style={{ fontSize: 16, color: '#fff', marginTop: 2 }}>{value}</div>
    </div>
  )
}

function Muted({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        color: 'var(--cool-text-dim, #7a7a99)',
        fontSize: 12,
        lineHeight: 1.5,
        marginTop: 4,
      }}
    >
      {children}
    </div>
  )
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        fontSize: 10,
        fontWeight: 700,
        color: 'var(--cool-text-dim, #7a7a99)',
        textTransform: 'uppercase',
        letterSpacing: 0.7,
        marginTop: 20,
        marginBottom: 8,
      }}
    >
      {children}
    </div>
  )
}

const statsGrid: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
  gap: 8,
}
