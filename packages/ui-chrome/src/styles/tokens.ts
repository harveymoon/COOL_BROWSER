// Dark-first palette. The user's intent is dark-only for the foreseeable
// future — there is no light-mode toggle. See memory: feedback-dark-mode-default.
//
// `accent` is user-configurable via Settings (PUT /settings accent_color).
// It's wired through as a CSS custom property `--cool-accent` on :root, so
// inline styles using `tokens.accent` will pick up the live value. The hex
// literal is a fallback only used before the API responds.
export const tokens = {
  bg: 'var(--cool-bg, #0d0d14)',
  surface: 'var(--cool-surface, #141422)',
  surfaceMuted: 'var(--cool-surface-muted, #0f0f1a)',
  border: 'var(--cool-border, #20203a)',
  borderStrong: 'var(--cool-border-strong, #2c2c52)',
  hover: 'var(--cool-hover, #1c1c33)',
  active: 'var(--cool-active, #26264d)',
  accent: 'var(--cool-accent, #7c7cff)',
  accentGlow: 'var(--cool-accent, #9d7cff)',
  cyan: '#7ce8ff',
  // Text colors derive from the user's surface_hue (set in useAccent)
  // so a non-blue theme doesn't leave text floating in blue-grey.
  text: 'var(--cool-text, #d8d8e6)',
  textMuted: 'var(--cool-text-muted, #a0a0c0)',
  textDim: 'var(--cool-text-dim, #7a7a99)',
  textFaint: 'var(--cool-text-faint, #5a5a8a)',
  danger: '#ff7c8a',
  radius: 8,
  radiusSm: 4,
  fontStack: '-apple-system, "Segoe UI", system-ui, sans-serif',
} as const
