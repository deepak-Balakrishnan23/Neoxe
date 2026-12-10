import type { PathSegment, Shape } from './types';

// ── Polygon geometry ──────────────────────────────────────────────────────────
// Flattening, containment and boolean operations on closed polygons. Pure and
// dependency-free so it can be unit-tested in Node. Boolean ops produce PathSegment[],
// which the renderer, hit-testing, SVG and HTML exports already understand.

export interface Pt { x: number; y: number }
export type Polygon = Pt[];          // implicitly closed: last point connects to first

/** Points equal within a tolerance. Boolean clipping lives or dies on this epsilon. */
const EPS = 1e-6;
const near = (a: number, b: number, eps = EPS) => Math.abs(a - b) <= eps;
const samePt = (a: Pt, b: Pt, eps = EPS) => near(a.x, b.x, eps) && near(a.y, b.y, eps);

// ── Flattening ────────────────────────────────────────────────────────────────

/** Steps needed to approximate a curve within `tol`, from its control-polygon length. */
function curveSteps(pts: Pt[], tol: number): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return Math.max(2, Math.min(96, Math.ceil(Math.sqrt(len / Math.max(tol, 1e-3)) * 2)));
}

function cubicAt(p0: Pt, c1: Pt, c2: Pt, p1: Pt, t: number): Pt {
  const u = 1 - t;
  const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return { x: a * p0.x + b * c1.x + c * c2.x + d * p1.x, y: a * p0.y + b * c1.y + c * c2.y + d * p1.y };
}

function quadAt(p0: Pt, c: Pt, p1: Pt, t: number): Pt {
  const u = 1 - t;
  const a = u * u, b = 2 * u * t, d = t * t;
  return { x: a * p0.x + b * c.x + d * p1.x, y: a * p0.y + b * c.y + d * p1.y };
}

/**
 * Flatten path segments into closed polygons. Curves are subdivided to `tol`; every
 * sub-path is treated as closed (a boolean operation on an open path is meaningless, and
 * closing it is what the canvas fill already does).
 */
export function flattenSegments(segs: PathSegment[], tol = 0.25): Polygon[] {
  const polys: Polygon[] = [];
  let cur: Polygon = [];
  let start: Pt | null = null;
  const push = (p: Pt) => {
    const last = cur[cur.length - 1];
    if (!last || !samePt(last, p, 1e-9)) cur.push(p);
  };
  const endSub = () => {
    // Drop a trailing duplicate of the start point — polygons are implicitly closed.
    while (cur.length > 1 && samePt(cur[0], cur[cur.length - 1], 1e-9)) cur.pop();
    if (cur.length >= 3) polys.push(cur);
    cur = [];
  };

  for (const seg of segs) {
    const c = seg.coords;
    switch (seg.verb) {
      case 'M':
        endSub();
        start = { x: c[0], y: c[1] };
        push(start);
        break;
      case 'L':
        push({ x: c[0], y: c[1] });
        break;
      case 'C': {
        const p0 = cur[cur.length - 1] ?? start ?? { x: 0, y: 0 };
        const c1 = { x: c[0], y: c[1] }, c2 = { x: c[2], y: c[3] }, p1 = { x: c[4], y: c[5] };
        const n = curveSteps([p0, c1, c2, p1], tol);
        for (let i = 1; i <= n; i++) push(cubicAt(p0, c1, c2, p1, i / n));
        break;
      }
      case 'Q': {
        const p0 = cur[cur.length - 1] ?? start ?? { x: 0, y: 0 };
        const cc = { x: c[0], y: c[1] }, p1 = { x: c[2], y: c[3] };
        const n = curveSteps([p0, cc, p1], tol);
        for (let i = 1; i <= n; i++) push(quadAt(p0, cc, p1, i / n));
        break;
      }
      case 'Z':
        endSub();
        if (start) { cur = []; }
        break;
    }
  }
  endSub();
  return polys;
}

/** Approximate a rectangle (optionally rounded) as a polygon. */
export function rectPolygon(x: number, y: number, w: number, h: number,
  radii?: { tl: number; tr: number; br: number; bl: number }, tol = 0.25): Polygon {
  const maxR = Math.min(w, h) / 2;
  const r = radii
    ? { tl: Math.min(radii.tl, maxR), tr: Math.min(radii.tr, maxR), br: Math.min(radii.br, maxR), bl: Math.min(radii.bl, maxR) }
    : { tl: 0, tr: 0, br: 0, bl: 0 };
  if (!r.tl && !r.tr && !r.br && !r.bl) {
    return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
  }
  const out: Polygon = [];
  const arc = (cx: number, cy: number, rad: number, from: number, to: number) => {
    if (rad <= 0) { out.push({ x: cx, y: cy }); return; }
    const n = Math.max(2, Math.ceil(Math.abs(to - from) / Math.acos(Math.max(-1, 1 - tol / rad)) || 8));
    for (let i = 0; i <= n; i++) {
      const a = from + (to - from) * (i / n);
      out.push({ x: cx + Math.cos(a) * rad, y: cy + Math.sin(a) * rad });
    }
  };
  arc(x + r.tl, y + r.tl, r.tl, Math.PI, Math.PI * 1.5);
  arc(x + w - r.tr, y + r.tr, r.tr, Math.PI * 1.5, Math.PI * 2);
  arc(x + w - r.br, y + h - r.br, r.br, 0, Math.PI * 0.5);
  arc(x + r.bl, y + h - r.bl, r.bl, Math.PI * 0.5, Math.PI);
  return out;
}

/** Approximate an ellipse as a polygon. */
export function ellipsePolygon(cx: number, cy: number, rx: number, ry: number, tol = 0.25): Polygon {
  const n = Math.max(12, Math.min(180, Math.ceil(Math.PI / Math.acos(Math.max(-1, 1 - tol / Math.max(rx, ry, 1e-3))))));
  const out: Polygon = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
  }
  return out;
}

/** Rotate a point about a centre by `deg` (used to un-rotate before a local-space test). */
export function rotatePoint(x: number, y: number, cx: number, cy: number, deg: number): Pt {
  if (!deg) return { x, y };
  const rad = (deg * Math.PI) / 180, cos = Math.cos(rad), sin = Math.sin(rad);
  const dx = x - cx, dy = y - cy;
  return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
}

/**
 * A shape's outline as polygons, in DOCUMENT space, including its own rotation.
 * Text and images contribute their box — the same rule the renderer's mask path uses.
 */
export function shapePolygons(shape: Shape, tol = 0.25): Polygon[] {
  let polys: Polygon[];
  if (shape.type === 'circle') {
    polys = [ellipsePolygon(shape.x + shape.width / 2, shape.y + shape.height / 2,
      Math.max(0, shape.width / 2), Math.max(0, shape.height / 2), tol)];
  } else if ((shape.type === 'path' || shape.type === 'bool' || shape.type === 'vector')
             && shape.content?.length) {
    // `content` is stored RELATIVE to the shape's own origin (see localizePath / the
    // renderer's pre-translate), so lift it into document space before anything else.
    polys = flattenSegments(shape.content, tol)
      .map(poly => poly.map(pt => ({ x: pt.x + shape.x, y: pt.y + shape.y })));
    if (polys.length === 0) polys = [rectPolygon(shape.x, shape.y, shape.width, shape.height, undefined, tol)];
  } else {
    polys = [rectPolygon(shape.x, shape.y, shape.width, shape.height, shape.cornerRadii ?? undefined, tol)];
  }
  if (shape.rotation) {
    const cx = shape.x + shape.width / 2, cy = shape.y + shape.height / 2;
    polys = polys.map(p => p.map(pt => rotatePoint(pt.x, pt.y, cx, cy, shape.rotation)));
  }
  return polys;
}

// ── Containment ───────────────────────────────────────────────────────────────

/** Even-odd point-in-polygon-set test (matches the canvas `fill('evenodd')` the renderer uses). */
export function pointInPolygons(polys: Polygon[], x: number, y: number): boolean {
  let inside = false;
  for (const poly of polys) {
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[j], b = poly[i];
      if ((b.y > y) !== (a.y > y)) {
        const t = (y - b.y) / (a.y - b.y);
        if (x < b.x + t * (a.x - b.x)) inside = !inside;
      }
    }
  }
  return inside;
}

export function polygonArea(poly: Polygon): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    a += (poly[j].x * poly[i].y) - (poly[i].x * poly[j].y);
  }
  return a / 2;
}

export function polygonsBounds(polys: Polygon[]): { x: number; y: number; width: number; height: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of polys) for (const pt of p) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  if (!isFinite(minX)) return { x: 0, y: 0, width: 0, height: 0 };
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** Polygons → PathSegment[] (M/L…Z per ring), which every downstream consumer understands. */
export function polygonsToSegments(polys: Polygon[]): PathSegment[] {
  const out: PathSegment[] = [];
  for (const poly of polys) {
    if (poly.length < 3) continue;
    out.push({ verb: 'M', coords: [round(poly[0].x), round(poly[0].y)] });
    for (let i = 1; i < poly.length; i++) out.push({ verb: 'L', coords: [round(poly[i].x), round(poly[i].y)] });
    out.push({ verb: 'Z', coords: [] });
  }
  return out;
}

const round = (n: number) => Math.round(n * 100) / 100;

// ── Boolean operations ────────────────────────────────────────────────────────
// Split / classify / chain: cut every edge of A at its crossings with B (and vice versa),
// decide for each resulting piece whether it lies inside the other operand, keep the pieces
// the operation calls for, then chain them back into closed rings.
//
// Exclusion needs no clipping at all: under the even-odd fill rule the renderer already
// uses, simply concatenating both outlines IS the symmetric difference.

export type BoolOp = 'union' | 'difference' | 'intersection' | 'exclusion';

interface Edge { a: Pt; b: Pt }

/** Proper crossing parameters of two segments, or null when they don't properly cross. */
function segIntersect(p1: Pt, p2: Pt, p3: Pt, p4: Pt): { t: number; u: number; pt: Pt } | null {
  const d1x = p2.x - p1.x, d1y = p2.y - p1.y;
  const d2x = p4.x - p3.x, d2y = p4.y - p3.y;
  const den = d1x * d2y - d1y * d2x;
  if (Math.abs(den) < 1e-12) return null;                     // parallel or collinear
  const t = ((p3.x - p1.x) * d2y - (p3.y - p1.y) * d2x) / den;
  const u = ((p3.x - p1.x) * d1y - (p3.y - p1.y) * d1x) / den;
  if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null;
  return { t, u, pt: { x: p1.x + t * d1x, y: p1.y + t * d1y } };
}

function polysToEdges(polys: Polygon[]): Edge[] {
  const edges: Edge[] = [];
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      if (!samePt(a, b, 1e-9)) edges.push({ a, b });
    }
  }
  return edges;
}

/** Split each edge of `edges` at every crossing with `others`. */
function splitEdges(edges: Edge[], others: Edge[]): Edge[] {
  const out: Edge[] = [];
  for (const e of edges) {
    const ts: number[] = [];
    for (const o of others) {
      const hit = segIntersect(e.a, e.b, o.a, o.b);
      if (hit && hit.t > 1e-9 && hit.t < 1 - 1e-9) ts.push(hit.t);
    }
    if (ts.length === 0) { out.push(e); continue; }
    ts.sort((p, q) => p - q);
    let prev = e.a;
    for (const t of ts) {
      const pt = { x: e.a.x + t * (e.b.x - e.a.x), y: e.a.y + t * (e.b.y - e.a.y) };
      if (!samePt(prev, pt, 1e-7)) out.push({ a: prev, b: pt });
      prev = pt;
    }
    if (!samePt(prev, e.b, 1e-7)) out.push({ a: prev, b: e.b });
  }
  return out;
}

/** Chain edges into closed rings, matching endpoints within `eps`. */
function chainEdges(edges: Edge[], eps: number): Polygon[] {
  // Bucket edge starts so chaining is not O(n²) on big paths.
  const key = (p: Pt) => `${Math.round(p.x / eps)}:${Math.round(p.y / eps)}`;
  const byStart = new Map<string, Edge[]>();
  for (const e of edges) {
    const k = key(e.a);
    const list = byStart.get(k);
    if (list) list.push(e); else byStart.set(k, [e]);
  }
  const used = new Set<Edge>();
  const rings: Polygon[] = [];

  for (const seed of edges) {
    if (used.has(seed)) continue;
    const ring: Polygon = [seed.a];
    let cur = seed;
    used.add(cur);
    // Follow the chain until it closes or dead-ends. The guard bounds a pathological input.
    for (let guard = 0; guard < edges.length + 4; guard++) {
      ring.push(cur.b);
      if (samePt(cur.b, ring[0], eps)) break;
      const candidates = byStart.get(key(cur.b)) ?? [];
      const next = candidates.find(c => !used.has(c) && samePt(c.a, cur.b, eps));
      if (!next) break;                                  // open chain — drop it below
      used.add(next);
      cur = next;
    }
    // Keep only rings that actually closed and enclose area.
    if (ring.length >= 4 && samePt(ring[0], ring[ring.length - 1], eps)) {
      ring.pop();
      if (Math.abs(polygonArea(ring)) > 1e-6) rings.push(ring);
    }
  }
  return rings;
}

/** Midpoint of an edge — the sample point used to classify inside/outside. */
const mid = (e: Edge): Pt => ({ x: (e.a.x + e.b.x) / 2, y: (e.a.y + e.b.y) / 2 });

/**
 * Boolean operation on two polygon sets. Returns the resulting rings; render them with the
 * even-odd fill rule (holes come back as separate rings).
 */
export function booleanPolygons(op: BoolOp, a: Polygon[], b: Polygon[]): Polygon[] {
  if (a.length === 0) return op === 'intersection' ? [] : b.map(p => [...p]);
  if (b.length === 0) return op === 'intersection' ? [] : a.map(p => [...p]);

  // Symmetric difference is exactly even-odd of the combined outline.
  if (op === 'exclusion') return [...a.map(p => [...p]), ...b.map(p => [...p])];

  const aEdges = polysToEdges(a);
  const bEdges = polysToEdges(b);
  const aSplit = splitEdges(aEdges, bEdges);
  const bSplit = splitEdges(bEdges, aEdges);

  // No crossings at all → the shapes nest or are disjoint. Decide by containment, which the
  // split/classify path cannot resolve (it has no edges to keep or drop).
  const crossed = aSplit.length !== aEdges.length || bSplit.length !== bEdges.length;
  if (!crossed) {
    const aInB = pointInPolygons(b, a[0][0].x, a[0][0].y);
    const bInA = pointInPolygons(a, b[0][0].x, b[0][0].y);
    if (!aInB && !bInA) {
      // Disjoint.
      if (op === 'union') return [...a.map(p => [...p]), ...b.map(p => [...p])];
      if (op === 'intersection') return [];
      return a.map(p => [...p]);                                   // difference
    }
    if (aInB) {
      if (op === 'union') return b.map(p => [...p]);
      if (op === 'intersection') return a.map(p => [...p]);
      return [];                                                   // A − B, A inside B
    }
    // B inside A
    if (op === 'union') return a.map(p => [...p]);
    if (op === 'intersection') return b.map(p => [...p]);
    return [...a.map(p => [...p]), ...b.map(p => [...p])];          // A with a hole
  }

  const keepA = aSplit.filter(e => {
    const m = mid(e);
    const inside = pointInPolygons(b, m.x, m.y);
    return op === 'intersection' ? inside : !inside;                // union & difference keep outside
  });
  const keepB = bSplit.filter(e => {
    const m = mid(e);
    const inside = pointInPolygons(a, m.x, m.y);
    return op === 'union' ? !inside : inside;                       // intersection & difference keep inside
  });
  // For difference the kept B-edges bound the bite taken out of A, so they must run the
  // other way for the rings to chain consistently with A's direction.
  const orientedB = op === 'difference' ? keepB.map(e => ({ a: e.b, b: e.a })) : keepB;

  const eps = chainEpsilon([...a, ...b]);
  return chainEdges([...keepA, ...orientedB], eps);
}

/** Endpoint-matching tolerance, scaled to the geometry so big artwork still chains. */
function chainEpsilon(polys: Polygon[]): number {
  const bb = polygonsBounds(polys);
  return Math.max(1e-6, Math.max(bb.width, bb.height) * 1e-7 + 1e-6);
}

/** Boolean op over a list of shapes, applied left to right. Result is in document space. */
export function booleanShapes(op: BoolOp, shapes: Shape[], tol = 0.25): Polygon[] {
  if (shapes.length === 0) return [];
  let acc = shapePolygons(shapes[0], tol);
  for (let i = 1; i < shapes.length; i++) {
    acc = booleanPolygons(op, acc, shapePolygons(shapes[i], tol));
    if (acc.length === 0 && op === 'intersection') break;           // nothing left to intersect
  }
  return acc;
}
