import { describe, it, expect } from 'vitest';
import { hitTestPoint, getHandleAt } from './hitTest';
import { makeDefaultShape, Page, Shape } from '../../shared/types';
import { visibleHandleIndices } from './renderer';

function page(shapes: Shape[], rootIds?: string[]): Page {
  const objects: Record<string, Shape> = {};
  for (const s of shapes) objects[s.id] = s;
  return {
    id: 'p', name: 'P', background: '#fff',
    childIds: rootIds ?? shapes.filter(s => !s.parentId).map(s => s.id),
    objects,
  };
}

const rect = (id: string, x: number, y: number, w: number, h: number, extra: Partial<Shape> = {}): Shape =>
  makeDefaultShape({ id, type: 'rect', name: id, frameId: 'p', x, y, width: w, height: h,
    selrect: { x, y, width: w, height: h }, ...extra } as never);

describe('hitTestPoint — masks', () => {
  // A circular mask over a full-bleed photo, inside a group.
  const build = (isMask = true) => page([
    makeDefaultShape({ id: 'g', type: 'group', name: 'G', frameId: 'p', x: 0, y: 0, width: 400, height: 300,
      selrect: { x: 0, y: 0, width: 400, height: 300 }, childIds: ['mask', 'photo'] }),
    makeDefaultShape({ id: 'mask', type: 'circle', name: 'Mask', frameId: 'p', parentId: 'g',
      x: 100, y: 50, width: 200, height: 200, isMask, selrect: { x: 100, y: 50, width: 200, height: 200 } }),
    rect('photo', 0, 0, 400, 300, { parentId: 'g' }),
  ], ['g']);

  it('hits the masked photo inside the mask', () => {
    expect(hitTestPoint(build(), 200, 150)).toBe('photo');
  });

  it('does NOT hit the photo where the mask has clipped it away', () => {
    // Top-left corner of the photo is outside the circle. The group has no surface of its
    // own either, so with nothing behind, the click hits nothing at all.
    expect(hitTestPoint(build(), 5, 5)).toBeNull();
  });

  it('without the mask flag the whole photo is hittable again', () => {
    expect(hitTestPoint(build(false), 5, 5)).toBe('photo');
  });

  it('the mask shape itself stays selectable', () => {
    // A point inside the mask but outside the photo cannot exist here, so check that the
    // mask is reachable when it is the only thing under the cursor.
    const p = page([
      makeDefaultShape({ id: 'g', type: 'group', name: 'G', frameId: 'p', x: 0, y: 0, width: 400, height: 300,
        selrect: { x: 0, y: 0, width: 400, height: 300 }, childIds: ['mask', 'photo'] }),
      makeDefaultShape({ id: 'mask', type: 'circle', name: 'Mask', frameId: 'p', parentId: 'g',
        x: 0, y: 0, width: 200, height: 200, isMask: true, selrect: { x: 0, y: 0, width: 200, height: 200 } }),
      rect('photo', 300, 250, 50, 40, { parentId: 'g' }),
    ], ['g']);
    expect(hitTestPoint(p, 100, 100)).toBe('mask');
  });

  it('only clips the siblings drawn after it', () => {
    const p = page([
      makeDefaultShape({ id: 'g', type: 'group', name: 'G', frameId: 'p', x: 0, y: 0, width: 400, height: 300,
        selrect: { x: 0, y: 0, width: 400, height: 300 }, childIds: ['below', 'mask', 'above'] }),
      rect('below', 0, 0, 40, 40, { parentId: 'g' }),
      makeDefaultShape({ id: 'mask', type: 'circle', name: 'Mask', frameId: 'p', parentId: 'g',
        x: 100, y: 100, width: 100, height: 100, isMask: true, selrect: { x: 100, y: 100, width: 100, height: 100 } }),
      rect('above', 0, 0, 40, 40, { parentId: 'g' }),
    ], ['g']);
    // 'above' is clipped away at (5,5); 'below' predates the mask and is still hittable.
    expect(hitTestPoint(p, 5, 5)).toBe('below');
  });

  it('applies to root-level shapes too', () => {
    const p = page([
      makeDefaultShape({ id: 'mask', type: 'circle', name: 'Mask', frameId: 'p',
        x: 100, y: 100, width: 100, height: 100, isMask: true, selrect: { x: 100, y: 100, width: 100, height: 100 } }),
      rect('photo', 0, 0, 400, 400),
    ], ['mask', 'photo']);
    expect(hitTestPoint(p, 150, 150)).toBe('photo');
    expect(hitTestPoint(p, 10, 10)).toBeNull();
  });
});

describe('hitTestPoint — booleans', () => {
  // A bool owns its operands; only its combined outline is painted, so only that is hittable.
  const build = () => page([
    makeDefaultShape({
      id: 'b', type: 'bool', name: 'Subtract', frameId: 'p', boolType: 'difference',
      x: 0, y: 0, width: 100, height: 100, selrect: { x: 0, y: 0, width: 100, height: 100 },
      childIds: ['A', 'B'],
      // A 100×100 square with a 50×50 bite out of the bottom-right corner.
      content: [
        { verb: 'M', coords: [0, 0] }, { verb: 'L', coords: [100, 0] },
        { verb: 'L', coords: [100, 50] }, { verb: 'L', coords: [50, 50] },
        { verb: 'L', coords: [50, 100] }, { verb: 'L', coords: [0, 100] },
        { verb: 'Z', coords: [] },
      ],
    }),
    rect('A', 0, 0, 100, 100, { parentId: 'b' }),
    rect('B', 50, 50, 100, 100, { parentId: 'b' }),
  ], ['b']);

  it('hits the bool where its outline is filled', () => {
    expect(hitTestPoint(build(), 10, 10)).toBe('b');
  });

  it('does not hit inside the subtracted bite', () => {
    expect(hitTestPoint(build(), 75, 75)).toBeNull();
  });

  // Off-origin, where a relative/absolute mix-up in the stored path finally shows up.
  const buildAt = (ox: number, oy: number) => page([
    makeDefaultShape({
      id: 'b', type: 'bool', name: 'Subtract', frameId: 'p', boolType: 'difference',
      x: ox, y: oy, width: 100, height: 100, selrect: { x: ox, y: oy, width: 100, height: 100 },
      childIds: ['A', 'B'],
      content: [
        { verb: 'M', coords: [0, 0] }, { verb: 'L', coords: [100, 0] },
        { verb: 'L', coords: [100, 50] }, { verb: 'L', coords: [50, 50] },
        { verb: 'L', coords: [50, 100] }, { verb: 'L', coords: [0, 100] },
        { verb: 'Z', coords: [] },
      ],
    }),
    rect('A', ox, oy, 100, 100, { parentId: 'b' }),
    rect('B', ox + 50, oy + 50, 100, 100, { parentId: 'b' }),
  ], ['b']);

  it('hit-tests a translated bool where it is drawn', () => {
    const p = buildAt(500, 300);
    expect(hitTestPoint(p, 510, 310)).toBe('b');       // inside the kept corner
    expect(hitTestPoint(p, 575, 375)).toBeNull();      // inside the subtracted bite
    expect(hitTestPoint(p, 10, 10)).toBeNull();        // NOT back at the origin
    expect(hitTestPoint(p, 1010, 610)).toBeNull();     // NOT at double the offset
  });

  it('never returns an operand — they are not painted', () => {
    const p = build();
    for (const [x, y] of [[10, 10], [75, 75], [120, 120], [60, 20]]) {
      const hit = hitTestPoint(p, x, y);
      expect(hit === 'A' || hit === 'B').toBe(false);
    }
  });
});

describe('hitTestPoint — groups have no surface', () => {
  // Two small rects far apart inside one group: the gap between them is inside the group's
  // box but nothing is painted there.
  const build = (behind = true) => page([
    ...(behind ? [rect('behind', 0, 0, 400, 400)] : []),
    makeDefaultShape({ id: 'g', type: 'group', name: 'G', frameId: 'p', x: 0, y: 0, width: 300, height: 40,
      selrect: { x: 0, y: 0, width: 300, height: 40 }, childIds: ['a', 'b'] }),
    rect('a', 0, 0, 40, 40, { parentId: 'g' }),
    rect('b', 260, 0, 40, 40, { parentId: 'g' }),
  ], behind ? ['behind', 'g'] : ['g']);

  it('hits the children themselves', () => {
    expect(hitTestPoint(build(), 20, 20)).toBe('a');
    expect(hitTestPoint(build(), 280, 20)).toBe('b');
  });

  it('falls through the empty gap to the shape behind', () => {
    expect(hitTestPoint(build(), 150, 20)).toBe('behind');
  });

  it('returns null in the gap when nothing is behind', () => {
    expect(hitTestPoint(build(false), 150, 20)).toBeNull();
  });

  it('a FRAME is still a surface across its whole box', () => {
    const p = page([
      makeDefaultShape({ id: 'f', type: 'frame', name: 'F', frameId: 'p', x: 0, y: 0, width: 300, height: 40,
        selrect: { x: 0, y: 0, width: 300, height: 40 }, childIds: ['a'] }),
      rect('a', 0, 0, 40, 40, { parentId: 'f' }),
    ], ['f']);
    expect(hitTestPoint(p, 150, 20)).toBe('f');
  });

  it('a masked-out region of a group falls through to what is behind it', () => {
    const p = page([
      rect('behind', 0, 0, 400, 400),
      makeDefaultShape({ id: 'g', type: 'group', name: 'G', frameId: 'p', x: 0, y: 0, width: 300, height: 200,
        selrect: { x: 0, y: 0, width: 300, height: 200 }, childIds: ['mask', 'photo'] }),
      makeDefaultShape({ id: 'mask', type: 'circle', name: 'Mask', frameId: 'p', parentId: 'g',
        x: 50, y: 20, width: 160, height: 160, isMask: true, selrect: { x: 50, y: 20, width: 160, height: 160 } }),
      rect('photo', 0, 0, 300, 200, { parentId: 'g' }),
    ], ['behind', 'g']);
    expect(hitTestPoint(p, 130, 100)).toBe('photo');    // inside the circle
    expect(hitTestPoint(p, 6, 6)).toBe('behind');        // cropped away → falls through
  });
});

// ── Handles must not swallow a small selection's interior ─────────────────────
// Handles are drawn at a fixed screen size, so on a small selection they tile the whole
// thing: a 48x21 nav link at 40% zoom is 19x8 on screen, entirely covered by its own
// handles, so click-and-drag became click-and-resize and drag-to-reorder was unreachable.
describe('visibleHandleIndices', () => {
  it('shows all eight on a comfortably large selection', () => {
    expect(visibleHandleIndices({ width: 200, height: 120 })).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('drops the top/bottom-centre handles when there is no vertical room', () => {
    expect(visibleHandleIndices({ width: 19, height: 8 })).toEqual([0, 2, 4, 6]);
  });

  it('drops the left/right-centre handles when there is no horizontal room', () => {
    expect(visibleHandleIndices({ width: 14, height: 200 })).toEqual([0, 2, 3, 4, 6, 7]);
  });

  it('shows none at all when the selection is tiny', () => {
    expect(visibleHandleIndices({ width: 9, height: 9 })).toEqual([]);
  });

  it('is sign-agnostic', () => {
    expect(visibleHandleIndices({ width: -200, height: -120 })).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });
});

describe('getHandleAt only claims handles that are drawn', () => {
  const one = (id: string) => new Set([id]);
  const pg = (w: number, h: number): Page => ({
    id: 'p', name: 'P', background: '#fff', childIds: ['s'],
    objects: { s: makeDefaultShape({ id: 's', type: 'rect', name: 's', frameId: 'p',
      x: 0, y: 0, width: w, height: h, selrect: { x: 0, y: 0, width: w, height: h } } as never) },
  });
  const vp = (zoom: number) => ({ x: 0, y: 0, zoom });

  it('leaves the interior of a small selection free to drag', () => {
    const p = pg(48, 21);           // 19.2 x 8.4 on screen at 40%
    expect(getHandleAt(9.6, 4.2, one('s'), p, vp(0.4))).toBeNull();
    expect(getHandleAt(0, 0, one('s'), p, vp(0.4))).toEqual({ shapeId: 's', handleIndex: 0 });
  });

  it('still finds the side handles at a workable zoom', () => {
    expect(getHandleAt(200, 60, one('s'), pg(200, 120), vp(1))).toEqual({ shapeId: 's', handleIndex: 3 });
  });

  it('claims nothing on a selection too small for any handle', () => {
    const p = pg(20, 20);           // 2 x 2 on screen at 10%
    expect(getHandleAt(1, 1, one('s'), p, vp(0.1))).toBeNull();
    expect(getHandleAt(0, 0, one('s'), p, vp(0.1))).toBeNull();
  });
});
