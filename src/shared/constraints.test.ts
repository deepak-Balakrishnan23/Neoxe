import { describe, it, expect } from 'vitest';
import { resolveConstrainedBox, cascadeConstraints, Box, ConstraintOp } from './constraints';
import { makeDefaultShape, Page, Shape } from './types';

const F: Box = { x: 0, y: 0, width: 400, height: 300 };

function box(x: number, y: number, w: number, h: number): Box { return { x, y, width: w, height: h }; }

describe('resolveConstrainedBox', () => {
  const grown: Box = { x: 0, y: 0, width: 600, height: 500 };

  it('left/top keeps the leading gap (the default)', () => {
    expect(resolveConstrainedBox(F, grown, box(20, 30, 100, 50), { horizontal: 'left', vertical: 'top' }))
      .toEqual(box(20, 30, 100, 50));
  });

  it('right/bottom keeps the trailing gap', () => {
    // 40px from the right, 20px from the bottom.
    const child = box(400 - 40 - 100, 300 - 20 - 50, 100, 50);
    expect(resolveConstrainedBox(F, grown, child, { horizontal: 'right', vertical: 'bottom' }))
      .toEqual(box(600 - 40 - 100, 500 - 20 - 50, 100, 50));
  });

  it('left-right / top-bottom stretches, keeping both gaps', () => {
    const child = box(20, 30, 400 - 20 - 60, 300 - 30 - 40); // gaps 60 right, 40 bottom
    const out = resolveConstrainedBox(F, grown, child, { horizontal: 'left-right', vertical: 'top-bottom' });
    expect(out).toEqual(box(20, 30, 600 - 20 - 60, 500 - 30 - 40));
  });

  it('center keeps the offset from the frame centre', () => {
    // Child centred in the old frame stays centred in the new one.
    const child = box((400 - 100) / 2, (300 - 50) / 2, 100, 50);
    expect(resolveConstrainedBox(F, grown, child, { horizontal: 'center', vertical: 'center' }))
      .toEqual(box((600 - 100) / 2, (500 - 50) / 2, 100, 50));
  });

  it('scale scales position and size proportionally', () => {
    const out = resolveConstrainedBox(F, { x: 0, y: 0, width: 800, height: 600 },
      box(20, 30, 100, 50), { horizontal: 'scale', vertical: 'scale' });
    expect(out).toEqual(box(40, 60, 200, 100)); // 2x on both axes
  });

  it('follows the frame when the frame ORIGIN moves (left-handle resize)', () => {
    // Dragging the left handle: frame x 0→-100, width 400→500.
    const moved: Box = { x: -100, y: 0, width: 500, height: 300 };
    // Pinned left → keeps its local offset, so it moves with the edge.
    expect(resolveConstrainedBox(F, moved, box(20, 0, 100, 50), { horizontal: 'left', vertical: 'top' }).x).toBe(-80);
    // Dragging the LEFT handle leaves the right edge where it was (0+400 == -100+500), so a
    // right-pinned child keeps its absolute position.
    const rightChild = box(400 - 40 - 100, 0, 100, 50);
    expect(resolveConstrainedBox(F, moved, rightChild, { horizontal: 'right', vertical: 'top' }).x).toBe(260);
  });

  it('never produces a zero or negative size when the frame collapses', () => {
    const tiny: Box = { x: 0, y: 0, width: 10, height: 10 };
    const child = box(20, 30, 300, 200);
    const out = resolveConstrainedBox(F, tiny, child, { horizontal: 'left-right', vertical: 'top-bottom' });
    expect(out.width).toBeGreaterThanOrEqual(1);
    expect(out.height).toBeGreaterThanOrEqual(1);
  });
});

// ── cascade ──────────────────────────────────────────────────────────────────

function shape(props: Partial<Shape> & { id: string; x: number; y: number; width: number; height: number }): Shape {
  return makeDefaultShape({ type: 'rect', name: props.id, frameId: 'f', ...props } as never);
}

function pageWith(shapes: Shape[]): Page {
  const objects: Record<string, Shape> = {};
  for (const s of shapes) objects[s.id] = s;
  return { id: 'p', name: 'P', background: '#fff', childIds: shapes.filter(s => !s.parentId).map(s => s.id), objects };
}

describe('cascadeConstraints', () => {
  it('repositions every child of a resized plain frame', () => {
    const frame = shape({ id: 'f', type: 'frame', x: 0, y: 0, width: 400, height: 300, childIds: ['a', 'b'] });
    const a = shape({ id: 'a', parentId: 'f', x: 20, y: 20, width: 60, height: 40 });
    const b = shape({ id: 'b', parentId: 'f', x: 300, y: 20, width: 60, height: 40,
      constraints: { horizontal: 'right', vertical: 'top' } });
    const page = pageWith([frame, a, b]);

    const ops = cascadeConstraints(page, new Map([['f', {
      oldBox: box(0, 0, 400, 300), newBox: box(0, 0, 500, 300),
    }]]));
    const byId = Object.fromEntries(ops.map(o => [o.id, o]));
    expect(byId['a']).toBeUndefined();          // pinned left, nothing changes
    expect(byId['b'].x).toBe(400);              // kept its 40px right gap
  });

  it('skips auto-layout frames (the layout engine owns them)', () => {
    const frame = shape({ id: 'f', type: 'frame', x: 0, y: 0, width: 400, height: 300, childIds: ['a'],
      autoLayout: { direction: 'horizontal', padding: { top: 0, right: 0, bottom: 0, left: 0 }, justifyContent: 'start', alignItems: 'start' } });
    const a = shape({ id: 'a', parentId: 'f', x: 300, y: 20, width: 60, height: 40,
      constraints: { horizontal: 'right', vertical: 'top' } });
    const page = pageWith([frame, a]);
    expect(cascadeConstraints(page, new Map([['f', { oldBox: box(0, 0, 400, 300), newBox: box(0, 0, 500, 300) }]]))).toEqual([]);
  });

  it('cascades into a nested plain frame that was itself stretched', () => {
    const outer = shape({ id: 'f', type: 'frame', x: 0, y: 0, width: 400, height: 300, childIds: ['inner'] });
    const inner = shape({ id: 'inner', type: 'frame', parentId: 'f', x: 0, y: 0, width: 400, height: 100,
      childIds: ['pin'], constraints: { horizontal: 'left-right', vertical: 'top' } });
    // Pinned to the inner frame's right edge, 20px in.
    const pin = shape({ id: 'pin', parentId: 'inner', x: 340, y: 20, width: 40, height: 40,
      constraints: { horizontal: 'right', vertical: 'top' } });
    const page = pageWith([outer, inner, pin]);

    const ops = cascadeConstraints(page, new Map([['f', { oldBox: box(0, 0, 400, 300), newBox: box(0, 0, 600, 300) }]]));
    const byId = Object.fromEntries(ops.map(o => [o.id, o]));
    expect(byId['inner'].width).toBe(600);      // stretched
    expect(byId['pin'].x).toBe(540);            // still 20px from the (new) right edge
  });

  it('ignores hidden children', () => {
    const frame = shape({ id: 'f', type: 'frame', x: 0, y: 0, width: 400, height: 300, childIds: ['h'] });
    const h = shape({ id: 'h', parentId: 'f', x: 300, y: 20, width: 60, height: 40, hidden: true,
      constraints: { horizontal: 'right', vertical: 'top' } });
    expect(cascadeConstraints(pageWith([frame, h]),
      new Map([['f', { oldBox: box(0, 0, 400, 300), newBox: box(0, 0, 500, 300) }]]))).toEqual([]);
  });
});

// ── Groups and booleans scale ────────────────────────────────────────────────
// A pin ("keep the left gap") only means something inside a frame. A group/bool has no box
// of its own — its bounds are its children's bounds — so resizing one scales the contents.
describe('cascadeConstraints — group and bool containers', () => {
  const kid = (id: string, x: number, y: number, w: number, h: number, parentId: string, extra: Partial<Shape> = {}): Shape =>
    makeDefaultShape({ id, type: 'rect', name: id, frameId: 'f', parentId, x, y, width: w, height: h,
      selrect: { x, y, width: w, height: h }, ...extra } as never);

  const container = (type: 'group' | 'bool' | 'frame'): Page => {
    const c = makeDefaultShape({ id: 'c', type, name: 'C', frameId: 'f', parentId: null,
      x: 0, y: 0, width: 200, height: 100, selrect: { x: 0, y: 0, width: 200, height: 100 },
      childIds: ['a', 'b'] } as never);
    return {
      id: 'p', name: 'P', background: '#fff', childIds: ['c'],
      objects: { c, a: kid('a', 0, 0, 100, 100, 'c'), b: kid('b', 100, 0, 100, 100, 'c') },
    };
  };

  const resizeTo = (page: Page, w: number, h: number) => cascadeConstraints(page, new Map([
    ['c', { oldBox: { x: 0, y: 0, width: 200, height: 100 },
            newBox: { x: 0, y: 0, width: 400, height: 200 } }],
  ])).reduce<Record<string, ConstraintOp>>((m, o) => (m[o.id] = o, m), {});

  it.each(['group', 'bool'] as const)('scales the children of a %s', t => {
    const out = resizeTo(container(t), 400, 200);
    expect(out['a']).toEqual({ id: 'a', x: 0, y: 0, width: 200, height: 200 });
    expect(out['b']).toEqual({ id: 'b', x: 200, y: 0, width: 200, height: 200 });
  });

  it('a plain frame still pins instead of scaling', () => {
    const out = resizeTo(container('frame'), 400, 200);
    // Default pin is left/top: children keep their size and leading gap.
    expect(out['a']).toBeUndefined();                    // nothing to change
    expect(out['b']).toBeUndefined();
  });

  it('ignores a pin set on a group child — a group has no box to pin against', () => {
    const page = container('group');
    page.objects['a'].constraints = { horizontal: 'right', vertical: 'bottom' };
    const out = resizeTo(page, 400, 200);
    expect(out['a']).toEqual({ id: 'a', x: 0, y: 0, width: 200, height: 200 });
  });
});
