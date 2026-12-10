import React, { useEffect, useRef, useState } from 'react';
import { useDesignStore, ToolType } from '../store/useDesignStore';
import Icon, { IconName } from './Icon';
import Menu from './Menu';
import { T } from '../theme';
import { ui } from '../ui';
import { importImageFiles, IMAGE_ACCEPT_ATTR } from '../io/imageImport';

type Tool = { id: ToolType; icon: IconName; shortcut: string; label: string };

// Figma toolbelt groups. A group with several tools gets a 16px flyout chevron and
// its main button shows the last tool used from that group.
const GROUPS: { label: string; tools: Tool[] }[] = [
  { label: 'Move tools', tools: [
    { id: 'select', icon: 'cursor', shortcut: 'V', label: 'Move' },
    { id: 'hand', icon: 'hand', shortcut: 'H', label: 'Hand tool' },
  ] },
  { label: 'Frame', tools: [{ id: 'frame', icon: 'frame', shortcut: 'F', label: 'Frame' }] },
  { label: 'Shape tools', tools: [
    { id: 'rect', icon: 'rect', shortcut: 'R', label: 'Rectangle' },
    { id: 'line', icon: 'line', shortcut: 'L', label: 'Line' },
    { id: 'arrow', icon: 'arrow', shortcut: '⇧L', label: 'Arrow' },
    { id: 'ellipse', icon: 'ellipse', shortcut: 'O', label: 'Ellipse' },
    { id: 'polygon', icon: 'polygon', shortcut: '', label: 'Polygon' },
    { id: 'star', icon: 'star', shortcut: '', label: 'Star' },
    { id: 'image', icon: 'image', shortcut: '⇧⌘K', label: 'Place image' },
  ] },
  { label: 'Pen', tools: [{ id: 'pen', icon: 'pen', shortcut: 'P', label: 'Pen' }] },
  { label: 'Text', tools: [{ id: 'text', icon: 'text', shortcut: 'T', label: 'Text' }] },
];

// Figma UI3 toolbelt: floating 48px bar 12px above the bottom edge, color-bg fill,
// 13px radius, elevation-200; 32×32 r5 tools (brand fill when active), 16×32 flyout chevrons.
export default function FloatingToolbar() {
  const { activeTool, setActiveTool } = useDesignStore();
  const imageInputRef = useRef<HTMLInputElement>(null);
  const [lastUsed, setLastUsed] = useState<Record<string, Tool>>({});
  const [flyout, setFlyout] = useState<{ el: HTMLElement; group: number } | null>(null);

  // ⇧⌘K from the canvas opens the image picker here.
  useEffect(() => {
    const open = () => imageInputRef.current?.click();
    window.addEventListener('tool:place-image', open);
    return () => window.removeEventListener('tool:place-image', open);
  }, []);

  const pick = (g: { label: string }, t: Tool) => {
    setLastUsed(m => ({ ...m, [g.label]: t }));
    if (t.id === 'image') { imageInputRef.current?.click(); return; }
    setActiveTool(t.id);
  };

  return (
    <div style={styles.wrap}>
      <input
        ref={imageInputRef} type="file" accept={IMAGE_ACCEPT_ATTR} multiple style={{ display: 'none' }}
        onChange={async (e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length === 0) return;
          const imgs = await importImageFiles(files);
          if (imgs.length > 0) {
            window.dispatchEvent(new CustomEvent('tool:images-loaded', { detail: imgs }));
          } else {
            alert('Could not import that image. Supported: PNG, JPG, GIF, WEBP, BMP, SVG, HEIC.');
          }
        }}
      />
      <div style={styles.bar} role="toolbar" aria-label="Tools">
        {GROUPS.map((g, gi) => {
          const active = g.tools.find(t => t.id === activeTool);
          const shown = active ?? lastUsed[g.label] ?? g.tools[0];
          if (g.tools.length === 1) return <ToolButton key={g.label} tool={shown} active={!!active} onClick={() => pick(g, shown)} />;
          const open = flyout?.group === gi;
          return (
            <div key={g.label} style={styles.group}>
              <ToolButton tool={shown} active={!!active} onClick={() => pick(g, shown)} />
              <button
                className={open ? undefined : 'hover-fill'}
                style={{ ...styles.chevron, ...(open ? { background: T.bgElevated } : {}) }}
                aria-label={g.label}
                onClick={e => setFlyout(open ? null : { el: e.currentTarget.parentElement as HTMLElement, group: gi })}
              >
                <Icon name="chevron-down" size={16} strokeWidth={1} />
              </button>
            </div>
          );
        })}
      </div>
      {flyout && (
        <Menu anchor={flyout.el} placement="above" minWidth={180} onClose={() => setFlyout(null)}
          items={GROUPS[flyout.group].tools.map(t => ({
            label: t.label, hint: t.shortcut, icon: t.icon, checked: t.id === activeTool,
            onSelect: () => pick(GROUPS[flyout.group], t),
          }))} />
      )}
    </div>
  );
}

function ToolButton({ tool, active, onClick }: { tool: Tool; active: boolean; onClick: () => void }) {
  const [hover, setHover] = useState(false);
  return (
    <div style={{ position: 'relative' }} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <button
        onClick={onClick}
        aria-label={tool.label}
        aria-pressed={active}
        style={{
          ...styles.toolBtn,
          background: active ? T.accent : hover ? T.bgElevated : 'transparent',
          color: active ? '#fff' : T.text,
        }}
      >
        <Icon name={tool.icon} size={24} strokeWidth={1} />
      </button>
      {hover && (
        <div style={styles.tip}>
          {tool.label} <span style={{ color: T.menuTextSecondary }}>{tool.shortcut}</span>
        </div>
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  wrap: {
    position: 'absolute', bottom: 12, left: '50%', transform: 'translateX(-50%)',
    zIndex: 50, pointerEvents: 'none',
  },
  bar: {
    pointerEvents: 'auto', display: 'flex', alignItems: 'center', gap: 8,
    height: 48, padding: 8, background: T.bgPanel, borderRadius: T.rLg, boxShadow: T.shadowFloat,
  },
  group: { display: 'flex', alignItems: 'center', gap: 1 },
  toolBtn: {
    border: 'none', width: 32, height: 32, padding: 4, borderRadius: T.rMd, cursor: 'pointer',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  },
  chevron: {
    border: 'none', width: 16, height: 32, padding: '4px 0', borderRadius: T.rMd, cursor: 'pointer',
    display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'transparent', color: T.text,
  },
  tip: { ...ui.tooltip, bottom: '100%', left: '50%', transform: 'translateX(-50%)', marginBottom: 16 },
};
