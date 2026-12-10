import { describe, it, expect } from 'vitest';
import {
  flattenSegments, rectPolygon, ellipsePolygon, pointInPolygons, polygonArea,
  polygonsBounds, polygonsToSegments, booleanPolygons, booleanShapes, shapePolygons, Polygon,
} from './geometry';
import { makeDefaultShape, PathSegment, Shape } from './types';
import type { Pt } from './geometry';

const sq = (x: number, y: number, w: number, h = w): Polygon =>
  [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];

const area = (polys: Polygon[]) => polys.reduce((s, p) => s + Math.abs(polygonArea(p)), 0);

/**
 * A point just INSIDE `ring`, taken a hair off an edge midpoint along the inward normal.
 * Deliberately not the centroid: for a ring with a hole at its middle the centroid lands in
 * the hole, and the nesting-depth count below would then read the ring as a hole itself.
 */
const interiorPoint = (ring: Polygon): Pt => {
  const bb = polygonsBounds([ring]);
  const step = Math.max(bb.width, bb.height) * 1e-4 + 1e-9;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-12) continue;
    const nx = -(b.y - a.y) / len, ny = (b.x - a.x) / len;   // one normal
    for (const sign of [1, -1]) {
      const p = { x: mx + nx * step * sign, y: my + ny * step * sign };
      if (pointInPolygons([ring], p.x, p.y)) return p;
    }
  }
  return { x: bb.x + bb.width / 2, y: bb.y + bb.height / 2 };
};

/**
 * Exact even-odd area of a ring set in which no two rings PARTIALLY overlap — which is a
 * property every clip result has, so asserting on it also asserts that property. A ring
 * nested an odd number of rings deep is a hole and subtracts.
 */
const exactArea = (polys: Polygon[]) => {
  let total = 0;
  for (const ring of polys) {
    const p = interiorPoint(ring);
    let depth = 0;
    for (const other of polys) {
      if (other === ring) continue;
      if (pointInPolygons([other], p.x, p.y)) depth++;
    }
    total += (depth % 2 === 0 ? 1 : -1) * Math.abs(polygonArea(ring));
  }
  return total;
};

/** Assert an exact-parity area within a relative tolerance (polygonised curves are inexact). */
const expectArea = (polys: Polygon[], expected: number, relTol = 0.001) => {
  const got = exactArea(polys);
  expect(Math.abs(got - expected) / Math.max(Math.abs(expected), 1)).toBeLessThan(relTol);
};

/**
 * Area actually FILLED under the even-odd rule, measured by sampling. Needed only where the
 * rings deliberately overlap (exclusion returns the raw concatenation), since there the
 * parity sum above does not apply. Same question the renderer asks per pixel.
 */
const sampledArea = (polys: Polygon[], samples = 900) => {
  if (polys.length === 0) return 0;
  const bb = polygonsBounds(polys);
  if (bb.width <= 0 || bb.height <= 0) return 0;
  let hits = 0;
  for (let i = 0; i < samples; i++) {
    for (let j = 0; j < samples; j++) {
      const x = bb.x + ((i + 0.5) / samples) * bb.width;
      const y = bb.y + ((j + 0.5) / samples) * bb.height;
      if (pointInPolygons(polys, x, y)) hits++;
    }
  }
  return (hits / (samples * samples)) * bb.width * bb.height;
};

describe('flattenSegments', () => {
  it('flattens a closed triangle', () => {
    const segs: PathSegment[] = [
      { verb: 'M', coords: [0, 0] }, { verb: 'L', coords: [10, 0] },
      { verb: 'L', coords: [0, 10] }, { verb: 'Z', coords: [] },
    ];
    const polys = flattenSegments(segs);
    expect(polys).toHaveLength(1);
    expect(polys[0]).toHaveLength(3);
    expect(Math.abs(polygonArea(polys[0]))).toBeCloseTo(50, 6);
  });

  it('subdivides curves and keeps the endpoints exact', () => {
    const segs: PathSegment[] = [
      { verb: 'M', coords: [0, 0] },
      { verb: 'C', coords: [0, 10, 10, 10, 10, 0] },
      { verb: 'Z', coords: [] },
    ];
    const poly = flattenSegments(segs)[0];
    expect(poly.length).toBeGreaterThan(5);
    expect(poly[0]).toEqual({ x: 0, y: 0 });
    expect(poly[poly.length - 1].x).toBeCloseTo(10, 6);
    expect(poly[poly.length - 1].y).toBeCloseTo(0, 6);
  });

  it('handles a quadratic and multiple sub-paths', () => {
    const segs: PathSegment[] = [
      { verb: 'M', coords: [0, 0] }, { verb: 'Q', coords: [5, 10, 10, 0] }, { verb: 'Z', coords: [] },
      { verb: 'M', coords: [20, 0] }, { verb: 'L', coords: [30, 0] }, { verb: 'L', coords: [30, 10] }, { verb: 'Z', coords: [] },
    ];
    expect(flattenSegments(segs)).toHaveLength(2);
  });

  it('drops a degenerate sub-path with under three points', () => {
    expect(flattenSegments([{ verb: 'M', coords: [0, 0] }, { verb: 'L', coords: [1, 1] }, { verb: 'Z', coords: [] }])).toEqual([]);
  });
});

describe('primitives', () => {
  it('a plain rect is four corners', () => {
    expect(rectPolygon(0, 0, 10, 20)).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 20 }, { x: 0, y: 20 }]);
  });

  it('a rounded rect stays inside its box and loses the corners', () => {
    const p = rectPolygon(0, 0, 100, 100, { tl: 20, tr: 20, br: 20, bl: 20 });
    const bb = polygonsBounds([p]);
    expect(bb.x).toBeGreaterThanOrEqual(-0.01);
    expect(bb.width).toBeLessThanOrEqual(100.01);
    expect(pointInPolygons([p], 1, 1)).toBe(false);      // corner is rounded away
    expect(pointInPolygons([p], 50, 50)).toBe(true);
  });

  it('clamps a radius bigger than half the box (a pill)', () => {
    const p = rectPolygon(0, 0, 100, 40, { tl: 999, tr: 999, br: 999, bl: 999 });
    expect(polygonsBounds([p]).height).toBeCloseTo(40, 0);
    expect(pointInPolygons([p], 50, 20)).toBe(true);
    expect(pointInPolygons([p], 0.5, 0.5)).toBe(false);
  });

  it('an ellipse approximates its area', () => {
    const p = ellipsePolygon(0, 0, 50, 25, 0.05);
    // A polygonised ellipse is inscribed, so slightly under the true area.
    expect(Math.abs(polygonArea(p))).toBeGreaterThan(Math.PI * 50 * 25 * 0.995);
    expect(Math.abs(polygonArea(p))).toBeLessThanOrEqual(Math.PI * 50 * 25);
  });
});

describe('pointInPolygons — even-odd', () => {
  it('treats a ring inside a ring as a hole', () => {
    const polys = [sq(0, 0, 100), sq(25, 25, 50)];
    expect(pointInPolygons(polys, 10, 10)).toBe(true);    // between the rings
    expect(pointInPolygons(polys, 50, 50)).toBe(false);   // in the hole
    expect(pointInPolygons(polys, 200, 200)).toBe(false); // outside
  });
});

// ── Boolean operations ───────────────────────────────────────────────────────

describe('booleanPolygons — overlapping squares', () => {
  const A = [sq(0, 0, 100)];
  const B = [sq(50, 50, 100)];

  it('union area = |A| + |B| - overlap', () => {
    const r = booleanPolygons('union', A, B);
    expectArea(r, 10000 + 10000 - 2500);
  });

  it('intersection is the overlap', () => {
    const r = booleanPolygons('intersection', A, B);
    expectArea(r, 2500);
    expect(polygonsBounds(r)).toMatchObject({ x: 50, y: 50, width: 50, height: 50 });
  });

  it('difference removes the overlap from A', () => {
    const r = booleanPolygons('difference', A, B);
    expectArea(r, 10000 - 2500);
    expect(pointInPolygons(r, 10, 10)).toBe(true);
    expect(pointInPolygons(r, 75, 75)).toBe(false);       // the bite
  });

  it('exclusion is both minus the overlap, twice over', () => {
    const r = booleanPolygons('exclusion', A, B);
    expect(Math.abs(sampledArea(r) - 15000) / 15000).toBeLessThan(0.01);
    expect(pointInPolygons(r, 75, 75)).toBe(false);       // the shared middle is a hole
    expect(pointInPolygons(r, 10, 10)).toBe(true);
    expect(pointInPolygons(r, 140, 140)).toBe(true);
  });
});

describe('booleanPolygons — disjoint', () => {
  const A = [sq(0, 0, 10)];
  const B = [sq(100, 100, 10)];

  it('union keeps both', () => {
    expectArea(booleanPolygons('union', A, B), 200);
  });
  it('intersection is empty', () => {
    expect(booleanPolygons('intersection', A, B)).toEqual([]);
  });
  it('difference is A untouched', () => {
    expectArea(booleanPolygons('difference', A, B), 100);
  });
});

describe('booleanPolygons — nested', () => {
  const A = [sq(0, 0, 100)];
  const B = [sq(25, 25, 50)];

  it('union is the outer shape', () => {
    expectArea(booleanPolygons('union', A, B), 10000);
  });
  it('intersection is the inner shape', () => {
    expectArea(booleanPolygons('intersection', A, B), 2500);
  });
  it('difference punches a real hole', () => {
    const r = booleanPolygons('difference', A, B);
    expect(r).toHaveLength(2);
    expectArea(r, 7500);
    expect(pointInPolygons(r, 50, 50)).toBe(false);       // inside the hole
    expect(pointInPolygons(r, 5, 5)).toBe(true);
  });
  it('subtracting the container from the contained leaves nothing', () => {
    expect(booleanPolygons('difference', B, A)).toEqual([]);
  });
});

describe('booleanPolygons — degenerate', () => {
  const A = [sq(0, 0, 100)];

  it('identical shapes: intersection is the shape, difference is empty', () => {
    expectArea(booleanPolygons('intersection', A, [sq(0, 0, 100)]), 10000);
    expect(booleanPolygons('difference', A, [sq(0, 0, 100)])).toEqual([]);
    expectArea(booleanPolygons('union', A, [sq(0, 0, 100)]), 10000);
  });

  it('an empty operand is handled', () => {
    expect(booleanPolygons('union', A, [])).toHaveLength(1);
    expect(booleanPolygons('intersection', A, [])).toEqual([]);
    expect(booleanPolygons('difference', [], A)).toHaveLength(1);
  });

  it('edge-touching squares do not produce a sliver', () => {
    const r = booleanPolygons('union', A, [sq(100, 0, 100)]);
    expectArea(r, 20000, 0.001);
  });

  it('never returns NaN coordinates', () => {
    for (const op of ['union', 'intersection', 'difference', 'exclusion'] as const) {
      const r = booleanPolygons(op, A, [sq(50, 50, 100)]);
      for (const p of r) for (const pt of p) {
        expect(Number.isFinite(pt.x)).toBe(true);
        expect(Number.isFinite(pt.y)).toBe(true);
      }
    }
  });
});

describe('booleanPolygons — curves', () => {
  it('subtracts a circle from a square', () => {
    const square = [sq(0, 0, 100)];
    const circle = [ellipsePolygon(50, 50, 30, 30, 0.05)];
    const r = booleanPolygons('difference', square, circle);
    expectArea(r, 10000 - Math.PI * 900, 0.01);
    expect(pointInPolygons(r, 50, 50)).toBe(false);
    expect(pointInPolygons(r, 5, 5)).toBe(true);
  });

  it('intersects two overlapping circles into a lens', () => {
    const c1 = [ellipsePolygon(0, 0, 50, 50, 0.05)];
    const c2 = [ellipsePolygon(50, 0, 50, 50, 0.05)];
    const r = booleanPolygons('intersection', c1, c2);
    expect(r.length).toBeGreaterThan(0);
    const bb = polygonsBounds(r);
    expect(bb.x).toBeCloseTo(0, 0);
    expect(bb.width).toBeCloseTo(50, 0);
    expect(pointInPolygons(r, 25, 0)).toBe(true);
    expect(pointInPolygons(r, -40, 0)).toBe(false);
  });
});

describe('booleanShapes — over real shapes', () => {
  const shape = (id: string, x: number, y: number, w: number, h: number, extra = {}) =>
    makeDefaultShape({ id, type: 'rect', name: id, frameId: 'p', x, y, width: w, height: h,
      selrect: { x, y, width: w, height: h }, ...extra } as never);

  it('applies the op left to right across three shapes', () => {
    const r = booleanShapes('union', [shape('a', 0, 0, 10, 10), shape('b', 20, 0, 10, 10), shape('c', 40, 0, 10, 10)]);
    expectArea(r, 300);
  });

  it('honours a shape rotation', () => {
    const rot = shape('r', 0, 0, 100, 100, { rotation: 45 });
    const r = booleanShapes('union', [rot]);
    const bb = polygonsBounds(r);
    expect(bb.width).toBeCloseTo(Math.SQRT2 * 100, 0);   // rotated square's AABB
  });

  it('uses a circle shape as an ellipse, not its box', () => {
    const c = makeDefaultShape({ id: 'c', type: 'circle', name: 'c', frameId: 'p', x: 0, y: 0, width: 100, height: 100, selrect: { x: 0, y: 0, width: 100, height: 100 } });
    expectArea(booleanShapes('union', [c]), Math.PI * 2500, 0.01);
  });

  it('round-trips through PathSegment[]', () => {
    const r = booleanPolygons('intersection', [sq(0, 0, 100)], [sq(50, 50, 100)]);
    const segs = polygonsToSegments(r);
    expect(segs[0].verb).toBe('M');
    expect(segs[segs.length - 1].verb).toBe('Z');
    expectArea(flattenSegments(segs), 2500);
  });
});

// ── Coordinate frame ─────────────────────────────────────────────────────────
// `content` on a path/bool/vector is stored RELATIVE to the shape's own origin (the canvas
// renderer translates to the top-left before tracing it). shapePolygons works in DOCUMENT
// space, so it has to lift the content by (x, y). Getting this wrong draws/hit-tests the
// outline at double its offset — invisible when the shape happens to sit at (0, 0).
describe('shapePolygons coordinate frame', () => {
  const relSquare: PathSegment[] = [
    { verb: 'M', coords: [0, 0] }, { verb: 'L', coords: [100, 0] },
    { verb: 'L', coords: [100, 100] }, { verb: 'L', coords: [0, 100] },
    { verb: 'Z', coords: [] },
  ];

  const at = (type: 'path' | 'bool' | 'vector', x: number, y: number): Shape =>
    makeDefaultShape({
      id: 's', type, name: 's', frameId: 'f', x, y, width: 100, height: 100,
      selrect: { x, y, width: 100, height: 100 }, content: relSquare,
    } as never);

  it.each(['path', 'bool', 'vector'] as const)('lifts %s content into document space', t => {
    const polys = shapePolygons(at(t, 500, 300));
    expect(polygonsBounds(polys)).toEqual({ x: 500, y: 300, width: 100, height: 100 });
  });

  it('hit-tests a translated path at its drawn position, not at the origin', () => {
    const polys = shapePolygons(at('path', 500, 300));
    expect(pointInPolygons(polys, 550, 350)).toBe(true);    // inside where it is drawn
    expect(pointInPolygons(polys, 50, 50)).toBe(false);     // NOT at the untranslated origin
    expect(pointInPolygons(polys, 1050, 650)).toBe(false);  // NOT at double the offset
  });

  it('still honours rotation about the shape centre after lifting', () => {
    const s = at('path', 500, 300);
    s.rotation = 90;
    // A square rotated 90° about its own centre occupies the same box.
    expect(polygonsBounds(shapePolygons(s))).toEqual({ x: 500, y: 300, width: 100, height: 100 });
  });
});
