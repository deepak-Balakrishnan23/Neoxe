import type { ChangeOp, Page, Shape, AutoLayoutSettings } from './types';
import { makeDefaultShape } from './types';

// Figma's Shift+A: detect direction from the spatial spread of the selection,
// detect spacing from the average gaps, and wrap the selection in a new auto-layout
// frame. Returns the change-ops to apply + the new frame's id (so the caller can
// select it). Returns null if the selection isn't auto-layoutable.

export interface CreateAutoLayoutPlan {
  ops: ChangeOp[];
  containerId: string;
}

export function createAutoLayoutFromSelection(
  page: Page,
  selectedIds: string[],
  genId: () => string,
): CreateAutoLayoutPlan | null {
  if (selectedIds.length < 1) return null;

  // Resolve to top-level shapes (drop descendants of other selected shapes) and require
  // a common parent. Figma also requires same parent — if they're not, return null and
  // the caller can fall back to grouping first.
  const tops = topLevelSelection(page, selectedIds);
  if (tops.length === 0) return null;
  const parentId = page.objects[tops[0]].parentId;
  if (!tops.every(id => page.objects[id].parentId === parentId)) return null;

  // Preserve z-order: use the order these shapes appear in their parent's childIds
  // (later = on top).
  const siblings = parentId ? page.objects[parentId]?.childIds ?? [] : page.childIds;
  const ordered = siblings.filter(id => tops.includes(id));

  const shapes = ordered.map(id => page.objects[id]).filter((s): s is Shape => !!s);
  if (shapes.length === 0) return null;

  // Spatial analysis: detect direction by which axis the centers spread along more.
  const { direction, spacing, padding, bounds } = analyzeSelection(shapes);

  // Detect cross alignment: if the centers cluster tightly on the cross axis, choose
  // center; otherwise start. This avoids surprising users whose layout looks centered.
  const alignItems = detectAlignItems(shapes, direction);

  const containerId = genId();
  const frameShape: Shape = makeDefaultShape({
    id: containerId,
    type: 'frame',
    name: 'Auto Layout',
    frameId: containerId,
    parentId: parentId ?? null,
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    fills: [], // Figma's Shift+A frame is transparent
    strokes: [],
    clipContent: false,
    selrect: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
    autoLayout: {
      direction,
      spacing,
      padding,
      justifyContent: 'start',
      alignItems,
    } satisfies AutoLayoutSettings,
    // The container hugs its content by default — children are now its source of truth.
    widthMode: 'hug',
    heightMode: 'hug',
  });

  const ops: ChangeOp[] = [{ op: 'add', shape: frameShape }];
  // Move each shape into the new container, in z-order, then mark them fixed-sized so
  // they don't get squeezed by the container on resize.
  ordered.forEach((id, index) => {
    ops.push({ op: 'move', id, parentId: containerId, index });
    ops.push({ op: 'set', id, attr: 'widthMode', val: 'fixed' });
    ops.push({ op: 'set', id, attr: 'heightMode', val: 'fixed' });
  });

  return { ops, containerId };
}


// ── Inferring auto layout for an EXISTING frame ────────────────────────────────
// Figma's "Add auto layout" on a frame that already has children preserves the visual
// arrangement instead of collapsing everything to the top-left corner: direction and
// spacing come from the children's spatial layout, padding from the frame's insets, and
// cross alignment from how the children's edges line up. A frame with no children (or a
// single child) still gets sensible defaults.
export function inferAutoLayoutForFrame(frame: Shape, children: Shape[]): AutoLayoutSettings {
  const laidOut = children.filter(c => !c.hidden && c.layoutPositioning !== 'absolute');
  if (laidOut.length === 0) {
    return {
      direction: 'horizontal',
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
      justifyContent: 'start',
      alignItems: 'start',
    };
  }

  const { direction, spacing } = analyzeFlow(laidOut);
  const alignItems = detectAlignItems(laidOut, direction);

  // Padding = the frame's insets around the children's bounding box. Clamped at 0 so a
  // child that overflows the frame can't produce negative padding.
  const minX = Math.min(...laidOut.map(s => s.x));
  const minY = Math.min(...laidOut.map(s => s.y));
  const maxX = Math.max(...laidOut.map(s => s.x + s.width));
  const maxY = Math.max(...laidOut.map(s => s.y + s.height));
  const padding = {
    top: Math.max(0, Math.round(minY - frame.y)),
    right: Math.max(0, Math.round(frame.x + frame.width - maxX)),
    bottom: Math.max(0, Math.round(frame.y + frame.height - maxY)),
    left: Math.max(0, Math.round(minX - frame.x)),
  };

  return {
    direction,
    ...(laidOut.length >= 2 ? { spacing } : {}),
    padding,
    justifyContent: 'start',
    alignItems,
  };
}

// Direction + average gap along the primary axis, shared by Shift+A (wrap a selection)
// and "Add auto layout" (convert an existing frame).
function analyzeFlow(shapes: Shape[]): { direction: 'horizontal' | 'vertical'; spacing: number } {
  const cx = shapes.map(s => s.x + s.width / 2);
  const cy = shapes.map(s => s.y + s.height / 2);
  const xSpread = Math.max(...cx) - Math.min(...cx);
  const ySpread = Math.max(...cy) - Math.min(...cy);
  const direction: 'horizontal' | 'vertical' = xSpread >= ySpread ? 'horizontal' : 'vertical';

  let spacing = 0;
  if (shapes.length >= 2) {
    const sorted = [...shapes].sort((a, b) => direction === 'horizontal' ? a.x - b.x : a.y - b.y);
    const gaps: number[] = [];
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const cur = sorted[i];
      gaps.push(Math.max(0, direction === 'horizontal'
        ? cur.x - (prev.x + prev.width)
        : cur.y - (prev.y + prev.height)));
    }
    spacing = Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length);
  }
  return { direction, spacing };
}

// ── helpers ──────────────────────────────────────────────────────────────────

function topLevelSelection(page: Page, ids: string[]): string[] {
  const set = new Set(ids);
  return ids.filter(id => {
    let p = page.objects[id]?.parentId ?? null;
    while (p) {
      if (set.has(p)) return false;
      p = page.objects[p]?.parentId ?? null;
    }
    return true;
  });
}

function analyzeSelection(shapes: Shape[]): {
  direction: 'horizontal' | 'vertical';
  spacing: number;
  padding: { top: number; right: number; bottom: number; left: number };
  bounds: { x: number; y: number; width: number; height: number };
} {
  // Overall bounding box
  const minX = Math.min(...shapes.map(s => s.x));
  const minY = Math.min(...shapes.map(s => s.y));
  const maxX = Math.max(...shapes.map(s => s.x + s.width));
  const maxY = Math.max(...shapes.map(s => s.y + s.height));
  const bounds = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };

  const { direction, spacing } = analyzeFlow(shapes);

  // Initial padding: Figma uses 0 on Shift+A. The frame hugs the content tightly.
  const padding = { top: 0, right: 0, bottom: 0, left: 0 };

  return { direction, spacing, padding, bounds };
}

function detectAlignItems(shapes: Shape[], direction: 'horizontal' | 'vertical'): 'start' | 'center' | 'end' {
  if (shapes.length < 2) return 'start';
  // Check whether children visually align to their start / center / end edges.
  // Use the smallest spread of edges across the cross axis.
  const startEdges = shapes.map(s => direction === 'horizontal' ? s.y : s.x);
  const endEdges = shapes.map(s => direction === 'horizontal' ? s.y + s.height : s.x + s.width);
  const centers = shapes.map((s, i) => (startEdges[i] + endEdges[i]) / 2);
  const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs);
  const sStart = spread(startEdges);
  const sCenter = spread(centers);
  const sEnd = spread(endEdges);
  const min = Math.min(sStart, sCenter, sEnd);
  // Tie-break toward 'start'. When every child shares the same cross extent all three
  // spreads are 0; picking 'center' there re-centres the row inside the content box, which
  // visibly nudges the children whenever the inferred top/bottom padding is asymmetric.
  // 'start' + the inferred leading padding reproduces the original geometry exactly, and a
  // genuinely centred row still has sCenter < sStart so it keeps winning.
  if (min === sStart) return 'start';
  if (min === sCenter) return 'center';
  return 'end';
}

// Figma's "add auto layout" on an existing frame (Layout section toggle, or ⇧A with a
// single frame selected): the frame KEEPS its size (fixed/fixed) instead of hugging,
// children lock to fixed sizing, and direction/gap/padding are inferred from the
// current arrangement so the layout is preserved.
export function addAutoLayoutToFrameOps(frame: Shape, children: Shape[]): ChangeOp[] {
  return [
    { op: 'set', id: frame.id, attr: 'autoLayout', val: inferAutoLayoutForFrame(frame, children) },
    { op: 'set', id: frame.id, attr: 'widthMode', val: 'fixed' },
    { op: 'set', id: frame.id, attr: 'heightMode', val: 'fixed' },
    ...children.flatMap(c => ([
      { op: 'set' as const, id: c.id, attr: 'widthMode', val: 'fixed' },
      { op: 'set' as const, id: c.id, attr: 'heightMode', val: 'fixed' },
    ])),
  ];
}
