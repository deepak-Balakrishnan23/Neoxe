import { describe, it, expect } from 'vitest';
import { createAutoLayoutFromSelection, inferAutoLayoutForFrame, addAutoLayoutToFrameOps } from './createAutoLayout';
import type { Page, Shape, ChangeOp } from './types';

const fixedIdSeq = () => { let n = 0; return () => `id-${++n}`; };

function rect(props: Partial<Shape> & { id: string; x: number; y: number; width: number; height: number; parentId?: string | null }): Shape {
  return {
    id: props.id,
    type: 'rect',
    name: 'Rect',
    x: props.x, y: props.y, width: props.width, height: props.height,
    rotation: 0,
    transform: [1, 0, 0, 1, 0, 0],
    parentId: props.parentId ?? null,
    frameId: '',
    childIds: [],
    hidden: false, locked: false, blocked: false, opacity: 1, blendMode: 'normal',
    fills: [], strokes: [], shadows: [], blur: null,
    clipContent: false,
    selrect: { x: props.x, y: props.y, width: props.width, height: props.height },
  };
}

function makePage(shapes: Shape[], rootIds?: string[]): Page {
  const objects: Record<string, Shape> = {};
  for (const s of shapes) objects[s.id] = s;
  return {
    id: 'p1', name: 'Page 1', background: '#FFFFFF',
    childIds: rootIds ?? shapes.filter(s => !s.parentId).map(s => s.id),
    objects,
  };
}

describe('createAutoLayoutFromSelection', () => {
  it('detects horizontal direction when shapes are spread along X', () => {
    const a = rect({ id: 'a', x: 0,   y: 50, width: 40, height: 40 });
    const b = rect({ id: 'b', x: 60,  y: 50, width: 40, height: 40 });
    const c = rect({ id: 'c', x: 120, y: 50, width: 40, height: 40 });
    const page = makePage([a, b, c]);
    const plan = createAutoLayoutFromSelection(page, ['a', 'b', 'c'], fixedIdSeq())!;
    const addOp = plan.ops[0] as ChangeOp & { op: 'add'; shape: Shape };
    expect(addOp.op).toBe('add');
    expect(addOp.shape.autoLayout!.direction).toBe('horizontal');
    // Gaps: 60-40 = 20 between A-B, 120-100 = 20 between B-C → avg 20
    expect(addOp.shape.autoLayout!.spacing).toBe(20);
  });

  it('detects vertical direction when shapes are spread along Y', () => {
    const a = rect({ id: 'a', x: 50, y: 0,   width: 40, height: 40 });
    const b = rect({ id: 'b', x: 50, y: 60,  width: 40, height: 40 });
    const c = rect({ id: 'c', x: 50, y: 120, width: 40, height: 40 });
    const plan = createAutoLayoutFromSelection(makePage([a, b, c]), ['a', 'b', 'c'], fixedIdSeq())!;
    const shape = (plan.ops[0] as ChangeOp & { op: 'add'; shape: Shape }).shape;
    expect(shape.autoLayout!.direction).toBe('vertical');
    expect(shape.autoLayout!.spacing).toBe(20);
  });

  it('uses the selection bounding box as the new frame bounds', () => {
    const a = rect({ id: 'a', x: 10, y: 20, width: 40, height: 30 });
    const b = rect({ id: 'b', x: 80, y: 20, width: 40, height: 50 });
    const plan = createAutoLayoutFromSelection(makePage([a, b]), ['a', 'b'], fixedIdSeq())!;
    const shape = (plan.ops[0] as ChangeOp & { op: 'add'; shape: Shape }).shape;
    expect(shape.x).toBe(10);
    expect(shape.y).toBe(20);
    expect(shape.width).toBe(110); // 80+40-10
    expect(shape.height).toBe(50); // 20+50-20
  });

  it('moves shapes in z-order (parent childIds order)', () => {
    const a = rect({ id: 'a', x: 0, y: 0, width: 40, height: 40 });
    const b = rect({ id: 'b', x: 60, y: 0, width: 40, height: 40 });
    const c = rect({ id: 'c', x: 120, y: 0, width: 40, height: 40 });
    // Selection given out of order: ['c', 'a', 'b']. Parent z-order = [a, b, c].
    const plan = createAutoLayoutFromSelection(makePage([a, b, c]), ['c', 'a', 'b'], fixedIdSeq())!;
    const moves = plan.ops.filter(o => o.op === 'move') as Extract<ChangeOp, { op: 'move' }>[];
    expect(moves.map(m => m.id)).toEqual(['a', 'b', 'c']);
    expect(moves.map(m => m.index)).toEqual([0, 1, 2]);
  });

  it('detects centered cross alignment when children share their centers', () => {
    // Horizontal layout, children with different heights but same vertical centers
    const a = rect({ id: 'a', x: 0,  y: 30, width: 40, height: 40 });   // center y=50
    const b = rect({ id: 'b', x: 60, y: 40, width: 40, height: 20 });   // center y=50
    const plan = createAutoLayoutFromSelection(makePage([a, b]), ['a', 'b'], fixedIdSeq())!;
    const shape = (plan.ops[0] as ChangeOp & { op: 'add'; shape: Shape }).shape;
    expect(shape.autoLayout!.alignItems).toBe('center');
  });

  it('returns null when shapes have different parents', () => {
    const outer = rect({ id: 'outer', x: 0, y: 0, width: 100, height: 100, parentId: null });
    outer.childIds = ['a'];
    const a = rect({ id: 'a', x: 0, y: 0, width: 40, height: 40, parentId: 'outer' });
    const b = rect({ id: 'b', x: 60, y: 0, width: 40, height: 40, parentId: null });
    const page = makePage([outer, a, b], ['outer', 'b']);
    const plan = createAutoLayoutFromSelection(page, ['a', 'b'], fixedIdSeq());
    expect(plan).toBeNull();
  });

  it('container is created with sizing=hug so it shrink-wraps the children', () => {
    const a = rect({ id: 'a', x: 0, y: 0, width: 40, height: 40 });
    const b = rect({ id: 'b', x: 60, y: 0, width: 40, height: 40 });
    const plan = createAutoLayoutFromSelection(makePage([a, b]), ['a', 'b'], fixedIdSeq())!;
    const shape = (plan.ops[0] as ChangeOp & { op: 'add'; shape: Shape }).shape;
    expect(shape.widthMode).toBe('hug');
    expect(shape.heightMode).toBe('hug');
    expect(shape.autoLayout!.justifyContent).toBe('start');
  });
});


// ── inferAutoLayoutForFrame ("Add auto layout" on an existing frame) ──────────
// Converting a frame that already has children must PRESERVE the arrangement: padding
// comes from the frame's insets, spacing from the gaps, alignment from the edges. The
// original bug collapsed every child into the frame's top-left corner.

function frame(props: Partial<Shape> & { id: string; x: number; y: number; width: number; height: number }): Shape {
  return { ...rect(props as never), type: 'frame', name: 'Frame', childIds: props.childIds ?? [] };
}

describe('inferAutoLayoutForFrame', () => {
  it('infers padding from the frame insets and spacing from the gap', () => {
    // A header: 1440x80 frame, logo at x=48, nav ending at x=1409.
    const logo = rect({ id: 'logo', x: 48, y: 26, width: 115, height: 28, parentId: 'hdr' });
    const nav = rect({ id: 'nav', x: 1115, y: 26, width: 294, height: 28, parentId: 'hdr' });
    const hdr = frame({ id: 'hdr', x: 0, y: 0, width: 1440, height: 80, childIds: ['logo', 'nav'] });

    const al = inferAutoLayoutForFrame(hdr, [logo, nav]);
    expect(al.direction).toBe('horizontal');
    expect(al.padding).toEqual({ top: 26, right: 31, bottom: 26, left: 48 });
    expect(al.spacing).toBe(1115 - (48 + 115)); // 952
    expect(al.alignItems).toBe('start');
  });

  it('detects a vertical stack and its average gap', () => {
    const a = rect({ id: 'a', x: 24, y: 24, width: 200, height: 40, parentId: 'f' });
    const b = rect({ id: 'b', x: 24, y: 80, width: 200, height: 40, parentId: 'f' });
    const c = rect({ id: 'c', x: 24, y: 136, width: 200, height: 40, parentId: 'f' });
    const f = frame({ id: 'f', x: 0, y: 0, width: 248, height: 200, childIds: ['a', 'b', 'c'] });

    const al = inferAutoLayoutForFrame(f, [a, b, c]);
    expect(al.direction).toBe('vertical');
    expect(al.spacing).toBe(16);
    expect(al.padding).toEqual({ top: 24, right: 24, bottom: 24, left: 24 });
  });

  it('detects centre cross-alignment when children are centred on the cross axis', () => {
    // Different heights, common centre line at y=50.
    const a = rect({ id: 'a', x: 10, y: 40, width: 30, height: 20, parentId: 'f' });
    const b = rect({ id: 'b', x: 60, y: 30, width: 30, height: 40, parentId: 'f' });
    const f = frame({ id: 'f', x: 0, y: 0, width: 100, height: 100, childIds: ['a', 'b'] });
    expect(inferAutoLayoutForFrame(f, [a, b]).alignItems).toBe('center');
  });

  it('infers exact insets for a single child and omits spacing', () => {
    const label = rect({ id: 'l', x: 16, y: 12, width: 68, height: 20, parentId: 'btn' });
    const btn = frame({ id: 'btn', x: 0, y: 0, width: 100, height: 44, childIds: ['l'] });
    const al = inferAutoLayoutForFrame(btn, [label]);
    expect(al.padding).toEqual({ top: 12, right: 16, bottom: 12, left: 16 });
    expect(al.spacing).toBeUndefined();
  });

  it('falls back to defaults for an empty frame', () => {
    const f = frame({ id: 'f', x: 0, y: 0, width: 100, height: 100 });
    expect(inferAutoLayoutForFrame(f, [])).toEqual({
      direction: 'horizontal',
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
      justifyContent: 'start',
      alignItems: 'start',
    });
  });

  it('never produces negative padding when a child overflows the frame', () => {
    const over = rect({ id: 'o', x: -20, y: -10, width: 200, height: 200, parentId: 'f' });
    const f = frame({ id: 'f', x: 0, y: 0, width: 100, height: 100, childIds: ['o'] });
    const al = inferAutoLayoutForFrame(f, [over]);
    expect(al.padding).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });

  it('ignores hidden and absolutely-positioned children when inferring', () => {
    const a = rect({ id: 'a', x: 20, y: 20, width: 40, height: 40, parentId: 'f' });
    const ghost = { ...rect({ id: 'g', x: 500, y: 500, width: 10, height: 10, parentId: 'f' }), hidden: true };
    const abs = { ...rect({ id: 'ab', x: 900, y: 900, width: 10, height: 10, parentId: 'f' }), layoutPositioning: 'absolute' as const };
    const f = frame({ id: 'f', x: 0, y: 0, width: 80, height: 80, childIds: ['a', 'g', 'ab'] });
    const al = inferAutoLayoutForFrame(f, [a, ghost, abs]);
    expect(al.padding).toEqual({ top: 20, right: 20, bottom: 20, left: 20 });
  });
});

describe('addAutoLayoutToFrameOps', () => {
  it('keeps the frame fixed-size, locks children fixed, and infers layout in place', () => {
    const frame = { ...rect({ id: 'f', x: 0, y: 0, width: 300, height: 100 }), type: 'frame' as const, childIds: ['a', 'b'] };
    const a = rect({ id: 'a', x: 10, y: 10, width: 50, height: 50, parentId: 'f' });
    const b = rect({ id: 'b', x: 80, y: 10, width: 50, height: 50, parentId: 'f' });
    const ops = addAutoLayoutToFrameOps(frame, [a, b]);
    const set = (id: string, attr: string) => ops.find(o => o.op === 'set' && o.id === id && o.attr === attr) as any;
    expect(set('f', 'autoLayout').val.direction).toBe('horizontal');
    expect(set('f', 'widthMode').val).toBe('fixed');
    expect(set('f', 'heightMode').val).toBe('fixed');
    expect(set('a', 'widthMode').val).toBe('fixed');
    expect(set('b', 'heightMode').val).toBe('fixed');
    // No wrapper frame is created — that's the multi-select ⇧A path.
    expect(ops.some(o => o.op === 'add')).toBe(false);
  });
});
