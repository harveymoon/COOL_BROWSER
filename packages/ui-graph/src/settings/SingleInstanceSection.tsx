import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { ApiClient, ApiSettings } from '../api/useApi'

interface Props {
  api: ApiClient
}

/**
 * Settings → Single-instance views. Master toggle (on by default) +
 * exempt domains list. Opening a URL whose domain has an existing
 * active visit will focus that view instead of spawning a duplicate,
 * unless the domain is on the exempt list.
 */
export function SingleInstanceSection({ api }: Props) {
  const [settings, setSettings] = useState<ApiSettings | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [newDomain, setNewDomain] = useState('')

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

  const enabled = settings.single_instance_views === '1'
  const exempt = settings.single_instance_exempt
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  const toggle = () => update({ single_instance_views: enabled ? '0' : '1' })

  const addExempt = (e: FormEvent) => {
    e.preventDefault()
    const v = newDomain.trim().toLowerCase()
    if (!v) return
    if (exempt.includes(v)) {
      setNewDomain('')
      return
    }
    update({ single_instance_exempt: [...exempt, v].join(',') })
    setNewDomain('')
  }

  const removeExempt = (host: string) => {
    update({ single_instance_exempt: exempt.filter((h) => h !== host).join(',') })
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
          Enforce single-instance views per domain
        </span>
      </label>
      <Muted>
        When on, opening a URL whose domain already has an active visit focuses that visit instead
        of spawning a duplicate. Helps keep your active-views list short and avoids "where's the
        other github tab I had open?" hunting.
      </Muted>

      <SectionLabel>Exempt domains</SectionLabel>
      <Muted>
        Hostnames listed here are allowed to have multiple active views. Useful for web apps where
        each instance is a separate document (Google Sheets, Notion, ChatGPT, etc.).
      </Muted>
      <form onSubmit={addExempt} style={{ marginTop: 10, display: 'flex', gap: 6 }}>
        <input
          value={newDomain}
          onChange={(e) => setNewDomain(e.target.value)}
          placeholder="e.g. docs.google.com"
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
          disabled={!enabled || !newDomain.trim()}
          style={{
            padding: '6px 14px',
            background: 'var(--cool-accent, #7c7cff)',
            color: '#fff',
            border: 'none',
            borderRadius: 6,
            fontSize: 12,
            fontWeight: 600,
            cursor: enabled && newDomain.trim() ? 'pointer' : 'not-allowed',
            opacity: enabled && newDomain.trim() ? 1 : 0.5,
          }}
        >
          Add
        </button>
      </form>
      <ul style={{ listStyle: 'none', padding: 0, margin: '12px 0 0' }}>
        {exempt.length === 0 && (
          <Muted>No exempt domains — every domain enforces single-instance.</Muted>
        )}
        {exempt.map((host) => (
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
              onClick={() => removeExempt(host)}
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
