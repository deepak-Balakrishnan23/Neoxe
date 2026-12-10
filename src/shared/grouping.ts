import type { Shape } from './types';

// ── Grouping ─────────────────────────────────────────────────────────────────

/**
 * Where a newly-created container (group / frame) belongs in its parent's child list, and in
 * what order to put the members inside it.
 *
 * Both matter. `childIds` is bottom-to-top paint order AND, inside an auto-layout frame, the
 * actual reading order — so appending the container at the end silently reorders the design
 * (grouping a card's icon+title used to shove them below the body text). And moving members
 * in SELECTION order rather than sibling order scrambles their stacking inside the group.
 */
export function containerPlacement(
  page: { objects: Record<string, Shape>; childIds: string[] },
  memberIds: string[],
  parentId: string | null,
): { index: number; ordered: string[] } {
  const siblings = parentId ? (page.objects[parentId]?.childIds ?? []) : page.childIds;
  const members = new Set(memberIds);
  const ordered = siblings.filter(id => members.has(id));
  // Ids not found among the siblings (mixed parents) keep their given order at the end.
  for (const id of memberIds) if (!ordered.includes(id)) ordered.push(id);
  const topIndex = Math.max(-1, ...ordered.map(id => siblings.indexOf(id)));
  // Count the survivors that stay BELOW the topmost member — that is the container's slot
  // once the members have been pulled out.
  const index = siblings.filter((id, i) => i < topIndex && !members.has(id)).length;
  return { index, ordered };
}


/**
 * Where a duplicate or paste of `sourceId` belongs, and whether it should be nudged aside.
 *
 * Figma puts a copy immediately after its original and, inside an auto-layout container,
 * gives it no positional offset — the layout owns position there. Appending instead put the
 * copy at the END of the flow (duplicating the second of three cards produced 1, 2, 3, copy),
 * and the offset was meaningless because the reflow overwrote it a moment later.
 *
 * `sourceParentId` covers paste after the original has been deleted: the clipboard still
 * remembers where it came from, and if that container is still there the copy belongs in it.
 */
export function cloneSlot(
  page: { objects: Record<string, Shape>; childIds: string[] },
  sourceId: string,
  sourceParentId?: string | null,
): { parentId: string | null; index: number; offset: boolean } {
  const src = page.objects[sourceId];
  const parentId = src ? (src.parentId ?? null)
    : (sourceParentId && page.objects[sourceParentId] ? sourceParentId : null);
  const parent = parentId ? page.objects[parentId] : null;
  const siblings = parent ? parent.childIds : page.childIds;
  const at = src ? siblings.indexOf(sourceId) : -1;
  return {
    parentId,
    index: at === -1 ? siblings.length : at + 1,
    // Only nudge a copy that has to find its own space. In a laid-out container it doesn't.
    offset: !parent?.autoLayout,
  };
}
