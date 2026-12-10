import { describe, it, expect } from 'vitest';
import { containerPlacement, cloneSlot } from './grouping';
import { makeDefaultShape, Shape } from './types';

function doc(rootIds: string[], parents: Record<string, string[]> = {}) {
  const objects: Record<string, Shape> = {};
  const mk = (id: string, childIds: string[] = [], parentId: string | null = null) => {
    objects[id] = makeDefaultShape({ id, type: childIds.length ? 'frame' : 'rect', name: id,
      frameId: 'f', parentId, x: 0, y: 0, width: 10, height: 10,
      selrect: { x: 0, y: 0, width: 10, height: 10 }, childIds } as never);
  };
  for (const [pid, kids] of Object.entries(parents)) { mk(pid, kids); kids.forEach(k => mk(k, [], pid)); }
  rootIds.forEach(id => { if (!objects[id]) mk(id); });
  return { objects, childIds: rootIds };
}

describe('containerPlacement', () => {
  it('lands where the topmost member was, not at the end', () => {
    // The card case: grouping the icon + title must not shove them below the body.
    const page = doc(['card'], { card: ['icon', 'title', 'body'] });
    const p = containerPlacement(page, ['icon', 'title'], 'card');
    expect(p).toEqual({ index: 0, ordered: ['icon', 'title'] });
  });

  it('counts only the survivors below the topmost member', () => {
    const page = doc(['card'], { card: ['a', 'b', 'c', 'd', 'e'] });
    // Group b and d: survivors below d (index 3) are a and c → index 2 → [a, c, GROUP, e].
    expect(containerPlacement(page, ['b', 'd'], 'card')).toEqual({ index: 2, ordered: ['b', 'd'] });
  });

  it('keeps members in sibling z-order, not selection order', () => {
    const page = doc(['card'], { card: ['a', 'b', 'c'] });
    // Selected top-down (as a shift-click from the layers panel would give).
    expect(containerPlacement(page, ['c', 'a'], 'card').ordered).toEqual(['a', 'c']);
  });

  it('works at the page root', () => {
    const page = doc(['x', 'y', 'z']);
    expect(containerPlacement(page, ['x', 'y'], null)).toEqual({ index: 0, ordered: ['x', 'y'] });
    expect(containerPlacement(page, ['y', 'z'], null)).toEqual({ index: 1, ordered: ['y', 'z'] });
  });

  it('grouping the whole list keeps it at the bottom slot', () => {
    const page = doc(['card'], { card: ['a', 'b'] });
    expect(containerPlacement(page, ['a', 'b'], 'card')).toEqual({ index: 0, ordered: ['a', 'b'] });
  });

  it('falls back gracefully for ids that are not siblings', () => {
    const page = doc(['card'], { card: ['a'] });
    const p = containerPlacement(page, ['a', 'stranger'], 'card');
    expect(p.ordered).toEqual(['a', 'stranger']);
    expect(p.index).toBe(0);
  });
});

describe('cloneSlot', () => {
  const al = { direction: 'horizontal', spacing: 0, justifyContent: 'start', alignItems: 'start',
    padding: { top: 0, right: 0, bottom: 0, left: 0 } };
  function build(withLayout: boolean) {
    const page = doc(['cards'], { cards: ['c1', 'c2', 'c3'] });
    if (withLayout) (page.objects['cards'] as unknown as { autoLayout: unknown }).autoLayout = al;
    return page;
  }

  it('puts a copy directly after its original', () => {
    // Duplicating the middle of three cards used to append the copy fourth.
    expect(cloneSlot(build(true), 'c2')).toEqual({ parentId: 'cards', index: 2, offset: false });
    expect(cloneSlot(build(true), 'c1')).toEqual({ parentId: 'cards', index: 1, offset: false });
    expect(cloneSlot(build(true), 'c3')).toEqual({ parentId: 'cards', index: 3, offset: false });
  });

  it('asks for an offset outside a laid-out container, and not inside one', () => {
    expect(cloneSlot(build(true), 'c2').offset).toBe(false);
    expect(cloneSlot(build(false), 'c2').offset).toBe(true);
  });

  it('keeps a page-root copy at the root, offset', () => {
    const page = doc(['a', 'b']);
    expect(cloneSlot(page, 'a')).toEqual({ parentId: null, index: 1, offset: true });
  });

  it('pastes back into the remembered container when the original is gone', () => {
    const page = build(true);
    page.objects['cards'].childIds = ['c1', 'c3'];
    delete (page.objects as Record<string, unknown>)['c2'];
    // Copied c2, then deleted it: the copy still belongs in `cards`, at the end.
    expect(cloneSlot(page, 'c2', 'cards')).toEqual({ parentId: 'cards', index: 2, offset: false });
  });

  it('falls back to the root when the remembered container is gone too', () => {
    const page = doc(['x']);
    expect(cloneSlot(page, 'gone', 'alsoGone')).toEqual({ parentId: null, index: 1, offset: true });
  });
});
