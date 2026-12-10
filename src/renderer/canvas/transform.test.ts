import { describe, it, expect } from 'vitest';
import { applyResizeDelta, dragRect } from './transform';
import type { Shape } from '../../shared/types';

const box = { x: 100, y: 100, width: 100, height: 50, rotation: 0 } as Shape;

describe('dragRect', () => {
  it('plain drag spans start → pointer in any direction', () => {
    expect(dragRect(10, 10, 0, 30)).toEqual({ x: 0, y: 10, width: 10, height: 20 });
  });
  it('Shift constrains to a square on the larger axis, keeping direction', () => {
    expect(dragRect(10, 10, 40, -10, { square: true })).toEqual({ x: 10, y: -20, width: 30, height: 30 });
  });
  it('Alt draws from the start point as centre', () => {
    expect(dragRect(50, 50, 60, 70, { center: true })).toEqual({ x: 40, y: 30, width: 20, height: 40 });
  });
  it('Shift+Alt = centred square', () => {
    expect(dragRect(0, 0, 5, 10, { square: true, center: true })).toEqual({ x: -10, y: -10, width: 20, height: 20 });
  });
});

describe('applyResizeDelta fromCenter', () => {
  it('grows both sides and keeps the centre fixed', () => {
    const r = applyResizeDelta(box, 3 /* right-middle */, 10, 0, false, true);
    expect(r).toEqual({ x: 90, y: 100, width: 120, height: 50 });
  });
  it('keeps the centre for rotated shapes too', () => {
    const rot = { ...box, rotation: 30 } as Shape;
    const r = applyResizeDelta(rot, 4, 10, 10, false, true);
    expect(r.x + r.width / 2).toBeCloseTo(150);
    expect(r.y + r.height / 2).toBeCloseTo(125);
  });
});
