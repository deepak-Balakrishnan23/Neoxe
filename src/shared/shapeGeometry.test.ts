import { describe, it, expect } from 'vitest';
import { lineGeometry, polygonContent, starContent } from './shapeGeometry';

const pts = (c: { verb: string; coords: number[] }[]) => c.filter(s => s.verb !== 'Z').map(s => s.coords);

describe('lineGeometry', () => {
  it('stores endpoints relative to the bounding box, preserving direction', () => {
    const g = lineGeometry(100, 50, 40, 90);
    expect(g).toMatchObject({ x: 40, y: 50, width: 60, height: 40 });
    expect(pts(g.content)).toEqual([[60, 0], [0, 40]]);
  });
  it('Shift snaps to 45° increments', () => {
    const g = lineGeometry(0, 0, 100, 8, true);
    expect(g.height).toBe(0);
    expect(g.width).toBeCloseTo(100, 0);
    const d = lineGeometry(0, 0, 100, 90, true);
    expect(d.width).toBe(d.height);
  });
});

describe('polygon / star', () => {
  it('triangle fills the box: apex top-centre, base on the bottom edge', () => {
    const p = pts(polygonContent(100, 80, 3));
    expect(p).toHaveLength(3);
    expect(p[0][0]).toBeCloseTo(50); expect(p[0][1]).toBeCloseTo(0);
    expect(Math.max(...p.map(q => q[1]))).toBeCloseTo(80);
  });
  it('star has 2×points vertices, closed, within the box', () => {
    const c = starContent(100, 100, 5);
    expect(c[c.length - 1].verb).toBe('Z');
    const p = pts(c);
    expect(p).toHaveLength(10);
    for (const [x, y] of p) { expect(x).toBeGreaterThanOrEqual(-1e-9); expect(x).toBeLessThanOrEqual(100 + 1e-9); expect(y).toBeGreaterThanOrEqual(-1e-9); expect(y).toBeLessThanOrEqual(100 + 1e-9); }
  });
});
