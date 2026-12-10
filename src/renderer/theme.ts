// CSS-variable-backed UI tokens. Every color resolves to a CSS custom property,
// so flipping document[data-theme] re-themes the whole app instantly with no
// React re-render. Dark + light values (Figma UI3) are defined in index.html.

export const T = {
  // Surfaces
  bgApp: 'var(--bg-app)',
  bgPanel: 'var(--bg-panel)',
  bgCanvas: 'var(--bg-canvas)',
  bgElevated: 'var(--bg-elevated)',
  bgElevated2: 'var(--bg-elevated-2)',
  bgInset: 'var(--bg-inset)',

  // Borders
  border: 'var(--border)',
  borderStrong: 'var(--border-strong)',

  // Text
  text: 'var(--text)',
  textSecondary: 'var(--text-secondary)',
  textMuted: 'var(--text-muted)',
  textFaint: 'var(--text-faint)',

  // Accent
  accent: 'var(--accent)',
  accentHover: 'var(--accent-hover)',
  accentSoft: 'var(--accent-soft)',
  accentSoftHover: 'var(--accent-soft-hover)',
  accentTextOnSoft: 'var(--accent-text)',
  accentText: '#FFFFFF',

  success: 'var(--success)',
  warning: 'var(--warning)',
  danger: 'var(--danger)',
  comment: 'var(--comment)',

  // Menus / tooltips (dark in both themes, like Figma)
  menuBg: 'var(--menu-bg)',
  menuText: 'var(--menu-text)',
  menuTextSecondary: 'var(--menu-text-secondary)',
  menuBorder: 'var(--menu-border)',

  // Radii — Figma radius-small / medium / large
  rSm: 2, rMd: 5, rLg: 13,

  // Elevation
  shadowPopover: 'var(--shadow-popover)',
  shadowDialog: 'var(--shadow-dialog)',
  shadowFloat: 'var(--shadow-float)',

  font: '"Inter", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  mono: 'ui-monospace, "SF Mono", Menlo, monospace',
} as const;

// ── Canvas-2D colors (real hex; CSS vars can't be used in canvas fillStyle) ────
// These are mutated on theme switch so the rAF render loop picks them up.
// Selection blue is Figma's canvas selection color (#0D99FF) in both themes.
export const canvasColors = {
  backdrop: '#1e1e1e',
  accent: '#0D99FF',
  accentFill: 'rgba(13,153,255,0.08)',
  accentLine: 'rgba(13,153,255,0.6)',
  handleFill: '#FFFFFF',
};

export type ThemeMode = 'dark' | 'light';

export function setThemeMode(mode: ThemeMode) {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = mode;
  }
  canvasColors.backdrop = mode === 'light' ? '#f5f5f5' : '#1e1e1e';
}
