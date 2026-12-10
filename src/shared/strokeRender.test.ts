import { describe, it, expect } from 'vitest';
import { makeDefaultShape, Page, PathSegment, Shape, Stroke } from './types';
import { arrowHead, strokeIsClosed, strokeDash, shapeToSvg, shapeToCssProps } from './codegen';

const stroke = (extra: Partial<Stroke> = {}): Stroke =>
  ({ color: '#ff0000', opacity: 1, width: 2, align: 'center', cap: 'none', style: 'solid', ...extra });

const shape = (extra: Partial<Shape>): Shape =>
  makeDefaultShape({ id: 's', type: 'rect', name: 's', frameId: 'p', x: 10, y: 20, width: 100, height: 50,
    selrect: { x: 10, y: 20, width: 100, height: 50 }, ...extra } as never);

const page = { id: 'p', name: 'P', background: '#fff', childIds: [], objects: {} } as unknown as Page;

const line: PathSegment[] = [{ verb: 'M', coords: [0, 0] }, { verb: 'L', coords: [100, 0] }];

describe('arrowHead', () => {
  it('puts ±30° wings of length max(6, 3w) behind the end point', () => {
    const pts = arrowHead(line, 4)!;
    expect(pts[1]).toEqual([100, 0]);
    const len = 12, dx = len * Math.cos(Math.PI / 6), dy = len * Math.sin(Math.PI / 6);
    expect(pts[0][0]).toBeCloseTo(100 - dx); expect(pts[0][1]).toBeCloseTo(-dy);
    expect(pts[2][0]).toBeCloseTo(100 - dx); expect(pts[2][1]).toBeCloseTo(dy);
    expect(Math.hypot(arrowHead(line, 1)![0][0] - 100, arrowHead(line, 1)![0][1])).toBeCloseTo(6);
  });

  it('follows the end tangent of a curve (last distinct control point)', () => {
    const curve: PathSegment[] = [{ verb: 'M', coords: [0, 0] }, { verb: 'C', coords: [50, 0, 100, 50, 100, 100] }];
    const [w1, tip, w2] = arrowHead(curve, 1)!;
    expect(tip).toEqual([100, 100]);
    expect(w1[1]).toBeLessThan(100); expect(w2[1]).toBeLessThan(100);   // wings point back up (tangent is +y)
    expect((w1[0] + w2[0]) / 2).toBeCloseTo(100);
    // c2 == end → falls back to c1
    const c2end: PathSegment[] = [{ verb: 'M', coords: [0, 0] }, { verb: 'C', coords: [0, 100, 100, 100, 100, 100] }];
    expect(arrowHead(c2end, 1)![0][1]).toBeCloseTo(100 - 6 * Math.sin(Math.PI / 6));
  });

  it('none for closed or degenerate paths', () => {
    expect(arrowHead([...line, { verb: 'Z', coords: [] }], 1)).toBeNull();
    expect(arrowHead([{ verb: 'M', coords: [5, 5] }], 1)).toBeNull();
    expect(arrowHead([{ verb: 'M', coords: [5, 5] }, { verb: 'L', coords: [5, 5] }], 1)).toBeNull();
  });
});

describe('strokeIsClosed', () => {
  it('boxes/ellipses are closed; paths only when the last subpath ends in Z', () => {
    expect(strokeIsClosed(shape({}))).toBe(true);
    expect(strokeIsClosed(shape({ type: 'circle' }))).toBe(true);
    expect(strokeIsClosed(shape({ type: 'path', content: line }))).toBe(false);
    expect(strokeIsClosed(shape({ type: 'path', content: [...line, { verb: 'Z', coords: [] }] }))).toBe(true);
    expect(strokeIsClosed(shape({ type: 'path', content: [...line, { verb: 'Z', coords: [] }, ...line] }))).toBe(false);
  });
});

describe('SVG stroke export', () => {
  it('center stroke stays a single element', () => {
    const svg = shapeToSvg(shape({ fills: [], strokes: [stroke()] }), page);
    expect(svg).toBe('<rect x="10" y="20" width="100" height="50" fill="none" stroke="#ff0000" stroke-width="2" />');
  });

  it('inside = 2× stroke clipped to the shape', () => {
    const svg = shapeToSvg(shape({ strokes: [stroke({ align: 'inner' })] }), page);
    expect(svg).toContain('<clipPath id="stroke-s"><rect');
    expect(svg).toMatch(/stroke-width="4" clip-path="url\(#stroke-s\)"/);
  });

  it('outside = 2× stroke masked off the shape interior', () => {
    const svg = shapeToSvg(shape({ type: 'circle', strokes: [stroke({ align: 'outer' })] }), page);
    expect(svg).toContain('<mask id="stroke-s"');
    expect(svg).toContain('fill="#000" />');
    expect(svg).toMatch(/<ellipse[^>]*stroke-width="4" mask="url\(#stroke-s\)"/);
  });

  it('open path ignores align, carries cap/dash, and draws an arrowhead at the end', () => {
    const svg = shapeToSvg(shape({ type: 'path', content: line,
      strokes: [stroke({ align: 'inner', cap: 'arrow', style: 'dashed' })] }), page);
    expect(svg).not.toContain('clipPath');
    expect(svg).toContain('stroke-dasharray="6 4"');
    expect(svg).toMatch(/<path d="M[\d. ]+ L110 20 L[\d. ]+" fill="none" stroke="#ff0000" stroke-width="2" \/>/);
    expect(shapeToSvg(shape({ type: 'path', content: line, strokes: [stroke({ cap: 'round' })] }), page))
      .toContain('stroke-linecap="round"');
  });
});

describe('CSS stroke position', () => {
  it('outside → outline, inside → border', () => {
    expect(shapeToCssProps(shape({ strokes: [stroke({ align: 'outer' })] }))['outline']).toBe('2px solid #ff0000');
    expect(shapeToCssProps(shape({ strokes: [stroke({ align: 'inner' })] }))['border']).toBe('2px solid #ff0000');
  });
});

it('dash pattern scales with the visible width', () => {
  expect(strokeDash({ style: 'dotted', width: 3 })).toEqual([3, 3]);
  expect(strokeDash({ style: 'solid', width: 3 })).toBeNull();
});
