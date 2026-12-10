import { describe, it, expect } from 'vitest';
import {
  calculateLayout, applyAutoLayoutToPage, settleGroupBounds,
  AutoLayoutNode, Bounds, AutoLayoutPadding,
} from './autoLayout';
import { makeDefaultShape, Page, Shape } from './types';

// Tiny factory so each test reads as a layout, not boilerplate.
const node = (n: Partial<AutoLayoutNode> = {}): AutoLayoutNode => ({
  width: 0, height: 0, ...n,
});
const leaf = (w: number, h: number, id?: string): AutoLayoutNode =>
  ({ width: w, height: h, id });

const PARENT: Bounds = { x: 0, y: 0, width: 1000, height: 800 };
const pad = (top: number, right: number, bottom: number, left: number): AutoLayoutPadding =>
  ({ top, right, bottom, left });

describe('hug contents', () => {
  it('horizontal hug: width = sum(children) + spacing + padding; height = max(children) + padding', () => {
    const container = node({
      autoLayout: true,
      direction: 'horizontal',
      widthMode: 'hug',
      heightMode: 'hug',
      spacing: 8,
      padding: pad(10, 12, 10, 12),
      children: [leaf(40, 50), leaf(60, 30), leaf(20, 70)],
    });

    const r = calculateLayout(container, PARENT);

    // width: 12 + 40 + 8 + 60 + 8 + 20 + 12 = 160
    expect(r.bounds.width).toBe(160);
    // height: 10 + max(50,30,70) + 10 = 90
    expect(r.bounds.height).toBe(90);
    // children laid out sequentially with spacing, starting at padding.left
    expect(r.children.map(c => c.bounds.x)).toEqual([12, 60, 128]);
    // children all sit at y = padding.top (start cross alignment)
    expect(r.children.map(c => c.bounds.y)).toEqual([10, 10, 10]);
  });

  it('vertical hug: height = sum + spacing + padding; width = max + padding', () => {
    const container = node({
      autoLayout: true,
      direction: 'vertical',
      widthMode: 'hug',
      heightMode: 'hug',
      spacing: 4,
      padding: pad(5, 5, 5, 5),
      children: [leaf(100, 40), leaf(60, 20)],
    });

    const r = calculateLayout(container, PARENT);

    // height: 5 + 40 + 4 + 20 + 5 = 74
    expect(r.bounds.height).toBe(74);
    // width: 5 + max(100,60) + 5 = 110
    expect(r.bounds.width).toBe(110);
    expect(r.children.map(c => c.bounds.y)).toEqual([5, 49]);
  });

  it('empty hug container collapses to just its padding', () => {
    const container = node({
      autoLayout: true,
      widthMode: 'hug',
      heightMode: 'hug',
      padding: pad(8, 16, 8, 16),
      children: [],
    });
    const r = calculateLayout(container, PARENT);
    // Figma: an empty auto-layout frame is exactly its padding. (This test asserted the
    // declared size before — contradicting its own name — which is how deleting the last
    // child of a hug frame came to leave a stale box behind.)
    expect(r.bounds.width).toBe(32);    // 16 + 16
    expect(r.bounds.height).toBe(16);   // 8 + 8
  });

  it('a hug frame collapses to its padding when its last child is removed', () => {
    const make = (children: AutoLayoutNode[]) => node({
      autoLayout: true, direction: 'vertical', widthMode: 'hug', heightMode: 'hug',
      padding: pad(10, 10, 10, 10), children,
    });
    const full = calculateLayout(make([node({ width: 100, height: 40 })]), PARENT);
    expect({ w: full.bounds.width, h: full.bounds.height }).toEqual({ w: 120, h: 60 });
    const empty = calculateLayout(make([]), PARENT);
    expect({ w: empty.bounds.width, h: empty.bounds.height }).toEqual({ w: 20, h: 20 });
  });

  it('a plain leaf still reports its declared size as natural', () => {
    // Only auto-layout frames hug to padding; a rect is its own size.
    const leaf = node({ width: 77, height: 55, widthMode: 'hug', heightMode: 'hug' });
    const r = calculateLayout(leaf, PARENT);
    expect({ w: r.bounds.width, h: r.bounds.height }).toEqual({ w: 77, h: 55 });
  });
});

describe('fill container', () => {
  it('fill on both axes expands to parent bounds', () => {
    const container = node({
      autoLayout: true,
      widthMode: 'fill',
      heightMode: 'fill',
      width: 100, height: 50, // intentionally ignored
      children: [leaf(20, 20)],
    });
    const r = calculateLayout(container, PARENT);
    expect(r.bounds.width).toBe(1000);
    expect(r.bounds.height).toBe(800);
  });

  it('fill children share remaining space along the primary axis', () => {
    const container = node({
      autoLayout: true,
      direction: 'horizontal',
      widthMode: 'fixed',
      heightMode: 'fixed',
      width: 400, height: 100,
      spacing: 10,
      padding: pad(0, 20, 0, 20),
      children: [
        leaf(80, 60),                                       // fixed 80
        { width: 0, height: 60, widthMode: 'fill' },       // fill — gets remainder
        { width: 0, height: 60, widthMode: 'fill' },       // fill — gets remainder
      ],
    });
    const r = calculateLayout(container, PARENT);
    // inner main = 400 - 40 = 360; minus fixed(80) and 2 gaps(20) = 260; /2 fills = 130 each
    expect(r.children.map(c => c.bounds.width)).toEqual([80, 130, 130]);
    expect(r.children.map(c => c.bounds.x)).toEqual([20, 110, 250]);
  });

  it('fill child inside hug parent collapses to its declared size', () => {
    const container = node({
      autoLayout: true,
      direction: 'horizontal',
      widthMode: 'hug',
      heightMode: 'hug',
      padding: pad(5, 5, 5, 5),
      spacing: 0,
      children: [
        leaf(40, 20),
        { width: 30, height: 20, widthMode: 'fill' },
      ],
    });
    const r = calculateLayout(container, PARENT);
    // hug width = 5 + 40 + 30 + 5 = 80 (the fill child falls back to its declared 30)
    expect(r.bounds.width).toBe(80);
    expect(r.children[1].bounds.width).toBe(30);
  });
});

describe('fixed container', () => {
  it('keeps explicit width/height unchanged regardless of children', () => {
    const container = node({
      autoLayout: true,
      widthMode: 'fixed',
      heightMode: 'fixed',
      width: 250, height: 120,
      padding: pad(0, 0, 0, 0),
      spacing: 0,
      children: [leaf(999, 999), leaf(50, 50)],
    });
    const r = calculateLayout(container, PARENT);
    expect(r.bounds.width).toBe(250);
    expect(r.bounds.height).toBe(120);
  });
});

describe('nested auto layout', () => {
  it('outer hug measures the inner hug, which in turn measures its leaves', () => {
    const inner = node({
      autoLayout: true,
      direction: 'horizontal',
      widthMode: 'hug',
      heightMode: 'hug',
      spacing: 4,
      padding: pad(2, 2, 2, 2),
      children: [leaf(20, 30), leaf(20, 30)],
    });
    // inner natural: 2 + 20 + 4 + 20 + 2 = 48 × (2+30+2) = 34

    const outer = node({
      autoLayout: true,
      direction: 'vertical',
      widthMode: 'hug',
      heightMode: 'hug',
      spacing: 6,
      padding: pad(10, 10, 10, 10),
      children: [inner, leaf(100, 10)],
    });
    const r = calculateLayout(outer, PARENT);

    // outer width = 10 + max(48, 100) + 10 = 120
    expect(r.bounds.width).toBe(120);
    // outer height = 10 + 34 + 6 + 10 + 10 = 70
    expect(r.bounds.height).toBe(70);

    // inner is placed at padding (10, 10) with width 48, height 34
    expect(r.children[0].bounds).toEqual({ x: 10, y: 10, width: 48, height: 34 });
    // inner's own children placed inside it (absolute coords)
    expect(r.children[0].children[0].bounds.x).toBe(12);   // 10 + 2 padding
    expect(r.children[0].children[1].bounds.x).toBe(36);   // 12 + 20 + 4
  });

  it('nested fill resolves against the placed parent, not the page', () => {
    // outer fixed 500×300, inner fills outer, inner's children divide the inner.
    const inner = node({
      autoLayout: true,
      direction: 'horizontal',
      widthMode: 'fill',
      heightMode: 'fill',
      width: 0, height: 0,
      padding: pad(0, 50, 0, 50),
      spacing: 20,
      children: [
        { width: 0, height: 0, widthMode: 'fill', heightMode: 'fill' },
        { width: 0, height: 0, widthMode: 'fill', heightMode: 'fill' },
      ],
    });
    const outer = node({
      autoLayout: true,
      widthMode: 'fixed',
      heightMode: 'fixed',
      width: 500, height: 300,
      children: [inner],
    });
    const r = calculateLayout(outer, PARENT);

    // inner fills outer → 500×300
    expect(r.children[0].bounds).toEqual({ x: 0, y: 0, width: 500, height: 300 });
    // inner's two fills share inner_width - 100 padding - 20 spacing = 380, half each = 190
    const gc = r.children[0].children.map(c => c.bounds);
    expect(gc[0]).toEqual({ x: 50, y: 0, width: 190, height: 300 });
    expect(gc[1]).toEqual({ x: 260, y: 0, width: 190, height: 300 });
  });
});

describe('spacing changes', () => {
  it('increasing spacing increases hug width and shifts children right (horizontal)', () => {
    const base = node({
      autoLayout: true, direction: 'horizontal',
      widthMode: 'hug', heightMode: 'hug',
      padding: pad(0, 0, 0, 0),
      children: [leaf(10, 10), leaf(10, 10), leaf(10, 10)],
    });
    const spacing0 = calculateLayout({ ...base, spacing: 0 }, PARENT);
    const spacing20 = calculateLayout({ ...base, spacing: 20 }, PARENT);

    expect(spacing0.bounds.width).toBe(30);
    expect(spacing20.bounds.width).toBe(70); // 10 + 20 + 10 + 20 + 10
    expect(spacing0.children.map(c => c.bounds.x)).toEqual([0, 10, 20]);
    expect(spacing20.children.map(c => c.bounds.x)).toEqual([0, 30, 60]);
  });

  it('spacing does not affect cross-axis size or position', () => {
    const r = calculateLayout(node({
      autoLayout: true, direction: 'horizontal',
      widthMode: 'hug', heightMode: 'hug',
      spacing: 50,
      children: [leaf(10, 30), leaf(10, 30)],
    }), PARENT);
    expect(r.bounds.height).toBe(30);
    expect(r.children.map(c => c.bounds.y)).toEqual([0, 0]);
  });
});

describe('padding changes', () => {
  it('padding insets the content box and grows the hug container by exactly that much', () => {
    const base: AutoLayoutNode = {
      width: 0, height: 0,
      autoLayout: true, direction: 'horizontal',
      widthMode: 'hug', heightMode: 'hug',
      spacing: 0,
      children: [leaf(40, 20)],
    };
    const p0 = calculateLayout({ ...base, padding: pad(0, 0, 0, 0) }, PARENT);
    const p10 = calculateLayout({ ...base, padding: pad(10, 10, 10, 10) }, PARENT);

    expect(p0.bounds.width).toBe(40);
    expect(p0.bounds.height).toBe(20);
    expect(p10.bounds.width).toBe(60);   // +10 +10
    expect(p10.bounds.height).toBe(40);  // +10 +10
    expect(p10.children[0].bounds).toEqual({ x: 10, y: 10, width: 40, height: 20 });
  });

  it('asymmetric padding shifts content correctly', () => {
    const r = calculateLayout(node({
      autoLayout: true, direction: 'horizontal',
      widthMode: 'fixed', heightMode: 'fixed',
      width: 200, height: 100,
      padding: pad(5, 0, 0, 35),
      children: [leaf(50, 50)],
    }), PARENT);
    expect(r.children[0].bounds.x).toBe(35); // shifted by padding.left
    expect(r.children[0].bounds.y).toBe(5);  // shifted by padding.top
  });
});

describe('alignment', () => {
  it('center aligns the content block in the leftover space (no fills)', () => {
    const r = calculateLayout(node({
      autoLayout: true, direction: 'horizontal',
      widthMode: 'fixed', heightMode: 'fixed',
      width: 300, height: 50,
      spacing: 0, padding: pad(0, 0, 0, 0),
      justifyContent: 'center',
      children: [leaf(50, 50), leaf(50, 50)], // total 100, slack 200
    }), PARENT);
    expect(r.children[0].bounds.x).toBe(100); // (300-100)/2
    expect(r.children[1].bounds.x).toBe(150);
  });

  it('end aligns to the trailing edge of the content box', () => {
    const r = calculateLayout(node({
      autoLayout: true, direction: 'horizontal',
      widthMode: 'fixed', heightMode: 'fixed',
      width: 200, height: 50, spacing: 0,
      padding: pad(0, 10, 0, 10),
      justifyContent: 'end',
      children: [leaf(50, 50)],
    }), PARENT);
    // inner main = 180; slack = 130; child starts at 10 + 130 = 140
    expect(r.children[0].bounds.x).toBe(140);
  });

  it('space-between distributes remaining space evenly between children', () => {
    const r = calculateLayout(node({
      autoLayout: true, direction: 'horizontal',
      widthMode: 'fixed', heightMode: 'fixed',
      width: 300, height: 50, spacing: 0,
      padding: pad(0, 0, 0, 0),
      justifyContent: 'space-between',
      children: [leaf(50, 50), leaf(50, 50), leaf(50, 50)],
    }), PARENT);
    // total children = 150, slack = 150, between = 75 between 2 gaps
    expect(r.children.map(c => c.bounds.x)).toEqual([0, 125, 250]);
  });

  it('space-around: half-slot leading + full slot between each pair', () => {
    const r = calculateLayout(node({
      autoLayout: true, direction: 'horizontal',
      widthMode: 'fixed', heightMode: 'fixed',
      width: 300, height: 50, spacing: 0,
      padding: pad(0, 0, 0, 0),
      justifyContent: 'space-around',
      children: [leaf(50, 50), leaf(50, 50), leaf(50, 50)],
    }), PARENT);
    // total children = 150, slack = 150, around = 50; leading = 25, between = 50
    // positions: 25, 25 + 50 + 50 = 125, 125 + 50 + 50 = 225
    expect(r.children.map(c => c.bounds.x)).toEqual([25, 125, 225]);
  });

  it('space-evenly: equal slot at the ends and between each pair', () => {
    const r = calculateLayout(node({
      autoLayout: true, direction: 'horizontal',
      widthMode: 'fixed', heightMode: 'fixed',
      width: 300, height: 50, spacing: 0,
      padding: pad(0, 0, 0, 0),
      justifyContent: 'space-evenly',
      children: [leaf(50, 50), leaf(50, 50), leaf(50, 50)],
    }), PARENT);
    // slack = 150, evenly = 150/4 = 37.5; positions = 37.5, 37.5 + 50 + 37.5 = 125,
    // 125 + 50 + 37.5 = 212.5
    expect(r.children.map(c => c.bounds.x)).toEqual([37.5, 125, 212.5]);
  });

  it('configured spacing is preserved as a minimum and added on top of the distribution', () => {
    // spacing: 10 with space-evenly should give leading = (slack - 0)/(n+1) but also push
    // adjacent children apart by spacing on top of the distributed slot.
    const r = calculateLayout(node({
      autoLayout: true, direction: 'horizontal',
      widthMode: 'fixed', heightMode: 'fixed',
      width: 400, height: 50, spacing: 10,
      padding: pad(0, 0, 0, 0),
      justifyContent: 'space-evenly',
      children: [leaf(50, 50), leaf(50, 50), leaf(50, 50)],
    }), PARENT);
    // fixed = 150, gaps (3-1)*10 = 20, slack = 230, evenly slot = 230/4 = 57.5
    // leading = 57.5, between = 10 + 57.5 = 67.5
    // positions: 57.5, 57.5 + 50 + 67.5 = 175, 175 + 50 + 67.5 = 292.5
    expect(r.children.map(c => c.bounds.x)).toEqual([57.5, 175, 292.5]);
  });
});

describe('alignItems', () => {
  it('horizontal: center cross-aligns each child vertically in the content box', () => {
    const r = calculateLayout(node({
      autoLayout: true, direction: 'horizontal',
      widthMode: 'fixed', heightMode: 'fixed',
      width: 300, height: 100, spacing: 0, padding: pad(0, 0, 0, 0),
      alignItems: 'center',
      children: [leaf(30, 30), leaf(30, 50)],
    }), PARENT);
    // 30-tall child centered in 100 → y=35; 50-tall child centered → y=25
    expect(r.children.map(c => c.bounds.y)).toEqual([35, 25]);
  });

  it('vertical: end cross-aligns each child to the right edge', () => {
    const r = calculateLayout(node({
      autoLayout: true, direction: 'vertical',
      widthMode: 'fixed', heightMode: 'fixed',
      width: 200, height: 300, spacing: 0, padding: pad(0, 0, 0, 0),
      alignItems: 'end',
      children: [leaf(40, 50), leaf(80, 50)],
    }), PARENT);
    expect(r.children.map(c => c.bounds.x)).toEqual([160, 120]); // 200-40, 200-80
  });
});

describe('leaf passthrough', () => {
  it('a node without autoLayout keeps its declared box and has no children', () => {
    const r = calculateLayout(node({ width: 80, height: 40, children: [leaf(10, 10)] }), PARENT);
    expect(r.bounds).toEqual({ x: 0, y: 0, width: 80, height: 40 });
    expect(r.children).toEqual([]);
  });
});

// ── Regression: the scenarios reported broken (container grow, nested propagation).
// These prove the pure engine resolves the whole tree in ONE calculateLayout call —
// no fixpoint loop required — so the real fixes were the dual-model + selection work.
describe('regression: grow + nested propagation', () => {
  const hug = (extra: Partial<AutoLayoutNode>) =>
    node({ autoLayout: true, widthMode: 'hug', heightMode: 'hug', padding: pad(0, 0, 0, 0), ...extra });

  it('hug container grows when a child is added', () => {
    const two = hug({ direction: 'horizontal', spacing: 10, children: [leaf(50, 20), leaf(50, 20)] });
    expect(calculateLayout(two, PARENT).bounds.width).toBe(110); // 50 + 10 + 50

    const three = hug({ direction: 'horizontal', spacing: 10, children: [leaf(50, 20), leaf(50, 20), leaf(50, 20)] });
    expect(calculateLayout(three, PARENT).bounds.width).toBe(170); // 50+10+50+10+50
  });

  it('nested hug cascades the inner container size up to the outer (single pass)', () => {
    const inner = hug({ direction: 'vertical', spacing: 0, children: [leaf(30, 10), leaf(50, 10)] });
    // inner natural: width = max(30,50) = 50, height = 10 + 10 = 20
    const outer = hug({ direction: 'horizontal', spacing: 5, children: [leaf(40, 40), inner] });
    const r = calculateLayout(outer, PARENT);
    expect(r.bounds.width).toBe(95);  // 40 + 5 + 50
    expect(r.bounds.height).toBe(40); // max(40, 20)
    expect(r.children[1].bounds.width).toBe(50);
    expect(r.children[1].bounds.height).toBe(20);
  });

  it('deeply nested hug (3 levels) resolves in one pass', () => {
    const l3 = hug({ direction: 'horizontal', spacing: 0, children: [leaf(20, 20), leaf(20, 20)] }); // 40×20
    const l2 = hug({ direction: 'horizontal', spacing: 0, children: [l3] });
    const l1 = hug({ direction: 'horizontal', spacing: 0, children: [l2] });
    const r = calculateLayout(l1, PARENT);
    expect(r.bounds.width).toBe(40);
    expect(r.bounds.height).toBe(20);
  });

  it('fill child inside a hug parent collapses to its declared size', () => {
    const container = hug({
      direction: 'horizontal', spacing: 0,
      children: [{ ...leaf(30, 20), widthMode: 'fill' }],
    });
    expect(calculateLayout(container, PARENT).bounds.width).toBe(30);
  });
});

describe('wrap', () => {
  it('breaks to a new row when items exceed the fixed inner width', () => {
    const c = node({
      autoLayout: true, direction: 'wrap',
      widthMode: 'fixed', heightMode: 'hug',
      width: 100, spacing: 10, padding: pad(0, 0, 0, 0),
      children: [leaf(40, 20), leaf(40, 20), leaf(40, 20)],
    });
    const r = calculateLayout(c, PARENT);
    // row1: x0, x50 (both fit in 100); item3 wraps to row2 at y=30 (20 + 10 gap)
    expect(r.children.map(ch => ch.bounds.x)).toEqual([0, 50, 0]);
    expect(r.children.map(ch => ch.bounds.y)).toEqual([0, 0, 30]);
    // hug height = 2 rows: 20 + 10 + 20 = 50
    expect(r.bounds.height).toBe(50);
  });

  it('with hug width does not wrap (single row, like horizontal)', () => {
    const c = node({
      autoLayout: true, direction: 'wrap',
      widthMode: 'hug', heightMode: 'hug',
      spacing: 10, padding: pad(0, 0, 0, 0),
      children: [leaf(40, 20), leaf(40, 20), leaf(40, 20)],
    });
    const r = calculateLayout(c, PARENT);
    expect(r.bounds.width).toBe(140);  // 40*3 + 10*2
    expect(r.bounds.height).toBe(20);
    expect(r.children.map(ch => ch.bounds.x)).toEqual([0, 50, 100]);
  });
});

describe('reversed (via applyAutoLayoutToPage)', () => {
  it('lays children in reverse visual order', () => {
    const c = makeDefaultShape({
      id: 'c', type: 'frame', name: 'AL', frameId: 'c', parentId: null,
      x: 100, y: 100, width: 0, height: 0, childIds: ['a', 'b'],
      autoLayout: { direction: 'horizontal', reversed: true, spacing: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 }, justifyContent: 'start', alignItems: 'start' },
      widthMode: 'hug', heightMode: 'hug',
    });
    const a = makeDefaultShape({ id: 'a', type: 'rect', name: 'a', frameId: 'c', parentId: 'c', x: 100, y: 100, width: 40, height: 20 });
    const b = makeDefaultShape({ id: 'b', type: 'rect', name: 'b', frameId: 'c', parentId: 'c', x: 140, y: 100, width: 60, height: 20 });
    const page: Page = { id: 'p', name: 'P', background: '#fff', childIds: ['c'], objects: { c, a, b } };

    applyAutoLayoutToPage(page);
    // reversed → b (last) is placed first at the container origin, a after it
    expect(page.objects.b.x).toBe(100);
    expect(page.objects.a.x).toBe(160); // 100 + b.width(60)
  });
});

describe('negative gap (overlap)', () => {
  it('places children overlapping and shrinks a hug container', () => {
    const c = node({
      autoLayout: true, direction: 'horizontal', widthMode: 'hug', heightMode: 'hug',
      spacing: -10, padding: pad(0, 0, 0, 0),
      children: [leaf(40, 20), leaf(40, 20)],
    });
    const r = calculateLayout(c, PARENT);
    expect(r.bounds.width).toBe(70);                 // 40 + 40 + (-10)
    expect(r.children.map(ch => ch.bounds.x)).toEqual([0, 30]); // second overlaps first by 10
  });
});

describe('min/max constraints', () => {
  it('clamps a hug container to maxWidth', () => {
    const c = node({
      autoLayout: true, direction: 'horizontal', widthMode: 'hug', heightMode: 'hug',
      spacing: 0, padding: pad(0, 0, 0, 0), maxWidth: 100,
      children: [leaf(80, 20), leaf(80, 20)],   // natural 160
    });
    expect(calculateLayout(c, PARENT).bounds.width).toBe(100);
  });

  it('clamps a fill child to maxWidth so it does not consume all leftover', () => {
    const c = node({
      autoLayout: true, direction: 'horizontal', widthMode: 'fixed', heightMode: 'fixed',
      width: 500, height: 100, spacing: 0, padding: pad(0, 0, 0, 0),
      children: [{ ...leaf(0, 40), widthMode: 'fill', maxWidth: 120 }],
    });
    expect(calculateLayout(c, PARENT).children[0].bounds.width).toBe(120);
  });

  it('clamps a fill child up to minWidth', () => {
    const c = node({
      autoLayout: true, direction: 'horizontal', widthMode: 'fixed', heightMode: 'fixed',
      width: 50, height: 100, spacing: 0, padding: pad(0, 0, 0, 0),
      children: [{ ...leaf(0, 40), widthMode: 'fill', minWidth: 200 }],
    });
    expect(calculateLayout(c, PARENT).children[0].bounds.width).toBe(200);
  });
});

describe('wrap alignment', () => {
  it('centres items on the main axis within each row (justifyContent center)', () => {
    const c = node({
      autoLayout: true, direction: 'wrap', widthMode: 'fixed', heightMode: 'hug',
      width: 100, height: 0, spacing: 0, padding: pad(0, 0, 0, 0),
      justifyContent: 'center', alignItems: 'start',
      children: [leaf(40, 20)],   // one 40-wide item in a 100-wide row → slack 60 → leading 30
    });
    expect(calculateLayout(c, PARENT).children[0].bounds.x).toBe(30);
  });

  it('aligns items to the bottom of their row (alignItems end)', () => {
    const c = node({
      autoLayout: true, direction: 'wrap', widthMode: 'fixed', heightMode: 'hug',
      width: 200, height: 0, spacing: 0, padding: pad(0, 0, 0, 0),
      justifyContent: 'start', alignItems: 'end',
      children: [leaf(40, 40), leaf(40, 20)],   // row height 40; second item (h20) drops to y=20
    });
    expect(calculateLayout(c, PARENT).children.map(ch => ch.bounds.y)).toEqual([0, 20]);
  });
});

describe('grid', () => {
  it('flows children row-major into equal columns; keeps their own box top-left', () => {
    const c = node({
      autoLayout: true, direction: 'grid', columns: 2, widthMode: 'fixed', heightMode: 'fixed',
      width: 200, height: 200, spacing: 0, padding: pad(0, 0, 0, 0),
      children: [leaf(40, 20), leaf(40, 20), leaf(40, 20), leaf(40, 20)],
    });
    const r = calculateLayout(c, PARENT);
    // colW = 200/2 = 100; row height 20
    expect(r.children.map(ch => ch.bounds.x)).toEqual([0, 100, 0, 100]);
    expect(r.children.map(ch => ch.bounds.y)).toEqual([0, 0, 20, 20]);
    expect(r.children.map(ch => ch.bounds.width)).toEqual([40, 40, 40, 40]); // not fill → own width
  });

  it('fill child stretches to the column width', () => {
    const c = node({
      autoLayout: true, direction: 'grid', columns: 2, widthMode: 'fixed', heightMode: 'fixed',
      width: 200, height: 200, spacing: 0, padding: pad(0, 0, 0, 0),
      children: [{ ...leaf(40, 20), widthMode: 'fill' }, leaf(40, 20)],
    });
    expect(calculateLayout(c, PARENT).children[0].bounds.width).toBe(100);
  });

  it('hug height = sum of row heights (2 rows of 20)', () => {
    const c = node({
      autoLayout: true, direction: 'grid', columns: 2, widthMode: 'fixed', heightMode: 'hug',
      width: 200, height: 0, spacing: 0, padding: pad(0, 0, 0, 0),
      children: [leaf(40, 20), leaf(40, 20), leaf(40, 20)],   // 3 items / 2 cols → 2 rows
    });
    expect(calculateLayout(c, PARENT).bounds.height).toBe(40);
  });

  it('respects column + row gap (spacing) on both axes', () => {
    const c = node({
      autoLayout: true, direction: 'grid', columns: 2, widthMode: 'fixed', heightMode: 'fixed',
      width: 210, height: 200, spacing: 10, padding: pad(0, 0, 0, 0),
      children: [leaf(40, 20), leaf(40, 20), leaf(40, 20), leaf(40, 20)],
    });
    const r = calculateLayout(c, PARENT);
    // colW = (210 - 10)/2 = 100; second column starts at 100 + 10 = 110; second row at 20 + 10 = 30
    expect(r.children.map(ch => ch.bounds.x)).toEqual([0, 110, 0, 110]);
    expect(r.children.map(ch => ch.bounds.y)).toEqual([0, 0, 30, 30]);
  });
});

describe('wrap alignContent (row distribution)', () => {
  const twoRows = (alignContent: 'start' | 'center' | 'end' | 'space-between'): AutoLayoutNode => node({
    autoLayout: true, direction: 'wrap', widthMode: 'fixed', heightMode: 'fixed',
    width: 100, height: 100, spacing: 0, padding: pad(0, 0, 0, 0), alignContent,
    // three 40-wide × 20-tall items in a 100-wide container → row1=[i1,i2], row2=[i3].
    // Two rows of height 20 → content 40, container 100 → cross slack 60.
    children: [leaf(40, 20), leaf(40, 20), leaf(40, 20)],
  });
  it('start: rows packed at the top', () => {
    expect(calculateLayout(twoRows('start'), PARENT).children.map(c => c.bounds.y)).toEqual([0, 0, 20]);
  });
  it('center: rows centred (slack 60 → +30)', () => {
    expect(calculateLayout(twoRows('center'), PARENT).children.map(c => c.bounds.y)).toEqual([30, 30, 50]);
  });
  it('end: rows pushed to the bottom (slack 60)', () => {
    expect(calculateLayout(twoRows('end'), PARENT).children.map(c => c.bounds.y)).toEqual([60, 60, 80]);
  });
});

describe('stroke included in layout', () => {
  const withStroke = (strokeInLayout: boolean): AutoLayoutNode => node({
    autoLayout: true, direction: 'horizontal', widthMode: 'hug', heightMode: 'hug',
    spacing: 0, padding: pad(0, 0, 0, 0), strokeInLayout,
    children: [
      { ...leaf(40, 40), strokeExtent: 8 },   // e.g. 4px outer stroke → 8 total
      leaf(40, 40),
    ],
  });
  it('off (default): stroke ignored — siblings touch, hug = 80', () => {
    const r = calculateLayout(withStroke(false), PARENT);
    expect(r.bounds.width).toBe(80);
    expect(r.children.map(c => c.bounds.x)).toEqual([0, 40]);
  });
  it('on: stroke reserves space — second child pushed by 8, hug = 88', () => {
    const r = calculateLayout(withStroke(true), PARENT);
    expect(r.bounds.width).toBe(88);            // 40 + 8(stroke) + 40
    // geometric box centred in its occupancy → first child offset by half-ext (4)
    expect(r.children.map(c => c.bounds.x)).toEqual([4, 48]);
  });
});

describe('rotated children use their AABB footprint (via applyAutoLayoutToPage)', () => {
  const alFrame = (childIds: string[]) => makeDefaultShape({
    id: 'c', type: 'frame', name: 'AL', frameId: 'c', parentId: null,
    x: 0, y: 0, width: 0, height: 0, childIds,
    autoLayout: { direction: 'horizontal', spacing: 10,
      padding: { top: 0, right: 0, bottom: 0, left: 0 }, justifyContent: 'start', alignItems: 'start' },
    widthMode: 'hug', heightMode: 'hug',
  });

  it('90°-rotated child contributes swapped dims; siblings do not overlap', () => {
    const c = alFrame(['a', 'b']);
    // a: 100×40 rotated 90° → AABB 40×100
    const a = makeDefaultShape({ id: 'a', type: 'rect', name: 'a', frameId: 'c', parentId: 'c', x: 0, y: 0, width: 100, height: 40, rotation: 90 });
    const b = makeDefaultShape({ id: 'b', type: 'rect', name: 'b', frameId: 'c', parentId: 'c', x: 0, y: 0, width: 50, height: 50 });
    const page: Page = { id: 'p', name: 'P', background: '#fff', childIds: ['c'], objects: { c, a, b } };

    applyAutoLayoutToPage(page);
    // hug: width = 40 (AABB) + 10 + 50 = 100; height = max(100, 50) = 100
    expect(page.objects.c.width).toBe(100);
    expect(page.objects.c.height).toBe(100);
    // a keeps its own size + rotation; centred in its 40×100 slot at (0,0)
    expect(page.objects.a.width).toBe(100);
    expect(page.objects.a.height).toBe(40);
    expect(page.objects.a.rotation).toBe(90);
    expect(page.objects.a.x).toBe(Math.round(0 + 40 / 2 - 100 / 2));  // -30 (AABB centred)
    expect(page.objects.a.y).toBe(Math.round(0 + 100 / 2 - 40 / 2));  // 30
    // b starts after a's AABB + spacing: 40 + 10 = 50
    expect(page.objects.b.x).toBe(50);
  });

  it('45°-rotated square: AABB = side·√2 pushes the sibling out', () => {
    const c = alFrame(['a', 'b']);
    const a = makeDefaultShape({ id: 'a', type: 'rect', name: 'a', frameId: 'c', parentId: 'c', x: 0, y: 0, width: 100, height: 100, rotation: 45 });
    const b = makeDefaultShape({ id: 'b', type: 'rect', name: 'b', frameId: 'c', parentId: 'c', x: 0, y: 0, width: 50, height: 50 });
    const page: Page = { id: 'p', name: 'P', background: '#fff', childIds: ['c'], objects: { c, a, b } };

    applyAutoLayoutToPage(page);
    const aabb = Math.round(100 * Math.SQRT2);   // ≈ 141
    // b sits after the AABB + spacing, so the rotated square never overlaps it
    expect(page.objects.b.x).toBe(aabb + 10);
    expect(page.objects.c.width).toBe(aabb + 10 + 50);
    expect(page.objects.c.height).toBe(aabb);
  });
});

describe('rotated AL container (flat model: children carry the same rotation)', () => {
  it('children with rel-rotation 0 keep exact footprints; placements rotate about the container centre; rotation is never written', () => {
    const c = makeDefaultShape({
      id: 'c', type: 'frame', name: 'AL', frameId: 'c', parentId: null,
      x: 0, y: 0, width: 0, height: 0, rotation: 90, childIds: ['a', 'b'],
      autoLayout: { direction: 'horizontal', spacing: 10,
        padding: { top: 0, right: 0, bottom: 0, left: 0 }, justifyContent: 'start', alignItems: 'start' },
      widthMode: 'hug', heightMode: 'hug',
    });
    // Cascade state: children rotated WITH the container (rotation 90 each).
    const a = makeDefaultShape({ id: 'a', type: 'rect', name: 'a', frameId: 'c', parentId: 'c', x: 0, y: 0, width: 40, height: 20, rotation: 90 });
    const b = makeDefaultShape({ id: 'b', type: 'rect', name: 'b', frameId: 'c', parentId: 'c', x: 0, y: 0, width: 60, height: 20, rotation: 90 });
    const page: Page = { id: 'p', name: 'P', background: '#fff', childIds: ['c'], objects: { c, a, b } };

    applyAutoLayoutToPage(page);

    // rel = 90 − 90 = 0 → EXACT footprints (no AABB): local slots a(0,0,40,20), b(50,0,60,20)
    // → hug 110×20 (container box stays unrotated dims).
    expect(page.objects.c.width).toBe(110);
    expect(page.objects.c.height).toBe(20);
    // Placements rotate about the container centre (55,10) by 90°:
    // a: local centre (20,10) → (55,−25) → x = 55−20 = 35, y = −25−10 = −35
    expect(page.objects.a.x).toBe(35);
    expect(page.objects.a.y).toBe(-35);
    // b: local centre (80,10) → (55,35) → x = 55−30 = 25, y = 35−10 = 25
    expect(page.objects.b.x).toBe(25);
    expect(page.objects.b.y).toBe(25);
    // The engine must NEVER write rotation.
    expect(page.objects.a.rotation).toBe(90);
    expect(page.objects.b.rotation).toBe(90);
    expect(page.objects.c.rotation).toBe(90);
    // Sizes untouched (rel 0 slots are exact).
    expect(page.objects.a.width).toBe(40);
    expect(page.objects.a.height).toBe(20);
  });
});

describe('absolute-positioned children', () => {
  it('excludes absolute children from flow and from hug measurement', () => {
    const c = makeDefaultShape({
      id: 'c', type: 'frame', name: 'AL', frameId: 'c', parentId: null,
      x: 0, y: 0, width: 0, height: 0, childIds: ['flow', 'abs'],
      autoLayout: { direction: 'horizontal', spacing: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 }, justifyContent: 'start', alignItems: 'start' },
      widthMode: 'hug', heightMode: 'hug',
    });
    const flow = makeDefaultShape({ id: 'flow', type: 'rect', name: 'flow', frameId: 'c', parentId: 'c', x: 0, y: 0, width: 40, height: 30 });
    const abs = makeDefaultShape({ id: 'abs', type: 'rect', name: 'abs', frameId: 'c', parentId: 'c', x: 999, y: 999, width: 500, height: 500, layoutPositioning: 'absolute' });
    const page: Page = { id: 'p', name: 'P', background: '#fff', childIds: ['c'], objects: { c, flow, abs } };

    applyAutoLayoutToPage(page);
    // hug ignores the absolute child → container is just the flow child
    expect(page.objects.c.width).toBe(40);
    expect(page.objects.c.height).toBe(30);
    // absolute child keeps its manual position (not placed into the flow)
    expect(page.objects.abs.x).toBe(999);
    expect(page.objects.abs.y).toBe(999);
  });
});

// ── Width-dependent height (wrapped text) ────────────────────────────────────
// A text layer set to "fill width / hug height" must re-wrap and grow as its container
// resizes. Without this the card body kept its old height and overflowed the card.

describe('width-dependent height', () => {
  // Stand-in for canvas text measurement: 10px per character, 20px per line, greedy wrap.
  const measure = (chars: number) => (width: number) => {
    const perLine = Math.max(1, Math.floor(width / 10));
    return Math.ceil(chars / perLine) * 20;
  };

  it('re-wraps a fill-width child inside a vertical hug container', () => {
    const body: AutoLayoutNode = {
      id: 'body', width: 100, height: 20,
      widthMode: 'fill', heightMode: 'hug',
      measureHeight: measure(60),           // 60 chars
    };
    const card: AutoLayoutNode = {
      id: 'card', width: 344, height: 0,
      autoLayout: true, direction: 'vertical', spacing: 0,
      padding: { top: 24, right: 24, bottom: 24, left: 24 },
      widthMode: 'fixed', heightMode: 'hug',
      children: [body],
    };
    // Inner width 296 → 29 chars/line → 3 lines → 60px + 48px padding.
    const wide = calculateLayout(card, { x: 0, y: 0, width: 344, height: 0 });
    expect(wide.bounds.height).toBe(60 + 48);
    expect(wide.children[0].bounds.width).toBe(296);
    expect(wide.children[0].bounds.height).toBe(60);

    // Narrow it: inner width 192 → 19 chars/line → 4 lines → 80px.
    const narrow = calculateLayout({ ...card, width: 240 }, { x: 0, y: 0, width: 240, height: 0 });
    expect(narrow.children[0].bounds.width).toBe(192);
    expect(narrow.children[0].bounds.height).toBe(80);
    expect(narrow.bounds.height).toBe(80 + 48);
  });

  it('re-wraps a fill-width child inside a horizontal container', () => {
    const caption: AutoLayoutNode = {
      id: 'cap', width: 50, height: 20,
      widthMode: 'fill', heightMode: 'hug', measureHeight: measure(40),
    };
    const icon: AutoLayoutNode = { id: 'icon', width: 40, height: 40, widthMode: 'fixed', heightMode: 'fixed' };
    const row: AutoLayoutNode = {
      id: 'row', width: 240, height: 0,
      autoLayout: true, direction: 'horizontal', spacing: 0,
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
      widthMode: 'fixed', heightMode: 'hug',
      children: [icon, caption],
    };
    // Caption fills 240 - 40 = 200 → 20 chars/line → 2 lines → 40px. Row hugs to 40.
    const r = calculateLayout(row, { x: 0, y: 0, width: 240, height: 0 });
    expect(r.children[1].bounds.width).toBe(200);
    expect(r.children[1].bounds.height).toBe(40);
    expect(r.bounds.height).toBe(40);
  });

  it('respects maxHeight when the measured text is taller', () => {
    const body: AutoLayoutNode = {
      id: 'body', width: 100, height: 20,
      widthMode: 'fill', heightMode: 'hug', maxHeight: 40, measureHeight: measure(200),
    };
    const box: AutoLayoutNode = {
      id: 'box', width: 100, height: 0,
      autoLayout: true, direction: 'vertical', spacing: 0,
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
      widthMode: 'fixed', heightMode: 'hug', children: [body],
    };
    const r = calculateLayout(box, { x: 0, y: 0, width: 100, height: 0 });
    expect(r.children[0].bounds.height).toBe(40);
    expect(r.bounds.height).toBe(40);
  });

  it('leaves nodes without a measurer on their declared height', () => {
    const plain: AutoLayoutNode = { id: 'p', width: 100, height: 33, widthMode: 'fill', heightMode: 'hug' };
    const box: AutoLayoutNode = {
      id: 'box', width: 200, height: 0,
      autoLayout: true, direction: 'vertical', spacing: 0,
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
      widthMode: 'fixed', heightMode: 'hug', children: [plain],
    };
    expect(calculateLayout(box, { x: 0, y: 0, width: 200, height: 0 }).bounds.height).toBe(33);
  });
});

// ── Deeper sweep ──────────────────────────────────────────────────────────────
// Cases a designer hits constantly that the suite didn't pin down: hidden children,
// "Auto" spacing, justify with fills present, ragged grids, oversized wrap items,
// fill-inside-fill, and — most importantly — that laying out twice changes nothing.

const H = (children: AutoLayoutNode[], extra: Partial<AutoLayoutNode> = {}): AutoLayoutNode => node({
  autoLayout: true, direction: 'horizontal', spacing: 0,
  padding: pad(0, 0, 0, 0), justifyContent: 'start', alignItems: 'start',
  widthMode: 'fixed', heightMode: 'fixed', children, ...extra,
});
const V = (children: AutoLayoutNode[], extra: Partial<AutoLayoutNode> = {}): AutoLayoutNode =>
  H(children, { direction: 'vertical', ...extra });

describe('hidden children', () => {
  // The Shape→Node adapter filters hidden children out, so hiding a nav on the mobile
  // breakpoint must not leave a gap where it used to be.
  const page = (): Page => {
    const bar = makeDefaultShape({ id: 'bar', type: 'frame', name: 'Bar', frameId: 'bar',
      x: 0, y: 0, width: 300, height: 50, selrect: { x: 0, y: 0, width: 300, height: 50 },
      childIds: ['a', 'ghost', 'b'], widthMode: 'hug', heightMode: 'hug',
      autoLayout: { direction: 'horizontal', spacing: 10, padding: pad(0, 0, 0, 0), justifyContent: 'start', alignItems: 'start' } });
    const a = makeDefaultShape({ id: 'a', type: 'rect', name: 'A', frameId: 'bar', parentId: 'bar', x: 0, y: 0, width: 40, height: 20, selrect: { x: 0, y: 0, width: 40, height: 20 } });
    const ghost = makeDefaultShape({ id: 'ghost', type: 'rect', name: 'G', frameId: 'bar', parentId: 'bar', x: 0, y: 0, width: 100, height: 20, hidden: true, selrect: { x: 0, y: 0, width: 100, height: 20 } });
    const b = makeDefaultShape({ id: 'b', type: 'rect', name: 'B', frameId: 'bar', parentId: 'bar', x: 0, y: 0, width: 40, height: 20, selrect: { x: 0, y: 0, width: 40, height: 20 } });
    return { id: 'p', name: 'P', background: '#fff', childIds: ['bar'], objects: { bar, a, ghost, b } };
  };

  it('leaves no gap and is excluded from hug measurement', () => {
    const p = page();
    applyAutoLayoutToPage(p);
    expect(p.objects['bar'].width).toBe(40 + 10 + 40);   // not 190
    expect(p.objects['a'].x).toBe(0);
    expect(p.objects['b'].x).toBe(50);                   // straight after A + one gap
  });

  it('rejoins the flow when unhidden', () => {
    const p = page();
    applyAutoLayoutToPage(p);
    p.objects['ghost'].hidden = false;
    applyAutoLayoutToPage(p);
    expect(p.objects['bar'].width).toBe(40 + 10 + 100 + 10 + 40);
    expect(p.objects['b'].x).toBe(160);
  });
});

describe('spacing "Auto" (undefined)', () => {
  it('counts as zero rather than NaN-ing the layout', () => {
    const c = H([leaf(40, 20), leaf(40, 20)], { spacing: undefined, widthMode: 'hug', heightMode: 'hug' });
    const r = calculateLayout(c, PARENT);
    expect(r.bounds.width).toBe(80);
    expect(r.children[1].bounds.x).toBe(40);
  });

  it('still honours space-between when the gap is Auto', () => {
    const c = H([leaf(40, 20), leaf(40, 20)], { spacing: undefined, width: 200, justifyContent: 'space-between' });
    const r = calculateLayout(c, PARENT);
    expect(r.children[0].bounds.x).toBe(0);
    expect(r.children[1].bounds.x).toBe(160);
  });
});

describe('justifyContent with fill children present', () => {
  // A fill child eats every pixel of slack, so there is nothing left to distribute. The
  // engine must fall back to start rather than double-counting the space.
  it('space-between degrades to start when a fill child is present', () => {
    const c = H([leaf(40, 20), node({ width: 10, height: 20, widthMode: 'fill' }), leaf(40, 20)],
      { width: 300, justifyContent: 'space-between', spacing: 10 });
    const r = calculateLayout(c, PARENT);
    expect(r.children[0].bounds.x).toBe(0);
    expect(r.children[1].bounds.width).toBe(300 - 40 - 40 - 20);  // 200
    expect(r.children[1].bounds.x).toBe(50);
    expect(r.children[2].bounds.x).toBe(260);
  });

  it('two fill children split the remainder equally', () => {
    const c = H([node({ width: 0, height: 20, widthMode: 'fill' }), node({ width: 0, height: 20, widthMode: 'fill' })],
      { width: 210, spacing: 10 });
    const r = calculateLayout(c, PARENT);
    expect(r.children[0].bounds.width).toBe(100);
    expect(r.children[1].bounds.width).toBe(100);
    expect(r.children[1].bounds.x).toBe(110);
  });
});

describe('single and empty containers', () => {
  it('centres a lone child on both axes', () => {
    const c = H([leaf(40, 20)], { width: 200, height: 100, justifyContent: 'center', alignItems: 'center' });
    const r = calculateLayout(c, PARENT);
    expect(r.children[0].bounds.x).toBe(80);
    expect(r.children[0].bounds.y).toBe(40);
  });

  it('an empty container with justify/align set does not crash and keeps its box', () => {
    const c = H([], { width: 200, height: 100, justifyContent: 'space-evenly', alignItems: 'center' });
    const r = calculateLayout(c, PARENT);
    expect(r.bounds.width).toBe(200);
    expect(r.children).toEqual([]);
  });
});

describe('fill inside fill', () => {
  it('resolves against the placed grandparent, not the declared box', () => {
    const inner = H([node({ width: 0, height: 0, widthMode: 'fill', heightMode: 'fill', id: 'leaf' })],
      { widthMode: 'fill', heightMode: 'fill', width: 10, height: 10, id: 'inner' });
    const outer = H([inner], { width: 400, height: 200, padding: pad(20, 20, 20, 20) });
    const r = calculateLayout(outer, PARENT);
    expect(r.children[0].bounds.width).toBe(360);
    expect(r.children[0].bounds.height).toBe(160);
    expect(r.children[0].children[0].bounds.width).toBe(360);
    expect(r.children[0].children[0].bounds.height).toBe(160);
  });
});

describe('grid edge cases', () => {
  it('handles a ragged last row', () => {
    const c = node({
      autoLayout: true, direction: 'grid', columns: 3, spacing: 10,
      padding: pad(0, 0, 0, 0), justifyContent: 'start', alignItems: 'start',
      width: 320, widthMode: 'fixed', heightMode: 'hug',
      children: [leaf(0, 30), leaf(0, 30), leaf(0, 30), leaf(0, 40)].map(n => ({ ...n, widthMode: 'fill' as const })),
    });
    const r = calculateLayout(c, PARENT);
    const colW = (320 - 20) / 3;
    expect(r.children[3].bounds.x).toBe(0);            // wraps to the next row
    expect(r.children[3].bounds.y).toBe(40);           // after a 30-tall row + 10 gap
    expect(r.children[0].bounds.width).toBeCloseTo(colW, 5);
    expect(r.bounds.height).toBe(30 + 10 + 40);
  });

  it('a single column behaves like a vertical stack', () => {
    const c = node({
      autoLayout: true, direction: 'grid', columns: 1, spacing: 8,
      padding: pad(0, 0, 0, 0), justifyContent: 'start', alignItems: 'start',
      width: 100, widthMode: 'fixed', heightMode: 'hug',
      children: [leaf(50, 20), leaf(50, 30)],
    });
    const r = calculateLayout(c, PARENT);
    expect(r.children[1].bounds.y).toBe(28);
    expect(r.bounds.height).toBe(58);
  });

  it('clamps a nonsense column count instead of dividing by zero', () => {
    const c = node({
      autoLayout: true, direction: 'grid', columns: 0, spacing: 0,
      padding: pad(0, 0, 0, 0), justifyContent: 'start', alignItems: 'start',
      width: 100, widthMode: 'fixed', heightMode: 'hug',
      children: [leaf(50, 20), leaf(50, 20)],
    });
    const r = calculateLayout(c, PARENT);
    expect(Number.isFinite(r.children[0].bounds.width)).toBe(true);
    expect(r.children[1].bounds.y).toBe(20);           // fell back to one column
  });
});

describe('wrap edge cases', () => {
  it('an item wider than the container still gets its own row (no infinite loop)', () => {
    const c = node({
      autoLayout: true, direction: 'wrap', spacing: 0,
      padding: pad(0, 0, 0, 0), justifyContent: 'start', alignItems: 'start',
      width: 100, widthMode: 'fixed', heightMode: 'hug',
      children: [leaf(60, 20), leaf(300, 20), leaf(60, 20)],
    });
    const r = calculateLayout(c, PARENT);
    expect(r.children.map(ch => ch.bounds.y)).toEqual([0, 20, 40]);
    expect(r.bounds.height).toBe(60);
  });

  it('rows grow to their own tallest item', () => {
    const c = node({
      autoLayout: true, direction: 'wrap', spacing: 0,
      padding: pad(0, 0, 0, 0), justifyContent: 'start', alignItems: 'start',
      width: 100, widthMode: 'fixed', heightMode: 'hug',
      children: [leaf(60, 20), leaf(60, 50), leaf(60, 10)],
    });
    const r = calculateLayout(c, PARENT);
    expect(r.children[1].bounds.y).toBe(20);           // row 2 starts after row 1's 20
    expect(r.children[2].bounds.y).toBe(70);           // row 3 after row 2's 50
    expect(r.bounds.height).toBe(80);
  });
});

describe('container min/max on both axes', () => {
  it('clamps a hug container up to minHeight and down to maxHeight', () => {
    const tall = V([leaf(40, 500)], { heightMode: 'hug', maxHeight: 200, widthMode: 'hug' });
    expect(calculateLayout(tall, PARENT).bounds.height).toBe(200);
    const short = V([leaf(40, 10)], { heightMode: 'hug', minHeight: 90, widthMode: 'hug' });
    expect(calculateLayout(short, PARENT).bounds.height).toBe(90);
  });
});

describe('layout is idempotent', () => {
  // The single most important invariant: opening a file, or any repaint that re-runs the
  // layout, must not drift the design. Fractional slack from space-between is the classic
  // way rounding accumulates.
  const build = (): Page => {
    const root = makeDefaultShape({ id: 'root', type: 'frame', name: 'Root', frameId: 'root',
      x: 0, y: 0, width: 977, height: 100, selrect: { x: 0, y: 0, width: 977, height: 100 },
      childIds: ['a', 'b', 'c'], widthMode: 'fixed', heightMode: 'hug',
      autoLayout: { direction: 'horizontal', spacing: 7, padding: pad(11, 13, 11, 13), justifyContent: 'space-between', alignItems: 'center' } });
    const mk = (id: string, w: number, h: number) => makeDefaultShape({
      id, type: 'rect', name: id, frameId: 'root', parentId: 'root',
      x: 0, y: 0, width: w, height: h, selrect: { x: 0, y: 0, width: w, height: h } });
    const objects = { root, a: mk('a', 101, 23), b: mk('b', 57, 41), c: mk('c', 199, 17) };
    return { id: 'p', name: 'P', background: '#fff', childIds: ['root'], objects };
  };

  it('settles in one pass and never moves again', () => {
    const p = build();
    expect(applyAutoLayoutToPage(p)).toBe(true);        // first pass changes things
    const snap = () => Object.values(p.objects).map(s => `${s.id}:${s.x},${s.y},${s.width}x${s.height}`).join('|');
    const settled = snap();
    for (let i = 0; i < 5; i++) {
      expect(applyAutoLayoutToPage(p)).toBe(false);     // and reports "nothing changed"
      expect(snap()).toBe(settled);
    }
  });

  it('stays settled with fractional space-around slack', () => {
    const p = build();
    p.objects['root'].autoLayout!.justifyContent = 'space-around';
    applyAutoLayoutToPage(p);
    const settled = Object.values(p.objects).map(s => `${s.x},${s.y}`).join('|');
    applyAutoLayoutToPage(p);
    expect(Object.values(p.objects).map(s => `${s.x},${s.y}`).join('|')).toBe(settled);
  });

  it('stays settled through a nested hug chain', () => {
    const p = build();
    // Wrap 'b' in its own hug container, nested two deep.
    const midd = makeDefaultShape({ id: 'mid', type: 'frame', name: 'Mid', frameId: 'mid', parentId: 'root',
      x: 0, y: 0, width: 10, height: 10, selrect: { x: 0, y: 0, width: 10, height: 10 },
      childIds: ['b'], widthMode: 'hug', heightMode: 'hug',
      autoLayout: { direction: 'vertical', spacing: 5, padding: pad(3, 3, 3, 3), justifyContent: 'start', alignItems: 'center' } });
    p.objects['mid'] = midd;
    p.objects['b'].parentId = 'mid';
    p.objects['root'].childIds = ['a', 'mid', 'c'];
    applyAutoLayoutToPage(p);
    const settled = Object.values(p.objects).map(s => `${s.id}:${s.x},${s.y},${s.width}x${s.height}`).join('|');
    for (let i = 0; i < 3; i++) applyAutoLayoutToPage(p);
    expect(Object.values(p.objects).map(s => `${s.id}:${s.x},${s.y},${s.width}x${s.height}`).join('|')).toBe(settled);
    expect(p.objects['mid'].width).toBe(57 + 6);        // hug = child + padding
  });
});

describe('reversed combined with distribution', () => {
  it('reverses the visual order while space-between still pins the ends', () => {
    const p: Page = (() => {
      const root = makeDefaultShape({ id: 'root', type: 'frame', name: 'Root', frameId: 'root',
        x: 0, y: 0, width: 300, height: 50, selrect: { x: 0, y: 0, width: 300, height: 50 },
        childIds: ['a', 'b'], widthMode: 'fixed', heightMode: 'fixed',
        autoLayout: { direction: 'horizontal', spacing: 0, reversed: true, padding: pad(0, 0, 0, 0), justifyContent: 'space-between', alignItems: 'start' } });
      const mk = (id: string) => makeDefaultShape({ id, type: 'rect', name: id, frameId: 'root', parentId: 'root', x: 0, y: 0, width: 50, height: 20, selrect: { x: 0, y: 0, width: 50, height: 20 } });
      return { id: 'p', name: 'P', background: '#fff', childIds: ['root'], objects: { root, a: mk('a'), b: mk('b') } };
    })();
    applyAutoLayoutToPage(p);
    expect(p.objects['b'].x).toBe(0);     // second in childIds renders first
    expect(p.objects['a'].x).toBe(250);
  });
});

// ── Placing a container carries its contents ─────────────────────────────────
// Coordinates in this model are absolute, so moving a child container is only half the job:
// its descendants have to travel with it. Containers that run their own auto layout are the
// exception — the engine places those children itself from the new origin.
describe('applyAutoLayoutToPage — subtree carry', () => {
  const kid = (id: string, x: number, y: number, w: number, h: number, parentId: string | null, extra = {}) =>
    makeDefaultShape({ id, type: 'rect', name: id, frameId: 'row', parentId, x, y, width: w, height: h,
      selrect: { x, y, width: w, height: h }, ...extra } as never);

  function rowWith(inner: ReturnType<typeof makeDefaultShape>[], innerRootId: string): Page {
    const row = makeDefaultShape({ id: 'row', type: 'frame', name: 'Row', frameId: 'row', parentId: null,
      x: 600, y: 400, width: 10, height: 10, selrect: { x: 600, y: 400, width: 10, height: 10 },
      childIds: [innerRootId], widthMode: 'hug', heightMode: 'hug',
      autoLayout: { direction: 'horizontal', spacing: 20, justifyContent: 'start', alignItems: 'start',
        padding: { top: 10, right: 10, bottom: 10, left: 10 } } } as never);
    const objects: Record<string, ReturnType<typeof makeDefaultShape>> = { row };
    for (const s of inner) objects[s.id] = s;
    return { id: 'p', name: 'P', background: '#fff', childIds: ['row'], objects } as unknown as Page;
  }

  it('carries a GROUP’s children when the layout places the group', () => {
    const p = rowWith([
      makeDefaultShape({ id: 'g', type: 'group', name: 'G', frameId: 'row', parentId: 'row',
        x: 0, y: 0, width: 80, height: 40, selrect: { x: 0, y: 0, width: 80, height: 40 },
        childIds: ['a', 'b'] } as never),
      kid('a', 0, 0, 40, 40, 'g'), kid('b', 40, 0, 40, 40, 'g'),
    ], 'g');
    applyAutoLayoutToPage(p);
    expect({ x: p.objects['g'].x, y: p.objects['g'].y }).toEqual({ x: 610, y: 410 });
    expect({ x: p.objects['a'].x, y: p.objects['a'].y }).toEqual({ x: 610, y: 410 });
    expect({ x: p.objects['b'].x, y: p.objects['b'].y }).toEqual({ x: 650, y: 410 });
    expect(p.objects['b'].selrect.x).toBe(650);   // selrect kept in step
  });

  it('carries nested descendants, not just direct children', () => {
    // Two children 10px apart, so the nested groups have real extent. A group's box is the
    // union of its children — it cannot be inset from them the way a frame can — so the
    // fixture gives g/g2 the box their contents imply.
    const p = rowWith([
      makeDefaultShape({ id: 'g', type: 'group', name: 'G', frameId: 'row', parentId: 'row',
        x: 0, y: 0, width: 70, height: 30, selrect: { x: 0, y: 0, width: 70, height: 30 },
        childIds: ['g2'] } as never),
      makeDefaultShape({ id: 'g2', type: 'group', name: 'G2', frameId: 'row', parentId: 'g',
        x: 0, y: 0, width: 70, height: 30, selrect: { x: 0, y: 0, width: 70, height: 30 },
        childIds: ['a', 'b2'] } as never),
      kid('a', 0, 0, 30, 30, 'g2'),
      kid('b2', 40, 0, 30, 30, 'g2'),
    ], 'g');
    applyAutoLayoutToPage(p);
    // The whole nest translates by the same delta; internal offsets are preserved.
    expect({ x: p.objects['g'].x, y: p.objects['g'].y }).toEqual({ x: 610, y: 410 });
    expect({ x: p.objects['g2'].x, y: p.objects['g2'].y }).toEqual({ x: 610, y: 410 });
    expect({ x: p.objects['a'].x, y: p.objects['a'].y }).toEqual({ x: 610, y: 410 });
    expect({ x: p.objects['b2'].x, y: p.objects['b2'].y }).toEqual({ x: 650, y: 410 });
  });

  it('does NOT carry the children of a nested auto-layout frame', () => {
    // The engine lays those out itself from the frame's new origin; carrying them first and
    // laying them out after would be harmless, but carrying them and NOT re-laying them out
    // would double the offset. Assert the final positions are the layout's, not a carry.
    const p = rowWith([
      makeDefaultShape({ id: 'inner', type: 'frame', name: 'Inner', frameId: 'row', parentId: 'row',
        x: 0, y: 0, width: 60, height: 40, selrect: { x: 0, y: 0, width: 60, height: 40 },
        childIds: ['a'], widthMode: 'hug', heightMode: 'hug',
        autoLayout: { direction: 'horizontal', spacing: 0, justifyContent: 'start', alignItems: 'start',
          padding: { top: 5, right: 5, bottom: 5, left: 5 } } } as never),
      kid('a', 0, 0, 30, 30, 'inner'),
    ], 'inner');
    applyAutoLayoutToPage(p);
    expect({ x: p.objects['inner'].x, y: p.objects['inner'].y }).toEqual({ x: 610, y: 410 });
    expect({ x: p.objects['a'].x, y: p.objects['a'].y }).toEqual({ x: 615, y: 415 });
  });
});

// ── Hug height must be measured at the width the node really gets ────────────
// The declared `width` of a fill-width container is stale (often 0), so measuring a
// wrapped-text descendant against it produced absurd heights: a 360px card with body copy
// hugged to 14464px, and a three-deep fill nest to 40024px. The children were placed
// correctly the whole time — only the ancestors' hug measurement was wrong, which is
// exactly the shape of bug that unit tests on leaf placement never see.
describe('hug height under fill-width ancestors', () => {
  // 10px per character on one line, 20px per line, re-wrapping at the given width.
  const text = (chars: number, extra: Partial<AutoLayoutNode> = {}): AutoLayoutNode => ({
    width: chars * 10, height: 20,
    measureHeight: (w: number) => Math.max(20, Math.ceil((chars * 10) / Math.max(1, w)) * 20),
    ...extra,
  });
  const p = (n: number) => pad(n, n, n, n);

  it('a card hugs to its real content height', () => {
    const card = node({
      autoLayout: true, direction: 'vertical', width: 360, heightMode: 'hug',
      padding: p(16), spacing: 8,
      children: [
        node({ width: 328, height: 24 }),                       // title
        node({                                                   // body wrapper
          autoLayout: true, direction: 'vertical', widthMode: 'fill', heightMode: 'hug',
          children: [text(72, { widthMode: 'fill', heightMode: 'hug' })],
        }),
      ],
    });
    const r = calculateLayout(card, PARENT);
    // 720px of text at 328px wide = 3 lines = 60. 16 + 24 + 8 + 60 + 16 = 124.
    expect(r.bounds.height).toBe(124);
    expect(r.children[1].bounds.width).toBe(328);
    expect(r.children[1].bounds.height).toBe(60);
    expect(r.children[1].children[0].bounds.height).toBe(60);
  });

  it('survives a deep chain of fill-width hug-height wrappers', () => {
    let inner: AutoLayoutNode = text(200, { widthMode: 'fill', heightMode: 'hug' });
    for (let i = 0; i < 3; i++) {
      inner = node({ autoLayout: true, direction: 'vertical', widthMode: 'fill',
        heightMode: 'hug', padding: p(4), children: [inner] });
    }
    const root = node({ autoLayout: true, direction: 'vertical', width: 400,
      heightMode: 'hug', children: [inner] });
    const r = calculateLayout(root, PARENT);
    // Innermost text at 400 - 24 = 376 wide: 2000/376 = 6 lines = 120. +8 per wrapper.
    expect(r.bounds.height).toBe(144);
    let n = r.children[0];
    for (const w of [400, 392, 384]) { expect(n.bounds.width).toBe(w); n = n.children[0]; }
    expect(n.bounds.width).toBe(376);
    expect(n.bounds.height).toBe(120);
  });

  it('measures a fill-width child of a HORIZONTAL row at its shared width', () => {
    const row = node({
      autoLayout: true, direction: 'horizontal', width: 400, heightMode: 'hug',
      children: [node({
        autoLayout: true, direction: 'vertical', widthMode: 'fill', heightMode: 'hug',
        children: [text(72, { widthMode: 'fill', heightMode: 'hug' })],
      })],
    });
    const r = calculateLayout(row, PARENT);
    expect(r.bounds.height).toBe(40);           // 720 at 400 wide = 2 lines
    expect(r.children[0].bounds.height).toBe(40);
  });

  it('two fill columns each measure at their own half-width', () => {
    const col = (chars: number) => node({
      autoLayout: true, direction: 'vertical', widthMode: 'fill', heightMode: 'hug',
      children: [text(chars, { widthMode: 'fill', heightMode: 'hug' })],
    });
    const row = node({ autoLayout: true, direction: 'horizontal', width: 400,
      heightMode: 'hug', spacing: 20, children: [col(19), col(57)] });
    const r = calculateLayout(row, PARENT);
    // Each column is (400 - 20) / 2 = 190. 190px of text = 1 line; 570px = 3 lines.
    expect(r.children.map(c => c.bounds.width)).toEqual([190, 190]);
    expect(r.children.map(c => c.bounds.height)).toEqual([20, 60]);
    expect(r.bounds.height).toBe(60);           // row hugs to the taller column
  });
});

// ── Fill distribution must not lose or overflow space ────────────────────────
// A single equal-slice pass gets both directions wrong once a child clamps. These are the
// CSS "resolve flexible lengths" cases.
describe('fill distribution with min/max', () => {
  const fill = (extra: Partial<AutoLayoutNode> = {}) =>
    node({ width: 0, height: 50, widthMode: 'fill', ...extra });

  it('gives a capped child its cap and the leftover to the others', () => {
    const row = node({ autoLayout: true, direction: 'horizontal', width: 600, height: 100,
      children: [fill({ maxWidth: 100 }), fill()] });
    const r = calculateLayout(row, PARENT);
    expect(r.children.map(c => c.bounds.width)).toEqual([100, 500]);   // was [100, 300]
    expect(r.children[1].bounds.x).toBe(100);
  });

  it('never overflows the container when a minimum bites', () => {
    const row = node({ autoLayout: true, direction: 'horizontal', width: 300, height: 100,
      children: [fill({ minWidth: 250 }), fill()] });
    const r = calculateLayout(row, PARENT);
    expect(r.children.map(c => c.bounds.width)).toEqual([250, 50]);    // was [250, 150]
    const total = r.children.reduce((a, c) => a + c.bounds.width, 0);
    expect(total).toBeLessThanOrEqual(300);
  });

  it('re-shares across several rounds of clamping', () => {
    const row = node({ autoLayout: true, direction: 'horizontal', width: 900, height: 100,
      children: [fill({ maxWidth: 100 }), fill({ maxWidth: 100 }), fill()] });
    expect(calculateLayout(row, PARENT).children.map(c => c.bounds.width)).toEqual([100, 100, 700]);
  });

  it('leaves genuine slack when every fill child is capped', () => {
    const row = node({ autoLayout: true, direction: 'horizontal', width: 900, height: 100,
      children: [fill({ maxWidth: 100 }), fill({ maxWidth: 100 }), fill({ maxWidth: 100 })] });
    expect(calculateLayout(row, PARENT).children.map(c => c.bounds.width)).toEqual([100, 100, 100]);
  });

  it('applies on the vertical axis too', () => {
    const col = node({ autoLayout: true, direction: 'vertical', width: 100, height: 300,
      children: [
        node({ width: 50, height: 0, heightMode: 'fill', minHeight: 250 }),
        node({ width: 50, height: 0, heightMode: 'fill' }),
      ] });
    const r = calculateLayout(col, PARENT);
    expect(r.children.map(c => c.bounds.height)).toEqual([250, 50]);
  });

  it('agrees with the hug measurement it feeds', () => {
    // The hug path shares widths through the same distributor, so a capped fill child does
    // not make the parent's measured height disagree with the placed children.
    const row = node({ autoLayout: true, direction: 'horizontal', width: 600, heightMode: 'hug',
      children: [
        node({ width: 0, height: 80, widthMode: 'fill', maxWidth: 100 }),
        node({ width: 0, height: 40, widthMode: 'fill' }),
      ] });
    const r = calculateLayout(row, PARENT);
    expect(r.bounds.height).toBe(80);
    expect(r.children.map(c => c.bounds.width)).toEqual([100, 500]);
  });
});

// ── Wrap ─────────────────────────────────────────────────────────────────────
describe('wrap: fill children fill their row', () => {
  it('a fill child takes the rest of its row', () => {
    const w = node({ autoLayout: true, direction: 'wrap', width: 300, heightMode: 'hug',
      spacing: 10, children: [
        node({ width: 100, height: 40 }),
        node({ width: 50, height: 40, widthMode: 'fill' }),
      ] });
    const r = calculateLayout(w, PARENT);
    expect(r.children.map(c => Math.round(c.bounds.width))).toEqual([100, 190]);
    expect(r.children[1].bounds.x).toBe(110);
  });

  it('several fill children split the row evenly', () => {
    const w = node({ autoLayout: true, direction: 'wrap', width: 300, heightMode: 'hug',
      spacing: 10, children: [
        node({ width: 50, height: 40, widthMode: 'fill' }),
        node({ width: 50, height: 40, widthMode: 'fill' }),
      ] });
    const r = calculateLayout(w, PARENT);
    expect(r.children.map(c => Math.round(c.bounds.width))).toEqual([145, 145]);
  });

  it('a fill child does not force its own row', () => {
    // The break decision uses the width the child NEEDS (its content), not what it wants.
    const w = node({ autoLayout: true, direction: 'wrap', width: 300, heightMode: 'hug',
      spacing: 0, children: [
        node({ width: 200, height: 40 }),
        node({ autoLayout: true, widthMode: 'fill', heightMode: 'hug', direction: 'horizontal',
          children: [node({ width: 60, height: 30 })] }),
      ] });
    const r = calculateLayout(w, PARENT);
    expect(r.children[1].bounds.y).toBe(0);         // same row
    expect(r.children[1].bounds.width).toBe(100);   // 300 - 200
  });

  it('still breaks and stacks rows correctly without fills', () => {
    const w = node({ autoLayout: true, direction: 'wrap', width: 250, heightMode: 'hug',
      spacing: 10, children: [0, 1, 2].map(() => node({ width: 100, height: 40 })) });
    const r = calculateLayout(w, PARENT);
    expect(r.children.map(c => `${c.bounds.x},${c.bounds.y}`)).toEqual(['0,0', '110,0', '0,50']);
    expect(r.bounds.height).toBe(90);
  });
});

// ── A plain container must not break the layout chain ─────────────────────────
// The node tree only descends through consecutive auto-layout containers, so a plain group
// or frame in the middle used to be a dead end: everything inside it stayed piled at one
// point. Grouping two buttons inside a nav bar is enough to hit it.
describe('applyAutoLayoutToPage — layout under a plain container', () => {
  const rect = (id: string, x: number, y: number, w: number, h: number, parentId: string | null, extra = {}) =>
    makeDefaultShape({ id, type: 'rect', name: id, frameId: 'p', parentId, x, y, width: w, height: h,
      selrect: { x, y, width: w, height: h }, ...extra } as never);
  const frame = (id: string, x: number, y: number, w: number, h: number, parentId: string | null,
                 childIds: string[], extra = {}) =>
    makeDefaultShape({ id, type: 'frame', name: id, frameId: 'p', parentId, x, y, width: w, height: h,
      selrect: { x, y, width: w, height: h }, childIds, ...extra } as never);
  const group = (id: string, x: number, y: number, w: number, h: number, parentId: string | null, childIds: string[]) =>
    makeDefaultShape({ id, type: 'group', name: id, frameId: 'p', parentId, x, y, width: w, height: h,
      selrect: { x, y, width: w, height: h }, childIds } as never);
  const al = (o: Record<string, unknown> = {}) => ({
    direction: 'horizontal', spacing: 0, justifyContent: 'start', alignItems: 'start',
    padding: { top: 0, right: 0, bottom: 0, left: 0 }, ...o });
  const page = (shapes: ReturnType<typeof rect>[], roots: string[]): Page => {
    const objects: Record<string, Shape> = {};
    for (const s of shapes) objects[s.id] = s;
    return { id: 'p', name: 'P', background: '#fff', childIds: roots, objects };
  };

  it('lays out an auto-layout frame nested inside a plain GROUP', () => {
    const p = page([
      frame('outer', 0, 0, 400, 100, null, ['grp'],
        { autoLayout: al({ padding: { top: 10, right: 10, bottom: 10, left: 10 } }) }),
      group('grp', 0, 0, 200, 60, 'outer', ['inner']),
      frame('inner', 0, 0, 200, 60, 'grp', ['a', 'b'], { autoLayout: al({ spacing: 10 }) }),
      rect('a', 999, 999, 50, 40, 'inner'),
      rect('b', 999, 999, 50, 40, 'inner'),
    ], ['outer']);
    applyAutoLayoutToPage(p);
    expect({ x: p.objects['a'].x, y: p.objects['a'].y }).toEqual({ x: 10, y: 10 });
    expect({ x: p.objects['b'].x, y: p.objects['b'].y }).toEqual({ x: 70, y: 10 });   // was 10,10
  });

  it('lays out an auto-layout frame nested inside a plain FRAME', () => {
    const p = page([
      frame('outer', 0, 0, 400, 100, null, ['mid'], { autoLayout: al() }),
      frame('mid', 0, 0, 200, 60, 'outer', ['inner']),                 // no autoLayout
      frame('inner', 0, 0, 200, 60, 'mid', ['a', 'b'],
        { autoLayout: al({ direction: 'vertical', spacing: 4 }) }),
      rect('a', 999, 999, 50, 20, 'inner'),
      rect('b', 999, 999, 50, 20, 'inner'),
    ], ['outer']);
    applyAutoLayoutToPage(p);
    expect(p.objects['a'].y).toBe(0);
    expect(p.objects['b'].y).toBe(24);
  });

  it('still leaves an absolute subtree to the second pass exactly once', () => {
    const p = page([
      frame('bar', 0, 0, 300, 80, null, ['flow', 'absAL'], { autoLayout: al() }),
      rect('flow', 999, 999, 50, 40, 'bar'),
      frame('absAL', 170, 20, 120, 40, 'bar', ['x1', 'x2'],
        { layoutPositioning: 'absolute', autoLayout: al({ spacing: 8 }) }),
      rect('x1', 0, 0, 40, 20, 'absAL'),
      rect('x2', 0, 0, 40, 20, 'absAL'),
    ], ['bar']);
    applyAutoLayoutToPage(p);
    expect({ x: p.objects['absAL'].x, y: p.objects['absAL'].y }).toEqual({ x: 170, y: 20 });
    expect(p.objects['x1'].x).toBe(170);
    expect(p.objects['x2'].x).toBe(218);
  });
});

// ── A group's box is the union of its children ────────────────────────────────
describe('settleGroupBounds', () => {
  const rect = (id: string, x: number, y: number, w: number, h: number, parentId: string | null, extra = {}) =>
    makeDefaultShape({ id, type: 'rect', name: id, frameId: 'p', parentId, x, y, width: w, height: h,
      selrect: { x, y, width: w, height: h }, ...extra } as never);
  const group = (id: string, parentId: string | null, childIds: string[], box = [0, 0, 1, 1]) =>
    makeDefaultShape({ id, type: 'group', name: id, frameId: 'p', parentId,
      x: box[0], y: box[1], width: box[2], height: box[3],
      selrect: { x: box[0], y: box[1], width: box[2], height: box[3] }, childIds } as never);
  const page = (shapes: ReturnType<typeof rect>[], roots: string[]): Page => {
    const objects: Record<string, Shape> = {};
    for (const s of shapes) objects[s.id] = s;
    return { id: 'p', name: 'P', background: '#fff', childIds: roots, objects };
  };

  it('fits a stale group box to its children', () => {
    const p = page([
      group('g', null, ['a', 'b'], [0, 0, 10, 10]),
      rect('a', 100, 50, 40, 30, 'g'),
      rect('b', 200, 90, 40, 30, 'g'),
    ], ['g']);
    expect(settleGroupBounds(p)).toBe(true);
    const g = p.objects['g'];
    expect({ x: g.x, y: g.y, w: g.width, h: g.height }).toEqual({ x: 100, y: 50, w: 140, h: 70 });
    expect(g.selrect).toEqual({ x: 100, y: 50, width: 140, height: 70 });
  });

  it('settles nested groups from the inside out', () => {
    const p = page([
      group('outer', null, ['innerG', 'c'], [0, 0, 1, 1]),
      group('innerG', 'outer', ['a', 'b'], [0, 0, 1, 1]),
      rect('a', 10, 10, 20, 20, 'innerG'),
      rect('b', 50, 10, 20, 20, 'innerG'),
      rect('c', 10, 60, 20, 20, 'outer'),
    ], ['outer']);
    settleGroupBounds(p);
    expect({ x: p.objects['innerG'].x, w: p.objects['innerG'].width }).toEqual({ x: 10, w: 60 });
    expect({ x: p.objects['outer'].x, y: p.objects['outer'].y,
             w: p.objects['outer'].width, h: p.objects['outer'].height })
      .toEqual({ x: 10, y: 10, w: 60, h: 70 });
  });

  it('ignores hidden children but keeps a box when everything is hidden', () => {
    const p = page([
      group('g', null, ['a', 'b'], [0, 0, 999, 999]),
      rect('a', 0, 0, 20, 20, 'g'),
      rect('b', 500, 500, 20, 20, 'g', { hidden: true }),
    ], ['g']);
    settleGroupBounds(p);
    expect({ w: p.objects['g'].width, h: p.objects['g'].height }).toEqual({ w: 20, h: 20 });

    const empty = page([group('g', null, [], [7, 8, 30, 40])], ['g']);
    expect(settleGroupBounds(empty)).toBe(false);
    expect(empty.objects['g'].width).toBe(30);          // left alone, still selectable
  });

  it('uses a rotated child’s bounding box', () => {
    const p = page([
      group('g', null, ['a'], [0, 0, 1, 1]),
      rect('a', 0, 0, 100, 20, 'g', { rotation: 90 }),
    ], ['g']);
    settleGroupBounds(p);
    // A 100x20 rect turned 90 degrees occupies 20x100 about the same centre.
    expect({ w: p.objects['g'].width, h: p.objects['g'].height }).toEqual({ w: 20, h: 100 });
  });

  it('is idempotent', () => {
    const p = page([
      group('g', null, ['a', 'b'], [0, 0, 1, 1]),
      rect('a', 10, 10, 20, 20, 'g'),
      rect('b', 40, 10, 20, 20, 'g'),
    ], ['g']);
    expect(settleGroupBounds(p)).toBe(true);
    expect(settleGroupBounds(p)).toBe(false);
  });

  it('pushes the next sibling along when a grouped auto-layout frame grows', () => {
    const p: Page = (() => {
      const objects: Record<string, Shape> = {};
      const add = (s: Shape) => { objects[s.id] = s; };
      add(makeDefaultShape({ id: 'row', type: 'frame', name: 'row', frameId: 'p', parentId: null,
        x: 0, y: 0, width: 0, height: 0, widthMode: 'hug', heightMode: 'hug',
        selrect: { x: 0, y: 0, width: 0, height: 0 }, childIds: ['grp', 'tail'],
        autoLayout: { direction: 'horizontal', spacing: 12, justifyContent: 'start',
          alignItems: 'start', padding: { top: 10, right: 10, bottom: 10, left: 10 } } } as never));
      add(makeDefaultShape({ id: 'grp', type: 'group', name: 'grp', frameId: 'p', parentId: 'row',
        x: 0, y: 0, width: 1, height: 1, selrect: { x: 0, y: 0, width: 1, height: 1 }, childIds: ['ib'] } as never));
      add(makeDefaultShape({ id: 'ib', type: 'frame', name: 'ib', frameId: 'p', parentId: 'grp',
        x: 0, y: 0, width: 0, height: 0, widthMode: 'hug', heightMode: 'hug',
        selrect: { x: 0, y: 0, width: 0, height: 0 }, childIds: ['i1', 'i2'],
        autoLayout: { direction: 'horizontal', spacing: 6, justifyContent: 'start',
          alignItems: 'start', padding: { top: 5, right: 5, bottom: 5, left: 5 } } } as never));
      add(rect('i1', 0, 0, 50, 30, 'ib'));
      add(rect('i2', 0, 0, 50, 30, 'ib'));
      add(rect('tail', 0, 0, 40, 40, 'row'));
      return { id: 'p', name: 'P', background: '#fff', childIds: ['row'], objects };
    })();
    applyAutoLayoutToPage(p);
    expect(p.objects['ib'].width).toBe(116);          // 5 + 50 + 6 + 50 + 5
    expect(p.objects['grp'].width).toBe(116);
    const tailBefore = p.objects['tail'].x;

    p.objects['i1'].width = 150;
    applyAutoLayoutToPage(p);
    expect(p.objects['ib'].width).toBe(216);
    expect(p.objects['grp'].width).toBe(216);         // the group followed
    expect(p.objects['tail'].x).toBe(tailBefore + 100);   // and the sibling moved out of the way
    expect(p.objects['row'].width).toBe(288);
  });
});

// ── A wrap container's hug height must cover every row ────────────────────────
// The intrinsic size of a wrap container is a single row (that IS its hug WIDTH), but once
// the width is known it wraps, and the height has to cover the rows it actually produces.
// Reporting one row to the parent reserved one row of space while the children were placed
// across three, so a responsive card grid rendered straight over the section below it.
describe('wrap hug height', () => {
  const p = (n: number) => pad(n, n, n, n);
  const card = (id: string) => node({ id, width: 400, height: 200 });

  it('reports every row, not just the first', () => {
    const grid = node({ autoLayout: true, direction: 'wrap', width: 900, heightMode: 'hug',
      spacing: 24, padding: p(48), children: [card('a'), card('b'), card('c')] });
    // 900 - 96 = 804 inner: two 400s + 24 gap = 824 > 804, so one card per row... three rows.
    const r = calculateLayout(grid, PARENT);
    const rows = new Set(r.children.map(c => c.bounds.y)).size;
    expect(rows).toBe(3);
    expect(r.bounds.height).toBe(48 + 200 + 24 + 200 + 24 + 200 + 48);   // 744
    const lastBottom = Math.max(...r.children.map(c => c.bounds.y + c.bounds.height));
    expect(r.bounds.y + r.bounds.height).toBeGreaterThanOrEqual(lastBottom);
  });

  it('reserves the right space in a vertical parent, so the next section clears it', () => {
    const grid = node({ id: 'grid', autoLayout: true, direction: 'wrap', widthMode: 'fill',
      heightMode: 'hug', spacing: 24, padding: p(24), children: [card('a'), card('b'), card('c')] });
    const after = node({ id: 'after', width: 0, height: 80, widthMode: 'fill' });
    const shell = node({ autoLayout: true, direction: 'vertical', width: 900, heightMode: 'hug',
      children: [grid, after] });
    const r = calculateLayout(shell, PARENT);
    const gridR = r.children[0], afterR = r.children[1];
    const lastCardBottom = Math.max(...gridR.children.map(c => c.bounds.y + c.bounds.height));
    expect(gridR.bounds.y + gridR.bounds.height).toBeGreaterThanOrEqual(lastCardBottom);
    expect(afterR.bounds.y).toBeGreaterThanOrEqual(lastCardBottom);   // no overlap
    expect(r.bounds.height).toBe(gridR.bounds.height + 80);
  });

  it('one row stays one row when the width allows it', () => {
    const grid = node({ autoLayout: true, direction: 'wrap', width: 1400, heightMode: 'hug',
      spacing: 24, padding: p(48), children: [card('a'), card('b'), card('c')] });
    const r = calculateLayout(grid, PARENT);
    expect(new Set(r.children.map(c => c.bounds.y)).size).toBe(1);
    expect(r.bounds.height).toBe(296);
  });

  it('a hug-WIDTH wrap container still measures as a single row', () => {
    // Nothing to wrap against, so hug width means "as wide as one row".
    const grid = node({ autoLayout: true, direction: 'wrap', widthMode: 'hug', heightMode: 'hug',
      spacing: 10, children: [card('a'), card('b')] });
    const r = calculateLayout(grid, PARENT);
    expect(r.bounds.width).toBe(810);
    expect(r.bounds.height).toBe(200);
  });

  it('accounts for rows of differing height', () => {
    const grid = node({ autoLayout: true, direction: 'wrap', width: 300, heightMode: 'hug',
      spacing: 10, children: [
        node({ width: 140, height: 40 }), node({ width: 140, height: 90 }),   // row 0 -> 90
        node({ width: 140, height: 30 }),                                      // row 1 -> 30
      ] });
    const r = calculateLayout(grid, PARENT);
    expect(r.bounds.height).toBe(90 + 10 + 30);
  });
});

// ── Wrapped rows of fill children (the responsive card grid) ─────────────────
// Three cards set to Fill in a wrapped row should share one row and wrap only when their
// MINIMUM widths stop fitting. Breaking on their hug width instead put two on the first row
// and gave the third a full-width row of its own — and because a fill card's hug width is
// just wherever it was last placed, the measurement fed back on itself.
describe('wrap: fill children share the row until their minimums stop fitting', () => {
  const p = (n: number) => pad(n, n, n, n);
  const card = (id: string, min?: number) => node({ id, width: 400, height: 200,
    widthMode: 'fill', ...(min != null ? { minWidth: min } : {}) });
  const grid = (w: number, min?: number) => node({ autoLayout: true, direction: 'wrap',
    width: w, heightMode: 'hug', spacing: 24, padding: p(32),
    children: [card('a', min), card('b', min), card('c', min)] });

  it('puts three unconstrained fill cards on one row, in equal thirds', () => {
    const r = calculateLayout(grid(1440), PARENT);
    expect(new Set(r.children.map(c => c.bounds.y)).size).toBe(1);
    // inner 1376, two 24px gaps -> (1376 - 48) / 3
    const widths = r.children.map(c => Math.round(c.bounds.width));
    expect(widths).toEqual([443, 443, 443]);
    expect(r.children.map(c => Math.round(c.bounds.x))).toEqual([32, 499, 965]);
  });

  it('keeps them on one row while the minimums fit', () => {
    // 3 x 280 + 48 = 888 <= 1376
    const r = calculateLayout(grid(1440, 280), PARENT);
    expect(new Set(r.children.map(c => c.bounds.y)).size).toBe(1);
    expect(r.children.map(c => Math.round(c.bounds.width))).toEqual([443, 443, 443]);
  });

  it('breaks to two per row when three minimums no longer fit', () => {
    // inner 936: 3 x 280 + 48 = 888 fits... so use a tighter frame.
    // inner 700: 3 x 280 + 48 = 888 > 700, 2 x 280 + 24 = 584 <= 700 -> 2 per row.
    const r = calculateLayout(grid(764, 280), PARENT);
    const ys = r.children.map(c => c.bounds.y);
    expect(new Set(ys).size).toBe(2);
    expect(ys[0]).toBe(ys[1]);
    expect(ys[2]).toBeGreaterThan(ys[1]);
    expect(r.children.map(c => Math.round(c.bounds.width))).toEqual([338, 338, 700]);
  });

  it('breaks to one per row at mobile, each filling the width', () => {
    // inner 416: only one 280 fits.
    const r = calculateLayout(grid(480, 280), PARENT);
    expect(new Set(r.children.map(c => c.bounds.y)).size).toBe(3);
    expect(r.children.map(c => Math.round(c.bounds.width))).toEqual([416, 416, 416]);
  });

  it('a fill card never keeps a stale width from a previous placement', () => {
    // Declared 400 but placed at 443 last time: the break decision must ignore both.
    const wide = node({ autoLayout: true, direction: 'wrap', width: 1440, heightMode: 'hug',
      spacing: 24, padding: p(32), children: [
        node({ id: 'a', width: 676, height: 200, widthMode: 'fill' }),
        node({ id: 'b', width: 676, height: 200, widthMode: 'fill' }),
        node({ id: 'c', width: 1376, height: 200, widthMode: 'fill' }),
      ] });
    const r = calculateLayout(wide, PARENT);
    expect(new Set(r.children.map(c => c.bounds.y)).size).toBe(1);
    expect(r.children.map(c => Math.round(c.bounds.width))).toEqual([443, 443, 443]);
  });

  it('still respects a maxWidth on a fill card', () => {
    const g = node({ autoLayout: true, direction: 'wrap', width: 1440, heightMode: 'hug',
      spacing: 24, padding: p(32), children: [
        node({ id: 'a', width: 0, height: 200, widthMode: 'fill', maxWidth: 300 }),
        node({ id: 'b', width: 0, height: 200, widthMode: 'fill' }),
      ] });
    const r = calculateLayout(g, PARENT);
    expect(r.children.map(c => Math.round(c.bounds.width))).toEqual([300, 1052]);
  });
});
