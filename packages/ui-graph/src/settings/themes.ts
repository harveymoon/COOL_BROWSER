/**
 * Curated dark theme presets. Each is hand-tuned so the accent reads well
 * over the derived surface ladder (bg / surface / surface-muted / border /
 * hover / active are computed from `surface` in useAccent.ts via HSL
 * lightness steps that preserve hue + saturation).
 *
 * Picking a preset just applies both settings via PUT /settings; the live
 * WS broadcast re-themes every visible surface within milliseconds.
 */

export interface ThemePreset {
  id: string
  name: string
  description: string
  accent: string
  surface: string
}

export const THEME_PRESETS: ReadonlyArray<ThemePreset> = [
  {
    id: 'midnight',
    name: 'Midnight',
    description: 'Default — deep navy + violet',
    accent: '#7c7cff',
    surface: '#20203a',
  },
  {
    id: 'forest',
    name: 'Forest',
    description: 'Mossy dark + lime',
    accent: '#7cd992',
    surface: '#1f3326',
  },
  {
    id: 'plum',
    name: 'Plum',
    description: 'Wine + orchid',
    accent: '#e88ad1',
    surface: '#2e1830',
  },
  {
    id: 'ember',
    name: 'Ember',
    description: 'Charcoal + warm amber',
    accent: '#ffb46e',
    surface: '#2a1d1a',
  },
  {
    id: 'cyber',
    name: 'Cyber',
    description: 'Pure dark + electric teal',
    accent: '#5fd0c8',
    surface: '#14141c',
  },
  {
    id: 'slate',
    name: 'Slate',
    description: 'Neutral grey + sky blue',
    accent: '#7cb6ff',
    surface: '#1c1e24',
  },
  {
    id: 'aurora',
    name: 'Aurora',
    description: 'Deep teal + ice',
    accent: '#a5e8ff',
    surface: '#1a2438',
  },
  {
    id: 'mono',
    name: 'Mono',
    description: 'Black + bone — minimalist',
    accent: '#e6e6e6',
    surface: '#1a1a1a',
  },
  {
    id: 'crimson',
    name: 'Crimson',
    description: 'Bruise + coral',
    accent: '#ff7c8a',
    surface: '#2a1620',
  },
]

/** Find the preset that matches the user's saved values (or null for custom). */
export function findActivePreset(
  accent: string | null | undefined,
  surface: string | null | undefined,
): ThemePreset | null {
  if (!accent || !surface) return null
  const a = accent.toLowerCase()
  const s = surface.toLowerCase()
  return (
    THEME_PRESETS.find((t) => t.accent.toLowerCase() === a && t.surface.toLowerCase() === s) ?? null
  )
}
