import React from 'react';
import { Shape, Interaction } from '../../shared/types';
import { useDesignStore } from '../store/useDesignStore';
import { api } from '../ipc/api';
import { generatePrototypeHtml } from '../../shared/prototype';
import { exportTextFile } from '../io/fileIO';
import Icon from './Icon';
import { ui } from '../ui';
import { T } from '../theme';
import { presentPrototype } from '../actions';

// Whole-flow prototype controls: pick the start screen, see every connection in one
// place, and export/present. Arrows are drawn directly on the canvas (prototype mode).
export default function PrototypePanel() {
  const { file, activePage, setFile, setSelectedIds, showToast } = useDesignStore();
  const page = activePage();
  if (!page || !file) return null;

  const frames = page.childIds.map(id => page.objects[id]).filter((s): s is Shape => s?.type === 'frame');

  // All connections on the page (any shape → frame)
  const links: { source: Shape; it: Interaction }[] = [];
  const walk = (id: string) => {
    const s = page.objects[id];
    if (!s) return;
    for (const it of (s.interactions ?? [])) {
      // Overlays are connections too — a modal/menu link belongs in this list.
      if ((it.action === 'navigate' || it.action === 'overlay') && it.targetFrameId) links.push({ source: s, it });
    }
    s.childIds.forEach(walk);
  };
  page.childIds.forEach(walk);

  const setStart = async (id: string) => {
    const res = await api.setPrototypeStart(id);
    if (res.ok && res.data) setFile(res.data);
  };

  const removeLink = async (source: Shape, itId: string) => {
    const next = (source.interactions ?? []).filter(i => i.id !== itId);
    const res = await api.applyChanges({ pageId: page.id, ops: [{ op: 'set', id: source.id, attr: 'interactions', val: next }] });
    if (res.ok && res.data) setFile(res.data);
  };

  // Only top-level FRAMES become screens (Figma model — content outside any frame can't
  // be presented). With none, generatePrototypeHtml silently returns an empty shell, which
  // reads as "the export is broken" rather than "there's nothing to export yet". Present
  // goes through the shared presentPrototype() (same guard); export is guarded here.
  const exportHtml = async () => {
    if (frames.length === 0) { showToast('Add a frame before exporting — content outside a frame can’t be shown'); return; }
    const res = await exportTextFile({
      content: generatePrototypeHtml(file, page),
      suggestedName: file.name || 'prototype',
      extension: 'html', description: 'HTML Prototype', mime: 'text/html',
    });
    if (res.saved) showToast('Prototype exported');
    // cancelled → no toast
  };

  return (
    <div style={s.panel}>
      <div style={ui.section}>
        <div style={ui.sectionHeader}><span style={ui.sectionTitle}>Start screen</span></div>
        <div style={ui.rowFirst}>
          <select style={{ ...ui.select, flex: 1 }} value={file.prototypeStartFrameId ?? frames[0]?.id ?? ''}
            onChange={e => setStart(e.target.value)}>
            {frames.length === 0 && <option value="">No frames</option>}
            {frames.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </div>
      </div>

      <div style={ui.section}>
        <div style={ui.sectionHeader}>
          <span style={ui.sectionTitle}>Connections</span>
          <span style={s.count}>{links.length}</span>
        </div>
        {links.length === 0 ? (
          <div style={s.empty}>
            No connections yet. Hover a frame's edge or corner to reveal its <span style={s.inlineDot}>⊕</span> connect
            handle, then drag it onto another frame to link them — or select a layer and add an interaction below.
          </div>
        ) : (
          links.map(({ source, it }) => {
            const target = it.targetFrameId ? page.objects[it.targetFrameId] : null;
            return (
              <div key={source.id + it.id} style={s.row} onClick={() => setSelectedIds([source.id])}
                title={`Select source layer · ${it.trigger} · ${it.transition}`}>
                <div className="hover-fill" style={s.pill}>
                  <span style={s.src}>{source.name}</span>
                  <Icon name="chevron-right" size={16} strokeWidth={1} color={T.textSecondary} />
                  <span style={s.dst}>{target?.name ?? '—'}</span>
                  <span style={s.meta}>{it.trigger}</span>
                  <button style={s.del} title="Remove connection"
                    onClick={e => { e.stopPropagation(); removeLink(source, it.id); }}>
                    <Icon name="minus" size={16} strokeWidth={1} />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div style={s.actions}>
        <button className="hover-fill" style={{ ...ui.secondaryBtn, flex: 1 }} onClick={presentPrototype}>
          <Icon name="play" size={16} /> Present
        </button>
        <button style={{ ...ui.primaryBtn, flex: 1 }} onClick={exportHtml}>
          <Icon name="export" size={16} /> Export HTML
        </button>
      </div>
    </div>
  );
}

const s: Record<string, React.CSSProperties> = {
  panel: { display: 'flex', flexDirection: 'column', overflowY: 'auto' },
  count: { color: T.textSecondary, padding: '0 8px' },
  empty: { ...ui.empty, lineHeight: '16px' },
  inlineDot: { color: T.accent, fontWeight: 550 },
  // Figma list grammar: 32px row, 8px side inset, 24px r5 pill, text at the 16px gutter.
  row: { height: 32, padding: '4px 8px', cursor: 'pointer' },
  pill: { display: 'flex', alignItems: 'center', gap: 4, height: 24, borderRadius: T.rMd, padding: '0 0 0 8px' },
  src: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: T.text },
  dst: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: T.textSecondary },
  meta: { color: T.textSecondary, textTransform: 'capitalize', flexShrink: 0 },
  del: { ...ui.iconBtn, color: T.textSecondary },
  actions: { display: 'flex', gap: 8, padding: '12px 8px 12px 16px' },
};
