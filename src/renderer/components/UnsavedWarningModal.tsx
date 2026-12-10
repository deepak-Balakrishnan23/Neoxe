import React, { useState } from 'react';
import { useDesignStore } from '../store/useDesignStore';
import { cancelAutosave, clearAutosave } from '../persistence';
import { ui } from '../ui';
import { T } from '../theme';
import Icon from './Icon';

// Shown when a tab with unsaved changes is closed. Save / Don't Save / Cancel.
export default function UnsavedWarningModal() {
  const { pendingCloseTabId, tabs, closeTab, saveTab, showToast, set } = useStoreSlice();
  const [busy, setBusy] = useState(false);

  // Escape = Cancel (the non-destructive choice) so the confirm is keyboard-dismissable.
  // Effect runs before the early return (rules of hooks); no-ops while closed.
  React.useEffect(() => {
    if (!pendingCloseTabId) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') set({ pendingCloseTabId: null }); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pendingCloseTabId, set]);

  if (!pendingCloseTabId) return null;
  const tab = tabs.find(t => t.id === pendingCloseTabId);
  if (!tab) return null;

  const onSave = async () => {
    setBusy(true);
    try {
      const res = await saveTab(tab.id);
      if (res.saved) {
        showToast(res.firstSave ? 'Saved' : 'Latest changes updated');
        await closeTab(tab.id);
      } else {
        // Save dialog was cancelled — dismiss the modal, leave the tab open.
        set({ pendingCloseTabId: null });
      }
    } finally {
      setBusy(false);
    }
  };
  const onDontSave = () => {
    // The user explicitly discarded this document's changes — drop its autosave so the
    // next launch doesn't offer to "recover" work they chose to throw away (Figma-style).
    const fileId = useDesignStore.getState().activeTabId === tab.id
      ? useDesignStore.getState().file?.id
      : tab.session?.file?.id;
    if (fileId) { cancelAutosave(); clearAutosave(fileId); }
    void closeTab(tab.id);
  };
  const onCancel = () => set({ pendingCloseTabId: null });

  return (
    <div style={ui.overlay} onMouseDown={onCancel}>
      <div style={{ ...ui.dialog, width: 320 }} onMouseDown={e => e.stopPropagation()}>
        <div style={ui.dialogHeader}>
          <span style={{ flex: 1 }}>Unsaved changes</span>
          <button style={ui.iconBtn} className="hover-fill" title="Close" onClick={onCancel} disabled={busy}>
            <Icon name="close" size={16} />
          </button>
        </div>
        <div style={{ ...ui.dialogBody, color: T.textSecondary }}>
          Save changes to “{tab.filename}” before closing?
        </div>
        <div style={ui.dialogFooter}>
          <button style={ui.dangerBtn} onClick={onDontSave} disabled={busy}>Don’t save</button>
          <div style={{ flex: 1 }} />
          <button style={ui.secondaryBtn} onClick={onCancel} disabled={busy}>Cancel</button>
          <button style={ui.primaryBtn} onClick={onSave} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </div>
  );
}

// Small typed accessor so we can also reach the raw `set` for clearing pendingCloseTabId.
function useStoreSlice() {
  const pendingCloseTabId = useDesignStore(st => st.pendingCloseTabId);
  const tabs = useDesignStore(st => st.tabs);
  const closeTab = useDesignStore(st => st.closeTab);
  const saveTab = useDesignStore(st => st.saveTab);
  const showToast = useDesignStore(st => st.showToast);
  const set = useDesignStore.setState;
  return { pendingCloseTabId, tabs, closeTab, saveTab, showToast, set };
}
