import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { ApiClient, ApiSettings } from '../api/useApi'

interface Props {
  api: ApiClient
}

// Mirror of canonical.ts. Kept here verbatim instead of fetched so the
// section renders instantly + works offline; the cost is updating two
// places when a builtin is added. Worth it for a short list.
const BUILTIN_COLLAPSE_HOSTS: ReadonlyArray<string> = ['calendar.google.com', 'accounts.google.com']

// Built-in per-host tracking-param rules (DOMAIN_TRACKING_PARAMS in
// canonical.ts). View-only here; they're small and rarely change.
const BUILTIN_HOST_PARAMS: ReadonlyArray<{ host: string; params: string[] }> = [
  { host: 'ra.co', params: ['p'] },
]

/**
 * Settings → URL consolidations. Two parallel concepts:
 *
 *   1. **Collapse to origin** — every URL on this host gets reduced to
 *      `https://<host>/`, regardless of path or query. For single-page
 *      apps where path is internal navigation, not distinct pages worth
 *      tracking. The user can add their own; built-ins are read-only.
 *
 *   2. **Per-host tracking params** — strip specific query params on
 *      specific hosts. Built-in only for now (less obvious knob, easier
 *      to footgun).
 *
 * Re-canonicalizing existing pages requires bumping
 * `CANONICALIZATION_VERSION` in core; adding a host here applies only
 * to NEW visits until that version bumps.
 */
export function ConsolidationsSection({ api }: Props) {
  const [settings, setSettings] = useState<ApiSettings | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [newHost, setNewHost] = useState('')

  const reload = useCallback(async () => {
    try {
      setSettings(await api.getSettings())
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [api])

  useEffect(() => {
    reload()
  }, [reload])

  const update = async (patch: Partial<ApiSettings>) => {
    try {
      const next = await api.updateSettings(patch)
      setSettings(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  if (!settings) return <Muted>Loading…</Muted>

  const userHosts = settings.canonical_collapse_hosts
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)

  const addUserHost = (e: FormEvent) => {
    e.preventDefault()
    const v = newHost.trim().toLowerCase()
    if (!v) return
    // Strip protocol / path if the user pasted a full URL.
    let host = v
    try {
      if (host.includes('://')) host = new URL(host).hostname
      else if (host.includes('/')) host = host.split('/')[0]
    } catch {
      /* keep as typed */
    }
    if (!host || userHosts.includes(host)) {
      setNewHost('')
      return
    }
    update({ canonical_collapse_hosts: [...userHosts, host].join(',') })
    setNewHost('')
  }

  const removeUserHost = (host: string) => {
    update({ canonical_collapse_hosts: userHosts.filter((h) => h !== host).join(',') })
  }

  return (
    <>
      {error && <ErrorBanner>{error}</ErrorBanner>}

      <Muted>
        cool merges different URLs that point at the same logical page so the graph stays clean. Two
        flavors below: <strong>collapse</strong> (whole-host) drops path + query entirely;{' '}
        <strong>strip params</strong> removes specific query parameters on specific hosts. Changes
        apply to new visits immediately; existing pages re-merge on the next canonicalization
        version bump (cool releases).
      </Muted>

      <SectionLabel>Collapse to origin · built-in</SectionLabel>
      <Muted>
        Every URL on these hosts is reduced to <code>https://&lt;host&gt;/</code>. Useful for SPAs
        where path variation is internal navigation, not distinct pages.
      </Muted>
      <ul style={listStyle}>
        {BUILTIN_COLLAPSE_HOSTS.map((host) => (
          <li key={host} style={rowStyle}>
            <code style={codeStyle}>{host}</code>
            <Pill>built-in</Pill>
          </li>
        ))}
      </ul>

      <SectionLabel>Collapse to origin · your rules</SectionLabel>
      <Muted>
        Add your own. Subdomain suffix match — <code>foo.com</code> also catches{' '}
        <code>app.foo.com</code>.
      </Muted>
      <form onSubmit={addUserHost} style={{ marginTop: 10, display: 'flex', gap: 6 }}>
        <input
          value={newHost}
          onChange={(e) => setNewHost(e.target.value)}
          placeholder="e.g. mybank.com"
          spellCheck={false}
          style={inputStyle}
        />
        <button
          type="submit"
          disabled={!newHost.trim()}
          style={{
            ...buttonStyle,
            cursor: newHost.trim() ? 'pointer' : 'not-allowed',
            opacity: newHost.trim() ? 1 : 0.5,
          }}
        >
          Add
        </button>
      </form>
      <ul style={listStyle}>
        {userHosts.length === 0 && (
          <Muted>No user rules yet — the built-ins above still apply.</Muted>
        )}
        {userHosts.map((host) => (
          <li key={host} style={rowStyle}>
            <code style={codeStyle}>{host}</code>
            <button onClick={() => removeUserHost(host)} style={removeButtonStyle}>
              Remove
            </button>
          </li>
        ))}
      </ul>

      <SectionLabel>Strip query params · built-in</SectionLabel>
      <Muted>
        Specific query parameters dropped on specific hosts. These are referrer-source markers (RA's{' '}
        <code>?p=DISCORD</code>) that don't change the page but otherwise create one node per
        referrer. Add custom rules by editing canonical.ts (not exposed in UI yet — drop a request
        if you want it).
      </Muted>
      <ul style={listStyle}>
        {BUILTIN_HOST_PARAMS.map(({ host, params }) => (
          <li key={host} style={rowStyle}>
            <code style={codeStyle}>{host}</code>
            <span style={{ color: 'var(--cool-text-dim, #7a7a99)', fontSize: 11 }}>
              drops {params.map((p) => `?${p}=`).join(', ')}
            </span>
            <Pill>built-in</Pill>
          </li>
        ))}
      </ul>
    </>
  )
}

const inputStyle: React.CSSProperties = {
  flex: 1,
  padding: '6px 10px',
  background: 'var(--cool-bg, #0d0d14)',
  color: 'var(--cool-text, #d8d8e6)',
  border: '1px solid var(--cool-border-strong, #2c2c52)',
  borderRadius: 6,
  fontSize: 12,
  outline: 'none',
}

const buttonStyle: React.CSSProperties = {
  padding: '6px 14px',
  background: 'var(--cool-accent, #7c7cff)',
  color: '#fff',
  border: 'none',
  borderRadius: 6,
  fontSize: 12,
  fontWeight: 600,
}

const removeButtonStyle: React.CSSProperties = {
  padding: '3px 8px',
  background: 'transparent',
  border: '1px solid var(--cool-border-strong, #2c2c52)',
  borderRadius: 4,
  color: '#ff9aab',
  fontSize: 11,
  cursor: 'pointer',
}

const listStyle: React.CSSProperties = {
  listStyle: 'none',
  padding: 0,
  margin: '8px 0 0',
}

const rowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '6px 0',
  borderBottom: '1px solid var(--cool-border, #20203a)',
}

const codeStyle: React.CSSProperties = {
  flex: 1,
  fontSize: 12,
  fontFamily: 'Consolas, "Courier New", monospace',
  color: 'var(--cool-text, #d8d8e6)',
}

function Pill({ children }: { children: React.ReactNode }) {
  return (
    <span
      style={{
        fontSize: 10,
        padding: '2px 8px',
        borderRadius: 999,
        background: 'var(--cool-surface-muted, #18182a)',
        color: 'var(--cool-text-dim, #7a7a99)',
        textTransform: 'uppercase',
        letterSpacing: 0.5,
      }}
    >
      {children}
    </span>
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
        marginTop: 18,
      }}
    >
      {children}
    </div>
  )
}

function ErrorBanner({ children }: { children: React.ReactNode }) {
  return (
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
      {children}
    </div>
  )
}
