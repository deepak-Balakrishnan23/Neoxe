import React, { useState } from 'react';
import { useDesignStore } from '../store/useDesignStore';
import { usePrefs } from '../store/usePrefs';
import { ui } from '../ui';
import { T } from '../theme';
import Icon from './Icon';
import Menu from './Menu';
import { presentPrototype, openExport, zoomCanvas } from '../actions';

// Figma UI3 right-panel top: 48px toolbar (Present ▸ + primary action), then the
// 33px tab header (Design / Prototype / Inspect … zoom %) with a bottom divider.
export default function RightPanelHeader() {
  const { rightMode, setRightMode, canvasZoom } = useDesignStore();
  const hasSelection = useDesignStore(s => s.selectedIds.size > 0);
  const { showRulers, showPixelGrid, showGuides, set: setPrefs } = usePrefs();
  const [zoomMenu, setZoomMenu] = useState<HTMLElement | null>(null);

  const tab = (mode: typeof rightMode, label: string) => (
    <button key={mode} className={rightMode === mode ? undefined : 'hover-fill'}
      style={{ ...ui.tab, ...(rightMode === mode ? ui.tabActive : {}) }}
      onClick={() => setRightMode(mode)}>{label}</button>
  );

  return (
    <>
      <div style={s.toolbar}>
        <button className="hover-fill" style={ui.iconBtn32} title="Present prototype" aria-label="Present" onClick={presentPrototype}>
          <Icon name="play" size={24} />
        </button>
        <button style={s.primary} title="Export (⌘E)" onClick={openExport}>Export</button>
      </div>
      <div style={s.tabs}>
        {tab('design', 'Design')}
        {tab('prototype', 'Prototype')}
        {tab('inspect', 'Inspect')}
        <button
          className={zoomMenu ? undefined : 'hover-fill'}
          style={{ ...s.zoom, ...(zoomMenu ? s.zoomOpen : {}) }}
          title="Zoom / view options"
          onClick={e => setZoomMenu(zoomMenu ? null : e.currentTarget)}
        >
          <span style={{ flex: 1, textAlign: 'left' }}>{Math.round(canvasZoom * 100)}%</span>
          <Icon name="chevron-down" size={16} strokeWidth={1} />
        </button>
      </div>
      {zoomMenu && (
        <Menu anchor={zoomMenu} align="right" minWidth={200} onClose={() => setZoomMenu(null)} items={[
          { label: 'Zoom in', hint: '⌘+', onSelect: () => zoomCanvas('in') },
          { label: 'Zoom out', hint: '⌘−', onSelect: () => zoomCanvas('out') },
          { label: 'Zoom to fit', hint: '⇧1', onSelect: () => zoomCanvas('fit') },
          { label: 'Zoom to selection', hint: '⇧2', disabled: !hasSelection, onSelect: () => zoomCanvas('selection') },
          { label: 'Zoom to 50%', onSelect: () => zoomCanvas(0.5) },
          { label: 'Zoom to 100%', hint: '⇧0', onSelect: () => zoomCanvas(1) },
          { label: 'Zoom to 200%', onSelect: () => zoomCanvas(2) },
          'sep',
          { label: 'Pixel grid', hint: "⇧'", checked: showPixelGrid, onSelect: () => setPrefs({ showPixelGrid: !showPixelGrid }) },
          { label: 'Rulers', hint: '⌘⇧R', checked: showRulers, onSelect: () => setPrefs({ showRulers: !showRulers }) },
          { label: 'Guides', hint: '⌘⇧;', checked: showGuides, onSelect: () => setPrefs({ showGuides: !showGuides }) },
        ]} />
      )}
    </>
  );
}

const s: Record<string, React.CSSProperties> = {
  toolbar: { height: 48, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 4, padding: '0 8px' },
  primary: { ...ui.primaryBtn, height: 32 },
  tabs: {
    height: 33, flexShrink: 0, display: 'flex', alignItems: 'flex-start', gap: 2,
    padding: '0 8px', borderBottom: `1px solid ${T.border}`,
  },
  zoom: {
    marginLeft: 'auto', minWidth: 44, height: 24, display: 'flex', alignItems: 'center',
    padding: '4px 0 4px 8px', border: 'none', // Figma: 4 4 4 12 — trimmed so a 3rd tab (Inspect) fits 240px
    borderRadius: T.rMd, background: 'transparent',
    color: T.text, cursor: 'pointer', whiteSpace: 'nowrap', gap: 2,
  },
  zoomOpen: { background: T.accentSoft, color: T.accentTextOnSoft },
};
