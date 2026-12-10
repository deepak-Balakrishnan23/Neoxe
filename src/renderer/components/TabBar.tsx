import React, { useState, useRef, useEffect } from 'react';
import { useDesignStore, Tab } from '../store/useDesignStore';
import Icon from './Icon';

// Document tab strip above the editor, modelled on the Figma desktop app's tab bar
// (Figma web has none). Flat 40px tabs; the active tab takes the panel color so it
// reads as attached to the editor chrome. Horizontally scrolls on overflow.
export default function TabBar() {
  const { tabs, activeTabId, setActiveTab, requestCloseTab, openNewTab, renameTab } = useDesignStore();

  return (
    <div style={styles.scroller}>
      {tabs.map(tab => (
        <TabPill
          key={tab.id}
          tab={tab}
          active={tab.id === activeTabId}
          onActivate={() => setActiveTab(tab.id)}
          onClose={() => requestCloseTab(tab.id)}
          onRename={(name) => { void renameTab(tab.id, name); }}
        />
      ))}
      <button
        className="hover-fill"
        style={styles.addBtn}
        title="New tab (⌘N)"
        aria-label="New tab"
        onClick={() => { void openNewTab(); }}
      >
        <Icon name="plus" size={16} strokeWidth={1} />
      </button>
    </div>
  );
}

function TabPill({ tab, active, onActivate, onClose, onRename }: {
  tab: Tab; active: boolean; onActivate: () => void; onClose: () => void; onRename: (name: string) => void;
}) {
  const [hover, setHover] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(tab.filename);
  const inputRef = useRef<HTMLInputElement>(null);
  // Refs guard against the Enter→blur double-commit and the Escape (cancel) path.
  const editingRef = useRef(false);
  const cancelledRef = useRef(false);

  // Close affordance: always shown on the active tab, on hover for inactive tabs.
  const showClose = (active || hover) && !editing;
  // When there are unsaved changes and the × is hidden, show a dirty dot instead.
  const showDot = tab.isDirty && !showClose && !editing;

  useEffect(() => {
    if (editing && inputRef.current) { inputRef.current.focus(); inputRef.current.select(); }
  }, [editing]);

  // Commit on any click outside the input. The canvas/toolbar call preventDefault on
  // mousedown (keeping their own focus), so the input never blurs — we can't rely on
  // onBlur alone. Capture-phase listener runs before those handlers swallow the event.
  useEffect(() => {
    if (!editing) return;
    const onDown = (e: MouseEvent) => {
      if (inputRef.current && !inputRef.current.contains(e.target as Node)) finish();
    };
    document.addEventListener('mousedown', onDown, true);
    return () => document.removeEventListener('mousedown', onDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  const begin = () => { cancelledRef.current = false; setDraft(tab.filename); setEditing(true); editingRef.current = true; };
  const finish = () => {
    if (!editingRef.current) return;            // already committed (e.g. Enter then blur)
    editingRef.current = false;
    setEditing(false);
    if (cancelledRef.current) { setDraft(tab.filename); return; }   // Escape → revert
    onRename(inputRef.current?.value ?? draft);  // read live value; store trims + 'Untitled' fallback
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(); }
    else if (e.key === 'Escape') { e.preventDefault(); cancelledRef.current = true; finish(); }
  };

  return (
    <div
      style={{
        ...styles.tab,
        background: active ? 'var(--bg-panel)' : hover ? 'var(--bg-elevated)' : 'transparent',
        color: active ? 'var(--text)' : 'var(--text-secondary)',
      }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onMouseDown={e => { if (e.button === 0 && !editing) onActivate(); }}
      title={tab.filename}
    >
      {editing ? (
        <input
          ref={inputRef}
          style={styles.input}
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          onBlur={finish}
          onMouseDown={e => e.stopPropagation()}
          onClick={e => e.stopPropagation()}
        />
      ) : (
        <span style={styles.label} onDoubleClick={e => { e.stopPropagation(); begin(); }}>{tab.filename}</span>
      )}
      {showDot && <span style={styles.dot} />}
      {showClose && (
        <button
          style={styles.close}
          aria-label="Close tab"
          title="Close"
          onMouseDown={e => { e.stopPropagation(); }}
          onClick={e => { e.stopPropagation(); onClose(); }}
          className="hover-fill"
        >
          <Icon name="close" size={12} />
        </button>
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  scroller: {
    display: 'flex', alignItems: 'stretch', flexShrink: 0, height: 40,
    minWidth: 0, overflowX: 'auto', overflowY: 'hidden',
    background: 'var(--bg-canvas)', borderBottom: '1px solid var(--border)',
    scrollbarWidth: 'none', // hide the scrollbar but keep scrollability
  },
  tab: {
    display: 'flex', alignItems: 'center', gap: 4, flex: '0 0 auto',
    maxWidth: 200, minWidth: 96, padding: '0 8px 0 16px',
    borderRight: '1px solid var(--border)', cursor: 'default', userSelect: 'none',
  },
  label: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  input: {
    flex: 1, minWidth: 0, width: '100%', height: 24,
    background: 'var(--bg-panel)', border: '1px solid var(--accent)', borderRadius: 5,
    color: 'var(--text)', padding: '0 4px', outline: 'none',
  },
  dot: { width: 6, height: 6, borderRadius: '50%', background: 'var(--text-secondary)', flexShrink: 0, margin: '0 9px' },
  close: {
    width: 24, height: 24, borderRadius: 5, flexShrink: 0,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: 'transparent', border: 'none', cursor: 'pointer', color: 'inherit', padding: 0,
  },
  addBtn: {
    width: 24, height: 24, borderRadius: 5, flexShrink: 0, alignSelf: 'center', margin: '0 8px',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)',
  },
};
