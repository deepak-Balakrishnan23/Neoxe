import type { PathSegment } from './types';

// Path geometry for Figma's Line / Arrow / Polygon / Star tools. Content is in the
// shape's LOCAL coords (origin = shape top-left), matching NeoXe 'path' shapes.

export type ShapeToolKind = 'line' | 'arrow' | 'polygon' | 'star';

/** Line from (x1,y1) to (x2,y2) in doc space. Shift snaps the angle to 45° steps (Figma). */
export function lineGeometry(x1: number, y1: number, x2: number, y2: number, snap45 = false) {
  if (snap45) {
    const len = Math.hypot(x2 - x1, y2 - y1);
    const a = Math.round(Math.atan2(y2 - y1, x2 - x1) / (Math.PI / 4)) * (Math.PI / 4);
    x2 = x1 + Math.round(Math.cos(a) * len);
    y2 = y1 + Math.round(Math.sin(a) * len);
  }
  const x = Math.min(x1, x2), y = Math.min(y1, y2);
  const content: PathSegment[] = [
    { verb: 'M', coords: [x1 - x, y1 - y] },
    { verb: 'L', coords: [x2 - x, y2 - y] },
  ];
  return { x, y, width: Math.abs(x2 - x1), height: Math.abs(y2 - y1), content };
}

/** Regular polygon inscribed in a w×h box, first vertex at top-centre (Figma default 3 sides). */
export function polygonContent(w: number, h: number, sides = 3): PathSegment[] {
  const pts = Array.from({ length: sides }, (_, i) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / sides;
    return [w / 2 + (Math.cos(a) * w) / 2, h / 2 + (Math.sin(a) * h) / 2];
  });
  return closed(fitY(pts, h));
}

/** Star with `points` tips and inner radius `ratio` (Figma default 5 points, 38.2%). */
export function starContent(w: number, h: number, points = 5, ratio = 0.382): PathSegment[] {
  const pts = Array.from({ length: points * 2 }, (_, i) => {
    const r = i % 2 === 0 ? 1 : ratio;
    const a = -Math.PI / 2 + (i * Math.PI) / points;
    return [w / 2 + (Math.cos(a) * w * r) / 2, h / 2 + (Math.sin(a) * h * r) / 2];
  });
  return closed(fitY(pts, h));
}

// Odd-sided shapes don't reach the bottom of the circumcircle — stretch vertically so the
// outline fills the dragged box like Figma's (top tip at 0, lowest vertex at h).
function fitY(pts: number[][], h: number): number[][] {
  const minY = Math.min(...pts.map(p => p[1])), maxY = Math.max(...pts.map(p => p[1]));
  const k = maxY - minY > 0 ? h / (maxY - minY) : 1;
  return pts.map(([x, y]) => [x, (y - minY) * k]);
}

function closed(pts: number[][]): PathSegment[] {
  return [
    ...pts.map(([x, y], i) => ({ verb: (i === 0 ? 'M' : 'L') as 'M' | 'L', coords: [x, y] })),
    { verb: 'Z', coords: [] },
  ];
}
