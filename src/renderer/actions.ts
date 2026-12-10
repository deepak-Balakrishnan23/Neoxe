// File-level commands shared by keyboard shortcuts (App), the main menu (NavRail)
// and the right-panel header — one implementation each.
import { useDesignStore } from './store/useDesignStore';
import { usePrefs } from './store/usePrefs';
import { openDesignFile } from './io/fileIO';
import { generatePrototypeHtml } from '../shared/prototype';

const store = () => useDesignStore.getState();

export function newFile() { void store().openNewTab(); }

export async function openFile() {
  try {
    const opened = await openDesignFile();
    if (opened) await store().openFileInNewTab(opened);
  } catch (e) {
    alert('Open failed: ' + (e as Error).message);
  }
}

export function canSaveActive() {
  const s = store();
  return !!s.tabs.find(t => t.id === s.activeTabId)?.isDirty;
}

export async function saveActive() {
  const s = store();
  if (!s.activeTabId || !canSaveActive()) return;
  const res = await s.saveTab(s.activeTabId);
  if (res.saved) s.showToast(res.firstSave ? 'Saved' : 'Latest changes updated');
}

export function openExport() { store().setExportOpen(true); }
export function openPreferences() { usePrefs.getState().setPrefsOpen(true); }

export function presentPrototype() {
  const s = store();
  const page = s.activePage();
  if (!s.file || !page) return;
  // Only top-level FRAMES become screens (Figma model) — with none, the generated HTML
  // is an empty shell that opens as a blank tab with zero explanation.
  const hasFrame = page.childIds.some(id => page.objects[id]?.type === 'frame');
  if (!hasFrame) { s.showToast('Add a frame before presenting — content outside a frame can’t be shown'); return; }
  const html = generatePrototypeHtml(s.file, page);
  window.open(URL.createObjectURL(new Blob([html], { type: 'text/html' })), '_blank');
}

// Canvas viewport commands — Canvas owns the viewport and listens for these.
export type ZoomCommand = 'in' | 'out' | 'fit' | 'selection' | number;
export function zoomCanvas(cmd: ZoomCommand) {
  window.dispatchEvent(new CustomEvent<ZoomCommand>('canvas:zoom', { detail: cmd }));
}
