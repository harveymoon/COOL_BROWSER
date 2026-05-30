import { useCallback, useEffect, useState } from 'react'
import type { ApiClient, ApiSettings } from '../api/useApi'

interface Props {
  api: ApiClient
}

/**
 * Settings → Downloads. Two knobs:
 * 1. Default download folder (folder-picker, optional).
 * 2. Skip save-as dialog (toggle). When on AND a folder is set, every
 *    download saves straight to that folder, auto-suffixing the
 *    filename to avoid overwriting existing files.
 */
export function DownloadsSection({ api }: Props) {
  const [settings, setSettings] = useState<ApiSettings | null>(null)
  const [error, setError] = useState<string | null>(null)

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

  const pickFolder = async () => {
    try {
      const res = await api.pickFolder({
        title: 'Choose default downloads folder',
        defaultPath: settings?.downloads_dir || undefined,
      })
      if (!res.path) return
      const next = await api.updateSettings({ downloads_dir: res.path })
      setSettings(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const clearFolder = async () => {
    try {
      const next = await api.updateSettings({ downloads_dir: '' })
      setSettings(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const toggleSkip = async () => {
    if (!settings) return
    const nextVal = settings.downloads_skip_dialog === '1' ? '0' : '1'
    try {
      const next = await api.updateSettings({ downloads_skip_dialog: nextVal })
      setSettings(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  if (!settings) return <Muted>Loading…</Muted>

  const dir = settings.downloads_dir
  const skip = settings.downloads_skip_dialog === '1'
  // Skip-dialog can't take effect without a folder — gate the toggle
  // and tell the user why so it doesn't look broken.
  const skipDisabled = !dir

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

      <Row>
        <label style={mutedLabel}>Default folder</label>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <code
            style={{
              ...codeStyle,
              flex: 1,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={dir || '(none — OS picks per OS default)'}
          >
            {dir || '(none — OS picks per OS default)'}
          </code>
          <button onClick={pickFolder} style={smallBtn}>
            Choose…
          </button>
          {dir && (
            <button onClick={clearFolder} style={{ ...smallBtn, color: '#ff9aab' }}>
              Clear
            </button>
          )}
        </div>
        <Muted>
          Where downloads land when you opt out of the save-as prompt below. Doesn't change
          Electron's behavior if the prompt is still on.
        </Muted>
      </Row>

      <Row>
        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            cursor: skipDisabled ? 'not-allowed' : 'pointer',
            opacity: skipDisabled ? 0.55 : 1,
          }}
        >
          <input
            type="checkbox"
            checked={skip && !skipDisabled}
            onChange={toggleSkip}
            disabled={skipDisabled}
          />
          <span style={{ fontSize: 13, color: 'var(--cool-text, #d8d8e6)', fontWeight: 600 }}>
            Skip the save-as dialog
          </span>
        </label>
        <Muted>
          {skipDisabled
            ? 'Choose a folder above first.'
            : 'Every download writes straight to the folder above. If a file already exists with the same name, " (1)", " (2)" etc. is appended automatically.'}
        </Muted>
      </Row>
    </>
  )
}

function Row({ children }: { children: React.ReactNode }) {
  return <div style={{ marginBottom: 18 }}>{children}</div>
}

function Muted({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        color: 'var(--cool-text-dim, #7a7a99)',
        fontSize: 11.5,
        marginTop: 6,
        lineHeight: 1.4,
      }}
    >
      {children}
    </div>
  )
}

const mutedLabel: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 600,
  color: 'var(--cool-text-dim, #7a7a99)',
  textTransform: 'uppercase',
  letterSpacing: 0.5,
  display: 'block',
  marginBottom: 6,
}

const codeStyle: React.CSSProperties = {
  display: 'inline-block',
  padding: '5px 8px',
  background: 'var(--cool-bg, #0d0d14)',
  border: '1px solid var(--cool-border, #20203a)',
  borderRadius: 4,
  fontFamily: 'Consolas, "Courier New", monospace',
  fontSize: 11.5,
  color: 'var(--cool-text, #d8d8e6)',
}

const smallBtn: React.CSSProperties = {
  padding: '5px 10px',
  background: 'transparent',
  border: '1px solid var(--cool-border-strong, #2c2c52)',
  borderRadius: 4,
  color: 'var(--cool-text-muted, #a0a0c0)',
  fontSize: 11,
  cursor: 'pointer',
}
