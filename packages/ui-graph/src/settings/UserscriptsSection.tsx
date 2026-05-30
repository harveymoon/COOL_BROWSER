import { useCallback, useEffect, useState } from 'react'
import type { ApiClient, ApiSettings, ApiUserscript } from '../api/useApi'
import { UserscriptEditor } from './UserscriptEditor'

interface Props {
  api: ApiClient
}

const SEED = `// ==UserScript==
// @name        New script
// @namespace   cool
// @version     0.1.0
// @match       https://example.com/*
// @run-at      document-end
// ==/UserScript==

(function () {
  'use strict';
  document.title = '[cool] ' + document.title;
})();
`

/**
 * Settings → Userscripts section. Lists installed scripts with enable
 * toggles + delete. Opens a CodeMirror editor inline. WebSocket
 * `userscript.updated` events trigger a re-fetch so external edits (VS Code
 * → save → file watcher → DB → WS) refresh the editor + list live.
 */
export function UserscriptsSection({ api }: Props) {
  const [scripts, setScripts] = useState<ApiUserscript[]>([])
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingScript, setEditingScript] = useState<ApiUserscript | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [settings, setSettings] = useState<ApiSettings | null>(null)

  const reload = useCallback(async () => {
    try {
      const [list, s] = await Promise.all([api.listUserscripts(), api.getSettings()])
      setScripts(list)
      setSettings(s)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [api])

  const pickWatchedDir = async () => {
    try {
      const res = await api.pickFolder({
        title: 'Choose the userscripts watch folder',
        defaultPath: settings?.userscripts_dir || undefined,
      })
      if (!res.path) return
      const next = await api.updateSettings({ userscripts_dir: res.path })
      setSettings(next)
      // Watcher restarts main-side via the settings.updated event; the
      // list will refresh through the WS userscript.updated as files in
      // the new folder are discovered.
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  useEffect(() => {
    reload()
  }, [reload])

  // Subscribe to WS events so external file changes refresh the list.
  useEffect(() => {
    if (!api.base || !api.token) return
    const url = api.base.replace(/^http/, 'ws') + '/events?token=' + encodeURIComponent(api.token)
    let ws: WebSocket | null = null
    try {
      ws = new WebSocket(url)
    } catch {
      return
    }
    ws.onmessage = (e) => {
      try {
        const evt = JSON.parse(e.data)
        if (evt?.type === 'userscript.updated') {
          reload()
          // If the editor is open on the changed script, refresh its source.
          if (editingId && evt.ids?.includes(editingId)) {
            api
              .getUserscript(editingId)
              .then((s) => setEditingScript(s))
              .catch(() => {})
          }
        }
      } catch {
        /* malformed */
      }
    }
    return () => {
      try {
        ws?.close()
      } catch {
        /* ignore */
      }
    }
  }, [api, editingId, reload])

  const toggle = async (id: string, current: boolean) => {
    try {
      const next = await api.updateUserscript(id, { enabled: !current })
      setScripts((prev) => prev.map((s) => (s.id === id ? next : s)))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const openEditor = async (id: string) => {
    try {
      const s = await api.getUserscript(id)
      setEditingScript(s)
      setEditingId(id)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const saveEditor = async (source: string) => {
    if (!editingId) return
    try {
      const updated = await api.updateUserscript(editingId, { source })
      setEditingScript(updated)
      setScripts((prev) => prev.map((s) => (s.id === editingId ? updated : s)))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const closeEditor = () => {
    setEditingId(null)
    setEditingScript(null)
  }

  const createNew = async () => {
    try {
      const created = await api.createUserscript(SEED)
      setScripts((prev) => [created, ...prev])
      setEditingScript(created)
      setEditingId(created.id)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const remove = async (id: string) => {
    if (!confirm('Delete this userscript?')) return
    try {
      await api.deleteUserscript(id)
      if (editingId === id) closeEditor()
      setScripts((prev) => prev.filter((s) => s.id !== id))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div>
      {error && (
        <div
          style={{
            padding: '6px 10px',
            background: '#3a1a22',
            color: '#ff9aab',
            borderRadius: 4,
            fontSize: 11,
            marginBottom: 8,
          }}
        >
          {error}
        </div>
      )}

      {/* Watched directory row */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '8px 10px',
          background: 'var(--cool-surface-muted, #0f0f1a)',
          border: '1px solid var(--cool-border, #20203a)',
          borderRadius: 6,
          marginBottom: 10,
          fontSize: 11.5,
        }}
      >
        <span style={{ color: 'var(--cool-text-dim, #7a7a99)', fontWeight: 600 }}>Folder</span>
        <code
          style={{
            ...inlineCode,
            flex: 1,
            fontSize: 11,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          title={settings?.userscripts_dir || '(default)'}
        >
          {settings?.userscripts_dir || '(default — under userData/)'}
        </code>
        <button onClick={pickWatchedDir} style={smallBtn}>
          Change…
        </button>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        <button onClick={createNew} style={primaryBtn}>
          + New script
        </button>
        <span style={{ color: 'var(--cool-text-dim, #7a7a99)', fontSize: 11 }}>
          Or drop a <code style={inlineCode}>.user.js</code> into the watched directory.
        </span>
      </div>

      {scripts.length === 0 ? (
        <div style={{ color: 'var(--cool-text-dim, #7a7a99)', fontSize: 12 }}>
          No userscripts yet.
        </div>
      ) : (
        <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {scripts.map((s) => (
            <li
              key={s.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '8px 0',
                borderBottom: '1px solid var(--cool-border, #20203a)',
              }}
            >
              <button
                onClick={() => toggle(s.id, s.enabled)}
                title={s.enabled ? 'Disable' : 'Enable'}
                style={{
                  ...togglePill,
                  background: s.enabled ? 'var(--cool-active, #26264d)' : 'transparent',
                  color: s.enabled ? '#fff' : 'var(--cool-text-dim, #7a7a99)',
                  borderColor: s.enabled
                    ? 'var(--cool-accent, #7c7cff)'
                    : 'var(--cool-border, #20203a)',
                }}
              >
                {s.enabled ? '◉' : '◌'}
              </button>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    fontSize: 12,
                    color: 'var(--cool-text, #d8d8e6)',
                    fontWeight: 600,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {s.name || '(no @name)'}{' '}
                  {s.version && (
                    <span style={{ color: 'var(--cool-text-dim, #7a7a99)', fontWeight: 400 }}>
                      v{s.version}
                    </span>
                  )}
                </div>
                <div
                  style={{
                    fontSize: 10.5,
                    color: 'var(--cool-text-dim, #7a7a99)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {s.matches.length === 0 ? "(no @match — won't run)" : s.matches.join(', ')} ·{' '}
                  {s.run_at}
                  {s.file_path && (
                    <>
                      {' · '}
                      <code style={inlineCode} title={s.file_path}>
                        {s.file_path.split(/[\\/]/).pop()}
                      </code>
                    </>
                  )}
                </div>
              </div>
              <button onClick={() => openEditor(s.id)} style={smallBtn}>
                Edit
              </button>
              <button onClick={() => remove(s.id)} style={{ ...smallBtn, color: '#ff9aab' }}>
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}

      {editingScript && (
        <div style={{ marginTop: 12 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              marginBottom: 6,
            }}
          >
            <span style={{ fontSize: 11, color: 'var(--cool-text-dim, #7a7a99)', fontWeight: 600 }}>
              EDITING
            </span>
            <span style={{ fontSize: 12, color: 'var(--cool-text, #d8d8e6)' }}>
              {editingScript.name || '(no @name)'}
            </span>
            <span style={{ color: 'var(--cool-text-dim, #7a7a99)', fontSize: 10 }}>
              Ctrl+S to save
            </span>
            <span style={{ flex: 1 }} />
            <button onClick={closeEditor} style={smallBtn}>
              Close
            </button>
          </div>
          <UserscriptEditor
            initial={editingScript.source}
            external={editingScript.source}
            onSave={saveEditor}
          />
        </div>
      )}
    </div>
  )
}

const primaryBtn: React.CSSProperties = {
  padding: '5px 12px',
  background: 'var(--cool-accent, #7c7cff)',
  color: '#fff',
  border: 'none',
  borderRadius: 5,
  fontSize: 11.5,
  fontWeight: 600,
  cursor: 'pointer',
}

const smallBtn: React.CSSProperties = {
  padding: '4px 10px',
  background: 'transparent',
  border: '1px solid var(--cool-border, #20203a)',
  borderRadius: 4,
  color: 'var(--cool-text-muted, #a0a0c0)',
  fontSize: 11,
  cursor: 'pointer',
}

const togglePill: React.CSSProperties = {
  width: 30,
  height: 24,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 999,
  border: '1px solid var(--cool-border, #20203a)',
  fontSize: 13,
  cursor: 'pointer',
  flexShrink: 0,
}

const inlineCode: React.CSSProperties = {
  background: 'var(--cool-hover, #1c1c33)',
  padding: '1px 5px',
  borderRadius: 3,
  fontFamily: 'Consolas, "Courier New", monospace',
  fontSize: 10,
  color: 'var(--cool-text, #d8d8e6)',
}
