import React, { useEffect, useCallback, useState, useRef } from 'react';
import TabBar from './components/TabBar';
import NavRail from './components/NavRail';
import Icon from './components/Icon';
import { ui } from './ui';
import Canvas from './components/Canvas';
import LayersPanel from './components/LayersPanel';
import PropertiesPanel from './components/PropertiesPanel';
import ExportDialog from './components/ExportDialog';
import PreferencesDialog from './components/PreferencesDialog';
import FloatingToolbar from './components/FloatingToolbar';
import UnsavedWarningModal from './components/UnsavedWarningModal';
import Toast from './components/Toast';
import { useDesignStore } from './store/useDesignStore';
import { usePrefs } from './store/usePrefs';
import { setThemeMode } from './theme';
import { newFile, openFile, saveActive, openExport, openPreferences } from './actions';
import {
  scheduleAutosave, flushAutosave, getRecoverableSessions, clearAutosave,
} from './persistence';
import { DesignFile } from '../shared/types';

export default function App() {
  const { file, openFileInNewTab, activeTabId, tabs } = useDesignStore();
  const { autosaveInterval, theme, leftPanelCollapsed } = usePrefs();
  const [recoverySessions, setRecoverySessions] = useState<DesignFile[]>([]);
  const bootstrapped = useRef(false);

  // ── Apply saved theme on load ──────────────────────────────────────────────
  useEffect(() => { setThemeMode(theme); }, [theme]);

  // ── Bootstrap: check for crash recovery only ───────────────────────────────
  // No file is created on launch — `file` stays null so the landing page shows.
  // The user enters the editor by creating, opening, or recovering a file.
  useEffect(() => {
    if (bootstrapped.current) return;
    bootstrapped.current = true;
    const sessions = getRecoverableSessions();
    if (sessions.length > 0) setRecoverySessions(sessions.map(s => s.file));
  }, []);

  // ── Autosave EVERY dirty tab (not just the active one) ─────────────────────
  // The active tab's live doc is `file`; inactive tabs' docs live in their parked session.
  // Debounced, so a burst of edits collapses to one write once you pause. Save-points keep
  // saved files out of recovery, so this never leaves a nagging banner behind.
  useEffect(() => {
    const dirtyFiles: DesignFile[] = [];
    for (const t of tabs) {
      if (!t.isDirty) continue;
      const f = t.id === activeTabId ? file : t.session?.file ?? null;
      if (f) dirtyFiles.push(f);
    }
    if (dirtyFiles.length > 0) scheduleAutosave(dirtyFiles, autosaveInterval);
  }, [file, autosaveInterval, tabs, activeTabId]);

  // ── Global keyboard shortcuts ──────────────────────────────────────────────
  const onKeyDown = useCallback(async (e: KeyboardEvent) => {
    const meta = e.metaKey || e.ctrlKey;
    // NOTE: undo/redo (⌘Z ⌘⇧Z ⌘Y) are owned exclusively by Canvas.tsx's keydown handler.
    // They used to be duplicated here too — since both listeners sit on `window`, a single
    // ⌘Z ran api.undo() twice and jumped two history steps, while ⌘⇧Z only advanced one
    // (this handler compared `e.key === 'z'`, but Shift makes it 'Z'), so undo and redo
    // drifted permanently out of step. Canvas's copy also guards against firing while a
    // text field has focus, which this one did not.
    if (meta && !e.shiftKey && e.key === 'n') { e.preventDefault(); newFile(); return; }
    // Not ⌘⌥S — that is Subtract (boolean), handled by Canvas.
    if (meta && !e.altKey && e.key === 's') { e.preventDefault(); await saveActive(); return; }
    if (meta && e.key === 'o') { e.preventDefault(); await openFile(); return; }
    if (meta && e.key === 'e') { e.preventDefault(); openExport(); return; }
    if (meta && e.key === ',') { e.preventDefault(); openPreferences(); return; }

    // NOTE: selection/clipboard/z-order shortcuts (⌘A ⌘C ⌘X ⌘V ⌘D [ ]) are owned
    // exclusively by Canvas.tsx's keydown handler. They used to be duplicated here,
    // which made every one of those shortcuts fire twice (e.g. ⌘D produced two clones).
  }, []);

  useEffect(() => {
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onKeyDown]);

  // ── Flush latest edits on exit ─────────────────────────────────────────────
  // On any close/reload/navigation, synchronously persist the newest state of every dirty
  // tab so a plain refresh doesn't lose work. We do NOT clear here — whether recovery is
  // offered is decided by save-points (a saved file won't reappear), not by whether the
  // app happened to exit cleanly. This is what makes a normal refresh recoverable.
  useEffect(() => {
    const onBeforeUnload = () => {
      const st = useDesignStore.getState();
      const dirtyFiles: DesignFile[] = [];
      for (const t of st.tabs) {
        if (!t.isDirty) continue;
        const f = t.id === st.activeTabId ? st.file : t.session?.file ?? null;
        if (f) dirtyFiles.push(f);
      }
      flushAutosave(dirtyFiles);
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  // No document open → show the landing / start page instead of the editor.
  if (!file) {
    return (
      <LandingPage
        recoverySessions={recoverySessions}
        onRecover={async () => { for (const f of recoverySessions) await openFileInNewTab(f); setRecoverySessions([]); }}
        onDiscardRecovery={() => { recoverySessions.forEach(f => clearAutosave(f.id)); setRecoverySessions([]); }}
      />
    );
  }

  return (
    <div style={styles.root}>
      <TabBar />
      <div style={styles.workspace}>
        <NavRail />
        {!leftPanelCollapsed && <LayersPanel />}
        <div style={styles.canvasWrap}>
          <Canvas />
          <FloatingToolbar />
        </div>
        <PropertiesPanel />
      </div>
      <ExportDialog />
      <PreferencesDialog />
      <UnsavedWarningModal />
      <Toast />
    </div>
  );
}

// ── Landing / start page ──────────────────────────────────────────────────────
// Shown whenever no document is open (i.e. on launch). The editor is only mounted
// once the user creates, opens, or recovers a file.

function LandingPage({ recoverySessions, onRecover, onDiscardRecovery }: {
  recoverySessions: DesignFile[];
  onRecover: () => void;
  onDiscardRecovery: () => void;
}) {
  return (
    <div style={styles.landing}>
      {recoverySessions.length > 0 && (
        <div style={styles.recovery}>
          <span style={styles.recoveryText}>
            {recoverySessions.length === 1
              ? `⚠ Unsaved changes from your last session — "${recoverySessions[0].name}"`
              : `⚠ ${recoverySessions.length} unsaved sessions from your last session`}
          </span>
          <button style={styles.recoveryBtn} onClick={onRecover}>
            {recoverySessions.length === 1 ? 'Restore' : 'Restore all'}
          </button>
          <button style={styles.recoveryDismiss} onClick={onDiscardRecovery}>Discard</button>
        </div>
      )}

      <div style={styles.landingInner}>
        <div style={styles.landingHeader}>
          <div style={styles.landingLogo}><Icon name="logo" size={24} /> Neouxe</div>
          <div style={styles.landingSub}>A local-first design tool</div>
        </div>

        <div style={styles.landingActions}>
          <button style={styles.actionCard} onClick={newFile}>
            <span style={styles.actionPlus}>+</span>
            <span style={styles.actionTitle}>New design</span>
            <span style={styles.actionDesc}>Start with a blank canvas</span>
          </button>
          <button style={styles.actionCard} onClick={() => void openFile()}>
            <span style={{ ...styles.actionPlus, background: 'var(--bg-elevated)', color: 'var(--text)' }}>↥</span>
            <span style={styles.actionTitle}>Open file…</span>
            <span style={styles.actionDesc}>Open a .design file from disk</span>
          </button>
        </div>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  root: { display: 'flex', flexDirection: 'column', height: '100vh', width: '100vw', background: 'var(--bg-panel)', overflow: 'hidden' },
  // The panels have fixed widths, so in a narrow window flex used to shrink the canvas to
  // ZERO — the artboard vanished, zoom-to-fit silently no-opped and nothing could be drawn.
  // Give the canvas a floor and let the workspace scroll instead of collapsing it.
  workspace: { display: 'flex', flex: 1, overflow: 'hidden', overflowX: 'auto' },
  canvasWrap: { flex: '1 1 360px', minWidth: 360, position: 'relative', display: 'flex', overflow: 'hidden' },
  recovery: {
    position: 'fixed', top: 0, left: 0, right: 0, zIndex: 300,
    background: 'var(--bg-panel)', borderBottom: '1px solid var(--border)',
    display: 'flex', alignItems: 'center', gap: 8, padding: '8px 16px',
  },
  recoveryText: { color: 'var(--text)', flex: 1 },
  recoveryBtn: ui.primaryBtn,
  recoveryDismiss: ui.secondaryBtn,

  // ── Landing page (Figma type scale: heading-large 24, body-large 13, body 11) ──
  landing: {
    position: 'fixed', inset: 0, background: 'var(--bg-canvas)',
    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', overflow: 'auto',
  },
  landingInner: { width: '100%', maxWidth: 560, padding: '32px 16px', display: 'flex', flexDirection: 'column', gap: 24 },
  landingHeader: { textAlign: 'center' },
  landingLogo: { fontSize: 24, lineHeight: '32px', fontWeight: 550, color: 'var(--text)', display: 'inline-flex', alignItems: 'center', gap: 8 },
  landingSub: { fontSize: 13, lineHeight: '22px', color: 'var(--text-secondary)', marginTop: 4 },
  landingActions: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 16 },
  actionCard: {
    display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4, textAlign: 'left',
    background: 'var(--bg-panel)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 13,
    padding: 16, cursor: 'pointer',
  },
  actionPlus: { width: 32, height: 32, borderRadius: 5, background: 'var(--accent)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16, marginBottom: 8 },
  actionTitle: { fontSize: 13, lineHeight: '22px', fontWeight: 550 },
  actionDesc: { color: 'var(--text-secondary)' },
};
