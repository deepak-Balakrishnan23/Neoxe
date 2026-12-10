import React, { useState } from 'react';
import { DesignFile, ChangeOp } from '../../shared/types';
import { useDesignStore } from '../store/useDesignStore';
import { api } from '../ipc/api';
import ColorPicker from './ColorPicker';
import Icon, { IconName } from './Icon';
import { ui } from '../ui';
import { T } from '../theme';

type Tab = 'components' | 'colors' | 'typography';

const TABS: { id: Tab; label: string }[] = [
  { id: 'components', label: 'Components' },
  { id: 'colors', label: 'Colors' },
  { id: 'typography', label: 'Typography' },
];

export default function AssetsPanel() {
  const [tab, setTab] = useState<Tab>('components');
  const { file } = useDesignStore();
  if (!file) return <div style={ui.empty}>No file open</div>;

  return (
    <div style={styles.panel}>
      <div style={styles.tabs}>
        {TABS.map(t => (
          <button
            key={t.id}
            className={tab === t.id ? undefined : 'hover-fill'}
            style={{ ...ui.tab, ...(tab === t.id ? ui.tabActive : {}) }}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div style={styles.content}>
        {tab === 'components' && <ComponentsTab />}
        {tab === 'colors' && <ColorsTab />}
        {tab === 'typography' && <TypographyTab />}
      </div>
    </div>
  );
}

// ── Components tab ────────────────────────────────────────────────────────────

function ComponentsTab() {
  const { file } = useDesignStore();
  const components = file ? Object.entries(file.components) : [];

  return (
    <div>
      <div style={ui.sectionHeader}><span style={ui.sectionTitle}>Local components</span></div>
      {components.length === 0 ? (
        <div style={ui.empty}>No components yet. Select a layer and press ⌘K to create one.</div>
      ) : (
        <div style={styles.grid}>
          {components.map(([componentId, entry]) => (
            <ComponentCard
              key={componentId}
              componentId={componentId}
              name={entry.name}
              file={file!}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function ComponentCard({ componentId, name, file }: { componentId: string; name: string; file: DesignFile }) {
  const comp = file.components[componentId];
  const masterPage = file.pages.find(p => p.id === comp?.pageId);
  const master = masterPage?.objects[comp?.shapeId ?? ''];

  const mainColor = master?.fills[0]?.type === 'solid' ? (master.fills[0] as any).color : '#0D99FF';
  const icon: IconName = master?.type === 'text' ? 'text' : master?.type === 'circle' ? 'ellipse' : master?.type === 'frame' ? 'frame' : 'rect';

  return (
    <div
      draggable
      onDragStart={e => {
        e.dataTransfer.setData('component-id', componentId);
        e.dataTransfer.effectAllowed = 'copy';
      }}
      className="hover-fill"
      style={styles.compCard}
      title={`Drag to canvas to create an instance of "${name}"`}
    >
      <div style={{ ...styles.compPreview, background: mainColor }}>
        <Icon name={icon} size={16} color="#fff" style={{ opacity: 0.7 }} />
      </div>
      <div style={styles.compName}>{name}</div>
    </div>
  );
}

// ── Colors tab ────────────────────────────────────────────────────────────────

function ColorsTab() {
  const { file, setFile, selectedIds, activePage } = useDesignStore();
  const colors = file?.colors ?? [];
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editAnchor, setEditAnchor] = useState<DOMRect | null>(null);
  const editRef = React.useRef<HTMLDivElement>(null);

  const applyColor = async (hex: string, opacity: number) => {
    const page = activePage();
    if (!page || selectedIds.size === 0) return;
    const ops = [...selectedIds].flatMap((id): ChangeOp[] => {
      const s = page.objects[id];
      if (!s) return [];
      if (s.type === 'text' && s.textStyle)
        return [{ op: 'set', id, attr: 'textStyle', val: { ...s.textStyle, color: hex, opacity } }];
      return [{ op: 'set', id, attr: 'fills', val: [{ type: 'solid', color: hex, opacity }] }];
    });
    if (!ops.length) return;
    const res = await api.applyChanges({ pageId: page.id, ops });
    if (res.ok && res.data) setFile(res.data);
  };

  return (
    <div>
      <div style={ui.sectionHeader}>
        <span style={ui.sectionTitle}>Colors</span>
        <button className="hover-fill" style={ui.iconBtn} title="Add color" onClick={async () => {
          const res = await api.addColor('New Color', '#0D99FF', 1);
          if (res.ok && res.data) setFile(res.data);
        }}><Icon name="plus" size={16} strokeWidth={1} /></button>
      </div>
      {colors.map(entry => (
        <div key={entry.id} style={styles.row}>
          <div className="hover-fill" style={styles.pill}>
            <div
              ref={editingId === entry.id ? editRef : undefined}
              style={{ ...ui.swatch, background: entry.color, cursor: 'pointer' }}
              title="Edit color"
              onClick={e => {
                setEditingId(entry.id);
                setEditAnchor((e.target as HTMLElement).getBoundingClientRect());
              }}
            />
            <span style={{ ...styles.name, cursor: selectedIds.size ? 'pointer' : 'default' }}
              title={selectedIds.size ? 'Apply to selection' : undefined}
              onClick={() => applyColor(entry.color, entry.opacity)}>{entry.name}</span>
            <span style={styles.meta}>{entry.color.replace('#', '').toUpperCase()}</span>
            <button style={styles.rowBtn} title="Delete color" onClick={async () => {
              const res = await api.deleteColor(entry.id);
              if (res.ok && res.data) setFile(res.data);
            }}><Icon name="minus" size={16} strokeWidth={1} /></button>
          </div>
          {editingId === entry.id && editAnchor && (
            <ColorPicker
              color={entry.color}
              opacity={entry.opacity}
              onChange={async (color, opacity) => {
                const res = await api.updateColor(entry.id, { color, opacity });
                if (res.ok && res.data) setFile(res.data);
              }}
              onClose={() => setEditingId(null)}
              anchorRect={editAnchor}
            />
          )}
        </div>
      ))}
    </div>
  );
}

// ── Typography tab ────────────────────────────────────────────────────────────

function TypographyTab() {
  const { file, setFile, selectedIds, activePage } = useDesignStore();
  const typos = file?.typographies ?? [];

  const applyTypo = async (style: any) => {
    const page = activePage();
    if (!page || selectedIds.size === 0) return;
    const ops = [...selectedIds].flatMap(id => {
      const s = page.objects[id];
      if (s?.type !== 'text') return [];
      return [{ op: 'set' as const, id, attr: 'textStyle', val: { ...s.textStyle, ...style } }];
    });
    if (!ops.length) return;
    const res = await api.applyChanges({ pageId: page.id, ops });
    if (res.ok && res.data) setFile(res.data);
  };

  return (
    <div>
      <div style={ui.sectionHeader}>
        <span style={ui.sectionTitle}>Text styles</span>
        <button className="hover-fill" style={ui.iconBtn} title="Add typography" onClick={async () => {
          // Document data (matches the sample file / renderer default), not UI chrome.
          const res = await api.addTypography('New Style', {
            fontFamily: 'system-ui, sans-serif',
            fontWeight: 400, fontSize: 16, lineHeight: 1.4, letterSpacing: 0,
          });
          if (res.ok && res.data) setFile(res.data);
        }}><Icon name="plus" size={16} strokeWidth={1} /></button>
      </div>
      {typos.map(entry => (
        <div key={entry.id} style={styles.row}>
          <div className="hover-fill" style={styles.pill}
            title={selectedIds.size ? 'Apply to selected text' : undefined}>
            {/* "Ag" sample in the style's own face, like Figma's text-style rows */}
            <span style={{
              ...styles.sample,
              fontFamily: entry.style.fontFamily,
              fontWeight: entry.style.fontWeight ?? 400,
            }}>Ag</span>
            <span
              style={{ ...styles.name, cursor: selectedIds.size ? 'pointer' : 'default' }}
              onClick={() => applyTypo(entry.style)}
            >
              {entry.name}
            </span>
            <span style={styles.meta}>{entry.style.fontSize}/{entry.style.fontWeight}</span>
            <button style={styles.rowBtn} title="Delete typography" onClick={async () => {
              const res = await api.deleteTypography(entry.id);
              if (res.ok && res.data) setFile(res.data);
            }}><Icon name="minus" size={16} strokeWidth={1} /></button>
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles: Record<string, React.CSSProperties> = {
  panel: { flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' },
  tabs: { display: 'flex', gap: 4, padding: 8, borderBottom: `1px solid ${T.border}`, flexShrink: 0 },
  content: { flex: 1, overflowY: 'auto' },
  grid: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, padding: '0 16px' },
  compCard: { borderRadius: T.rMd, overflow: 'hidden', cursor: 'grab', boxShadow: `inset 0 0 0 1px ${T.border}` },
  compPreview: { height: 56, display: 'flex', alignItems: 'center', justifyContent: 'center' },
  compName: {
    height: 24, lineHeight: '24px', padding: '0 8px', color: T.textSecondary,
    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  },
  // Figma list grammar: 32px row with 8px side inset, 24px r5 pill, text at the 16px gutter.
  row: { height: 32, padding: '4px 8px' },
  pill: { display: 'flex', alignItems: 'center', gap: 8, height: 24, borderRadius: T.rMd, padding: '0 0 0 8px' },
  name: { flex: 1, minWidth: 0, color: T.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  meta: { color: T.textSecondary, flexShrink: 0 },
  sample: { width: 16, flexShrink: 0, textAlign: 'center', color: T.text },
  rowBtn: { ...ui.iconBtn, color: T.textSecondary },
};
