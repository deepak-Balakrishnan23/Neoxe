// Shared Figma UI3 primitives (style objects). Measured from figma.com's editor DOM:
// 24px controls, 5px radius, 11px Inter (450 regular / 550 strong), 16px panel gutter,
// 40px section headers, 32px tree rows, #1e1e1e menus with 13px radius.
// One definition per primitive — panels compose these instead of redefining them.
import type { CSSProperties } from 'react';
import { T } from './theme';

const S = <K extends string>(o: Record<K, CSSProperties>) => o;

export const ui = S({
  // ── Panels / sections ────────────────────────────────────────────────────
  // Section: 12px bottom padding + 1px divider. Header row: 40px, padding 0 8 0 16,
  // title 11/550, trailing 24px icon buttons.
  section: { paddingBottom: 12, borderBottom: `1px solid ${T.border}` },
  sectionHeader: {
    display: 'flex', alignItems: 'center', gap: 4, height: 40, padding: '0 8px 0 16px',
  },
  sectionTitle: { flex: 1, minWidth: 0, fontWeight: 550, color: T.text },
  sectionTitleEmpty: { flex: 1, minWidth: 0, fontWeight: 550, color: T.textSecondary },
  // Control rows: 24px tall, 8px apart, 16px left / 8px right gutter, 24px trailing slot.
  row: { display: 'flex', alignItems: 'center', gap: 8, minHeight: 24, padding: '0 8px 0 16px', marginTop: 8 },
  rowFirst: { display: 'flex', alignItems: 'center', gap: 8, minHeight: 24, padding: '0 8px 0 16px' },

  // ── Inputs ───────────────────────────────────────────────────────────────
  // Field container: 24px, bg-secondary fill, 1px border of the same color (→ border on hover,
  // accent on focus), 5px radius. Leading label/icon slot is 24px wide, text-secondary.
  field: {
    display: 'flex', alignItems: 'center', height: 24, minWidth: 0,
    background: T.bgInset, border: `1px solid ${T.bgInset}`, borderRadius: T.rMd,
    color: T.text, overflow: 'hidden',
  },
  fieldLabel: {
    width: 24, flexShrink: 0, alignSelf: 'stretch', display: 'flex', alignItems: 'center',
    justifyContent: 'center', color: T.textSecondary, userSelect: 'none',
  },
  fieldInput: {
    flex: 1, minWidth: 0, height: '100%', background: 'transparent', border: 'none',
    outline: 'none', color: T.text, padding: '0 8px 0 0',
  },
  input: {
    height: 24, minWidth: 0, background: T.bgInset, border: `1px solid ${T.bgInset}`,
    borderRadius: T.rMd, color: T.text, padding: '0 8px', outline: 'none',
  },
  select: {
    height: 24, minWidth: 0, background: T.bgInset, border: `1px solid ${T.bgInset}`,
    borderRadius: T.rMd, color: T.text, padding: '0 4px 0 8px', outline: 'none', cursor: 'pointer',
  },

  // ── Buttons ──────────────────────────────────────────────────────────────
  iconBtn: {
    width: 24, height: 24, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: 'transparent', border: 'none', borderRadius: T.rMd, color: T.text, cursor: 'pointer', padding: 0,
  },
  iconBtn32: {
    width: 32, height: 32, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: 'transparent', border: 'none', borderRadius: T.rMd, color: T.text, cursor: 'pointer', padding: 0,
  },
  primaryBtn: {
    height: 24, padding: '0 12px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4,
    background: T.accent, color: '#fff', border: 'none', borderRadius: T.rMd, cursor: 'pointer', fontWeight: 450,
  },
  secondaryBtn: {
    height: 24, padding: '0 12px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4,
    background: 'transparent', color: T.text, border: 'none', outline: `1px solid ${T.borderStrong}`,
    outlineOffset: -1, borderRadius: T.rMd, cursor: 'pointer', fontWeight: 450,
  },
  dangerBtn: {
    height: 24, padding: '0 12px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    background: T.danger, color: '#fff', border: 'none', borderRadius: T.rMd, cursor: 'pointer', fontWeight: 450,
  },

  // ── Segmented control (align buttons, Design/Prototype tabs) ─────────────
  segGroup: { display: 'flex', gap: 1, borderRadius: T.rMd, overflow: 'hidden', flexShrink: 0 },
  segBtn: {
    flex: 1, height: 24, minWidth: 24, display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: T.bgInset, border: 'none', color: T.text, cursor: 'pointer', padding: 0,
  },
  segBtnActive: { background: T.bgElevated2 },
  tab: {
    height: 24, padding: '0 8px', border: 'none', borderRadius: T.rMd, cursor: 'pointer',
    background: 'transparent', color: T.textSecondary, fontWeight: 450, whiteSpace: 'nowrap',
  },
  tabActive: { background: T.bgElevated, color: T.text, fontWeight: 550 },

  // ── Popovers, menus, tooltips, dialogs ───────────────────────────────────
  popover: {
    background: T.bgPanel, borderRadius: T.rLg, boxShadow: T.shadowPopover, color: T.text,
  },
  menu: {
    position: 'fixed', zIndex: 10000, minWidth: 160, padding: '8px 0',
    background: T.menuBg, color: T.menuText, borderRadius: T.rLg, boxShadow: T.shadowPopover,
    userSelect: 'none',
  },
  // Item = 24px row with 8px inset; inner highlight pill has a 24px leading check column.
  menuItem: {
    display: 'flex', alignItems: 'center', height: 24, margin: '0 8px', padding: '0 8px 0 24px',
    borderRadius: T.rMd, cursor: 'default', whiteSpace: 'nowrap', position: 'relative', gap: 16,
  },
  menuHint: { marginLeft: 'auto', paddingLeft: 16, color: T.menuTextSecondary },
  menuSep: { height: 1, background: T.menuBorder, margin: '8px 0' },
  tooltip: {
    position: 'absolute', zIndex: 10001, pointerEvents: 'none', whiteSpace: 'nowrap',
    background: T.menuBg, color: T.menuText, borderRadius: T.rMd, padding: '4px 8px',
    boxShadow: T.shadowFloat, display: 'flex', alignItems: 'center', gap: 8,
  },
  overlay: {
    position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.5)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  },
  dialog: {
    background: T.bgPanel, color: T.text, borderRadius: T.rLg, boxShadow: T.shadowDialog,
    display: 'flex', flexDirection: 'column', overflow: 'hidden', maxHeight: 'calc(100vh - 64px)',
  },
  dialogHeader: {
    display: 'flex', alignItems: 'center', height: 40, padding: '0 8px 0 16px',
    borderBottom: `1px solid ${T.border}`, fontWeight: 550, flexShrink: 0,
  },
  dialogBody: { padding: 16, display: 'flex', flexDirection: 'column', gap: 12, overflowY: 'auto' },
  dialogFooter: {
    display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 16px',
    borderTop: `1px solid ${T.border}`, flexShrink: 0,
  },

  // ── Misc ─────────────────────────────────────────────────────────────────
  swatch: { width: 14, height: 14, borderRadius: T.rSm, flexShrink: 0, boxShadow: `inset 0 0 0 1px ${T.borderStrong}` },
  checkbox: { width: 16, height: 16, margin: 0, accentColor: 'var(--accent)', flexShrink: 0, cursor: 'pointer' },
  label: { color: T.textSecondary },
  empty: { padding: '8px 16px', color: T.textSecondary },
});
