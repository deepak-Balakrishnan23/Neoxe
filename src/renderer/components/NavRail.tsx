import React, { useState } from 'react';
import { usePrefs } from '../store/usePrefs';
import { useDesignStore } from '../store/useDesignStore';
import { T } from '../theme';
import Icon, { IconName } from './Icon';
import Menu from './Menu';
import {
  newFile, openFile, saveActive, canSaveActive, openExport, openPreferences, presentPrototype,
} from '../actions';

type LeftTab = 'layers' | 'assets' | 'tokens';

// Figma UI3 navigation bar: 48px rail (+1px divider). Main-menu button (32×32 at 8,8),
// then 48×40 rail items with a 32×32 r5 highlight; the variables-style item sits 16px lower.
// Clicking the active item collapses the left panel (Figma behaviour).
export default function NavRail() {
  const { leftTab, leftPanelCollapsed, set } = usePrefs();
  useDesignStore(s => s.tabs); // re-render so "Save" enablement tracks the dirty flag
  const [menu, setMenu] = useState<HTMLElement | null>(null);

  const go = (tab: LeftTab) => {
    if (tab === leftTab && !leftPanelCollapsed) set({ leftPanelCollapsed: true });
    else set({ leftTab: tab, leftPanelCollapsed: false });
  };

  return (
    <nav style={s.rail} aria-label="Navigation">
      <button style={{ ...s.mainBtn, ...(menu ? s.active : {}) }} className={menu ? undefined : 'hover-fill'}
        title="Main menu" aria-label="Main menu"
        onClick={e => setMenu(menu ? null : e.currentTarget)}>
        <Icon name="logo" size={24} />
      </button>
      <div style={{ height: 16 }} />
      <RailItem icon="layers" label="File" active={!leftPanelCollapsed && leftTab === 'layers'} onClick={() => go('layers')} />
      <RailItem icon="assets" label="Assets" active={!leftPanelCollapsed && leftTab === 'assets'} onClick={() => go('assets')} />
      <div style={{ height: 16 }} />
      <RailItem icon="tokens" label="Tokens" active={!leftPanelCollapsed && leftTab === 'tokens'} onClick={() => go('tokens')} />

      {menu && (
        <Menu anchor={menu} minWidth={220} onClose={() => setMenu(null)} items={[
          { label: 'New design file', hint: '⌘N', onSelect: newFile },
          { label: 'Open…', hint: '⌘O', onSelect: () => void openFile() },
          { label: 'Save', hint: '⌘S', disabled: !canSaveActive(), onSelect: () => void saveActive() },
          'sep',
          { label: 'Export…', hint: '⌘E', onSelect: openExport },
          { label: 'Present prototype', onSelect: presentPrototype },
          'sep',
          { label: leftPanelCollapsed ? 'Show left panel' : 'Hide left panel', hint: '⌘\\', onSelect: () => set({ leftPanelCollapsed: !leftPanelCollapsed }) },
          { label: 'Preferences…', hint: '⌘,', onSelect: openPreferences },
        ]} />
      )}
    </nav>
  );
}

function RailItem({ icon, label, active, onClick }: { icon: IconName; label: string; active: boolean; onClick: () => void }) {
  return (
    <button style={s.item} title={label} aria-label={label} aria-pressed={active} onClick={onClick}>
      <span style={{ ...s.itemInner, ...(active ? s.active : {}) }} className={active ? undefined : 'hover-fill'}>
        <Icon name={icon} size={24} strokeWidth={1} />
      </span>
    </button>
  );
}

const s: Record<string, React.CSSProperties> = {
  rail: {
    width: 49, flexShrink: 0, display: 'flex', flexDirection: 'column', alignItems: 'stretch',
    padding: '8px 0 16px', background: T.bgPanel, borderRight: `1px solid ${T.border}`,
  },
  mainBtn: {
    width: 32, height: 32, margin: '0 8px', padding: 4, display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: 'transparent', border: 'none', borderRadius: T.rMd, color: T.text, cursor: 'pointer',
  },
  item: {
    width: 48, height: 40, padding: '4px 0', display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: 'transparent', border: 'none', color: T.text, cursor: 'pointer',
  },
  itemInner: { width: 32, height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: T.rMd },
  active: { background: T.accentSoft },
};
