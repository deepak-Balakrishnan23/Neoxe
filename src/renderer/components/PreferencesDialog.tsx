import React from 'react';
import { usePrefs } from '../store/usePrefs';
import { setThemeMode, T } from '../theme';
import Icon from './Icon';
import { ui } from '../ui';

export default function PreferencesDialog() {
  const prefs = usePrefs();
  // True only when the mousedown began on the backdrop itself — a drag that starts
  // inside the dialog and releases on the backdrop must not dismiss it.
  const downOnOverlay = React.useRef(false);
  // Escape closes the dialog (keyboard-dismissable, like every other modal). Effect runs
  // before the early return to satisfy rules-of-hooks; it no-ops while closed.
  React.useEffect(() => {
    if (!prefs.prefsOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') prefs.setPrefsOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [prefs.prefsOpen, prefs]);
  if (!prefs.prefsOpen) return null;

  const close = () => prefs.setPrefsOpen(false);
  const seg = (active: boolean): React.CSSProperties =>
    ({ ...ui.segBtn, gap: 4, padding: '0 8px', ...(active ? { background: T.accentSoft, color: T.accentTextOnSoft } : {}) });

  return (
    <div
      style={ui.overlay}
      onMouseDown={e => { downOnOverlay.current = e.target === e.currentTarget; }}
      onClick={e => { if (downOnOverlay.current && e.target === e.currentTarget) close(); }}
    >
      <div style={{ ...ui.dialog, width: 340 }}>
        <div style={ui.dialogHeader}>
          <span style={{ flex: 1 }}>Settings</span>
          <button style={ui.iconBtn} className="hover-fill" title="Close" onClick={close}>
            <Icon name="close" size={16} />
          </button>
        </div>

        <div style={ui.dialogBody}>
          <div style={s.groupLabel}>Appearance</div>
          <Field label="Theme">
            <div style={ui.segGroup}>
              <button
                style={seg(prefs.theme === 'light')}
                onClick={() => { prefs.set({ theme: 'light' }); setThemeMode('light'); }}>
                <Icon name="sun" size={16} /> Light
              </button>
              <button
                style={seg(prefs.theme === 'dark')}
                onClick={() => { prefs.set({ theme: 'dark' }); setThemeMode('dark'); }}>
                <Icon name="moon" size={16} /> Dark
              </button>
            </div>
          </Field>

          <div style={s.groupLabel}>Canvas</div>
          <Field label="Autosave interval">
            <select style={ui.select} value={prefs.autosaveInterval}
              onChange={e => prefs.set({ autosaveInterval: Number(e.target.value) })}>
              <option value={1000}>1 second</option>
              <option value={2000}>2 seconds</option>
              <option value={5000}>5 seconds</option>
              <option value={10000}>10 seconds</option>
            </select>
          </Field>

          <Field label="Snap to grid">
            <Toggle on={prefs.snapToGrid} onChange={v => prefs.set({ snapToGrid: v })} />
          </Field>

          <Field label="Show grid">
            <Toggle on={prefs.showGrid} onChange={v => prefs.set({ showGrid: v })} />
          </Field>

          <Field label="Grid size">
            <input style={{ ...ui.input, width: 60 }} type="number" min={2} max={100} value={prefs.gridSize}
              onChange={e => prefs.set({ gridSize: Number(e.target.value) })} />
          </Field>
        </div>

        <div style={ui.dialogFooter}>
          <button style={ui.primaryBtn} onClick={close}>Done</button>
        </div>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={s.field}>
      <span style={s.label}>{label}</span>
      {children}
    </div>
  );
}

function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button style={{ ...s.toggle, ...(on ? s.toggleOn : {}) }} onClick={() => onChange(!on)}>
      <span style={{ ...s.knob, transform: on ? 'translateX(16px)' : 'translateX(0)' }} />
    </button>
  );
}

const s: Record<string, React.CSSProperties> = {
  groupLabel: { fontWeight: 550, color: T.text },
  field: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', minHeight: 24 },
  label: { color: T.textSecondary },
  // Switch geometry kept; Figma colors: off = bg-elevated-2, on = accent, white knob.
  toggle: {
    width: 36, height: 20, borderRadius: 10, background: T.bgElevated2,
    border: 'none', cursor: 'pointer', padding: 2, position: 'relative', transition: 'background .15s',
  },
  toggleOn: { background: T.accent },
  knob: {
    display: 'block', width: 16, height: 16, borderRadius: '50%', background: '#fff', transition: 'transform .15s',
  },
};
