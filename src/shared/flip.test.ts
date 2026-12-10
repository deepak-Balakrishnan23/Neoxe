import { describe, it, expect } from 'vitest';
import { flipOps } from './flip';
import { makeDefaultShape, type Page, type Shape } from './types';

const shape = (o: Partial<Shape> & { id: string }) =>
  makeDefaultShape({ type: 'rect', name: o.id, frameId: '', ...o });

function page(shapes: Shape[]): Page {
  return { id: 'p', name: 'P', background: '#fff', childIds: shapes.filter(s => !s.parentId).map(s => s.id),
    objects: Object.fromEntries(shapes.map(s => [s.id, s])) };
}
const val = (ops: ReturnType<typeof flipOps>, id: string, attr: string) =>
  (ops.find(o => o.op === 'set' && o.id === id && o.attr === attr) as { val: unknown } | undefined)?.val;

describe('flipOps', () => {
  it('flips a leaf in place (flag only, position unchanged)', () => {
    const ops = flipOps(page([shape({ id: 'a', x: 10, y: 10, width: 20, height: 20 })]), ['a'], 'x');
    expect(val(ops, 'a', 'flipX')).toBe(true);
    expect(val(ops, 'a', 'x')).toBeUndefined();
  });
  it('mirrors children across the container centre and negates rotation', () => {
    const f = shape({ id: 'f', type: 'frame', x: 0, y: 0, width: 100, height: 50, childIds: ['c'] });
    const c = shape({ id: 'c', parentId: 'f', x: 10, y: 5, width: 20, height: 10, rotation: 30 });
    const ops = flipOps(page([f, c]), ['f'], 'x');
    expect(val(ops, 'f', 'flipX')).toBe(true);
    expect(val(ops, 'c', 'x')).toBe(70);          // 2*50 - (10+20)
    expect(val(ops, 'c', 'flipX')).toBe(true);
    expect(val(ops, 'c', 'rotation')).toBe(330);
  });
  it('flipping twice restores the flag', () => {
    const a = shape({ id: 'a', x: 0, y: 0, width: 10, height: 10, flipY: true });
    expect(val(flipOps(page([a]), ['a'], 'y'), 'a', 'flipY')).toBe(false);
  });
});
