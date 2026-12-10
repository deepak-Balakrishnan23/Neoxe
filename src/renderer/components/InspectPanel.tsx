import React, { useState, useMemo } from 'react';
import { useDesignStore } from '../store/useDesignStore';
import { generateCode, CodeFormat } from '../../shared/codegen';
import Icon from './Icon';
import { ui } from '../ui';
import { T } from '../theme';

const FORMATS: { id: CodeFormat; label: string }[] = [
  { id: 'css', label: 'CSS' },
  { id: 'html', label: 'HTML' },
  { id: 'svg', label: 'SVG' },
  { id: 'react', label: 'React' },
  { id: 'tailwind', label: 'Tailwind' },
];

export default function InspectPanel() {
  const { activePage, selectedIds } = useDesignStore();
  const [format, setFormat] = useState<CodeFormat>('css');
  const [copied, setCopied] = useState(false);

  const page = activePage();
  const shape = page && selectedIds.size === 1
    ? page.objects[[...selectedIds][0]]
    : null;

  // Memoized so the full CSS/SVG/HTML string isn't regenerated on unrelated re-renders
  // (e.g. the 1.2s `copied` toggle) — only when the shape, page, or format actually change.
  const code = useMemo(
    () => (shape && page) ? generateCode(shape, page, format) : '',
    [shape, page, format]);

  if (!shape || !page) {
    return <div style={ui.empty}>Select a shape to inspect its code</div>;
  }

  const copy = () => {
    navigator.clipboard?.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  // Position relative to the parent container (Figma model) — the page-absolute
  // canvas coordinate is meaningless for handoff.
  const parent = shape.parentId ? page.objects[shape.parentId] : null;

  return (
    <div style={s.wrap}>
      {/* Measurements */}
      <div style={ui.section}>
        <div style={ui.sectionHeader}><span style={ui.sectionTitle}>Layout</span></div>
        <div style={s.measures}>
          <Measure label="W" value={Math.round(shape.width)} />
          <Measure label="H" value={Math.round(shape.height)} />
          <Measure label="X" value={Math.round(shape.x - (parent?.x ?? 0))} />
          <Measure label="Y" value={Math.round(shape.y - (parent?.y ?? 0))} />
          {shape.rotation !== 0 && <Measure label="∠" value={shape.rotation} unit="°" />}
        </div>
        {parent && <div style={s.relNote}>X/Y relative to “{parent.name}”</div>}
      </div>

      {/* Code */}
      <div style={s.codeSection}>
        <div style={ui.sectionHeader}>
          <span style={ui.sectionTitle}>Code</span>
          <button className="hover-fill" style={{ ...ui.secondaryBtn, padding: '0 8px' }} onClick={copy}>
            <Icon name={copied ? 'check' : 'copy'} size={16} strokeWidth={1} />
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        <div style={s.formatTabs}>
          {FORMATS.map(f => (
            <button key={f.id}
              className={format === f.id ? undefined : 'hover-fill'}
              style={{ ...ui.tab, ...(format === f.id ? ui.tabActive : {}) }}
              onClick={() => setFormat(f.id)}>{f.label}</button>
          ))}
        </div>
        <pre style={s.code}>{code}</pre>
      </div>

      {/* Typography (text shapes) — font details for handoff, Figma-style */}
      {shape.type === 'text' && shape.textStyle && (
        <div style={ui.section}>
          <div style={ui.sectionHeader}><span style={ui.sectionTitle}>Typography</span></div>
          <div style={s.typoGrid}>
            <span style={ui.label}>Font</span><span style={s.typoVal}>{shape.textStyle.fontFamily}</span>
            <span style={ui.label}>Weight</span><span style={s.typoVal}>{shape.textStyle.fontWeight}</span>
            <span style={ui.label}>Size</span><span style={s.typoVal}>{shape.textStyle.fontSize}px</span>
            <span style={ui.label}>Line height</span><span style={s.typoVal}>{shape.textStyle.lineHeight}</span>
            {!!shape.textStyle.letterSpacing && (<><span style={ui.label}>Letter</span><span style={s.typoVal}>{shape.textStyle.letterSpacing}px</span></>)}
          </div>
        </div>
      )}

      {/* Colors — solid fills + stroke colors, click to copy */}
      {(shape.fills.some(f => f.type === 'solid') || shape.strokes.length > 0) && (
        <div style={ui.section}>
          <div style={ui.sectionHeader}><span style={ui.sectionTitle}>Colors</span></div>
          {shape.fills.map((f, i) => f.type === 'solid' && (
            <ColorRow key={`f${i}`} color={f.color} kind="Fill" />
          ))}
          {shape.strokes.map((st, i) => (
            <ColorRow key={`s${i}`} color={st.color} kind="Stroke" />
          ))}
        </div>
      )}
    </div>
  );
}

function ColorRow({ color, kind }: { color: string; kind: string }) {
  return (
    <div style={s.row} title="Click to copy" onClick={() => navigator.clipboard?.writeText(color)}>
      <div className="hover-fill" style={s.pill}>
        <div style={{ ...ui.swatch, background: color }} />
        <span style={s.colorVal}>{color.replace('#', '').toUpperCase()}</span>
        <span style={ui.label}>{kind}</span>
      </div>
    </div>
  );
}

function Measure({ label, value, unit }: { label: string; value: number; unit?: string }) {
  return (
    <div style={ui.field}>
      <span style={ui.fieldLabel}>{label}</span>
      <span style={s.measureValue}>{value}{unit ?? 'px'}</span>
    </div>
  );
}

const s: Record<string, React.CSSProperties> = {
  wrap: { flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' },
  measures: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, padding: '0 8px 0 16px' },
  measureValue: { flex: 1, minWidth: 0, fontVariantNumeric: 'tabular-nums', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  relNote: { color: T.textMuted, padding: '8px 8px 0 16px' },
  codeSection: {
    flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column',
    paddingBottom: 12, borderBottom: `1px solid ${T.border}`,
  },
  formatTabs: { display: 'flex', gap: 2, padding: '0 8px 8px', flexWrap: 'wrap', flexShrink: 0 },
  code: {
    flex: 1, minHeight: 0, margin: '0 8px 0 16px', padding: 8, overflow: 'auto',
    background: T.bgElevated, borderRadius: T.rMd, color: T.text,
    fontFamily: T.mono, fontSize: 11, lineHeight: '16px',
    whiteSpace: 'pre-wrap', wordBreak: 'break-word',
  },
  typoGrid: { display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '8px 16px', padding: '0 8px 0 16px' },
  typoVal: { color: T.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  // Figma list grammar: 32px row, 8px side inset, 24px r5 pill, content at the 16px gutter.
  row: { height: 32, padding: '4px 8px', cursor: 'pointer' },
  pill: { display: 'flex', alignItems: 'center', gap: 8, height: 24, borderRadius: T.rMd, padding: '0 8px' },
  colorVal: { flex: 1, color: T.text },
};
