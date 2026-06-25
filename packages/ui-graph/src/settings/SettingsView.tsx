import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { ApiClient, ApiExclusion, ApiExtension, ApiSettings, ApiStatus } from '../api/useApi'
import { UserscriptsSection } from './UserscriptsSection'
import { SemanticsSection } from './SemanticsSection'
import { DownloadsSection } from './DownloadsSection'
import { ToolbarSection } from './ToolbarSection'
import { SingleInstanceSection } from './SingleInstanceSection'
import { AdBlockSection } from './AdBlockSection'
import { ConsolidationsSection } from './ConsolidationsSection'
import { SyncSection } from './SyncSection'
import { THEME_PRESETS, findActivePreset } from './themes'

interface Props {
  api: ApiClient
}

type TabId =
  | 'appearance'
  | 'toolbar'
  | 'extensions'
  | 'userscripts'
  | 'semantics'
  | 'downloads'
  | 'single-instance'
  | 'ad-block'
  | 'exclusions'
  | 'consolidations'
  | 'sync'
  | 'database'
  | 'api'
  | 'about'

export function SettingsView({ api }: Props) {
  const [status, setStatus] = useState<ApiStatus | null>(null)
  const [exclusions, setExclusions] = useState<ApiExclusion[]>([])
  const [settings, setSettings] = useState<ApiSettings | null>(null)
  const [extensions, setExtensions] = useState<ApiExtension[]>([])
  const [tokenRevealed, setTokenRevealed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [newPattern, setNewPattern] = useState('')
  const [newKind, setNewKind] = useState<'domain' | 'regex'>('domain')
  // Initial tab is overridable via `?tab=<id>` on the iframe URL — the
  // chrome's userscript indicator uses this to deep-link straight to the
  // Userscripts section without an intermediate click.
  const [activeTab, setActiveTab] = useState<TabId>(() => {
    try {
      const t = new URLSearchParams(location.search).get('tab')
      if (
        t === 'appearance' ||
        t === 'toolbar' ||
        t === 'extensions' ||
        t === 'userscripts' ||
        t === 'semantics' ||
        t === 'downloads' ||
        t === 'single-instance' ||
        t === 'ad-block' ||
        t === 'exclusions' ||
        t === 'consolidations' ||
        t === 'sync' ||
        t === 'database' ||
        t === 'api' ||
        t === 'about'
      ) {
        return t
      }
    } catch (_e) {
      /* no location? */
    }
    return 'appearance'
  })

  const reload = useCallback(async () => {
    try {
      const [s, ex, st, exts] = await Promise.all([
        api.status(),
        api.listExclusions(),
        api.getSettings(),
        api.listExtensions().catch(() => [] as ApiExtension[]),
      ])
      setStatus(s)
      setExclusions(ex)
      setSettings(st)
      setExtensions(exts)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [api])

  function parseHiddenSet(csv: string): Set<string> {
    return new Set(
      csv
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    )
  }

  const toggleExtensionHidden = async (extId: string) => {
    if (!settings) return
    const hidden = parseHiddenSet(settings.hidden_extensions)
    if (hidden.has(extId)) hidden.delete(extId)
    else hidden.add(extId)
    try {
      const next = await api.updateSettings({
        hidden_extensions: Array.from(hidden).join(','),
      })
      setSettings(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const openOptions = (url: string) =>
    api.openVisit(url).catch((err) => {
      setError(err instanceof Error ? err.message : String(err))
    })

  const toggleExtensionEnabled = async (id: string, currentlyEnabled: boolean) => {
    try {
      await api.setExtensionEnabled(id, !currentlyEnabled)
      // Re-fetch the list so the new state (and icon for newly-enabled
      // extensions) reflects the change.
      reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const removeExtension = async (id: string, name: string) => {
    if (
      !confirm(
        `Uninstall "${name}"?\n\nThis removes the extension from cool_browser and deletes its files from disk. You can reinstall from the Chrome Web Store later.`,
      )
    ) {
      return
    }
    try {
      const res = await api.removeExtension(id)
      if (!res.removed) {
        setError(
          `Couldn't fully remove "${name}". Files may be locked — close the browser and re-launch to retry, or delete %APPDATA%/cool/Extensions/${id}/ manually.`,
        )
      }
      reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const updateAccent = async (color: string) => {
    try {
      const next = await api.updateSettings({ accent_color: color })
      setSettings(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const updateSurface = async (color: string) => {
    try {
      const next = await api.updateSettings({ surface_hue: color })
      setSettings(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const applyTheme = async (accent: string, surface: string) => {
    try {
      const next = await api.updateSettings({
        accent_color: accent,
        surface_hue: surface,
      })
      setSettings(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  useEffect(() => {
    reload()
  }, [reload])

  // Esc closes the settings overlay. Same exit path as the × button —
  // ask the parent chrome to dismiss the iframe.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const t = e.target as HTMLElement | null
      const tag = t?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || t?.isContentEditable) return
      e.preventDefault()
      try {
        window.parent?.postMessage({ type: 'cool:close-overlay' }, '*')
      } catch {
        /* no parent */
      }
      location.hash = ''
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const addExclusion = async (e: FormEvent) => {
    e.preventDefault()
    const pattern = newPattern.trim()
    if (!pattern) return
    try {
      await api.addExclusion(pattern, newKind)
      setNewPattern('')
      reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const removeExclusion = async (id: string) => {
    try {
      await api.deleteExclusion(id)
      reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const copyToken = async () => {
    try {
      await navigator.clipboard.writeText(api.token)
    } catch {
      /* clipboard may fail in some contexts */
    }
  }

  const tabs: ReadonlyArray<{ id: TabId; label: string; count?: number }> = [
    { id: 'appearance', label: 'Appearance' },
    { id: 'toolbar', label: 'Toolbar' },
    { id: 'extensions', label: 'Extensions', count: extensions.length },
    { id: 'userscripts', label: 'Userscripts' },
    { id: 'semantics', label: 'Semantics' },
    { id: 'downloads', label: 'Downloads' },
    { id: 'single-instance', label: 'Single-instance' },
    { id: 'ad-block', label: 'Ad block' },
    { id: 'exclusions', label: 'Exclusions', count: exclusions.length },
    { id: 'consolidations', label: 'URL consolidations' },
    { id: 'sync', label: 'Sync' },
    { id: 'database', label: 'Database' },
    { id: 'api', label: 'Local API' },
    { id: 'about', label: 'About' },
  ]

  return (
    <div style={pageStyle}>
      <button
        onClick={() => {
          try {
            window.parent?.postMessage({ type: 'cool:close-overlay' }, '*')
          } catch {
            /* no parent */
          }
          location.hash = ''
        }}
        title="Close settings (Esc)"
        aria-label="Close settings"
        style={{
          position: 'absolute',
          top: 14,
          right: 14,
          width: 28,
          height: 28,
          borderRadius: 999,
          background: 'rgba(20, 20, 34, 0.85)',
          border: '1px solid var(--cool-border, #20203a)',
          color: 'var(--cool-text-muted, #a0a0c0)',
          fontSize: 16,
          lineHeight: 1,
          cursor: 'pointer',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 0,
          zIndex: 10,
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.color = '#fff'
          e.currentTarget.style.borderColor = 'var(--cool-accent, #7c7cff)'
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.color = 'var(--cool-text-muted, #a0a0c0)'
          e.currentTarget.style.borderColor = 'var(--cool-border, #20203a)'
        }}
      >
        ×
      </button>
      <div style={twoPaneStyle}>
        {/* Sidebar — tab list */}
        <nav style={sidebarStyle}>
          <header style={{ padding: '20px 16px 14px' }}>
            <h1 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>Settings</h1>
            <div style={{ color: 'var(--cool-text-dim, #7a7a99)', fontSize: 11, marginTop: 2 }}>
              cool_browser
            </div>
          </header>
          {tabs.map((t) => {
            const isActive = activeTab === t.id
            return (
              <button
                key={t.id}
                onClick={() => setActiveTab(t.id)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  width: '100%',
                  padding: '8px 16px',
                  background: isActive ? 'var(--cool-active, #26264d)' : 'transparent',
                  color: isActive ? '#fff' : 'var(--cool-text-muted, #a0a0c0)',
                  border: 'none',
                  borderLeft:
                    '3px solid ' + (isActive ? 'var(--cool-accent, #7c7cff)' : 'transparent'),
                  fontSize: 12.5,
                  fontWeight: isActive ? 600 : 400,
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
                onMouseEnter={(e) => {
                  if (!isActive) e.currentTarget.style.background = 'var(--cool-hover, #1c1c33)'
                }}
                onMouseLeave={(e) => {
                  if (!isActive) e.currentTarget.style.background = 'transparent'
                }}
              >
                <span style={{ flex: 1 }}>{t.label}</span>
                {t.count != null && (
                  <span
                    style={{
                      fontSize: 10,
                      color: 'var(--cool-text-dim, #7a7a99)',
                      background: 'var(--cool-surface-muted, #0f0f1a)',
                      borderRadius: 999,
                      padding: '1px 7px',
                    }}
                  >
                    {t.count}
                  </span>
                )}
              </button>
            )
          })}
          <div style={{ flex: 1 }} />
          <div style={{ padding: '12px 16px' }}>
            <a
              href="#"
              onClick={(e) => {
                e.preventDefault()
                // When embedded inside the chrome's Settings overlay, ask
                // the parent to dismiss it. Falls back to clearing the
                // hash for the standalone graph route.
                try {
                  window.parent?.postMessage({ type: 'cool:close-overlay' }, '*')
                } catch {
                  /* no parent */
                }
                location.hash = ''
              }}
              style={{
                color: 'var(--cool-accent, #9d7cff)',
                fontSize: 12,
                textDecoration: 'none',
              }}
            >
              ← Close
            </a>
          </div>
        </nav>

        {/* Right pane — active section content */}
        <main style={contentStyle}>
          {error && (
            <div
              style={{
                padding: '8px 12px',
                background: '#3a1a22',
                border: '1px solid #ff7c8a',
                borderRadius: 6,
                color: '#ff9aab',
                fontSize: 12,
                marginBottom: 16,
              }}
            >
              {error}
            </div>
          )}

          {activeTab === 'appearance' && (
            <Section title="Appearance">
              {/* Curated theme presets — click to apply both accent + surface.
              The custom pickers below remain for fine-tuning. */}
              <div style={{ marginBottom: 18 }}>
                <span style={{ ...mutedLabel, display: 'block', marginBottom: 8 }}>Themes</span>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))',
                    gap: 8,
                  }}
                >
                  {(() => {
                    const active = findActivePreset(settings?.accent_color, settings?.surface_hue)
                    return THEME_PRESETS.map((t) => {
                      const isActive = active?.id === t.id
                      return (
                        <button
                          key={t.id}
                          onClick={() => applyTheme(t.accent, t.surface)}
                          title={t.description}
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                            padding: 8,
                            background: t.surface,
                            border: '2px solid ' + (isActive ? t.accent : 'transparent'),
                            borderRadius: 8,
                            cursor: 'pointer',
                            textAlign: 'left',
                            color: '#fff',
                            boxShadow: isActive
                              ? `0 0 0 1px ${t.accent}, 0 8px 22px rgba(0,0,0,0.4)`
                              : '0 4px 10px rgba(0,0,0,0.3)',
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                            }}
                          >
                            <span
                              style={{
                                width: 16,
                                height: 16,
                                borderRadius: '50%',
                                background: t.accent,
                                boxShadow: `0 0 8px ${t.accent}aa`,
                              }}
                            />
                            <span style={{ fontWeight: 600, fontSize: 12 }}>{t.name}</span>
                          </div>
                          <div style={{ fontSize: 10.5, opacity: 0.75 }}>{t.description}</div>
                        </button>
                      )
                    })
                  })()}
                </div>
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 14,
                  flexWrap: 'wrap',
                  marginBottom: 12,
                }}
              >
                <span style={{ ...mutedLabel, minWidth: 110 }}>Accent color</span>
                <input
                  type="color"
                  value={settings?.accent_color ?? '#7c7cff'}
                  onChange={(e) => updateAccent(e.target.value)}
                  title="Used for highlights, focus rings, active states"
                  style={colorPickerStyle}
                />
                <code style={inlineCode}>{settings?.accent_color ?? '#7c7cff'}</code>
                <button
                  onClick={() => updateAccent('#7c7cff')}
                  style={{ ...smallBtn, color: 'var(--cool-text-dim, #7a7a99)' }}
                  title="Reset to default"
                >
                  Reset
                </button>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
                <span style={{ ...mutedLabel, minWidth: 110 }}>Surface hue</span>
                <input
                  type="color"
                  value={settings?.surface_hue ?? '#20203a'}
                  onChange={(e) => updateSurface(e.target.value)}
                  title="Base tone for panels, borders, backgrounds. Bg / hover / active are derived from this."
                  style={colorPickerStyle}
                />
                <code style={inlineCode}>{settings?.surface_hue ?? '#20203a'}</code>
                <button
                  onClick={() => updateSurface('#20203a')}
                  style={{ ...smallBtn, color: 'var(--cool-text-dim, #7a7a99)' }}
                  title="Reset to default"
                >
                  Reset
                </button>
              </div>
              <Muted>
                Live across the browser chrome and graph. Accent drives highlights; surface hue
                drives the whole panel/border ladder.
              </Muted>
            </Section>
          )}

          {activeTab === 'database' && (
            <Section title="Database">
              {status ? (
                <div style={statsGrid}>
                  <Stat label="Pages" value={status.counts.pages.toLocaleString()} />
                  <Stat label="Visits" value={status.counts.visits.toLocaleString()} />
                  <Stat label="Sessions" value={status.counts.sessions.toLocaleString()} />
                  <Stat label="Saved" value={status.counts.starred.toLocaleString()} />
                  <Stat label="Tags" value={status.counts.tags.toLocaleString()} />
                  <Stat label="Thumbnails" value={status.counts.thumbnails.toLocaleString()} />
                  <Stat
                    label="Total time on page"
                    value={formatDuration(status.totals.total_dwell_ms)}
                  />
                  <Stat label="Schema" value={`v${status.schema_version}`} />
                </div>
              ) : (
                <Muted>Loading…</Muted>
              )}
            </Section>
          )}

          {activeTab === 'api' && (
            <Section title="Local API">
              <div style={{ marginBottom: 8 }}>
                <span style={mutedLabel}>Base URL</span>
                <code style={codeStyle}>{api.base}</code>
              </div>
              <div>
                <span style={mutedLabel}>Bearer token</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <code
                    style={{ ...codeStyle, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}
                  >
                    {tokenRevealed ? api.token : api.token.slice(0, 8) + '…'}
                  </code>
                  <button onClick={() => setTokenRevealed((v) => !v)} style={smallBtn}>
                    {tokenRevealed ? 'Hide' : 'Reveal'}
                  </button>
                  <button onClick={copyToken} style={smallBtn}>
                    Copy
                  </button>
                </div>
                <div style={{ color: 'var(--cool-text-dim, #7a7a99)', fontSize: 11, marginTop: 6 }}>
                  Pass this as <code style={inlineCode}>Authorization: Bearer &lt;token&gt;</code>{' '}
                  or <code style={inlineCode}>?token=&lt;token&gt;</code> for WebSockets.
                </div>
              </div>
            </Section>
          )}

          {activeTab === 'extensions' && (
            <Section title={`Extensions (${extensions.length})`}>
              {extensions.length === 0 ? (
                <Muted>No extensions installed. Visit the Chrome Web Store to add one.</Muted>
              ) : (
                <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                  {(() => {
                    const hidden = settings
                      ? parseHiddenSet(settings.hidden_extensions)
                      : new Set<string>()
                    return extensions.map((e) => {
                      const isHidden = hidden.has(e.id)
                      return (
                        <li
                          key={e.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 10,
                            padding: '8px 0',
                            borderBottom: '1px solid var(--cool-border, #20203a)',
                          }}
                        >
                          {e.iconUrl ? (
                            <img
                              src={e.iconUrl}
                              alt=""
                              style={{
                                width: 24,
                                height: 24,
                                borderRadius: 4,
                                flexShrink: 0,
                                opacity: isHidden ? 0.4 : 1,
                              }}
                            />
                          ) : (
                            <span
                              style={{
                                width: 24,
                                height: 24,
                                borderRadius: 4,
                                background: 'var(--cool-surface, #141422)',
                                border: '1px solid var(--cool-border, #20203a)',
                                flexShrink: 0,
                              }}
                            />
                          )}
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
                              {e.name}
                            </div>
                            <div style={{ fontSize: 10.5, color: 'var(--cool-text-dim, #7a7a99)' }}>
                              v{e.version} ·{' '}
                              <code style={{ ...inlineCode, fontSize: 10 }}>{e.id}</code>
                            </div>
                          </div>
                          <button
                            onClick={() => toggleExtensionEnabled(e.id, e.enabled)}
                            title={e.enabled ? 'Disable extension' : 'Enable extension'}
                            style={{
                              ...smallBtn,
                              color: e.enabled
                                ? 'var(--cool-text, #d8d8e6)'
                                : 'var(--cool-text-dim, #7a7a99)',
                              borderColor: e.enabled
                                ? 'var(--cool-accent, #7c7cff)'
                                : 'var(--cool-border, #20203a)',
                            }}
                          >
                            {e.enabled ? '◉ Enabled' : '◌ Disabled'}
                          </button>
                          {e.hasBrowserAction && e.enabled && (
                            <button
                              onClick={() => toggleExtensionHidden(e.id)}
                              title={
                                isHidden
                                  ? 'Show toolbar icon'
                                  : 'Hide toolbar icon (still accessible via the puzzle-piece button)'
                              }
                              style={{
                                ...smallBtn,
                                color: isHidden
                                  ? 'var(--cool-text-dim, #7a7a99)'
                                  : 'var(--cool-text, #d8d8e6)',
                              }}
                            >
                              {isHidden ? '◌ Hidden' : '◉ Pinned'}
                            </button>
                          )}
                          {e.optionsUrl && e.enabled && (
                            <button
                              onClick={() => openOptions(e.optionsUrl!)}
                              style={smallBtn}
                              title="Open extension's options page"
                            >
                              Options
                            </button>
                          )}
                          <button
                            onClick={() => removeExtension(e.id, e.name)}
                            style={{ ...smallBtn, color: '#ff9aab' }}
                            title="Uninstall this extension and delete its files"
                          >
                            Remove
                          </button>
                        </li>
                      )
                    })
                  })()}
                </ul>
              )}
            </Section>
          )}

          {activeTab === 'userscripts' && (
            <Section title="Userscripts">
              <UserscriptsSection api={api} />
            </Section>
          )}

          {activeTab === 'semantics' && (
            <Section title="Semantics">
              <SemanticsSection api={api} />
            </Section>
          )}

          {activeTab === 'downloads' && (
            <Section title="Downloads">
              <DownloadsSection api={api} />
            </Section>
          )}

          {activeTab === 'toolbar' && (
            <Section title="Toolbar">
              <ToolbarSection api={api} />
            </Section>
          )}

          {activeTab === 'single-instance' && (
            <Section title="Single-instance views">
              <SingleInstanceSection api={api} />
            </Section>
          )}

          {activeTab === 'ad-block' && (
            <Section title="Ad block">
              <AdBlockSection api={api} />
            </Section>
          )}

          {activeTab === 'exclusions' && (
            <Section title={`Exclusions (${exclusions.length})`}>
              <Muted>
                URLs matching these patterns are never tracked. Both starred patterns and user-added
                patterns can be removed.
              </Muted>
              <form onSubmit={addExclusion} style={{ display: 'flex', gap: 6, marginTop: 10 }}>
                <input
                  value={newPattern}
                  onChange={(e) => setNewPattern(e.target.value)}
                  placeholder={
                    newKind === 'domain' ? 'example.com' : '^https?://example\\.com/private'
                  }
                  style={inputStyle}
                />
                <select
                  value={newKind}
                  onChange={(e) => setNewKind(e.target.value as 'domain' | 'regex')}
                  style={{ ...inputStyle, flex: '0 0 100px' }}
                >
                  <option value="domain">Domain</option>
                  <option value="regex">Regex</option>
                </select>
                <button type="submit" style={primaryBtn} disabled={!newPattern.trim()}>
                  Add
                </button>
              </form>
              <ul style={{ listStyle: 'none', padding: 0, margin: '12px 0 0' }}>
                {exclusions.length === 0 && <Muted>No exclusions.</Muted>}
                {exclusions.map((ex) => (
                  <li
                    key={ex.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '6px 0',
                      borderBottom: '1px solid var(--cool-border, #20203a)',
                    }}
                  >
                    <span
                      style={{
                        fontSize: 10,
                        padding: '2px 6px',
                        borderRadius: 10,
                        background: ex.kind === 'regex' ? '#3a3a66' : 'var(--cool-active, #26264d)',
                        color: 'var(--cool-text-muted, #a0a0c0)',
                        minWidth: 50,
                        textAlign: 'center',
                      }}
                    >
                      {ex.kind}
                    </span>
                    <code style={{ ...inlineCode, flex: 1, fontSize: 12 }}>{ex.pattern}</code>
                    {ex.reason && (
                      <span style={{ color: 'var(--cool-text-dim, #7a7a99)', fontSize: 11 }}>
                        {ex.reason}
                      </span>
                    )}
                    <button
                      onClick={() => removeExclusion(ex.id)}
                      style={{ ...smallBtn, color: '#ff9aab' }}
                      title="Remove"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {activeTab === 'consolidations' && (
            <Section title="URL consolidations">
              <ConsolidationsSection api={api} />
            </Section>
          )}

          {activeTab === 'sync' && (
            <Section title="Sync">
              <SyncSection api={api} />
            </Section>
          )}

          {activeTab === 'about' && (
            <Section title="About">
              <Muted>cool_browser — a graph-native browser. Visits, not tabs.</Muted>
              {status && (
                <div style={{ ...statsGrid, marginTop: 12 }}>
                  <Stat label="App version" value={status.app_version ?? 'unknown'} />
                  <Stat label="Commit" value={status.commit_hash ?? 'unknown (packaged build)'} />
                  <Stat
                    label="Commit date"
                    value={status.commit_date ? new Date(status.commit_date).toLocaleString() : '-'}
                  />
                  <Stat
                    label="Launched"
                    value={status.build_time ? new Date(status.build_time).toLocaleString() : '-'}
                  />
                  <Stat label="Schema" value={`v${status.schema_version ?? '?'}`} />
                  <Stat
                    label="Canonical"
                    value={
                      status.canonicalization_version ? `v${status.canonicalization_version}` : '-'
                    }
                  />
                </div>
              )}
              <div style={{ marginTop: 12 }}>
                <Muted>
                  Compare these values across devices to confirm they're running the same build. App
                  version + commit hash should match; schema must match for sync to succeed.
                </Muted>
              </div>
              <div style={{ marginTop: 12, fontSize: 12, color: 'var(--cool-text-dim, #7a7a99)' }}>
                <a
                  href="#"
                  onClick={(e) => {
                    e.preventDefault()
                    try {
                      window.parent?.postMessage({ type: 'cool:close-overlay' }, '*')
                    } catch {
                      /* ignore */
                    }
                    location.hash = ''
                  }}
                  style={{ color: 'var(--cool-accent, #9d7cff)' }}
                >
                  ← Close
                </a>
              </div>
            </Section>
          )}
        </main>
      </div>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section style={{ marginBottom: 28 }}>
      <h2
        style={{
          fontSize: 11,
          fontWeight: 700,
          color: 'var(--cool-text-dim, #7a7a99)',
          textTransform: 'uppercase',
          letterSpacing: 0.8,
          margin: '0 0 10px',
        }}
      >
        {title}
      </h2>
      {children}
    </section>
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
      <div style={mutedLabel}>{label}</div>
      <div style={{ fontSize: 16, color: '#fff', marginTop: 2 }}>{value}</div>
    </div>
  )
}

function Muted({ children }: { children: React.ReactNode }) {
  return <div style={{ color: 'var(--cool-text-dim, #7a7a99)', fontSize: 12 }}>{children}</div>
}

function formatDuration(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`
  if (ms < 86_400_000) return `${(ms / 3_600_000).toFixed(1)}h`
  return `${(ms / 86_400_000).toFixed(1)}d`
}

const pageStyle: React.CSSProperties = {
  position: 'absolute',
  inset: 0,
  background: 'var(--cool-bg, #0d0d14)',
  color: 'var(--cool-text, #d8d8e6)',
  fontFamily: '-apple-system, "Segoe UI", system-ui, sans-serif',
  overflow: 'hidden',
}

const twoPaneStyle: React.CSSProperties = {
  display: 'flex',
  height: '100%',
  width: '100%',
}

const sidebarStyle: React.CSSProperties = {
  width: 220,
  flexShrink: 0,
  background: 'var(--cool-surface-muted, #0f0f1a)',
  borderRight: '1px solid var(--cool-border, #20203a)',
  display: 'flex',
  flexDirection: 'column',
  overflowY: 'auto',
}

const contentStyle: React.CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  padding: '32px 36px',
  fontSize: 13,
  maxWidth: 820,
  width: '100%',
  boxSizing: 'border-box',
}

const statsGrid: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
  gap: 8,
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

const primaryBtn: React.CSSProperties = {
  padding: '6px 14px',
  background: 'var(--cool-accent, #7c7cff)',
  color: '#fff',
  border: 'none',
  borderRadius: 6,
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
}

const smallBtn: React.CSSProperties = {
  padding: '4px 8px',
  background: 'transparent',
  border: '1px solid var(--cool-border-strong, #2c2c52)',
  borderRadius: 4,
  color: 'var(--cool-text-muted, #a0a0c0)',
  fontSize: 11,
  cursor: 'pointer',
}

const codeStyle: React.CSSProperties = {
  display: 'inline-block',
  padding: '4px 8px',
  background: 'var(--cool-bg, #0d0d14)',
  border: '1px solid var(--cool-border, #20203a)',
  borderRadius: 4,
  fontFamily: 'Consolas, "Courier New", monospace',
  fontSize: 11,
  color: 'var(--cool-text, #d8d8e6)',
}

const inlineCode: React.CSSProperties = {
  background: 'var(--cool-hover, #1c1c33)',
  padding: '1px 5px',
  borderRadius: 3,
  fontFamily: 'Consolas, "Courier New", monospace',
  fontSize: 11,
  color: 'var(--cool-text, #d8d8e6)',
}

const colorPickerStyle: React.CSSProperties = {
  width: 40,
  height: 28,
  background: 'transparent',
  border: '1px solid var(--cool-border-strong, #2c2c52)',
  borderRadius: 4,
  cursor: 'pointer',
  padding: 2,
}

const mutedLabel: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 600,
  color: 'var(--cool-text-dim, #7a7a99)',
  textTransform: 'uppercase',
  letterSpacing: 0.5,
  display: 'block',
}
