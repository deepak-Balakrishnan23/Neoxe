import React, { useState, useCallback, useRef, useEffect } from 'react';
import { Shape, Page, DesignFile, Fill, Stroke, Shadow, BlurEffect, TextStyle, BlendMode, makeDefaultShape, VectorChildNode } from '../../shared/types';
import { reachableValues } from '../../shared/variants';
import type { BoolOp } from '../../shared/geometry';
import { useDesignStore } from '../store/useDesignStore';
import { api } from '../ipc/api';
import ColorPicker from './ColorPicker';
import { fitTextSize } from '../canvas/textLayout';
import InspectPanel from './InspectPanel';
import PrototypePanel from './PrototypePanel';
import InteractionsSection from './InteractionsSection';
import Icon, { IconName } from './Icon';
import Menu from './Menu';
import { FRAME_PRESETS, FramePreset } from '../constants/framePresets';
import FontPicker from './FontPicker';
import { addAutoLayoutToFrameOps } from '../../shared/createAutoLayout';
import { flipOps } from '../../shared/flip';
import { genId } from '../../shared/ids';
import RightPanelHeader from './RightPanelHeader';
import { ui } from '../ui';
import { T } from '../theme';

type CSS = React.CSSProperties;
type Ops = Parameters<typeof api.applyChanges>[0]['ops'];
type EmitFn = (ops: Ops) => void;
type SetFn = (id: string, attr: string, val: unknown) => void;
type SetAllFn = (attr: string, val: unknown) => void;

// ── Drag-to-scrub (shared by every numeric field) ─────────────────────────────
// Figma-style scrubber: pointerdown on a field's label/icon captures the pointer,
// horizontal drag adjusts the value (step × 1px), release commits. Modifiers are
// read live from each move event so they can be pressed mid-drag: Shift = ×10
// (coarse), Alt/Option = ×0.1 (fine). The ew-resize cursor is forced on <body>
// for the whole drag so it doesn't flicker while crossing other elements.
function startScrub(
  e: React.PointerEvent,
  cfg: { value: number; step?: number; min?: number; max?: number; decimals?: number; onChange: (v: number) => void },
) {
  if (e.button !== 0) return;
  const el = e.currentTarget as HTMLElement;
  const { value: startVal, step = 1, min, max, decimals = 0, onChange } = cfg;
  const startX = e.clientX;
  try { el.setPointerCapture(e.pointerId); } catch { /* capture unsupported — window listeners still work */ }
  const prevCursor = document.body.style.cursor;
  document.body.style.cursor = 'ew-resize';

  const clamp = (v: number) => {
    if (min !== undefined) v = Math.max(min, v);
    if (max !== undefined) v = Math.min(max, v);
    return parseFloat(v.toFixed(decimals));
  };
  const onMove = (me: PointerEvent) => {
    const mult = me.shiftKey ? 10 : me.altKey ? 0.1 : 1;
    onChange(clamp(startVal + (me.clientX - startX) * step * mult));
  };
  const end = (pe: PointerEvent) => {
    el.removeEventListener('pointermove', onMove);
    el.removeEventListener('pointerup', end);
    el.removeEventListener('pointercancel', end);
    try { el.releasePointerCapture(pe.pointerId); } catch { /* already released */ }
    document.body.style.cursor = prevCursor;
  };
  el.addEventListener('pointermove', onMove);
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  e.preventDefault();
}

// ── Layout primitives (Figma UI3 right panel) ─────────────────────────────────
// Content rows: 24px tall, 8px apart, 16px left / 8px right gutter, two 88px columns
// + 8px gap + a 24px trailing icon column (16 + 88 + 8 + 88 + 8 + 24 + 8 = 240).

const rowGrid: CSS = {
  display: 'grid', gridTemplateColumns: '88px 88px 24px', columnGap: 8, alignItems: 'center',
  minHeight: 24, padding: '0 8px 0 16px',
};
const SPAN2: CSS = { gridColumn: '1 / 3' };
const SPAN3: CSS = { gridColumn: '1 / 4' };
const COL2: CSS = { gridColumn: 2 };
const TRAIL: CSS = { gridColumn: 3 };
const ellipsis: CSS = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const toggleOn: CSS = { background: T.accentSoft, color: T.accentTextOnSoft };
// Long field labels ("Min W", property names) get an auto-width slot instead of the 24px one.
const autoLabel: CSS = { ...ui.fieldLabel, width: 'auto', maxWidth: 72, padding: '0 6px 0 8px', overflow: 'hidden', whiteSpace: 'nowrap' };
const labelSlot = (l: React.ReactNode): CSS => (typeof l === 'string' && l.length > 2 ? autoLabel : ui.fieldLabel);
const btn2 = (disabled?: boolean): CSS => ({ ...ui.secondaryBtn, minWidth: 0, ...(disabled ? { opacity: 0.4, cursor: 'default' } : null) });
// Selection row: the 40px area at the top of the panel naming what's selected (13/550).
const selRow: CSS = { ...ui.sectionHeader, borderBottom: `1px solid ${T.border}`, flexShrink: 0 };
const selTitle: CSS = { ...ui.sectionTitle, fontSize: 13, lineHeight: '22px', ...ellipsis };

function Row({ children, cols, style }: { children: React.ReactNode; cols?: string; style?: CSS }) {
  return <div style={{ ...rowGrid, ...(cols ? { gridTemplateColumns: cols } : null), ...style }}>{children}</div>;
}

// Section: 40px header (11/550 sentence-case title + trailing 24px actions), rows below.
// Header-only when empty; an empty list section's header is itself clickable to add.
function Section({ label, children, actions, onEmptyClick }: {
  label: string; children?: React.ReactNode; actions?: React.ReactNode;
  onEmptyClick?: (header: HTMLElement) => void;
}) {
  // Children.toArray already drops null/undefined/boolean children.
  const hasContent = React.Children.toArray(children).length > 0;
  const clickable = !hasContent && !!onEmptyClick;
  return (
    <div style={{ ...ui.section, ...(hasContent ? null : { paddingBottom: 0 }) }}>
      <div style={{ ...ui.sectionHeader, cursor: clickable ? 'pointer' : undefined }}
        onClick={clickable ? e => {
          if (!(e.target as HTMLElement).closest('button')) onEmptyClick!(e.currentTarget);
        } : undefined}>
        <span style={hasContent ? ui.sectionTitle : ui.sectionTitleEmpty}>{label}</span>
        {actions}
      </div>
      {hasContent && <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>{children}</div>}
    </div>
  );
}

function IconBtn({ icon, title, onClick, on, style, children }: {
  icon?: IconName; title: string; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  /** Toggle state; omit for plain action buttons. */
  on?: boolean; style?: CSS; children?: React.ReactNode;
}) {
  return (
    <button className={on ? undefined : 'hover-fill'} title={title} aria-label={title} aria-pressed={on}
      style={{ ...ui.iconBtn, ...(on ? toggleOn : null), ...style }} onClick={onClick}>
      {icon ? <Icon name={icon} size={16} strokeWidth={1} /> : children}
    </button>
  );
}

type SegItem = { key: string; title: string; icon?: IconName; label?: string; on?: boolean; onClick: () => void };
function Seg({ items, style }: { items: SegItem[]; style?: CSS }) {
  return (
    <div style={{ ...ui.segGroup, ...style }}>
      {items.map(it => (
        <button key={it.key} title={it.title} aria-label={it.title} aria-pressed={it.on}
          style={{ ...ui.segBtn, minWidth: 0, ...(it.on ? toggleOn : null) }} onClick={it.onClick}>
          {it.icon ? <Icon name={it.icon} size={16} strokeWidth={1} /> : it.label}
        </button>
      ))}
    </div>
  );
}

// Field container: border goes var(--border) on hover, var(--accent) while focused.
function Field({ children, style, title, dim }: { children: React.ReactNode; style?: CSS; title?: string; dim?: boolean }) {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const border = focus ? T.accent : hover && !dim ? T.border : T.bgInset;
  return (
    <div title={title}
      style={{ ...ui.field, border: `1px solid ${border}`, ...(dim ? { opacity: 0.4 } : null), ...style }}
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
      onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}>
      {children}
    </div>
  );
}

// ── NumInput: scrub-label + editable value (every numeric field, incl. auto-layout gap) ──

interface NumInputProps {
  label: string;
  value: number | undefined;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  decimals?: number;
  icon?: IconName;
  hideLabel?: boolean;
  disabled?: boolean;
  /** Shown when value is undefined (e.g. gap "Auto"). */
  emptyText?: string;
  /** Committing an empty field calls this (e.g. gap reverts to Auto). */
  onClear?: () => void;
  /** Replaces the number while not editing (sizing "Hug" / "Fill"). */
  displayText?: string;
  /** Tooltip override for the label and value. */
  hint?: string;
  trailing?: React.ReactNode;
  /** No field chrome — a sub-field inside another field (fill opacity). */
  bare?: boolean;
  style?: CSS;
  onChange: (v: number) => void;
}

function NumInput({
  label, value, unit = '', min, max, step = 1, decimals = 0, icon, hideLabel, disabled,
  emptyText, onClear, displayText, hint, trailing, bare, style, onChange,
}: NumInputProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const cur = value ?? 0;

  const clamp = (v: number) => {
    if (min !== undefined) v = Math.max(min, v);
    if (max !== undefined) v = Math.min(max, v);
    return parseFloat(v.toFixed(decimals));
  };

  const commit = (raw: string) => {
    if (raw.trim() === '' && onClear) onClear();
    else {
      const n = parseFloat(raw);
      if (!isNaN(n)) onChange(clamp(n));
    }
    setEditing(false);
  };

  const startEdit = () => {
    if (disabled) return;
    setDraft(value != null ? String(value) : '');
    setEditing(true);
  };

  const inputStyle: CSS = { ...ui.fieldInput, ...(hideLabel ? { paddingLeft: 8 } : null), fontVariantNumeric: 'tabular-nums' };
  const shown = displayText
    ?? (value == null ? (emptyText ?? '') : `${decimals > 0 ? value.toFixed(decimals) : Math.round(value)}${unit}`);

  const body = (
    <>
      {!hideLabel && (
        <span
          style={{ ...ui.fieldLabel, ...(icon || label ? null : { width: 8 }), cursor: disabled ? 'default' : 'ew-resize' }}
          onPointerDown={disabled ? undefined : e => startScrub(e, { value: cur, step, min, max, decimals, onChange })}
          onDoubleClick={startEdit}
          title={hint ?? `${label} — drag to scrub (Shift = coarse, Alt = fine), double-click to type`}
        >{icon ? <Icon name={icon} size={16} strokeWidth={1} /> : label}</span>
      )}
      {editing ? (
        <input
          autoFocus
          style={inputStyle}
          // Select the current value on focus so typing replaces it instead of appending.
          onFocus={e => e.currentTarget.select()}
          value={draft}
          placeholder={emptyText}
          onChange={e => setDraft(e.target.value)}
          onBlur={e => commit(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') commit(draft);
            if (e.key === 'Escape') setEditing(false);
            if (e.key === 'ArrowUp') { const n = clamp(cur + step); onChange(n); setDraft(String(n)); e.preventDefault(); }
            if (e.key === 'ArrowDown') { const n = clamp(cur - step); onChange(n); setDraft(String(n)); e.preventDefault(); }
            e.stopPropagation();
          }}
        />
      ) : (
        <span
          style={{
            ...inputStyle, ...ellipsis, display: 'flex', alignItems: 'center',
            cursor: disabled ? 'default' : 'text', color: value == null ? T.textSecondary : T.text,
          }}
          onClick={startEdit}
          title={hint ?? 'Click to edit'}
        >{shown}</span>
      )}
      {trailing}
    </>
  );

  return bare
    ? <div style={{ display: 'flex', alignItems: 'center', minWidth: 0, height: '100%', ...style }}>{body}</div>
    : <Field dim={disabled} style={style}>{body}</Field>;
}

// Labeled dropdown inside a field (W/H sizing, variant props). Plain dropdowns use ui.select.
function SelectField({ label, title, value, onChange, disabled, children, style }: {
  label?: string; title?: string; value: string | number; onChange: (v: string) => void;
  disabled?: boolean; children: React.ReactNode; style?: CSS;
}) {
  return (
    <Field style={style} title={title} dim={disabled}>
      {label && <span style={labelSlot(label)} title={label}>{label}</span>}
      <select disabled={disabled} value={value} onChange={e => onChange(e.target.value)}
        style={{ ...ui.fieldInput, paddingLeft: label ? 0 : 4, cursor: disabled ? 'default' : 'pointer' }}>
        {children}
      </select>
    </Field>
  );
}

function Check({ checked, onChange, label, title }: { checked: boolean; onChange: (v: boolean) => void; label: string; title?: string }) {
  return (
    <Row>
      <label title={title} style={{ ...SPAN3, display: 'flex', alignItems: 'center', gap: 8, minHeight: 24, cursor: 'pointer' }}>
        <input type="checkbox" style={ui.checkbox} checked={checked} onChange={e => onChange(e.target.checked)} />
        <span style={ellipsis}>{label}</span>
      </label>
    </Row>
  );
}

// ── Colour: 14px swatch (opens ColorPicker) and the Figma colour row ─────────

interface SwatchProps {
  color: string;
  opacity?: number;
  onChange: (color: string, opacity: number) => void;
  // When provided, the picker can switch between Solid and Gradient and edits the whole fill.
  fill?: Fill;
  onFillChange?: (fill: Fill) => void;
}

function gradientCss(fill: Fill): string {
  if (fill.type === 'linear-gradient' || fill.type === 'radial-gradient') {
    const stops = [...fill.stops].sort((a, b) => a.offset - b.offset)
      .map(s => `${s.color} ${Math.round(s.offset * 100)}%`).join(', ');
    return fill.type === 'radial-gradient' ? `radial-gradient(circle, ${stops})` : `linear-gradient(90deg, ${stops})`;
  }
  return '';
}

function Swatch({ color, opacity = 1, onChange, fill, onFillChange }: SwatchProps) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const bg = fill && (fill.type === 'linear-gradient' || fill.type === 'radial-gradient') ? gradientCss(fill) : color;
  return (
    <>
      <span
        role="button"
        style={{ ...ui.swatch, background: bg, cursor: 'pointer' }}
        onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setAnchor(a => (a ? null : r)); }}
        title="Click to edit colour"
      />
      {anchor && (
        <ColorPicker
          color={color}
          opacity={opacity}
          onChange={onChange}
          onClose={() => setAnchor(null)}
          anchorRect={anchor}
          fill={fill}
          onFillChange={onFillChange}
        />
      )}
    </>
  );
}

// 24px colour field: swatch, hex text, optional 54px opacity sub-field.
function ColorField({ text, onOpacity, style, ...swatch }: SwatchProps & {
  text: string; onOpacity?: (v: number) => void; style?: CSS;
}) {
  return (
    <Field style={{ ...SPAN2, ...style }}>
      <span style={ui.fieldLabel}><Swatch {...swatch} /></span>
      <span style={{ flex: 1, minWidth: 0, ...ellipsis }}>{text}</span>
      {onOpacity && (
        <>
          <span style={{ width: 1, alignSelf: 'stretch', background: T.bgPanel, flexShrink: 0 }} />
          <NumInput bare label="" value={Math.round((swatch.opacity ?? 1) * 100)} unit="%" min={0} max={100}
            style={{ width: 54, flexShrink: 0 }} onChange={v => onOpacity(v / 100)} />
        </>
      )}
    </Field>
  );
}

const hex = (c: string) => c.replace('#', '').toUpperCase();

const BLEND_MODES: BlendMode[] = [
  'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten',
  'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference',
  'exclusion', 'hue', 'saturation', 'color', 'luminosity',
];

const BLEND_MODE_LABELS: Record<string, string> = {
  'normal': 'Normal', 'multiply': 'Multiply', 'screen': 'Screen',
  'overlay': 'Overlay', 'darken': 'Darken', 'lighten': 'Lighten',
  'color-dodge': 'Color Dodge', 'color-burn': 'Color Burn',
  'hard-light': 'Hard Light', 'soft-light': 'Soft Light',
  'difference': 'Difference', 'exclusion': 'Exclusion',
  'hue': 'Hue', 'saturation': 'Saturation', 'color': 'Color', 'luminosity': 'Luminosity',
};

const TYPE_LABELS: Record<Shape['type'], string> = {
  rect: 'Rectangle', circle: 'Ellipse', path: 'Path', text: 'Text', image: 'Image', svg: 'SVG',
  vector: 'Vector', frame: 'Frame', group: 'Group', bool: 'Boolean',
};
const typeLabel = (s: Shape) => (s.componentId ? 'Component' : s.masterId ? 'Instance' : TYPE_LABELS[s.type] ?? s.type);

// ── VectorChildPanel ──────────────────────────────────────────────────────────

function findVectorChild(children: VectorChildNode[], id: string): VectorChildNode | null {
  for (const c of children) {
    if (c.id === id) return c;
    if (c.type === 'vector-group' && c.children) {
      const f = findVectorChild(c.children, id);
      if (f) return f;
    }
  }
  return null;
}

function VectorChildPanel({ shapeId, childId, emit }: { shapeId: string; childId: string; emit: EmitFn }) {
  const page = useDesignStore(s => s.activePage)();
  const shape = page?.objects[shapeId];
  const child = shape?.vectorChildren ? findVectorChild(shape.vectorChildren, childId) : null;
  if (!child || !shape) return null;

  const setAttr = (attr: string, val: unknown) =>
    emit([{ op: 'setVectorChild', id: shapeId, childId, attr, val }]);

  const fillHex = child.fill ?? '#000000';
  const strokeHex = child.stroke ?? '#000000';

  return (
    <>
      <Section label={`Vector · ${child.name}`}>
        <Row>
          <NumInput label="O" hint="Opacity — drag to scrub (Shift = coarse, Alt = fine), double-click to type"
            value={Math.round(child.opacity * 100)} unit="%" min={0} max={100}
            onChange={v => setAttr('opacity', v / 100)} />
        </Row>
      </Section>
      <Section label="Fill">
        <Row>
          <ColorField color={fillHex} opacity={child.opacity} text={child.fill ? hex(child.fill) : 'None'}
            onChange={color => setAttr('fill', color)} />
        </Row>
      </Section>
      <Section label="Stroke">
        <Row>
          <ColorField color={strokeHex} opacity={1} text={child.stroke ? hex(child.stroke) : 'None'}
            onChange={color => setAttr('stroke', color)} />
        </Row>
        <Row>
          <NumInput label="W" value={child.strokeWidth} min={0} step={0.5}
            onChange={v => setAttr('strokeWidth', v)} />
        </Row>
      </Section>
    </>
  );
}

// ── PropertiesPanel ───────────────────────────────────────────────────────────

const panelStyle: CSS = {
  width: 241, // Figma UI3: 240 + 1px divider
  background: T.bgPanel,
  borderLeft: `1px solid ${T.border}`,
  display: 'flex',
  flexDirection: 'column',
  flexShrink: 0,
  overflow: 'hidden',
  userSelect: 'none',
};
const scrollStyle: CSS = { flex: 1, overflowY: 'auto' };

export default function PropertiesPanel() {
  const { activePage, selectedIds, setFile, rightMode, activeTool, vectorEditShapeId, vectorEditChildId, pathEditShapeId, editingPoints, selectedPointIndices, setEditingPoints, svgEditShapeId, svgEditingPaths, svgSelectedPoints, setSvgEditingPaths } = useDesignStore();
  const page = activePage();

  const shapes: Shape[] = page
    ? [...selectedIds].map(id => page.objects[id]).filter(Boolean)
    : [];

  const emit = useCallback(async (ops: Ops) => {
    if (!page) return;
    const res = await api.applyChanges({ pageId: page.id, ops });
    if (res.ok && res.data) setFile(res.data);
  }, [page, setFile]);

  const set = useCallback((id: string, attr: string, val: unknown) =>
    emit([{ op: 'set', id, attr, val }]), [emit]);

  const setAll = useCallback((attr: string, val: unknown) =>
    emit(shapes.map(s => ({ op: 'set' as const, id: s.id, attr, val }))), [emit, shapes]);

  // Add Figma-style auto layout to an existing frame. The frame KEEPS its current size
  // (fixed/fixed) — unlike Shift+A wrapping, which hugs a brand-new wrapper. This avoids
  // a sized screen collapsing to its content the moment a child is added. Children lock
  // to fixed sizing (so they aren't squeezed) and any legacy flex/grid layout is cleared
  // so the two models can't collide.
  const addAutoLayout = useCallback((s: Shape) => {
    const pg = activePage();
    // Infer direction / spacing / padding / cross-alignment from how the children are
    // already arranged, so converting an existing frame PRESERVES its layout instead of
    // collapsing every child into the top-left corner.
    const kids = pg ? s.childIds.map(id => pg.objects[id]).filter((c): c is Shape => !!c) : [];
    emit(addAutoLayoutToFrameOps(s, kids));
  }, [emit, activePage]);

  const ModeToggle = <RightPanelHeader />;

  if (rightMode === 'inspect') {
    return (
      <div style={panelStyle}>
        {ModeToggle}
        <InspectPanel />
      </div>
    );
  }

  if (rightMode === 'prototype') {
    // Per-layer interaction editing lives HERE, not in the Design tab (Figma model:
    // the Prototype tab owns everything prototype-related).
    const protoShape = shapes.length === 1 ? shapes[0] : null;
    return (
      <div style={panelStyle}>
        {ModeToggle}
        <PrototypePanel />
        {protoShape && <InteractionsSection shape={protoShape} />}
      </div>
    );
  }

  if (shapes.length === 0) {
    return (
      <div style={panelStyle}>
        {ModeToggle}
        {activeTool === 'frame' ? <FramePresetsPanel /> : <PageSettingsPanel />}
      </div>
    );
  }

  const shape = shapes[0]; // primary shape
  const multi = shapes.length > 1;

  return (
    <div style={panelStyle}>
      {ModeToggle}
      {svgEditShapeId && svgSelectedPoints.length > 0 && (() => {
        const ref = svgSelectedPoints[0];
        const pt = svgEditingPaths[ref.pathIndex]?.points[ref.pointIndex];
        if (!pt || pt.command === 'Z') return null;
        const setPt = (patch: { x?: number; y?: number }) => setSvgEditingPaths(svgEditingPaths.map((p, pi) => pi !== ref.pathIndex ? p : {
          ...p,
          points: p.points.map((pp, ppi) => ppi !== ref.pointIndex ? pp : { ...pp, ...patch }),
        }));
        return (
          <Section label={`Point ${ref.pointIndex + 1}`}>
            <Row>
              <NumInput label="X" value={Math.round(pt.x)} onChange={x => setPt({ x })} />
              <NumInput label="Y" value={Math.round(pt.y)} onChange={y => setPt({ y })} />
            </Row>
          </Section>
        );
      })()}
      {vectorEditShapeId && vectorEditChildId && (
        <VectorChildPanel shapeId={vectorEditShapeId} childId={vectorEditChildId} emit={emit} />
      )}
      {pathEditShapeId && selectedPointIndices.length > 0 && (() => {
        const pt = editingPoints[selectedPointIndices[0]];
        if (!pt || pt.command === 'Z') return null;
        return (
          <Section label={`Anchor point ${selectedPointIndices[0] + 1}`}>
            <Row>
              <NumInput label="X" value={Math.round(pt.x)} onChange={v => {
                setEditingPoints(editingPoints.map((p, i) => selectedPointIndices.includes(i) ? { ...p, x: v } : p));
              }} />
              <NumInput label="Y" value={Math.round(pt.y)} onChange={v => {
                setEditingPoints(editingPoints.map((p, i) => selectedPointIndices.includes(i) ? { ...p, y: v } : p));
              }} />
            </Row>
          </Section>
        );
      })()}
      <div style={scrollStyle}>
        {/* ── Selection row: layer type (or "N layers") ──────────────────── */}
        <div style={selRow} title={multi ? undefined : shape.name}>
          <span style={selTitle}>{multi ? `${shapes.length} layers` : typeLabel(shape)}</span>
        </div>

        {/* ── Boolean / path operations ─────────────────────────────────── */}
        <BooleanSection shapes={shapes} page={page} setFile={setFile} />

        {/* ── Component: variants, properties, detach / reset ──────────── */}
        <ComponentSection shapes={shapes} page={page} setFile={setFile} />

        {/* ── Alignment (multi-selection) ──────────────────────────────── */}
        {/* Align/Distribute would be overridden by the parent's auto layout on the next
            reflow, so hide them when every selected shape is laid out by one. */}
        {multi && !(page && shapes.every(s => s.parentId && page.objects[s.parentId]?.autoLayout
                                              && s.layoutPositioning !== 'absolute'))
          && <AlignSection shapes={shapes} emit={emit} />}

        {/* ── Position: X / Y, rotation ─────────────────────────────────── */}
        {!multi && (
          <Section label="Position">
            <Row>
              <NumInput label="X" value={shape.x} onChange={v => set(shape.id, 'x', v)} />
              <NumInput label="Y" value={shape.y} onChange={v => set(shape.id, 'y', v)} />
            </Row>
            <Row>
              {/* No min/max clamp — rotation wraps (scrubbing 350°→10° or past 0°), matching
                  the engine's own normalization; a hard 0–360 clamp trapped the value at the ends. */}
              <NumInput label="R" hint="Rotation — drag to scrub (Shift = coarse, Alt = fine), double-click to type"
                value={shape.rotation} unit="°" onChange={v => set(shape.id, 'rotation', ((v % 360) + 360) % 360)} />
              <Seg style={COL2} items={[
                { key: 'r90', title: 'Rotate 90° right', label: '↻', onClick: () => set(shape.id, 'rotation', (((shape.rotation + 90) % 360) + 360) % 360) },
                { key: 'fh', title: 'Flip horizontal (⇧H)', label: '⇋', onClick: () => page && emit(flipOps(page, [shape.id], 'x')) },
                { key: 'fv', title: 'Flip vertical (⇧V)', label: '⇵', onClick: () => page && emit(flipOps(page, [shape.id], 'y')) },
              ]} />
            </Row>
          </Section>
        )}

        {/* ── Layout: auto layout toggle, W / H (+ sizing), auto-layout controls ── */}
        {!multi && <LayoutSection shape={shape} page={page} set={set} setAll={setAll} emit={emit} addAutoLayout={addAutoLayout} />}

        {/* Multi-selection sizing — when every selected shape lives in an auto-layout parent,
            expose W/H sizing modes applied to all at once (Fixed / Hug / Fill). */}
        {multi && page && shapes.every(s => s.parentId && page.objects[s.parentId]?.autoLayout) && (
          <MultiSizingSection shapes={shapes} setAll={setAll} />
        )}

        {/* Constraints — only meaningful inside a PLAIN frame; an auto-layout parent decides
            its children's position and size itself. */}
        {!multi && (() => {
          const parent = shape.parentId ? page?.objects[shape.parentId] : null;
          return (parent && parent.type === 'frame' && !parent.autoLayout)
            ? <ConstraintsSection shape={shape} set={set} /> : null;
        })()}

        {/* Mask — a shape can clip the siblings drawn above it. Only offered when it HAS
            siblings above it, since a mask with nothing to clip just makes the shape vanish. */}
        {!multi && page && (() => {
          const siblings = shape.parentId ? page.objects[shape.parentId]?.childIds ?? [] : page.childIds;
          const idx = siblings.indexOf(shape.id);
          if (idx === -1 || idx >= siblings.length - 1) return null;
          return (
            <Section label="Mask">
              <Check label="Use as mask" checked={!!shape.isMask} onChange={v => set(shape.id, 'isMask', v)} />
            </Section>
          );
        })()}

        {/* ── Appearance — visibility, opacity, blend, corner radius, stroke weight ── */}
        {!multi && <AppearanceSection shape={shape} set={set} setAll={setAll} />}

        {/* For text, the panel order mirrors Figma: Typography → Fill → Stroke →
            Effects. For everything else: Fill → Stroke → Effects. Empty sections
            collapse to just a header + "+" (no "No X" placeholder boxes). */}

        {/* ── Typography (text shapes, shown first) ─────────────────────── */}
        {shape.type === 'text' && shape.textStyle && !multi && (
          <TypographySection shape={shape} set={set} emit={emit} />
        )}

        {/* ── Fill ──────────────────────────────────────────────────────── */}
        {/* Text shapes: the Fill IS the text colour (Figma represents text colour as a
            fill). Read/write it straight from textStyle so the swatch reflects the
            selected element's current colour. */}
        {shape.type === 'text' && shape.textStyle ? (
          <Section label="Fill">
            <Row>
              <ColorField color={shape.textStyle.color} opacity={shape.textStyle.opacity ?? 1}
                text={hex(shape.textStyle.color)}
                onChange={(color, opacity) => set(shape.id, 'textStyle', { ...shape.textStyle, color, opacity })}
                onOpacity={opacity => set(shape.id, 'textStyle', { ...shape.textStyle, opacity })} />
            </Row>
          </Section>
        ) : (() => {
          // New fill goes to the TOP of the list (front), like Figma, so it's visible.
          const addFill = () => setAll('fills', [{ type: 'solid', color: '#AAAAAA', opacity: 1 } as Fill, ...shape.fills]);
          return (
            <Section label="Fill" onEmptyClick={addFill}
              actions={<IconBtn icon="plus" title="Add fill" onClick={addFill} />}>
              {shape.fills.map((fill, i) => (
                <FillRow key={i} fill={fill} index={i} shape={shape} setAll={setAll} />
              ))}
            </Section>
          );
        })()}

        {/* ── Stroke ────────────────────────────────────────────────────── */}
        {(() => {
          const addStroke = () => {
            const newStroke: Stroke = { color: '#000000', opacity: 1, width: 1, align: 'center', cap: 'none', style: 'solid' };
            setAll('strokes', [...shape.strokes, newStroke]);
          };
          return (
            <Section label="Stroke" onEmptyClick={addStroke}
              actions={<IconBtn icon="plus" title="Add stroke" onClick={addStroke} />}>
              {shape.strokes.map((stroke, i) => (
                <StrokeRow key={i} stroke={stroke} index={i} shape={shape} setAll={setAll} />
              ))}
            </Section>
          );
        })()}

        {/* ── Effects (shadows + blur, Figma-style add menu + popover) ───── */}
        <EffectsSection shape={shape} setAll={setAll} />
        {/* (Prototype interactions intentionally NOT here — the Prototype tab owns them.) */}
      </div>
    </div>
  );
}

// ── FillRow ───────────────────────────────────────────────────────────────────

function FillRow({ fill, index, shape, setAll }: { fill: Fill; index: number; shape: Shape; setAll: SetAllFn }) {
  const updateFill = (patch: Partial<Fill>) => {
    const fills = shape.fills.map((f, i) => i === index ? { ...f, ...patch } as Fill : f);
    setAll('fills', fills);
  };
  const replaceFill = (next: Fill) => setAll('fills', shape.fills.map((f, i) => (i === index ? next : f)));
  const removeFill = () => setAll('fills', shape.fills.filter((_, i) => i !== index));

  // Fill = solid | linear-gradient | radial-gradient — the union is exhaustive here.
  const label = fill.type === 'solid'
    ? hex(fill.color)
    : fill.type === 'linear-gradient' ? 'Linear' : 'Radial';

  return (
    <Row cols="minmax(0, 1fr) 24px 24px" style={{ columnGap: 4, opacity: fill.hidden ? 0.5 : 1 }}>
      <ColorField style={{ gridColumn: 1 }}
        color={fill.type === 'solid' ? fill.color : '#888888'}
        opacity={fill.opacity}
        text={label}
        onChange={(color, opacity) => updateFill({ color, opacity } as Partial<Fill>)}
        onOpacity={opacity => updateFill({ opacity } as Partial<Fill>)}
        fill={fill}
        onFillChange={replaceFill}
      />
      <IconBtn icon={fill.hidden ? 'eye-off' : 'eye'} title={fill.hidden ? 'Show fill' : 'Hide fill'}
        style={{ gridColumn: 2 }} onClick={() => updateFill({ hidden: !fill.hidden } as Partial<Fill>)} />
      <IconBtn icon="minus" title="Remove fill" style={{ gridColumn: 3 }} onClick={removeFill} />
    </Row>
  );
}

// ── StrokeRow ─────────────────────────────────────────────────────────────────

function StrokeRow({ stroke, index, shape, setAll }: { stroke: Stroke; index: number; shape: Shape; setAll: SetAllFn }) {
  const updateStroke = (patch: Partial<Stroke>) => {
    const strokes = shape.strokes.map((s, i) => i === index ? { ...s, ...patch } : s);
    setAll('strokes', strokes);
  };

  return (
    <>
      <Row cols="minmax(0, 1fr) 24px 24px" style={{ columnGap: 4, opacity: stroke.hidden ? 0.5 : 1 }}>
        <ColorField style={{ gridColumn: 1 }} color={stroke.color} opacity={stroke.opacity} text={hex(stroke.color)}
          onChange={(color, opacity) => updateStroke({ color, opacity })}
          onOpacity={opacity => updateStroke({ opacity })} />
        <IconBtn icon={stroke.hidden ? 'eye-off' : 'eye'} title={stroke.hidden ? 'Show stroke' : 'Hide stroke'}
          style={{ gridColumn: 2 }} onClick={() => updateStroke({ hidden: !stroke.hidden })} />
        <IconBtn icon="minus" title="Remove stroke" style={{ gridColumn: 3 }}
          onClick={() => setAll('strokes', shape.strokes.filter((_, i) => i !== index))} />
      </Row>
      <Row>
        <NumInput label="W" hint="Stroke weight — drag to scrub (Shift = coarse, Alt = fine), double-click to type"
          value={stroke.width} min={0.5} step={0.5} onChange={v => updateStroke({ width: v })} />
        <select style={ui.select} title="Stroke position"
          value={stroke.align}
          onChange={e => updateStroke({ align: e.target.value as Stroke['align'] })}>
          <option value="center">Center</option>
          <option value="inner">Inside</option>
          <option value="outer">Outside</option>
        </select>
      </Row>
    </>
  );
}

// ── Effects (Figma-style) ─────────────────────────────────────────────────────
// Unified "Effects" section over the data model (shadows[] + a single blur). The "+"
// opens a type menu; each effect is a row with a popover editor, like Figma.

type EffectKind = 'drop' | 'inner' | 'layer-blur' | 'background-blur';
const EFFECT_LABELS: Record<EffectKind, string> = {
  drop: 'Drop shadow',
  inner: 'Inner shadow',
  'layer-blur': 'Layer blur',
  'background-blur': 'Background blur',
};
const EFFECT_OPTIONS: EffectKind[] = ['drop', 'inner', 'layer-blur', 'background-blur'];
const isShadowKind = (k: EffectKind) => k === 'drop' || k === 'inner';
function newShadowOf(type: 'drop' | 'inner'): Shadow {
  return { type, offsetX: 0, offsetY: 4, blur: 4, spread: 0, color: '#000000', opacity: 0.25, hidden: false };
}

function EffectsSection({ shape, setAll }: { shape: Shape; setAll: SetAllFn }) {
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);

  const addEffect = (kind: EffectKind) => {
    if (isShadowKind(kind)) setAll('shadows', [...shape.shadows, newShadowOf(kind as 'drop' | 'inner')]);
    else setAll('blur', { type: kind, value: 4, hidden: false });
    setMenuAnchor(null);
  };

  return (
    <>
      <Section label="Effects" onEmptyClick={r => setMenuAnchor(a => (a ? null : r))}
        actions={
          <IconBtn icon="plus" title="Add effect"
            onClick={e => {
              const el = e.currentTarget;
              setMenuAnchor(a => (a ? null : el));
            }} />
        }>
        {shape.shadows.map((_, i) => (
          <EffectRow key={`shadow-${i}`} shape={shape} setAll={setAll} shadowIndex={i} />
        ))}
        {shape.blur && <EffectRow key="blur" shape={shape} setAll={setAll} />}
      </Section>
      {menuAnchor && (
        <Menu anchor={menuAnchor} align="right" onClose={() => setMenuAnchor(null)}
          items={EFFECT_OPTIONS.map(k => ({ label: EFFECT_LABELS[k], onSelect: () => addEffect(k) }))} />
      )}
    </>
  );
}

function EffectRow({ shape, setAll, shadowIndex }: { shape: Shape; setAll: SetAllFn; shadowIndex?: number }) {
  const [popAnchor, setPopAnchor] = useState<DOMRect | null>(null);
  const isShadow = shadowIndex !== undefined;
  const shadow = isShadow ? shape.shadows[shadowIndex] : null;
  const blur = !isShadow ? shape.blur : null;
  const kind: EffectKind = isShadow ? shadow!.type : blur!.type;

  const updateShadow = (patch: Partial<Shadow>) =>
    setAll('shadows', shape.shadows.map((s, i) => (i === shadowIndex ? { ...s, ...patch } : s)));
  const updateBlur = (patch: Partial<BlurEffect>) => setAll('blur', { ...shape.blur, ...patch });
  const remove = () => (isShadow
    ? setAll('shadows', shape.shadows.filter((_, i) => i !== shadowIndex))
    : setAll('blur', null));

  const hidden = isShadow ? shadow!.hidden : blur!.hidden;
  const toggleHidden = () => (isShadow ? updateShadow({ hidden: !hidden }) : updateBlur({ hidden: !hidden }));

  // Convert effect type (Figma lets you switch type from the popover dropdown).
  const changeKind = (next: EffectKind) => {
    if (next === kind) return;
    if (isShadow && isShadowKind(next)) { updateShadow({ type: next as 'drop' | 'inner' }); return; }
    if (!isShadow && !isShadowKind(next)) { updateBlur({ type: next as BlurEffect['type'] }); return; }
    if (isShadow && !isShadowKind(next)) {
      setAll('shadows', shape.shadows.filter((_, i) => i !== shadowIndex));
      setAll('blur', { type: next, value: 4, hidden: false });
    } else {
      setAll('blur', null);
      setAll('shadows', [...shape.shadows, newShadowOf(next as 'drop' | 'inner')]);
    }
    setPopAnchor(null);
  };

  return (
    <>
      <Row cols="minmax(0, 1fr) 24px 24px" style={{ columnGap: 4 }}>
        <Field>
          <span style={ui.fieldLabel}>
            {isShadow
              ? <Swatch color={shadow!.color} opacity={shadow!.opacity} onChange={(c, o) => updateShadow({ color: c, opacity: o })} />
              : <Icon name="ellipse" size={16} strokeWidth={1} />}
          </span>
          <button
            style={{
              flex: 1, minWidth: 0, height: '100%', display: 'flex', alignItems: 'center', gap: 4,
              background: 'transparent', border: 'none', padding: 0, cursor: 'pointer',
              color: hidden ? T.textMuted : T.text,
            }}
            title="Edit effect"
            onClick={e => {
              const r = e.currentTarget.parentElement!.getBoundingClientRect();
              setPopAnchor(p => (p ? null : r));
            }}>
            <span style={{ flex: 1, textAlign: 'left', ...ellipsis }}>{EFFECT_LABELS[kind]}</span>
            <Icon name="chevron-down" size={16} strokeWidth={1} color={T.textSecondary} />
          </button>
        </Field>
        <IconBtn icon={hidden ? 'eye-off' : 'eye'} title={hidden ? 'Show effect' : 'Hide effect'} onClick={toggleHidden} />
        <IconBtn icon="minus" title="Remove effect" onClick={remove} />
      </Row>
      {popAnchor && (
        <EffectPopover anchor={popAnchor} kind={kind} shadow={shadow} blur={blur}
          onChangeKind={changeKind} onUpdateShadow={updateShadow} onUpdateBlur={updateBlur}
          onClose={() => setPopAnchor(null)} />
      )}
    </>
  );
}

const POP_W = 240;
const popGrid: CSS = { padding: '0 16px 16px', display: 'grid', gridTemplateColumns: '56px 1fr 1fr', gap: 8, alignItems: 'center' };

function EffectPopover({ anchor, kind, shadow, blur, onChangeKind, onUpdateShadow, onUpdateBlur, onClose }: {
  anchor: DOMRect; kind: EffectKind; shadow: Shadow | null; blur: BlurEffect | null;
  onChangeKind: (k: EffectKind) => void;
  onUpdateShadow: (patch: Partial<Shadow>) => void;
  onUpdateBlur: (patch: Partial<BlurEffect>) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        // ignore clicks landing in a ColorPicker portal
        const t = e.target as HTMLElement;
        if (t.closest('[data-colorpicker]')) return;
        onClose();
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [onClose]);

  const left = Math.min(anchor.left - POP_W - 10 < 8 ? anchor.right + 10 : anchor.left - POP_W - 10, window.innerWidth - POP_W - 8);
  const top = Math.min(anchor.top, window.innerHeight - 280);

  return (
    <div ref={ref} style={{ ...ui.popover, position: 'fixed', zIndex: 1000, left: Math.max(8, left), top: Math.max(8, top), width: POP_W }}>
      <div style={ui.sectionHeader}>
        <select style={{ ...ui.select, flex: 1, background: 'transparent', border: '1px solid transparent', paddingLeft: 0, fontWeight: 550 }}
          value={kind} title="Effect type"
          onChange={e => onChangeKind(e.target.value as EffectKind)}>
          {EFFECT_OPTIONS.map(k => <option key={k} value={k}>{EFFECT_LABELS[k]}</option>)}
        </select>
        <IconBtn icon="close" title="Close" onClick={onClose} />
      </div>
      {shadow ? (
        <div style={popGrid}>
          <span style={ui.label}>Position</span>
          <NumInput label="X" value={shadow.offsetX} onChange={v => onUpdateShadow({ offsetX: v })} />
          <NumInput label="Y" value={shadow.offsetY} onChange={v => onUpdateShadow({ offsetY: v })} />
          <span style={ui.label}>Blur</span>
          <NumInput label="" value={shadow.blur} min={0} onChange={v => onUpdateShadow({ blur: v })} />
          <span />
          <span style={ui.label}>Spread</span>
          <NumInput label="" value={shadow.spread} onChange={v => onUpdateShadow({ spread: v })} />
          <span />
          <span style={ui.label}>Color</span>
          <ColorField color={shadow.color} opacity={shadow.opacity} text={hex(shadow.color)} style={{ gridColumn: '2 / 4' }}
            onChange={(c, o) => onUpdateShadow({ color: c, opacity: o })}
            onOpacity={o => onUpdateShadow({ opacity: o })} />
        </div>
      ) : blur ? (
        <div style={popGrid}>
          <span style={ui.label}>Blur</span>
          <NumInput label="" value={blur.value} min={0} onChange={v => onUpdateBlur({ value: v })} />
        </div>
      ) : null}
    </div>
  );
}

// ── Layout section (Figma UI3 "Layout") ──────────────────────────────────────
// Auto layout on/off in the header, W/H with Fixed / Hug / Fill sizing and aspect lock,
// min/max, then (with auto layout) direction, alignment grid, gap, distribution, padding.
// Every control writes through `set`/`emit` so applyChanges runs calculateLayout on the
// page — the canvas reflows immediately.

type SizingMode = 'hug' | 'fill' | 'fixed';

function LayoutSection({ shape, page, set, setAll, emit, addAutoLayout }: {
  shape: Shape; page: Page | null; set: SetFn; setAll: SetAllFn; emit: EmitFn;
  addAutoLayout: (s: Shape) => void;
}) {
  const al = shape.autoLayout;
  const parent = shape.parentId ? page?.objects[shape.parentId] : null;
  const inAL = !!parent?.autoLayout;
  const abs = shape.layoutPositioning === 'absolute';
  // Fixed / Hug / Fill only mean something for an auto-layout container or child. An
  // absolutely-positioned child (that isn't a container itself) ignores them.
  const sizable = !!al || inAL;
  const modesLocked = abs && !al;
  // Min/Max fields are tucked away by default (Figma-style) — auto-open when any is set.
  const hasMM = shape.minWidth != null || shape.maxWidth != null || shape.minHeight != null || shape.maxHeight != null;
  const [mmOpen, setMmOpen] = useState(hasMM);
  const [sizeMenu, setSizeMenu] = useState<{ axis: 'W' | 'H'; el: HTMLElement } | null>(null);

  const wMode = shape.widthMode ?? 'fixed';
  const hMode = shape.heightMode ?? 'fixed';

  const locked = shape.aspectRatioLocked ?? (shape.type === 'image' || shape.type === 'svg');
  const ratio = shape.lockedAspectRatio ?? (shape.height > 0 ? shape.width / shape.height : 1);
  // Typing / scrubbing a size pins a Hug/Fill axis to Fixed (Figma behaviour).
  const onW = (v: number) => {
    const ops: Ops = [{ op: 'set', id: shape.id, attr: 'width', val: v }];
    if (locked) ops.push({ op: 'set', id: shape.id, attr: 'height', val: Math.max(1, Math.round(v / ratio)) });
    if (sizable && wMode !== 'fixed') ops.push({ op: 'set', id: shape.id, attr: 'widthMode', val: 'fixed' });
    emit(ops);
  };
  const onH = (v: number) => {
    const ops: Ops = [{ op: 'set', id: shape.id, attr: 'height', val: v }];
    if (locked) ops.push({ op: 'set', id: shape.id, attr: 'width', val: Math.max(1, Math.round(v * ratio)) });
    if (sizable && hMode !== 'fixed') ops.push({ op: 'set', id: shape.id, attr: 'heightMode', val: 'fixed' });
    emit(ops);
  };
  const toggleLock = () => {
    const nowLocked = !locked;
    const ops: Ops = [{ op: 'set', id: shape.id, attr: 'aspectRatioLocked', val: nowLocked }];
    if (nowLocked) ops.push({ op: 'set', id: shape.id, attr: 'lockedAspectRatio', val: shape.height > 0 ? shape.width / shape.height : 1 });
    emit(ops);
  };

  const dimField = (axis: 'W' | 'H') => {
    const mode = axis === 'W' ? wMode : hMode;
    const word = mode === 'hug' ? 'Hug' : mode === 'fill' ? 'Fill' : undefined;
    const name = axis === 'W' ? 'Width' : 'Height';
    return (
      <NumInput label={axis} value={axis === 'W' ? shape.width : shape.height} min={1}
        hint={`${name} — drag to scrub (Shift = coarse, Alt = fine), double-click to type`}
        displayText={sizable ? word : undefined}
        onChange={axis === 'W' ? onW : onH}
        trailing={sizable && !modesLocked ? (
          <button className="hover-fill" title={`${name} sizing`} aria-label={`${name} sizing`}
            style={{ ...ui.iconBtn, width: 16, height: 22, color: T.textSecondary, borderRadius: 0 }}
            onClick={e => {
              const el = e.currentTarget.parentElement!;
              setSizeMenu(m => (m ? null : { axis, el }));
            }}>
            <Icon name="chevron-down" size={16} strokeWidth={1} />
          </button>
        ) : undefined} />
    );
  };

  const sizingItems = (axis: 'W' | 'H') => {
    const attr = axis === 'W' ? 'widthMode' : 'heightMode';
    const mode = axis === 'W' ? wMode : hMode;
    const opt = (m: SizingMode, label: string) => ({ label, checked: mode === m, onSelect: () => set(shape.id, attr, m) });
    return [
      opt('fixed', axis === 'W' ? 'Fixed width' : 'Fixed height'),
      opt('hug', 'Hug contents'),
      opt('fill', 'Fill container'),
      'sep' as const,
      { label: mmOpen ? 'Hide min/max' : 'Add min/max…', onSelect: () => setMmOpen(o => !o) },
    ];
  };

  return (
    <Section label="Layout" actions={
      al
        ? <IconBtn icon="minus" title="Remove auto layout" onClick={() => setAll('autoLayout', null)} />
        : shape.type === 'frame'
          ? <IconBtn icon="plus" title="Add auto layout" onClick={() => addAutoLayout(shape)} />
          : null
    }>
      {al && <AutoLayoutDirectionRow shape={shape} page={page} set={set} emit={emit} />}

      <Row>
        {dimField('W')}
        {dimField('H')}
        <IconBtn icon={locked ? 'lock' : 'unlock'} title={locked ? 'Unlock aspect ratio' : 'Lock aspect ratio'}
          on={locked} onClick={toggleLock} />
      </Row>
      {sizeMenu && (
        <Menu anchor={sizeMenu.el} minWidth={160} onClose={() => setSizeMenu(null)} items={sizingItems(sizeMenu.axis)} />
      )}

      {/* Min/Max clamps — collapsed by default (Figma-style); auto-open when any is set. */}
      {sizable && !modesLocked && mmOpen && <MinMaxRows shape={shape} set={set} />}

      {al && <AutoLayoutRows shape={shape} set={set} />}

      {(shape.type === 'frame' || al) && (
        <Check label="Clip content" checked={!!shape.clipContent} onChange={v => set(shape.id, 'clipContent', v)} />
      )}
      {al && (
        <Check label="Include stroke in layout" checked={!!al.strokeInLayout}
          onChange={v => set(shape.id, 'autoLayout', { ...al, strokeInLayout: v })} />
      )}
      {inAL && (
        <Check label="Absolute position" title="Ignore auto layout" checked={abs}
          onChange={v => set(shape.id, 'layoutPositioning', v ? 'absolute' : 'auto')} />
      )}
    </Section>
  );
}

// Direction toggle (4 modes) + Reverse.
function AutoLayoutDirectionRow({ shape, page, set, emit }: { shape: Shape; page: Page | null; set: SetFn; emit: EmitFn }) {
  const al = shape.autoLayout!;
  // Wrap and Grid have no notion of "fill" on the main axis — the engine falls back to the
  // child's declared width, which is whatever a previous layout happened to leave there, so
  // the same document could lay out differently depending on history. Freeze those children
  // to Fixed at their current width as we switch, the way Figma does, so the stored state
  // matches the behaviour and the result is reproducible.
  const setDirection = (direction: NonNullable<Shape['autoLayout']>['direction']) => {
    const freezes = (direction === 'wrap' || direction === 'grid') && page
      ? shape.childIds
          .map(id => page.objects[id])
          .filter((c): c is Shape => !!c && c.widthMode === 'fill')
          .map(c => ({ op: 'set' as const, id: c.id, attr: 'widthMode', val: 'fixed' }))
      : [];
    emit([
      { op: 'set', id: shape.id, attr: 'autoLayout', val: { ...al, direction } },
      ...freezes,
    ]);
  };
  const DIRS: { key: 'horizontal' | 'vertical' | 'wrap' | 'grid'; icon: IconName; title: string }[] = [
    { key: 'horizontal', icon: 'flex-row', title: 'Horizontal' },
    { key: 'vertical',   icon: 'flex-col', title: 'Vertical' },
    { key: 'wrap',       icon: 'flex-wrap', title: 'Wrap' },
    { key: 'grid',       icon: 'grid', title: 'Grid' },
  ];
  return (
    <Row>
      <Seg style={SPAN2} items={DIRS.map(d => ({
        key: d.key, title: d.title, icon: d.icon, on: al.direction === d.key, onClick: () => setDirection(d.key),
      }))} />
      <IconBtn icon="reverse" title={al.reversed ? 'Reversed (click to unreverse)' : 'Reverse order'}
        on={!!al.reversed} onClick={() => set(shape.id, 'autoLayout', { ...al, reversed: !al.reversed })} />
    </Row>
  );
}

function AutoLayoutRows({ shape, set }: { shape: Shape; set: SetFn }) {
  const al = shape.autoLayout!;
  const updateAL = (patch: Partial<typeof al>) => set(shape.id, 'autoLayout', { ...al, ...patch });
  const updatePadding = (patch: Partial<typeof al.padding>) => updateAL({ padding: { ...al.padding, ...patch } });

  const distributed = al.justifyContent === 'space-between'
    || al.justifyContent === 'space-around'
    || al.justifyContent === 'space-evenly';

  // Padding: linked (H + V) vs expanded (4 individual)
  const hPad = (al.padding.left + al.padding.right) / 2;
  const vPad = (al.padding.top + al.padding.bottom) / 2;
  const [padExpanded, setPadExpanded] = useState(false);

  return (
    <>
      {/* 3×3 alignment grid (spans two rows) | gap over distribution. Packed + a fixed gap =
          fixed spacing; any other mode auto-distributes and disables the gap (as in Figma). */}
      <div style={{ ...rowGrid, rowGap: 8 }}>
        <AlignmentGrid
          style={{ gridColumn: 1, gridRow: '1 / 3' }}
          direction={al.direction === 'horizontal' || al.direction === 'wrap' ? 'horizontal' : 'vertical'}
          primary={distributed ? 'start' : (al.justifyContent as 'start' | 'center' | 'end')}
          cross={al.alignItems}
          distributed={distributed}
          onChange={(primary, cross) => updateAL({ justifyContent: primary, alignItems: cross })}
        />
        {/* Gap: blank = Auto, typing pins a fixed gap, clearing reverts to Auto. Scrubbing
            from Auto starts at 0 and pins a fixed gap (Figma behavior). */}
        <NumInput label="Gap" icon="gap" value={al.spacing} unit="px" min={-9999} emptyText="Auto"
          disabled={distributed} style={{ gridColumn: 2, gridRow: 1 }}
          hint={distributed
            ? 'Spacing between items — auto-distributed in this mode'
            : 'Spacing between items — drag to scrub (Shift = coarse, Alt = fine), click to type, clear for Auto'}
          onClear={() => updateAL({ spacing: undefined })}
          onChange={v => updateAL({ spacing: v })} />
        <select style={{ ...ui.select, gridColumn: 2, gridRow: 2 }}
          value={distributed ? al.justifyContent : 'packed'} title="Distribution"
          onChange={e => {
            const v = e.target.value;
            updateAL({ justifyContent: v === 'packed' ? 'start' : (v as typeof al.justifyContent) });
          }}>
          <option value="packed">Packed</option>
          <option value="space-between">Space between</option>
          <option value="space-around">Space around</option>
          <option value="space-evenly">Space evenly</option>
        </select>
      </div>

      {/* Padding — linked (H + V) or expanded (4 values) */}
      {padExpanded ? (
        <>
          <Row>
            <NumInput icon="align-top"    label="Padding top"    value={al.padding.top}    min={0} onChange={v => updatePadding({ top: v })} />
            <NumInput icon="align-right"  label="Padding right"  value={al.padding.right}  min={0} onChange={v => updatePadding({ right: v })} />
            <IconBtn icon="pad-h" title="Collapse padding" on onClick={() => setPadExpanded(false)} />
          </Row>
          <Row>
            <NumInput icon="align-bottom" label="Padding bottom" value={al.padding.bottom} min={0} onChange={v => updatePadding({ bottom: v })} />
            <NumInput icon="align-left"   label="Padding left"   value={al.padding.left}   min={0} onChange={v => updatePadding({ left: v })} />
          </Row>
        </>
      ) : (
        <Row>
          <NumInput icon="pad-h" label="Horizontal padding" value={Math.round(hPad)} min={0}
            onChange={v => updatePadding({ left: v, right: v })} />
          <NumInput icon="pad-v" label="Vertical padding" value={Math.round(vPad)} min={0}
            onChange={v => updatePadding({ top: v, bottom: v })} />
          <IconBtn icon="pad-h" title="Separate padding per side" on={false} onClick={() => setPadExpanded(true)} />
        </Row>
      )}

      {/* Grid only: number of equal columns. */}
      {al.direction === 'grid' && (
        <Row>
          <NumInput icon="grid" label="Columns" value={al.columns ?? 2} min={1}
            onChange={v => updateAL({ columns: Math.max(1, Math.round(v)) })} />
        </Row>
      )}

      {/* Wrap only: how rows are distributed on the cross axis. */}
      {al.direction === 'wrap' && (
        <Row>
          <SelectField label="Rows" style={SPAN2}
            value={al.alignContent ?? 'start'} title="Row alignment (cross axis)"
            onChange={v => updateAL({ alignContent: v as NonNullable<typeof al.alignContent> })}>
            <option value="start">Top</option>
            <option value="center">Center</option>
            <option value="end">Bottom</option>
            <option value="space-between">Space between</option>
          </SelectField>
        </Row>
      )}
    </>
  );
}

// Sizing for a multi-selection of auto-layout children. Applies one mode to all selected
// shapes; shows "Mixed" when they currently differ.
function MultiSizingSection({ shapes, setAll }: { shapes: Shape[]; setAll: SetAllFn }) {
  const common = (key: 'widthMode' | 'heightMode') => {
    const vals = new Set(shapes.map(s => s[key] ?? 'fixed'));
    return vals.size === 1 ? [...vals][0] : '';
  };
  const wv = common('widthMode');
  const hv = common('heightMode');
  const opts = (v: string) => (
    <>
      {v === '' && <option value="" disabled>Mixed</option>}
      <option value="hug">Hug contents</option>
      <option value="fill">Fill container</option>
      <option value="fixed">Fixed</option>
    </>
  );
  return (
    <Section label="Layout">
      <Row>
        <SelectField label="W" title="Width sizing" value={wv} onChange={v => setAll('widthMode', v as SizingMode)}>{opts(wv)}</SelectField>
        <SelectField label="H" title="Height sizing" value={hv} onChange={v => setAll('heightMode', v as SizingMode)}>{opts(hv)}</SelectField>
      </Row>
    </Section>
  );
}

// Compact Min/Max width & height inputs. Empty / 0 clears the bound (unbounded).
function MinMaxRows({ shape, set }: { shape: Shape; set: SetFn }) {
  type MMKey = 'minWidth' | 'maxWidth' | 'minHeight' | 'maxHeight';
  const setNum = (attr: MMKey, raw: string) => {
    const v = parseFloat(raw);
    set(shape.id, attr, Number.isFinite(v) && v > 0 ? v : undefined);
  };
  const cell = (label: string, attr: MMKey) => (
    <Field>
      <span style={autoLabel}>{label}</span>
      <input type="number" min={0} placeholder="–" style={ui.fieldInput}
        value={shape[attr] ?? ''} onChange={e => setNum(attr, e.target.value)}
        onKeyDown={e => e.stopPropagation()} />
    </Field>
  );
  return (
    <>
      <Row>{cell('Min W', 'minWidth')}{cell('Max W', 'maxWidth')}</Row>
      <Row>{cell('Min H', 'minHeight')}{cell('Max H', 'maxHeight')}</Row>
    </>
  );
}

// ── AppearanceSection ─────────────────────────────────────────────────────────
// Visibility (header eye), opacity, blend mode; for frames / rects / groups also corner
// radius (linked or per-corner) + smoothing and the first stroke's weight / position.

function AppearanceSection({ shape, set, setAll }: { shape: Shape; set: SetFn; setAll: SetAllFn }) {
  const cornerable = shape.type === 'frame' || shape.type === 'rect' || shape.type === 'group';
  const cr = shape.cornerRadii ?? { tl: 0, tr: 0, br: 0, bl: 0 };
  const allSame = cr.tl === cr.tr && cr.tr === cr.br && cr.br === cr.bl;
  const [cornersLinked, setCornersLinked] = useState(allSame);

  const setCorner = (patch: Partial<typeof cr>) => {
    const next = { ...cr, ...patch };
    set(shape.id, 'cornerRadii', (next.tl === 0 && next.tr === 0 && next.br === 0 && next.bl === 0) ? undefined : next);
  };
  const setAllCorners = (v: number) => {
    set(shape.id, 'cornerRadii', v === 0 ? undefined : { tl: v, tr: v, br: v, bl: v });
  };

  const smooth = shape.cornerSmoothing ?? 0;

  return (
    <Section label="Appearance" actions={
      <IconBtn icon={shape.hidden ? 'eye-off' : 'eye'} title={shape.hidden ? 'Show layer' : 'Hide layer'}
        onClick={() => set(shape.id, 'hidden', !shape.hidden)} />
    }>
      <Row>
        <NumInput label="O" hint="Opacity — drag to scrub (Shift = coarse, Alt = fine), double-click to type"
          value={Math.round(shape.opacity * 100)} unit="%" min={0} max={100}
          onChange={v => set(shape.id, 'opacity', v / 100)} />
        <select style={ui.select} title="Blend mode"
          value={shape.blendMode}
          onChange={e => set(shape.id, 'blendMode', e.target.value)}>
          {BLEND_MODES.map(m => <option key={m} value={m}>{BLEND_MODE_LABELS[m] ?? m}</option>)}
        </select>
      </Row>

      {/* Corner radius — linked single value (+ smoothing) or 4 corners */}
      {cornerable && (cornersLinked ? (
        <Row>
          <NumInput icon="corner-all" label="Corner radius" value={cr.tl} min={0} onChange={setAllCorners} />
          <NumInput icon="smooth" label="Smoothing" value={smooth} min={0} max={100}
            onChange={v => set(shape.id, 'cornerSmoothing', v || undefined)} />
          <IconBtn icon="corner-tl" title="Independent corners" on={false} onClick={() => setCornersLinked(false)} />
        </Row>
      ) : (
        <>
          <Row>
            <NumInput icon="corner-tl" label="Top left"     value={cr.tl} min={0} onChange={v => setCorner({ tl: v })} />
            <NumInput icon="corner-tr" label="Top right"    value={cr.tr} min={0} onChange={v => setCorner({ tr: v })} />
            <IconBtn icon="corner-tl" title="Link corners" on onClick={() => { setAllCorners(cr.tl); setCornersLinked(true); }} />
          </Row>
          <Row>
            <NumInput icon="corner-bl" label="Bottom left"  value={cr.bl} min={0} onChange={v => setCorner({ bl: v })} />
            <NumInput icon="corner-br" label="Bottom right" value={cr.br} min={0} onChange={v => setCorner({ br: v })} />
          </Row>
        </>
      ))}

    </Section>
  );
}

// 3×3 alignment dot grid. The visual grid is independent of direction; the mapping
// of (row, col) to (primary, cross) flips based on `direction`. The active cell is
// highlighted; when distributed=true, each row's 3 cells render as a single stretched
// bar (Figma's space-between look).
function AlignmentGrid({ direction, primary, cross, distributed, onChange, style }: {
  direction: 'horizontal' | 'vertical';
  primary: 'start' | 'center' | 'end';
  cross: 'start' | 'center' | 'end';
  distributed: boolean;
  onChange: (primary: 'start' | 'center' | 'end', cross: 'start' | 'center' | 'end') => void;
  style?: CSS;
}) {
  const triad: ('start' | 'center' | 'end')[] = ['start', 'center', 'end'];
  // For horizontal direction: col = primary, row = cross. For vertical: row = primary, col = cross.
  // While distributed, the grid only controls cross-axis (the distribution dropdown owns primary).
  const cellActive = (row: number, col: number): boolean => {
    if (distributed) {
      return direction === 'horizontal' ? cross === triad[row] : cross === triad[col];
    }
    if (direction === 'horizontal') {
      return triad[col] === primary && triad[row] === cross;
    }
    return triad[row] === primary && triad[col] === cross;
  };
  const onClick = (row: number, col: number) => {
    if (distributed) {
      // Lock primary to whatever it is, only update cross.
      const nextCross = direction === 'horizontal' ? triad[row] : triad[col];
      onChange(primary, nextCross);
      return;
    }
    if (direction === 'horizontal') onChange(triad[col], triad[row]);
    else onChange(triad[row], triad[col]);
  };

  // Every cell used to read just "Alignment", so nine identical tooltips told you nothing
  // about the cell you were hovering. Name the alignment each one applies.
  const CROSS_H = ['top', 'middle', 'bottom'];
  const MAIN_H = ['left', 'centre', 'right'];
  const cellTitle = (row: number, col: number): string => {
    if (distributed) {
      const c = direction === 'horizontal' ? CROSS_H[row] : MAIN_H[col];
      return `Align ${c} (spacing is distributed)`;
    }
    return `Align ${CROSS_H[row]} ${MAIN_H[col]}`;
  };

  const tint = (on: boolean) => (on ? T.accent : T.textMuted);

  return (
    <div style={{ ...alignGridStyles.grid, ...style }}>
      {[0, 1, 2].map(row => (
        <div key={row} style={alignGridStyles.gridRow}>
          {distributed ? (
            <button title={cellTitle(row, 1)} onClick={() => onClick(row, 1)}
              style={{ ...alignGridStyles.cell, color: tint(cellActive(row, 1)) }}>
              <span style={alignGridStyles.bar} />
            </button>
          ) : (
            [0, 1, 2].map(col => (
              <button key={col} title={cellTitle(row, col)} onClick={() => onClick(row, col)}
                style={{ ...alignGridStyles.cell, color: tint(cellActive(row, col)) }}>
                <span style={alignGridStyles.dot} />
              </button>
            ))
          )}
        </div>
      ))}
    </div>
  );
}

const alignGridStyles: Record<string, CSS> = {
  grid: {
    display: 'flex', flexDirection: 'column', gap: 2, padding: 4, height: 56,
    background: T.bgInset, borderRadius: T.rMd,
  },
  gridRow: { display: 'flex', gap: 2, flex: 1 },
  cell: {
    flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: 'transparent', border: 'none', borderRadius: T.rSm, cursor: 'pointer', padding: 0,
  },
  dot: { display: 'block', width: 4, height: 4, borderRadius: '50%', background: 'currentColor' },
  bar: { display: 'block', height: 2, borderRadius: 1, width: '60%', background: 'currentColor' },
};

// ── TypographySection ─────────────────────────────────────────────────────────

const WEIGHTS: { v: number; label: string }[] = [
  { v: 100, label: 'Thin' }, { v: 300, label: 'Light' }, { v: 400, label: 'Regular' },
  { v: 500, label: 'Medium' }, { v: 600, label: 'Semibold' }, { v: 700, label: 'Bold' },
  { v: 800, label: 'Extrabold' }, { v: 900, label: 'Black' },
];

function TypographySection({ shape, set, emit }: { shape: Shape; set: SetFn; emit: EmitFn }) {
  const ts = shape.textStyle!;
  // Changing any type metric re-fits the box (Figma): auto-width grows width+height,
  // fixed-width keeps width and re-wraps to a new height.
  const updateTs = (patch: Partial<TextStyle>) => {
    const nextStyle = { ...ts, ...patch };
    const fitted = fitTextSize({ ...shape, textStyle: nextStyle });
    const ops: Ops = [
      { op: 'set', id: shape.id, attr: 'textStyle', val: nextStyle },
      { op: 'set', id: shape.id, attr: 'height', val: fitted.height },
    ];
    if (shape.textAutoWidth) ops.push({ op: 'set', id: shape.id, attr: 'width', val: fitted.width });
    emit(ops);
  };
  const align = shape.paragraphs?.[0]?.align ?? 'left';
  const setAlign = (a: 'left' | 'center' | 'right' | 'justify') => {
    const paras = (shape.paragraphs ?? [{ spans: [{ text: '' }] }]).map(p => ({ ...p, align: a }));
    set(shape.id, 'paragraphs', paras);
  };

  return (
    <Section label="Typography">
      {/* Font family — full width, no label (Figma style) */}
      <Row>
        <div style={{ ...SPAN2, display: 'flex', minWidth: 0 }}>
          <FontPicker value={ts.fontFamily} onChange={fontFamily => updateTs({ fontFamily })} />
        </div>
      </Row>
      {/* Weight | Size */}
      <Row>
        <select style={ui.select} value={ts.fontWeight} title="Font weight"
          onChange={e => updateTs({ fontWeight: Number(e.target.value) })}>
          {WEIGHTS.map(w => <option key={w.v} value={w.v}>{w.label}</option>)}
        </select>
        <NumInput icon="text" label="Font size" value={ts.fontSize} min={1} onChange={v => updateTs({ fontSize: v })} />
      </Row>
      {/* Line height | Letter spacing */}
      <Row>
        <NumInput icon="line-height" label="Line height" value={ts.lineHeight} min={0.5} max={4} step={0.1} decimals={2}
          onChange={v => updateTs({ lineHeight: v })} />
        <NumInput icon="letter-spacing" label="Letter spacing" value={ts.letterSpacing} step={0.5} decimals={1}
          onChange={v => updateTs({ letterSpacing: v })} />
      </Row>
      {/* Alignment | decoration & case */}
      <Row>
        <Seg items={([['left', 'text-left'], ['center', 'text-center'], ['right', 'text-right'], ['justify', 'text-justify']] as const)
          .map(([a, icon]) => ({ key: a, title: `Align ${a}`, icon, on: align === a, onClick: () => setAlign(a) }))} />
        <Seg items={[
          { key: 'u', title: 'Underline', icon: 'underline', on: ts.textDecoration === 'underline',
            onClick: () => updateTs({ textDecoration: ts.textDecoration === 'underline' ? 'none' : 'underline' }) },
          { key: 'up', title: 'Uppercase', icon: 'text-uppercase', on: ts.textTransform === 'uppercase',
            onClick: () => updateTs({ textTransform: ts.textTransform === 'uppercase' ? 'none' : 'uppercase' }) },
          { key: 'lo', title: 'Lowercase', icon: 'text-lowercase', on: ts.textTransform === 'lowercase',
            onClick: () => updateTs({ textTransform: ts.textTransform === 'lowercase' ? 'none' : 'lowercase' }) },
        ]} />
      </Row>
    </Section>
  );
}

// ── BooleanSection ───────────────────────────────────────────────────────────
// Union / Subtract / Intersect / Exclude for two or more shapes sharing a parent, and
// Release for an existing boolean. The operands stay in the layer tree and the outline
// recomputes when any of them is edited.

const BOOL_OPS: { op: BoolOp; label: string; hint: string }[] = [
  { op: 'union', label: 'Union', hint: 'Union selection (⌘⌥U)' },
  { op: 'difference', label: 'Subtract', hint: 'Subtract the shapes above from the bottom one (⌘⌥S)' },
  { op: 'intersection', label: 'Intersect', hint: 'Keep only the overlap (⌘⌥I)' },
  { op: 'exclusion', label: 'Exclude', hint: 'Keep everything except the overlap (⌘⌥X)' },
];

function BooleanSection({ shapes, page, setFile }: { shapes: Shape[]; page: Page | null; setFile: (f: DesignFile) => void }) {
  const { showToast, setSelectedIds } = useDesignStore();
  if (!page || shapes.length === 0) return null;

  const run = async (p: Promise<{ ok: boolean; data?: DesignFile; error?: string }>) => {
    const res = await p;
    if (res.ok && res.data) setFile(res.data);
    else if (res.error) showToast(res.error);
  };

  if (shapes.length === 1) {
    const s = shapes[0];
    if (s.type !== 'bool' || s.childIds.length === 0) return null;
    return (
      <Section label="Boolean">
        <Row>
          <select style={{ ...ui.select, ...SPAN2 }} value={s.boolType ?? 'union'} title="Operation"
            onChange={e => run(api.applyChanges({ pageId: page.id, ops: [{ op: 'set', id: s.id, attr: 'boolType', val: e.target.value }] }))}>
            {BOOL_OPS.map(o => <option key={o.op} value={o.op}>{o.label}</option>)}
          </select>
        </Row>
        <Row>
          <button className="hover-fill" style={{ ...btn2(), ...SPAN3 }} title="Split back into the original shapes"
            onClick={async () => {
              const operands = [...s.childIds];
              await run(api.releaseBoolean(s.id, page.id));
              setSelectedIds(operands);   // the shapes handed back are what the designer wants
            }}>Release</button>
        </Row>
      </Section>
    );
  }

  // A boolean needs a common parent — the result has to live somewhere.
  const parentId = shapes[0].parentId ?? null;
  const sameParent = shapes.every(s => (s.parentId ?? null) === parentId);
  return (
    <Section label="Boolean">
      <Row cols="1fr 1fr" style={{ rowGap: 8 }}>
        {BOOL_OPS.map(o => (
          <button key={o.op} className="hover-fill" style={btn2(!sameParent)}
            title={sameParent ? o.hint : 'Select shapes that share a parent'}
            disabled={!sameParent}
            onClick={async () => {
              // Pre-mint the id (same idiom as grouping) so the RESULT ends up selected —
              // leaving the operands selected would let the next click re-boolean them
              // from inside the node that now owns them.
              const boolId = genId();
              await run(api.booleanOp(o.op, shapes.map(s => s.id), page.id, boolId));
              setSelectedIds([boolId]);
            }}>{o.label}</button>
        ))}
      </Row>
    </Section>
  );
}

// ── ComponentSection ─────────────────────────────────────────────────────────
// Everything about a shape's relationship to the component system, in one place:
//   • an INSTANCE gets its variant pickers, its text/boolean properties, and the two
//     operations every design tool needs — reset overrides and detach.
//   • a MAIN component gets its variant values, and a form for declaring properties.
//   • several main components together get "Combine as variants".
// Before this, variant sets and component properties did not exist, and detach / reset
// existed in the engine with nothing in the UI able to call them.

// Read-only value in field chrome, with an optional leading label.
function Readout({ label, title, children }: { label?: React.ReactNode; title?: string; children: React.ReactNode }) {
  return (
    <Field style={SPAN2} title={title}>
      {label != null && <span style={labelSlot(label)}>{label}</span>}
      <span style={{ flex: 1, minWidth: 0, ...ellipsis, paddingLeft: label == null ? 8 : 0, paddingRight: 8 }}>{children}</span>
    </Field>
  );
}

function ComponentSection({ shapes, page, setFile }: { shapes: Shape[]; page: Page | null; setFile: (f: DesignFile) => void }) {
  const { file, showToast } = useDesignStore();
  const [adding, setAdding] = useState(false);
  const [pName, setPName] = useState('');
  const [pType, setPType] = useState<'text' | 'boolean'>('text');
  const [pTarget, setPTarget] = useState('');

  if (!file || !page || shapes.length === 0) return null;

  const run = async (p: Promise<{ ok: boolean; data?: DesignFile; error?: string }>) => {
    const res = await p;
    if (res.ok && res.data) setFile(res.data);
    else if (res.error) showToast(res.error);
  };

  // ── Several main components → offer to combine them ──────────────────────
  const masters = shapes.filter(s => s.componentId);
  if (shapes.length > 1) {
    if (masters.length < 2) return null;
    const free = masters.filter(s => !file.components[s.componentId!]?.setId);
    return (
      <Section label="Component">
        <Row>
          <button className="hover-fill" style={{ ...btn2(free.length < 2), ...SPAN3 }} disabled={free.length < 2}
            title={free.length < 2 ? 'Select two or more main components that are not already in a set' : 'Combine into a variant set'}
            onClick={() => run(api.combineAsVariants(masters.map(s => s.componentId!)))}>
            Combine as variants
          </button>
        </Row>
      </Section>
    );
  }

  const shape = shapes[0];

  // ── A main component ─────────────────────────────────────────────────────
  if (shape.componentId) {
    const entry = file.components[shape.componentId];
    const set = entry?.setId ? file.componentSets?.[entry.setId] : null;
    // Candidate target nodes for a new property: text nodes for text, anything for boolean.
    const descendants: Shape[] = [];
    const walk = (id: string) => { for (const c of page.objects[id]?.childIds ?? []) { const s = page.objects[c]; if (s) { descendants.push(s); walk(c); } } };
    walk(shape.id);
    const candidates = descendants.filter(d => pType === 'text' ? d.type === 'text' : true);

    return (
      <Section label="Main component" actions={!adding
        ? <IconBtn icon="plus" title="Add property" onClick={() => setAdding(true)} />
        : undefined}>
        {set && (
          <>
            <Row><Readout label="Set">{set.name}</Readout></Row>
            {set.propertyDefs.map(d => (
              <Row key={d.id}>
                <Readout label={d.name} title={d.name}>{set.variants[shape.componentId!]?.[d.name] ?? '—'}</Readout>
              </Row>
            ))}
            <Row>
              <button className="hover-fill" style={{ ...btn2(), ...SPAN3 }} onClick={() => run(api.releaseVariantSet(set.id))}>
                Release variants
              </button>
            </Row>
          </>
        )}

        {(entry?.properties ?? []).map(d => (
          <Row key={d.id}>
            <Readout title={d.type} label={<Icon name={d.type === 'boolean' ? 'eye' : 'text'} size={16} strokeWidth={1} />}>
              {d.name} → {page.objects[d.targetNodeId ?? '']?.name ?? 'missing'}
            </Readout>
            <IconBtn icon="minus" title="Remove property" style={TRAIL}
              onClick={() => run(api.removeComponentProperty(shape.componentId!, d.name))} />
          </Row>
        ))}

        {adding && (
          <>
            <Row>
              <Field style={SPAN2}>
                <span style={autoLabel}>Name</span>
                <input style={ui.fieldInput} value={pName} placeholder="Label" autoFocus
                  onChange={e => setPName(e.target.value)} onKeyDown={e => e.stopPropagation()} />
              </Field>
            </Row>
            <Row>
              <SelectField label="Type" style={SPAN2} value={pType}
                onChange={v => { setPType(v as 'text' | 'boolean'); setPTarget(''); }}>
                <option value="text">Text</option>
                <option value="boolean">Show / hide</option>
              </SelectField>
            </Row>
            <Row>
              <SelectField label="Layer" style={SPAN2} value={pTarget} onChange={setPTarget}>
                <option value="">Choose a layer…</option>
                {candidates.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </SelectField>
            </Row>
            <Row cols="1fr 1fr">
              <button className="hover-fill" style={btn2()} onClick={() => setAdding(false)}>Cancel</button>
              <button style={{ ...ui.primaryBtn, ...(!pName.trim() || !pTarget ? { opacity: 0.4, cursor: 'default' } : null) }}
                disabled={!pName.trim() || !pTarget}
                onClick={async () => {
                  const target = page.objects[pTarget];
                  await run(api.defineComponentProperty(shape.componentId!, {
                    name: pName.trim(),
                    type: pType,
                    defaultValue: pType === 'boolean'
                      ? !target?.hidden
                      : (target?.paragraphs ?? []).flatMap(pp => pp.spans.map(sp => sp.text)).join('\n'),
                    targetNodeId: pTarget,
                    targetField: pType === 'boolean' ? 'visible' : 'text',
                  }));
                  setAdding(false); setPName(''); setPTarget('');
                }}>Add property</button>
            </Row>
          </>
        )}
      </Section>
    );
  }

  // ── An instance ──────────────────────────────────────────────────────────
  if (!shape.masterId) return null;
  const entry = file.components[shape.masterId];
  const set = entry?.setId ? file.componentSets?.[entry.setId] : null;
  const current: Record<string, string> = {};
  if (set) {
    for (const d of set.propertyDefs) {
      const v = shape.componentProps?.[d.name];
      current[d.name] = typeof v === 'string' ? v : (set.variants[shape.masterId]?.[d.name] ?? String(d.defaultValue));
    }
  }

  return (
    <Section label="Instance">
      <Row>
        <Readout label="◈" title="Main component">{set ? set.name : (entry?.name ?? 'Detached')}</Readout>
      </Row>

      {set?.propertyDefs.map(d => {
        const options = reachableValues(set, current, d.name);
        // A sparse set genuinely lacks some combinations. Rather than silently hiding them,
        // offer to CREATE the missing member by duplicating this instance's master.
        const missing = (d.values ?? []).filter(v => !options.includes(v));
        const ADD = '\u0000add:';
        return (
          <Row key={d.id}>
            <SelectField label={d.name} title={d.name} style={SPAN2} value={current[d.name]}
              onChange={async raw => {
                if (!raw.startsWith(ADD)) { await run(api.setInstanceVariant(shape.id, page.id, d.name, raw)); return; }
                const value = raw.slice(ADD.length);
                const added = await api.addVariantMember(set.id, shape.masterId!, { ...current, [d.name]: value });
                if (!added.ok) { showToast(added.error ?? 'Could not add that variant'); return; }
                setFile(added.data!);
                await run(api.setInstanceVariant(shape.id, page.id, d.name, value));
              }}>
              {options.map(v => <option key={v} value={v}>{v}</option>)}
              {!options.includes(current[d.name]) && <option value={current[d.name]}>{current[d.name]}</option>}
              {missing.map(v => <option key={ADD + v} value={ADD + v}>{v} — create</option>)}
            </SelectField>
          </Row>
        );
      })}

      {(entry?.properties ?? []).map(d => {
        const val = shape.componentProps?.[d.name] ?? d.defaultValue;
        if (d.type === 'boolean') {
          return (
            <Check key={d.id} label={d.name} checked={val !== false}
              onChange={v => run(api.setInstanceProp(shape.id, page.id, d.name, v))} />
          );
        }
        return (
          <Row key={d.id}>
            <Field style={SPAN2} title={d.name}>
              <span style={labelSlot(d.name)}>{d.name}</span>
              <input style={ui.fieldInput} defaultValue={String(val)} placeholder={d.name}
                onKeyDown={e => {
                  e.stopPropagation();
                  if (e.key === 'Enter') run(api.setInstanceProp(shape.id, page.id, d.name, (e.target as HTMLInputElement).value));
                }}
                onBlur={e => run(api.setInstanceProp(shape.id, page.id, d.name, e.target.value))} />
            </Field>
          </Row>
        );
      })}

      <Row cols="1fr 1fr">
        <button className="hover-fill" style={btn2()} title="Discard this instance's local changes"
          onClick={() => run(api.resetOverrides(shape.id, page.id))}>Reset overrides</button>
        <button className="hover-fill" style={btn2()} title="Turn this instance into ordinary layers"
          onClick={() => run(api.detachInstance(shape.id, page.id))}>Detach</button>
      </Row>
    </Section>
  );
}

// ── AlignSection (multi-selection) ────────────────────────────────────────────

function AlignSection({ shapes, emit }: { shapes: Shape[]; emit: EmitFn }) {
  const bounds = shapes.map(s => s.selrect);
  const minX = Math.min(...bounds.map(r => r.x));
  const minY = Math.min(...bounds.map(r => r.y));
  const maxX = Math.max(...bounds.map(r => r.x + r.width));
  const maxY = Math.max(...bounds.map(r => r.y + r.height));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  const align = (getVal: (s: Shape) => number, attr: string) =>
    emit(shapes.map(s => ({ op: 'set' as const, id: s.id, attr, val: getVal(s) })));

  const distributeH = () => {
    const sorted = [...shapes].sort((a, b) => a.selrect.x - b.selrect.x);
    const totalW = sorted.reduce((s, sh) => s + sh.selrect.width, 0);
    const gap = (maxX - minX - totalW) / (sorted.length - 1);
    let x = minX;
    emit(sorted.map(sh => {
      const val = x;
      x += sh.selrect.width + gap;
      return { op: 'set' as const, id: sh.id, attr: 'x', val };
    }));
  };

  const distributeV = () => {
    const sorted = [...shapes].sort((a, b) => a.selrect.y - b.selrect.y);
    const totalH = sorted.reduce((s, sh) => s + sh.selrect.height, 0);
    const gap = (maxY - minY - totalH) / (sorted.length - 1);
    let y = minY;
    emit(sorted.map(sh => {
      const val = y;
      y += sh.selrect.height + gap;
      return { op: 'set' as const, id: sh.id, attr: 'y', val };
    }));
  };

  return (
    <Section label="Alignment">
      <Row>
        <Seg items={[
          { key: 'l', icon: 'align-left', title: 'Align left', onClick: () => align(() => minX, 'x') },
          { key: 'ch', icon: 'align-center-h', title: 'Align horizontal centers', onClick: () => align(s => cx - s.selrect.width / 2, 'x') },
          { key: 'r', icon: 'align-right', title: 'Align right', onClick: () => align(s => maxX - s.selrect.width, 'x') },
        ]} />
        <Seg items={[
          { key: 't', icon: 'align-top', title: 'Align top', onClick: () => align(() => minY, 'y') },
          { key: 'cv', icon: 'align-center-v', title: 'Align vertical centers', onClick: () => align(s => cy - s.selrect.height / 2, 'y') },
          { key: 'b', icon: 'align-bottom', title: 'Align bottom', onClick: () => align(s => maxY - s.selrect.height, 'y') },
        ]} />
      </Row>
      {shapes.length > 2 && (
        <Row>
          <Seg items={[
            { key: 'dh', icon: 'distribute-h', title: 'Distribute horizontal spacing', onClick: distributeH },
            { key: 'dv', icon: 'distribute-v', title: 'Distribute vertical spacing', onClick: distributeV },
          ]} />
        </Row>
      )}
    </Section>
  );
}

// ── Constraints ──────────────────────────────────────────────────────────────
// How the shape reacts when its plain parent frame is resized (Figma "pin"). The engine's
// constraint cascade in mockEngine.applyChanges consumes these.

const H_CONSTRAINTS: { v: NonNullable<Shape['constraints']>['horizontal']; label: string }[] = [
  { v: 'left', label: 'Left' },
  { v: 'right', label: 'Right' },
  { v: 'left-right', label: 'Left & right' },
  { v: 'center', label: 'Center' },
  { v: 'scale', label: 'Scale' },
];
const V_CONSTRAINTS: { v: NonNullable<Shape['constraints']>['vertical']; label: string }[] = [
  { v: 'top', label: 'Top' },
  { v: 'bottom', label: 'Bottom' },
  { v: 'top-bottom', label: 'Top & bottom' },
  { v: 'center', label: 'Center' },
  { v: 'scale', label: 'Scale' },
];

function ConstraintsSection({ shape, set }: { shape: Shape; set: SetFn }) {
  const c = shape.constraints ?? { horizontal: 'left' as const, vertical: 'top' as const };
  const update = (patch: Partial<NonNullable<Shape['constraints']>>) =>
    set(shape.id, 'constraints', { ...c, ...patch });
  return (
    <Section label="Constraints">
      <Row>
        <select style={ui.select} value={c.horizontal} title="Horizontal constraint"
          onChange={e => update({ horizontal: e.target.value as NonNullable<Shape['constraints']>['horizontal'] })}>
          {H_CONSTRAINTS.map(o => <option key={o.v} value={o.v}>{o.label}</option>)}
        </select>
        <select style={ui.select} value={c.vertical} title="Vertical constraint"
          onChange={e => update({ vertical: e.target.value as NonNullable<Shape['constraints']>['vertical'] })}>
          {V_CONSTRAINTS.map(o => <option key={o.v} value={o.v}>{o.label}</option>)}
        </select>
      </Row>
    </Section>
  );
}

// ── Page Settings Panel (shown when nothing is selected) ─────────────────────

function PageSettingsPanel() {
  const { activePage, setFile } = useDesignStore();
  const page = activePage();
  if (!page) return <div style={ui.empty}>No file open</div>;

  const bg = page.background || '#F0F0F4';

  const handleBgChange = async (color: string) => {
    const res = await api.setPageBackground(page.id, color);
    if (res.ok && res.data) setFile(res.data);
  };

  return (
    <div style={scrollStyle}>
      <Section label="Page">
        <Row>
          <ColorField color={bg} opacity={1} text={hex(bg)} onChange={handleBgChange} />
        </Row>
      </Section>
    </div>
  );
}

// ── Frame Presets Panel ───────────────────────────────────────────────────────

function FramePresetsPanel() {
  const { activePage, setFile, setActiveTool } = useDesignStore();
  // Phone is expanded by default; everything else collapsed.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['Phone']));

  const toggleCategory = (label: string) =>
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(label)) next.delete(label); else next.add(label);
      return next;
    });

  const handleSelect = useCallback(async (width: number, height: number) => {
    const page = activePage();
    if (!page) return;
    // Place to the right of all existing frames with a 100 px gap so new
    // frames never overlap existing content (Figma-style layout strip).
    const existingFrames = Object.values(page.objects).filter(s => s.type === 'frame');
    const x = existingFrames.length > 0
      ? Math.round(Math.max(...existingFrames.map(f => f.x + f.width)) + 100)
      : 0;
    const y = 0;
    const id = Math.random().toString(36).slice(2, 10);
    const shape = makeDefaultShape({
      id, type: 'frame', name: 'Frame', frameId: id, parentId: null,
      x, y, width, height,
      fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }],
      clipContent: true,
      selrect: { x, y, width, height },
    });
    const res = await api.applyChanges({ pageId: page.id, ops: [{ op: 'add', shape }] });
    if (res.ok && res.data) setFile(res.data);
    // Do not select after creation — switch straight to select tool unselected.
    setActiveTool('select');
  }, [activePage, setFile, setActiveTool]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
      <div style={selRow}><span style={selTitle}>Frame</span></div>
      <div style={{ ...scrollStyle, paddingBottom: 8 }}>
        {FRAME_PRESETS.map(cat => {
          const open = expanded.has(cat.label);
          return (
            <div key={cat.label}>
              <button aria-expanded={open}
                style={{ ...ui.sectionHeader, width: '100%', background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left' }}
                onClick={() => toggleCategory(cat.label)}>
                <span style={open ? ui.sectionTitle : ui.sectionTitleEmpty}>{cat.label}</span>
                <span style={{ ...ui.iconBtn, color: T.textSecondary }}>
                  <Icon name={open ? 'chevron-down' : 'chevron-right'} size={16} strokeWidth={1} />
                </span>
              </button>
              {open && cat.presets.map(p => (
                <PresetRow key={p.name} preset={p} onSelect={handleSelect} />
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function PresetRow({ preset, onSelect }: { preset: FramePreset; onSelect: (w: number, h: number) => void }) {
  return (
    <button
      style={{ display: 'block', width: '100%', height: 32, padding: '4px 8px', background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left' }}
      onClick={() => onSelect(preset.width, preset.height)}
    >
      <span className="hover-fill" style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
        height: 24, padding: '0 8px', borderRadius: T.rMd,
      }}>
        <span style={ellipsis}>{preset.name}</span>
        <span style={{ color: T.textSecondary, flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>{preset.width}×{preset.height}</span>
      </span>
    </button>
  );
}
