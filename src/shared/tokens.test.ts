import { describe, it, expect } from 'vitest';
import { applyTokensToFile, resolveToken, exportTokensW3C } from './tokens';
import { makeDefaultFile, makeDefaultShape, DesignFile, Shape } from './types';

function fileWith(shapes: Shape[], tokens: DesignFile['tokens']): DesignFile {
  const f = makeDefaultFile();
  for (const s of shapes) { f.pages[0].objects[s.id] = s; f.pages[0].childIds.push(s.id); }
  f.tokens = tokens;
  return f;
}

const tok = (name: string, $type: DesignFile['tokens'][number]['$type'], $value: string | number) =>
  ({ id: name, name, $type, $value });

describe('applyTokensToFile — binding paths', () => {
  it('a borderRadius token fans out to all four corners (and creates cornerRadii)', () => {
    const card = makeDefaultShape({ id: 'c', type: 'frame', name: 'Card', frameId: 'c' });
    card.tokenBindings = { cornerRadii: 'radius.md' };
    const f = fileWith([card], [tok('radius.md', 'borderRadius', 12)]);
    expect(applyTokensToFile(f)).toBe(true);
    expect(f.pages[0].objects['c'].cornerRadii).toEqual({ tl: 12, tr: 12, br: 12, bl: 12 });
  });

  it('a spacing token binds to auto-layout spacing even when it was unset (Auto)', () => {
    const row = makeDefaultShape({ id: 'r', type: 'frame', name: 'Row', frameId: 'r' });
    row.autoLayout = {
      direction: 'horizontal',
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
      justifyContent: 'start', alignItems: 'start',
    };
    row.tokenBindings = { 'autoLayout.spacing': 'spacing.md' };
    const f = fileWith([row], [tok('spacing.md', 'spacing', 16)]);
    expect(applyTokensToFile(f)).toBe(true);
    expect(f.pages[0].objects['r'].autoLayout!.spacing).toBe(16);
  });

  it('a spacing token bound to padding fans out to all four sides', () => {
    const row = makeDefaultShape({ id: 'r', type: 'frame', name: 'Row', frameId: 'r' });
    row.autoLayout = {
      direction: 'vertical', spacing: 8,
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
      justifyContent: 'start', alignItems: 'start',
    };
    row.tokenBindings = { 'autoLayout.padding': 'spacing.lg' };
    const f = fileWith([row], [tok('spacing.lg', 'spacing', 24)]);
    applyTokensToFile(f);
    expect(f.pages[0].objects['r'].autoLayout!.padding).toEqual({ top: 24, right: 24, bottom: 24, left: 24 });
  });

  it('typography tokens reach a text layer', () => {
    const t = makeDefaultShape({ id: 't', type: 'text', name: 'H1', frameId: 'page-1' });
    t.textStyle = {
      fontFamily: 'Inter', fontWeight: 400, fontSize: 16, lineHeight: 1.2, letterSpacing: 0,
      textDecoration: 'none', textTransform: 'none', color: '#000000', opacity: 1,
    };
    t.tokenBindings = {
      'textStyle.fontSize': 'font.size-h1',
      'textStyle.fontWeight': 'font.weight-bold',
      'textStyle.fontFamily': 'font.family',
      'textStyle.color': 'color.ink',
    };
    const f = fileWith([t], [
      tok('font.size-h1', 'dimension', 56),
      tok('font.weight-bold', 'fontWeight', 700),
      tok('font.family', 'fontFamily', 'Satoshi'),
      tok('color.ink', 'color', '#0F1020'),
    ]);
    applyTokensToFile(f);
    const st = f.pages[0].objects['t'].textStyle!;
    expect([st.fontSize, st.fontWeight, st.fontFamily, st.color]).toEqual([56, 700, 'Satoshi', '#0F1020']);
  });

  it('still refuses to inject a solid `color` onto a gradient fill', () => {
    const g = makeDefaultShape({ id: 'g', type: 'rect', name: 'G', frameId: 'page-1' });
    g.fills = [{ type: 'linear-gradient', startX: 0, startY: 0, endX: 1, endY: 1, stops: [], opacity: 1 }];
    g.tokenBindings = { 'fills.0.color': 'color.brand' };
    const f = fileWith([g], [tok('color.brand', 'color', '#5B5BD6')]);
    expect(applyTokensToFile(f)).toBe(false);
    expect('color' in f.pages[0].objects['g'].fills[0]).toBe(false);
  });

  it('a radius token ignores a non-numeric value instead of corrupting the shape', () => {
    const card = makeDefaultShape({ id: 'c', type: 'frame', name: 'Card', frameId: 'c' });
    card.tokenBindings = { cornerRadii: 'radius.bad' };
    const f = fileWith([card], [tok('radius.bad', 'borderRadius', 'not-a-number')]);
    expect(applyTokensToFile(f)).toBe(false);
    expect(f.pages[0].objects['c'].cornerRadii).toBeUndefined();
  });

  it('a padding token is ignored on a shape without auto layout', () => {
    const r = makeDefaultShape({ id: 'r', type: 'rect', name: 'R', frameId: 'page-1' });
    r.tokenBindings = { 'autoLayout.padding': 'spacing.md' };
    const f = fileWith([r], [tok('spacing.md', 'spacing', 16)]);
    expect(applyTokensToFile(f)).toBe(false);
  });

  it('resolves aliases through the active theme', () => {
    const f = makeDefaultFile();
    f.tokens = [tok('color.brand', 'color', '#5B5BD6'), tok('color.cta', 'color', '{color.brand}')];
    f.themes = [{ id: 'dark', name: 'Dark', values: { 'color.brand': '#8084FF' } }];
    expect(resolveToken('color.cta', f.tokens, null)).toBe('#5B5BD6');
    expect(resolveToken('color.cta', f.tokens, f.themes[0])).toBe('#8084FF');
  });

  it('exports nested W3C JSON', () => {
    expect(exportTokensW3C([tok('color.brand', 'color', '#5B5BD6'), tok('spacing.md', 'spacing', 16)]))
      .toEqual({
        color: { brand: { $type: 'color', $value: '#5B5BD6' } },
        spacing: { md: { $type: 'spacing', $value: 16 } },
      });
  });
});
