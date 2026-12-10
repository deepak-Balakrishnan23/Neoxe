import type { Shape, Page } from './types';

// ── Constraints (Figma "pin") ─────────────────────────────────────────────────
// How a child reacts when its containing frame is resized. Auto-layout frames are governed
// by the layout engine instead, so constraints only apply inside a PLAIN frame.
//
//  left / top          keep the leading gap                (default)
//  right / bottom      keep the trailing gap
//  left-right / top-bottom  keep both gaps → the child stretches
//  center              keep the child's offset from the frame's centre
//  scale               scale the gap and the size proportionally

export type HConstraint = 'left' | 'right' | 'left-right' | 'center' | 'scale';
export type VConstraint = 'top' | 'bottom' | 'top-bottom' | 'center' | 'scale';

export interface Constraints {
  horizontal: HConstraint;
  vertical: VConstraint;
}

export const DEFAULT_CONSTRAINTS: Constraints = { horizontal: 'left', vertical: 'top' };

export interface Box { x: number; y: number; width: number; height: number }

/**
 * Resolve one child's box when its frame goes from `oldFrame` to `newFrame`.
 * Positions are absolute (this model's convention); the maths runs in frame-local space.
 */
export function resolveConstrainedBox(oldFrame: Box, newFrame: Box, child: Box, c: Constraints): Box {
  const ow = Math.max(1, oldFrame.width);
  const oh = Math.max(1, oldFrame.height);
  const nw = Math.max(0, newFrame.width);
  const nh = Math.max(0, newFrame.height);

  // Local position inside the old frame, plus the trailing gaps.
  const lx = child.x - oldFrame.x;
  const ly = child.y - oldFrame.y;
  const rightGap = ow - (lx + child.width);
  const bottomGap = oh - (ly + child.height);

  let nx = lx;
  let cw = child.width;
  switch (c.horizontal) {
    case 'left': break;
    case 'right': nx = nw - rightGap - cw; break;
    case 'left-right': cw = Math.max(1, nw - lx - rightGap); break;
    case 'center': nx = lx + (nw - ow) / 2; break;
    case 'scale': { const k = nw / ow; nx = lx * k; cw = Math.max(1, child.width * k); break; }
  }

  let ny = ly;
  let ch = child.height;
  switch (c.vertical) {
    case 'top': break;
    case 'bottom': ny = nh - bottomGap - ch; break;
    case 'top-bottom': ch = Math.max(1, nh - ly - bottomGap); break;
    case 'center': ny = ly + (nh - oh) / 2; break;
    case 'scale': { const k = nh / oh; ny = ly * k; ch = Math.max(1, child.height * k); break; }
  }

  return {
    x: Math.round(newFrame.x + nx),
    y: Math.round(newFrame.y + ny),
    width: Math.round(cw),
    height: Math.round(ch),
  };
}

/** A child participates in the constraint cascade unless it is hidden. */
const SCALE_CONSTRAINTS: Constraints = { horizontal: 'scale', vertical: 'scale' };

/**
 * A child's effective constraints. Pins are a FRAME feature: a frame is a box its children
 * live inside, so "keep the left gap" is meaningful there. A group or a boolean has no box of
 * its own — its bounds ARE its children's bounds — so resizing one can only mean scaling the
 * contents, which is what Figma does and the only reading that leaves the container's derived
 * box consistent with what it contains.
 */
export function constraintsOf(shape: Shape, parent?: Shape | null): Constraints {
  if (parent && (parent.type === 'group' || parent.type === 'bool')) return SCALE_CONSTRAINTS;
  return shape.constraints ?? DEFAULT_CONSTRAINTS;
}

export interface ConstraintOp { id: string; x: number; y: number; width: number; height: number }

/**
 * Expand a set of frame resizes into the child boxes they imply, cascading into nested plain
 * frames (a stretched child frame resizes ITS children in turn). `resizes` maps a frame id to
 * its old and new box. Auto-layout frames are skipped — the layout engine owns them.
 */
export function cascadeConstraints(
  page: Page,
  resizes: Map<string, { oldBox: Box; newBox: Box }>,
): ConstraintOp[] {
  const out: ConstraintOp[] = [];
  const queue = [...resizes.entries()];
  const seen = new Set<string>();

  while (queue.length) {
    const [frameId, { oldBox, newBox }] = queue.shift()!;
    if (seen.has(frameId)) continue;
    seen.add(frameId);
    const frame = page.objects[frameId];
    if (!frame || frame.autoLayout) continue;
    if (oldBox.width === newBox.width && oldBox.height === newBox.height
        && oldBox.x === newBox.x && oldBox.y === newBox.y) continue;

    for (const childId of frame.childIds) {
      const child = page.objects[childId];
      if (!child || child.hidden) continue;
      const before: Box = { x: child.x, y: child.y, width: child.width, height: child.height };
      const after = resolveConstrainedBox(oldBox, newBox, before, constraintsOf(child, frame));
      if (after.x === before.x && after.y === before.y
          && after.width === before.width && after.height === before.height) continue;
      out.push({ id: childId, ...after });
      // A child that changed size cascades to its own children.
      if (child.childIds.length > 0
          && (after.width !== before.width || after.height !== before.height
              || after.x !== before.x || after.y !== before.y)) {
        queue.push([childId, { oldBox: before, newBox: after }]);
      }
    }
  }
  return out;
}
