import type { ChangeOp, Page, Shape } from './types';

// Figma Flip horizontal (⇧H) / vertical (⇧V). Each selected root mirrors about its own
// centre: the root toggles its flip flag; descendants (stored in absolute coords) are
// mirrored across the root's centre line, toggle their own flag, and their rotation is
// negated — the same result as composing a mirror into each node's transform.
export function flipOps(page: Page, rootIds: string[], axis: 'x' | 'y'): ChangeOp[] {
  const flag = axis === 'x' ? 'flipX' : 'flipY';
  const ops: ChangeOp[] = [];
  for (const rootId of rootIds) {
    const root = page.objects[rootId];
    if (!root) continue;
    const mid = axis === 'x' ? root.x + root.width / 2 : root.y + root.height / 2;
    const visit = (s: Shape, isRoot: boolean) => {
      ops.push({ op: 'set', id: s.id, attr: flag, val: !s[flag] });
      if (s.rotation) ops.push({ op: 'set', id: s.id, attr: 'rotation', val: (360 - s.rotation) % 360 });
      if (!isRoot) {
        if (axis === 'x') ops.push({ op: 'set', id: s.id, attr: 'x', val: 2 * mid - (s.x + s.width) });
        else ops.push({ op: 'set', id: s.id, attr: 'y', val: 2 * mid - (s.y + s.height) });
      }
      for (const cid of s.childIds) { const c = page.objects[cid]; if (c) visit(c, false); }
    };
    visit(root, true);
  }
  return ops;
}
