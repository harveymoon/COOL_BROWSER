import { useEffect } from 'react'
import { apiFetch, config } from '../config'

function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m) return null
  const v = parseInt(m[1], 16)
  return { r: (v >> 16) & 0xff, g: (v >> 8) & 0xff, b: v & 0xff }
}

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  let h = 0
  let s = 0
  const l = (max + min) / 2
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0)
    else if (max === gn) h = (bn - rn) / d + 2
    else h = (rn - gn) / d + 4
    h /= 6
  }
  return { h: h * 360, s: s * 100, l: l * 100 }
}

function hslToHex(h: number, s: number, l: number): string {
  const sn = Math.max(0, Math.min(100, s)) / 100
  const ln = Math.max(0, Math.min(100, l)) / 100
  const c = (1 - Math.abs(2 * ln - 1)) * sn
  const hp = (h % 360) / 60
  const x = c * (1 - Math.abs((hp % 2) - 1))
  let r = 0
  let g = 0
  let b = 0
  if (hp < 1) [r, g, b] = [c, x, 0]
  else if (hp < 2) [r, g, b] = [x, c, 0]
  else if (hp < 3) [r, g, b] = [0, c, x]
  else if (hp < 4) [r, g, b] = [0, x, c]
  else if (hp < 5) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  const m = ln - c / 2
  const to = (v: number) =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, '0')
  return '#' + to(r) + to(g) + to(b)
}

/**
 * Given the user's chosen border color, derive the rest of the dark-theme
 * ladder by stepping lightness in HSL while preserving hue + saturation.
 */
function deriveSurfaceLadder(borderHex: string) {
  const rgb = hexToRgb(borderHex)
  if (!rgb) return null
  const { h, s, l } = rgbToHsl(rgb.r, rgb.g, rgb.b)
  return {
    border: borderHex,
    borderStrong: hslToHex(h, s, l + 6),
    bg: hslToHex(h, s, Math.max(3, l - 13)),
    surface: hslToHex(h, s, Math.max(4, l - 7)),
    surfaceMuted: hslToHex(h, s, Math.max(3, l - 10)),
    hover: hslToHex(h, s, Math.max(4, l - 3)),
    active: hslToHex(h, s, l + 10),
  }
}

function applyTheme(accent: string | null, surfaceHue: string | null): void {
  const root = document.documentElement
  if (accent) {
    root.style.setProperty('--cool-accent', accent)
    const rgb = hexToRgb(accent)
    if (rgb) {
      root.style.setProperty('--cool-accent-glow', `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.18)`)
    }
  }
  if (surfaceHue) {
    const ladder = deriveSurfaceLadder(surfaceHue)
    if (ladder) {
      root.style.setProperty('--cool-bg', ladder.bg)
      root.style.setProperty('--cool-surface', ladder.surface)
      root.style.setProperty('--cool-surface-muted', ladder.surfaceMuted)
      root.style.setProperty('--cool-border', ladder.border)
      root.style.setProperty('--cool-border-strong', ladder.borderStrong)
      root.style.setProperty('--cool-hover', ladder.hover)
      root.style.setProperty('--cool-active', ladder.active)
      // Derive the 4-step text ladder from the same hue but at very
      // low saturation so text reads as a neutral tint of the theme
      // instead of staying stubbornly blue when the user picks a red /
      // green / etc surface. Lightness rungs match the original
      // hardcoded values (var(--cool-text, #d8d8e6) ≈ L88, var(--cool-text-muted, #a0a0c0) ≈ L70, var(--cool-text-dim, #7a7a99) ≈ L54,
      // var(--cool-text-faint, #5a5a8a) ≈ L45).
      const rgb = hexToRgb(surfaceHue)
      if (rgb) {
        const { h } = rgbToHsl(rgb.r, rgb.g, rgb.b)
        const sat = 12
        root.style.setProperty('--cool-text', hslToHex(h, sat, 88))
        root.style.setProperty('--cool-text-muted', hslToHex(h, sat, 70))
        root.style.setProperty('--cool-text-dim', hslToHex(h, sat, 54))
        root.style.setProperty('--cool-text-faint', hslToHex(h, sat, 45))
      }
    }
  }
}

interface Settings {
  accent_color?: string
  surface_hue?: string
}

/**
 * Reads user-configurable theme colors from the API on boot, applies them
 * as CSS custom properties on :root. Subscribes to the WS event stream so
 * changes from the Settings page take effect live without restarting.
 */
export function useAccent(): void {
  useEffect(() => {
    if (!config.apiBase) return
    let cancelled = false
    apiFetch('/settings')
      .then((r) => r.json())
      .then((s: Settings) => {
        if (cancelled) return
        applyTheme(s.accent_color ?? null, s.surface_hue ?? null)
      })
      .catch(() => {
        /* fall back to CSS defaults */
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!config.apiBase || !config.apiToken) return
    const url =
      config.apiBase.replace(/^http/, 'ws') + '/events?token=' + encodeURIComponent(config.apiToken)
    let ws: WebSocket | null = null
    let retry: ReturnType<typeof setTimeout> | null = null
    let cancelled = false

    const connect = () => {
      try {
        ws = new WebSocket(url)
      } catch {
        return
      }
      ws.onmessage = (e) => {
        try {
          const evt = JSON.parse(e.data)
          if (evt?.type === 'settings.updated') {
            apiFetch('/settings')
              .then((r) => r.json())
              .then((s: Settings) => applyTheme(s.accent_color ?? null, s.surface_hue ?? null))
              .catch(() => {})
          }
        } catch {
          /* malformed */
        }
      }
      ws.onclose = () => {
        if (cancelled) return
        if (!retry)
          retry = setTimeout(() => {
            retry = null
            connect()
          }, 2000)
      }
    }
    connect()

    return () => {
      cancelled = true
      try {
        ws?.close()
      } catch {
        /* ignore */
      }
      if (retry) clearTimeout(retry)
    }
  }, [])
}
