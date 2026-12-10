import { describe, it, expect } from 'vitest';
import {
  parseVariantName, inferComponentSet, setForComponent, matchVariant,
  reachableValues, variantLabel, ComponentSet,
} from './variants';

describe('parseVariantName', () => {
  it('reads the slash convention a designer already uses', () => {
    expect(parseVariantName('Button / Primary')).toEqual({ base: 'Button', props: { Variant: 'Primary' } });
  });

  it('reads explicit Prop=Value pairs', () => {
    expect(parseVariantName('Button / Size=Large, State=Hover')).toEqual({
      base: 'Button', props: { Size: 'Large', State: 'Hover' },
    });
  });

  it('reads pairs with no base name', () => {
    expect(parseVariantName('Size=Small')).toEqual({ base: '', props: { Size: 'Small' } });
  });

  it('treats a bare name as its own single variant value', () => {
    expect(parseVariantName('Card')).toEqual({ base: 'Card', props: { Variant: 'Card' } });
  });

  it('keeps a multi-level base intact', () => {
    expect(parseVariantName('Forms / Button / Ghost')).toEqual({
      base: 'Forms / Button', props: { Variant: 'Ghost' },
    });
  });

  it('survives whitespace and an empty name', () => {
    expect(parseVariantName('  Button  /  Primary  ').props).toEqual({ Variant: 'Primary' });
    expect(parseVariantName('').props).toEqual({ Variant: 'Default' });
  });
});

describe('inferComponentSet', () => {
  it('builds a single-property set from slash names', () => {
    const set = inferComponentSet('s1', [
      { componentId: 'a', name: 'Button / Primary' },
      { componentId: 'b', name: 'Button / Secondary' },
      { componentId: 'c', name: 'Button / Ghost' },
    ])!;
    expect(set.name).toBe('Button');
    expect(set.propertyDefs).toHaveLength(1);
    expect(set.propertyDefs[0]).toMatchObject({ name: 'Variant', type: 'variant', values: ['Primary', 'Secondary', 'Ghost'], defaultValue: 'Primary' });
    expect(set.variants).toEqual({
      a: { Variant: 'Primary' }, b: { Variant: 'Secondary' }, c: { Variant: 'Ghost' },
    });
  });

  it('builds a two-property set from explicit pairs', () => {
    const set = inferComponentSet('s1', [
      { componentId: 'a', name: 'Button / Variant=Primary, Size=M' },
      { componentId: 'b', name: 'Button / Variant=Primary, Size=L' },
      { componentId: 'c', name: 'Button / Variant=Ghost, Size=M' },
    ])!;
    expect(set.propertyDefs.map(d => d.name)).toEqual(['Variant', 'Size']);
    expect(set.propertyDefs[1].values).toEqual(['M', 'L']);
    expect(set.variants['c']).toEqual({ Variant: 'Ghost', Size: 'M' });
  });

  it('fills a member missing a property with that property default, so the set is total', () => {
    const set = inferComponentSet('s1', [
      { componentId: 'a', name: 'Chip / Size=S, Tone=Quiet' },
      { componentId: 'b', name: 'Chip / Size=L' },
    ])!;
    expect(set.variants['b']).toEqual({ Size: 'L', Tone: 'Quiet' });
  });

  it('names the set from the common part of the members names', () => {
    expect(inferComponentSet('s1', [
      { componentId: 'a', name: 'Nav Item / Active' },
      { componentId: 'b', name: 'Nav Item / Rest' },
    ])!.name).toBe('Nav Item');
  });

  it('refuses a set of one', () => {
    expect(inferComponentSet('s1', [{ componentId: 'a', name: 'Button / Primary' }])).toBeNull();
  });
});

// ── matching ─────────────────────────────────────────────────────────────────

const twoProp: ComponentSet = {
  id: 's1', name: 'Button',
  propertyDefs: [
    { id: 'p0', name: 'Variant', type: 'variant', values: ['Primary', 'Ghost'], defaultValue: 'Primary' },
    { id: 'p1', name: 'Size', type: 'variant', values: ['M', 'L'], defaultValue: 'M' },
  ],
  variants: {
    pm: { Variant: 'Primary', Size: 'M' },
    pl: { Variant: 'Primary', Size: 'L' },
    gm: { Variant: 'Ghost', Size: 'M' },
    // Ghost/L deliberately absent — sparse sets are legal.
  },
};

describe('matchVariant', () => {
  it('finds the sibling for a changed property', () => {
    expect(matchVariant(twoProp, { Variant: 'Primary', Size: 'M' }, 'Size', 'L')).toBe('pl');
    expect(matchVariant(twoProp, { Variant: 'Primary', Size: 'M' }, 'Variant', 'Ghost')).toBe('gm');
  });

  it('returns null for a combination the set does not contain', () => {
    expect(matchVariant(twoProp, { Variant: 'Ghost', Size: 'M' }, 'Size', 'L')).toBeNull();
  });

  it('only offers values that actually resolve', () => {
    expect(reachableValues(twoProp, { Variant: 'Primary', Size: 'M' }, 'Size')).toEqual(['M', 'L']);
    expect(reachableValues(twoProp, { Variant: 'Ghost', Size: 'M' }, 'Size')).toEqual(['M']);
  });

  it('finds the set a component belongs to', () => {
    expect(setForComponent({ s1: twoProp }, 'gm')!.id).toBe('s1');
    expect(setForComponent({ s1: twoProp }, 'nope')).toBeNull();
  });

  it('labels a member by its property values', () => {
    expect(variantLabel(twoProp, 'pl')).toBe('Variant=Primary, Size=L');
  });
});
