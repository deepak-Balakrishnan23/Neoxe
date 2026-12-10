import { describe, it, expect } from 'vitest';
import { makeDefaultShape, Page } from './types';
import { pageToSvg, frameToSvg, exportShapeSvg, shapeToCssProps, frameToHtml, generateCode,
  shapeToHtml, shapeToReact, shapeToTailwind } from './codegen';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANS';

function build(): { page: Page; images: Record<string, string> } {
  const frame = makeDefaultShape({ id: 'f', type: 'frame', name: 'Card', frameId: 'f', parentId: null,
    x: 0, y: 0, width: 300, height: 200, selrect: { x: 0, y: 0, width: 300, height: 200 },
    fills: [{ type: 'solid', color: '#ffffff', opacity: 1 }], childIds: ['r', 'img', 'logo'] });
  const rect = makeDefaultShape({ id: 'r', type: 'rect', name: 'Box', frameId: 'f', parentId: 'f',
    x: 10, y: 10, width: 80, height: 40, selrect: { x: 10, y: 10, width: 80, height: 40 },
    fills: [{ type: 'solid', color: '#ff0000', opacity: 1 }] });
  const img = makeDefaultShape({ id: 'img', type: 'image', name: 'Photo', frameId: 'f', parentId: 'f',
    x: 100, y: 10, width: 120, height: 90, selrect: { x: 100, y: 10, width: 120, height: 90 }, imageId: 'i1' });
  const logo = makeDefaultShape({ id: 'logo', type: 'svg', name: 'Logo', frameId: 'f', parentId: 'f',
    x: 10, y: 120, width: 64, height: 64, selrect: { x: 10, y: 120, width: 64, height: 64 },
    svgInnerHTML: '<circle cx="32" cy="32" r="30" fill="#00f"/>', svgOriginalWidth: 64, svgOriginalHeight: 64 });
  const page: Page = { id: 'p', name: 'Page 1', background: '#fff', childIds: ['f'], objects: { f: frame, r: rect, img, logo } };
  return { page, images: { i1: PNG } };
}

describe('SVG export content (BUG 1) + self-contained images', () => {
  const { page, images } = build();

  it('frameToSvg renders all child types — not an empty wrapper', () => {
    const svg = frameToSvg(page.objects.f, page, images);
    expect(svg).toContain('<rect');               // the box
    expect(svg).toContain('#ff0000');             // its fill
    expect(svg).toContain('<image');              // the photo
    expect(svg).toContain('<circle');             // the imported-svg logo inner markup
  });

  it('embeds raster images as base64 data URLs (self-contained, no file paths)', () => {
    const svg = frameToSvg(page.objects.f, page, images);
    expect(svg).toContain(`href="${PNG}"`);
    expect(svg).not.toMatch(/href="(\/|file:|https?:)/); // never a path / external URL
  });

  it('pageToSvg also threads images through (was dropping them)', () => {
    const svg = pageToSvg(page, images);
    expect(svg).toContain(PNG);
    expect(svg).toContain('<circle');
  });

  it('exportShapeSvg of an imported SVG node uses its stored markup directly', () => {
    const svg = exportShapeSvg(page.objects.logo, page, images);
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('<circle cx="32"');
    expect(svg).toContain('width="64"');
    expect(svg).toContain('height="64"');
    expect(svg).toContain('viewBox="0 0 64 64"');
  });

  it('exportShapeSvg of a frame renders its subtree (non-empty)', () => {
    const svg = exportShapeSvg(page.objects.f, page, images);
    expect(svg).toContain('<rect');
    expect(svg).toContain('<image');
    expect(svg).toContain('<circle');
  });
});

describe('prototype frameToHtml — flat model must not re-apply auto layout', () => {
  // Screen frame containing an auto-layout frame with two children whose final
  // positions are ALREADY baked into x/y by the layout engine (flat model).
  function buildAL(): Page {
    const screen = makeDefaultShape({ id: 'scr', type: 'frame', name: 'Screen', frameId: 'scr', parentId: null,
      x: 0, y: 0, width: 800, height: 600, selrect: { x: 0, y: 0, width: 800, height: 600 },
      fills: [{ type: 'solid', color: '#ffffff', opacity: 1 }], childIds: ['al', 'al2'] });
    const al = makeDefaultShape({ id: 'al', type: 'frame', name: 'Card', frameId: 'scr', parentId: 'scr',
      x: 40, y: 40, width: 300, height: 120, selrect: { x: 40, y: 40, width: 300, height: 120 },
      childIds: ['a'],
      autoLayout: { direction: 'horizontal', spacing: 8, padding: { top: 10, right: 10, bottom: 10, left: 10 }, justifyContent: 'start', alignItems: 'start' } });
    const al2 = makeDefaultShape({ id: 'al2', type: 'frame', name: 'Card2', frameId: 'scr', parentId: 'scr',
      x: 40, y: 200, width: 300, height: 120, selrect: { x: 40, y: 200, width: 300, height: 120 },
      childIds: [],
      autoLayout: { direction: 'vertical', spacing: 4, padding: { top: 0, right: 0, bottom: 0, left: 0 }, justifyContent: 'start', alignItems: 'start' } });
    const a = makeDefaultShape({ id: 'a', type: 'rect', name: 'Chip', frameId: 'scr', parentId: 'al',
      x: 50, y: 50, width: 80, height: 40, selrect: { x: 50, y: 50, width: 80, height: 40 },
      fills: [{ type: 'solid', color: '#ff0000', opacity: 1 }] });
    return { id: 'p', name: 'Page 1', background: '#fff', childIds: ['scr'], objects: { scr: screen, al, al2, a } };
  }

  it('emits every flattened element position:absolute — never flex/relative flow', () => {
    const page = buildAL();
    const html = frameToHtml(page.objects.scr, page, {});
    expect(html).not.toContain('display:flex');
    expect(html).not.toContain('display:grid');
    expect(html).not.toContain('position:relative;left'); // no flow-positioned shape divs
    expect(html).not.toContain('padding:');               // padding must not inflate boxes
    // Baked coordinates survive: the auto-layout frames sit at their stored spots…
    expect(html).toContain('left:40px;top:40px');
    expect(html).toContain('left:40px;top:200px');
    // …and the child keeps its engine-computed position, frame-relative.
    expect(html).toContain('left:50px;top:50px');
  });

  it('text shapes never paint their fills as a background (canvas parity)', () => {
    const page = buildAL();
    const t = makeDefaultShape({ id: 't', type: 'text', name: 'Hello', frameId: 'scr', parentId: 'scr',
      x: 10, y: 10, width: 100, height: 20, selrect: { x: 10, y: 10, width: 100, height: 20 },
      fills: [{ type: 'solid', color: '#00ff00', opacity: 1 }],
      textStyle: { fontFamily: 'Inter', fontWeight: 400, fontSize: 16, lineHeight: 1.2, letterSpacing: 0, textDecoration: 'none', textTransform: 'none', color: '#111111', opacity: 1 },
      paragraphs: [{ align: 'left', spans: [{ text: 'Hello' }] }] });
    page.objects.t = t;
    page.objects.scr.childIds = [...page.objects.scr.childIds, 't'];
    const html = frameToHtml(page.objects.scr, page, {});
    expect(html).toContain('Hello');
    expect(html).not.toContain('background:#00ff00');
  });
});

describe('CSS inspect output is parent-relative (Figma handoff model)', () => {
  const { page } = build();

  it('child left/top subtract the parent frame position', () => {
    // Frame at (0,0); move it to prove the subtraction actually happens.
    const moved: Page = structuredClone(page);
    moved.objects.f.x = 500; moved.objects.f.y = 300;
    moved.objects.r.x = 510; moved.objects.r.y = 310;   // 10px inset in the frame
    const props = shapeToCssProps(moved.objects.r, moved);
    expect(props['left']).toBe('10px');
    expect(props['top']).toBe('10px');
  });

  it('root shapes (no parent) keep absolute coordinates', () => {
    const props = shapeToCssProps(page.objects.f, page);
    expect(props['left']).toBe('0px');
    expect(props['top']).toBe('0px');
  });
});


// ── Handoff code must actually represent the design ──────────────────────────
// A button/card exported as a childless <div> with no radius and page-absolute
// coordinates is not a usable handoff. These lock in the corrected behaviour.

function buttonPage(): Page {
  const bar = makeDefaultShape({
    id: 'bar', type: 'frame', name: 'Bar', frameId: 'bar', parentId: null,
    x: 0, y: 0, width: 600, height: 80, selrect: { x: 0, y: 0, width: 600, height: 80 },
    childIds: ['btn', 'grow'],
    autoLayout: { direction: 'horizontal', spacing: 12, padding: { top: 16, right: 24, bottom: 16, left: 24 }, justifyContent: 'start', alignItems: 'center' },
    widthMode: 'fixed', heightMode: 'fixed',
  });
  const btn = makeDefaultShape({
    id: 'btn', type: 'frame', name: 'Button / Primary', frameId: 'btn', parentId: 'bar',
    x: 24, y: 16, width: 140, height: 48, selrect: { x: 24, y: 16, width: 140, height: 48 },
    childIds: ['lbl'],
    fills: [{ type: 'solid', color: '#5B5BD6', opacity: 1 }],
    cornerRadii: { tl: 10, tr: 10, br: 10, bl: 10 },
    autoLayout: { direction: 'horizontal', padding: { top: 14, right: 24, bottom: 14, left: 24 }, justifyContent: 'center', alignItems: 'center' },
    widthMode: 'hug', heightMode: 'hug',
    masterId: 'comp-1', overrides: {},
  });
  const lbl = makeDefaultShape({
    id: 'lbl', type: 'text', name: 'Label', frameId: 'btn', parentId: 'btn',
    x: 48, y: 30, width: 92, height: 20, selrect: { x: 48, y: 30, width: 92, height: 20 },
    fills: [], widthMode: 'hug', heightMode: 'hug', masterNodeId: 'm-lbl',
    paragraphs: [{ align: 'center', spans: [{ text: 'Get started' }] }],
    textStyle: { fontFamily: 'Inter', fontWeight: 600, fontSize: 16, lineHeight: 1.25, letterSpacing: 0, textDecoration: 'none', textTransform: 'none', color: '#FFFFFF', opacity: 1 },
  });
  const grow = makeDefaultShape({
    id: 'grow', type: 'rect', name: 'Grow', frameId: 'bar', parentId: 'bar',
    x: 176, y: 16, width: 400, height: 48, selrect: { x: 176, y: 16, width: 400, height: 48 },
    widthMode: 'fill', heightMode: 'fill',
  });
  return { id: 'p', name: 'P', background: '#fff', childIds: ['bar'], objects: { bar, btn, lbl, grow } };
}

describe('codegen — CSS fidelity', () => {
  const page = buttonPage();

  it('emits corner radius (it used to be dropped everywhere but inline HTML)', () => {
    expect(shapeToCssProps(page.objects.btn, page)['border-radius']).toBe('10px');
  });

  it('does not absolutely position a child of an auto-layout frame', () => {
    const props = shapeToCssProps(page.objects.btn, page);
    expect(props['position']).toBe('relative');
    expect(props['left']).toBeUndefined();
    expect(props['top']).toBeUndefined();
  });

  it('translates hug sizing to fit-content instead of a frozen pixel size', () => {
    const props = shapeToCssProps(page.objects.btn, page);
    expect(props['width']).toBe('fit-content');
    expect(props['height']).toBe('fit-content');
  });

  it('translates fill sizing to flex growth / stretch', () => {
    const props = shapeToCssProps(page.objects.grow, page);
    expect(props['flex']).toBe('1 1 0');          // fill on the main (horizontal) axis
    expect(props['align-self']).toBe('stretch');  // fill on the cross axis
    expect(props['width']).toBeUndefined();
  });

  it('still positions a shape inside a plain (non-auto-layout) frame', () => {
    const plain = structuredClone(page);
    delete plain.objects.bar.autoLayout;
    const props = shapeToCssProps(plain.objects.btn, plain);
    expect(props['position']).toBe('relative');   // it is itself an auto-layout container
    const rectProps = shapeToCssProps(plain.objects.grow, plain);
    expect(rectProps['position']).toBe('absolute');
    expect(rectProps['left']).toBe('176px');
    expect(rectProps['top']).toBe('16px');
  });

  it('references a bound design token as a CSS custom property', () => {
    const tokened = structuredClone(page);
    tokened.objects.btn.tokenBindings = { 'fills.0.color': 'color.brand', cornerRadii: 'radius.md' };
    const props = shapeToCssProps(tokened.objects.btn, tokened);
    expect(props['background']).toBe('var(--color-brand)');
    expect(props['border-radius']).toBe('var(--radius-md)');
  });
});

describe('codegen — React', () => {
  const page = buttonPage();
  const react = generateCode(page.objects.bar, page, 'react');

  it('renders children instead of an empty div', () => {
    expect(react).toContain('Get started');
  });

  it('lifts an instance into its own reusable component', () => {
    expect(react).toContain('function ButtonPrimary()');
    expect(react).toContain('<ButtonPrimary />');
  });

  it('carries the radius and typography through', () => {
    expect(react).toContain("borderRadius: '10px'");
    expect(react).toContain("fontWeight: 600");
  });
});

describe('codegen — HTML', () => {
  const page = buttonPage();
  const html = generateCode(page.objects.bar, page, 'html');

  it('ships the stylesheet its classes refer to', () => {
    expect(html).toContain('<style>');
    expect(html).toContain('.bar {');
    expect(html).toContain('.button-primary {');
  });

  it('nests the real content', () => {
    expect(html).toContain('Get started');
  });

  it('gives shapes with identical CSS one shared class', () => {
    // Two identical labels must not produce two rules.
    const dup = structuredClone(page);
    const lbl2 = structuredClone(dup.objects.lbl);
    lbl2.id = 'lbl2';
    dup.objects.lbl2 = lbl2;
    dup.objects.btn.childIds = ['lbl', 'lbl2'];
    const out = generateCode(dup.objects.bar, dup, 'html');
    expect((out.match(/^\.label \{/gm) || []).length).toBe(1);
    expect(out).not.toContain('.label-2 {');
  });
});

describe('codegen — Tailwind', () => {
  const page = buttonPage();
  const tw = generateCode(page.objects.btn, page, 'tailwind');

  it('does not emit page-absolute coordinates for a flex child', () => {
    expect(tw).toContain('relative');
    expect(tw).not.toMatch(/left-\[\d/);
  });

  it('emits radius, padding and hug sizing', () => {
    expect(tw).toContain('rounded-[10px]');
    expect(tw).toContain('py-[14px]');
    expect(tw).toContain('px-[24px]');
    expect(tw).toContain('w-fit');
  });

  it('renders the child text', () => {
    expect(tw).toContain('Get started');
    expect(tw).toContain('text-[16px]');
  });

  it('drops a meaningless gap-[0px]', () => {
    expect(tw).not.toContain('gap-[0px]');
  });
});

// ── Masks ────────────────────────────────────────────────────────────────────
// A child marked `isMask` clips the siblings drawn above it and is never painted itself.
// Both export paths have to honour that, or a masked hero image exports uncropped.

function maskedPage(): Page {
  const frame = makeDefaultShape({
    id: 'f', type: 'frame', name: 'Hero', frameId: 'f', parentId: null,
    x: 0, y: 0, width: 400, height: 300, selrect: { x: 0, y: 0, width: 400, height: 300 },
    childIds: ['circle', 'photo', 'caption'],
  });
  const circle = makeDefaultShape({
    id: 'circle', type: 'circle', name: 'Mask', frameId: 'f', parentId: 'f',
    x: 50, y: 50, width: 200, height: 200, isMask: true,
    selrect: { x: 50, y: 50, width: 200, height: 200 },
  });
  const photo = makeDefaultShape({
    id: 'photo', type: 'rect', name: 'Photo', frameId: 'f', parentId: 'f',
    x: 0, y: 0, width: 400, height: 300, selrect: { x: 0, y: 0, width: 400, height: 300 },
    fills: [{ type: 'solid', color: '#123456', opacity: 1 }],
  });
  const caption = makeDefaultShape({
    id: 'caption', type: 'text', name: 'Caption', frameId: 'f', parentId: 'f',
    x: 60, y: 260, width: 200, height: 20, selrect: { x: 60, y: 260, width: 200, height: 20 },
    paragraphs: [{ align: 'left', spans: [{ text: 'Masked' }] }],
  });
  return { id: 'p', name: 'P', background: '#fff', childIds: ['f'], objects: { f: frame, circle, photo, caption } };
}

describe('codegen — masks', () => {
  const page = maskedPage();

  it('clips the siblings above the mask in the flattened HTML export', () => {
    const html = frameToHtml(page.objects.f, page, {});
    // Both siblings after the mask get a clip; the ellipse is centred on the mask.
    expect((html.match(/clip-path:ellipse\(/g) || []).length).toBe(2);
    // The circle mask sits at (50,50) 200x200, so relative to the photo at (0,0) its centre
    // is (150,150); relative to the caption at (60,260) it is (90,-110). Each element gets
    // the clip expressed in its OWN coordinate frame.
    expect(html).toContain('ellipse(100px 100px at 150px 150px)');
    expect(html).toContain('ellipse(100px 100px at 90px -110px)');
  });

  it('never paints the mask shape itself', () => {
    const html = frameToHtml(page.objects.f, page, {});
    // The mask's own default fill colour must not appear as a painted box.
    const masked = structuredClone(page);
    masked.objects['circle'].fills = [{ type: 'solid', color: '#ABCDEF', opacity: 1 }];
    expect(frameToHtml(masked.objects.f, masked, {})).not.toContain('#ABCDEF');
    expect(html).toContain('Masked');                              // the siblings still render
  });

  it('emits a clipPath def and applies it in the SVG export', () => {
    const svg = frameToSvg(page.objects.f, page, {});
    expect(svg).toContain('<clipPath id="mask-circle">');
    expect(svg).toContain('clip-path="url(#mask-circle)"');
    expect((svg.match(/clip-path="url\(#mask-circle\)"/g) || []).length).toBe(2);
  });

  it('leaves the export of an unmasked frame untouched', () => {
    const plain = structuredClone(page);
    plain.objects['circle'].isMask = false;
    const svg = frameToSvg(plain.objects.f, plain, {});
    expect(svg).not.toContain('<clipPath');
    expect(frameToHtml(plain.objects.f, plain, {})).not.toContain('clip-path:ellipse');
  });

  it('uses a rounded inset for a rectangular mask', () => {
    const rectMask = structuredClone(page);
    rectMask.objects['circle'].type = 'rect';
    rectMask.objects['circle'].cornerRadii = { tl: 12, tr: 12, br: 12, bl: 12 };
    const html = frameToHtml(rectMask.objects.f, rectMask, {});
    expect(html).toContain('clip-path:inset(');
    expect(html).toContain('round 12px');
  });

  it('a mask only affects LATER siblings, not earlier ones', () => {
    const p = structuredClone(page);
    // Put the photo BEFORE the mask: it must not be clipped.
    p.objects['f'].childIds = ['photo', 'circle', 'caption'];
    const html = frameToHtml(p.objects.f, p, {});
    expect((html.match(/clip-path:ellipse\(/g) || []).length).toBe(1);   // caption only
  });
});

// ── Path coordinate frame ────────────────────────────────────────────────────
// `content` is stored relative to the shape's own origin; SVG output is in document space
// and a CSS clip-path is relative to the CLIPPED element's origin. Both need the offset
// applied, and both look correct as long as everything sits at (0, 0) — so test off-origin.
describe('path/bool coordinate frame in exports', () => {
  const tri = [
    { verb: 'M' as const, coords: [0, 0] },
    { verb: 'L' as const, coords: [80, 0] },
    { verb: 'L' as const, coords: [40, 60] },
    { verb: 'Z' as const, coords: [] },
  ];

  function pageWith(type: 'path' | 'bool'): Page {
    const shape = makeDefaultShape({ id: 'p', type, name: 'Arrow', frameId: 'g', parentId: 'g',
      x: 500, y: 300, width: 80, height: 60, selrect: { x: 500, y: 300, width: 80, height: 60 },
      content: tri, fills: [{ type: 'solid', color: '#000000', opacity: 1 }] });
    const group = makeDefaultShape({ id: 'g', type: 'group', name: 'G', frameId: 'g', parentId: null,
      x: 500, y: 300, width: 80, height: 60, selrect: { x: 500, y: 300, width: 80, height: 60 },
      childIds: ['p'] });
    return { id: 'pg', name: 'P', background: '#fff', childIds: ['g'], objects: { g: group, p: shape } };
  }

  it.each(['path', 'bool'] as const)('emits document-space SVG for a translated %s', t => {
    const page = pageWith(t);
    const svg = exportShapeSvg(page.objects['p'], page);
    const d = /d="([^"]+)"/.exec(svg)![1];
    // Not the raw relative coords, and not double-offset either.
    expect(d).toContain('M500 300');
    expect(d).toContain('L580 300');
    expect(d).not.toContain('M0 0');
    expect(d).not.toContain('M1000 600');
  });

  it.each(['path', 'bool'] as const)('gives a %s its own outline in CSS output, not a box', t => {
    const page = pageWith(t);
    const s = page.objects['p'];
    const props = shapeToCssProps(s, page);
    // Without this, a crescent icon exported as a filled 80x60 rectangle.
    expect(props['clip-path']).toBe("path('M0 0 L80 0 L40 60 Z')");
    expect(props['width']).toBe('80px');

    const html = shapeToHtml(s, page);
    expect(html).toContain('clip-path');
    const react = shapeToReact(s, page);
    expect(react).toContain('clipPath');
    const tw = shapeToTailwind(s, page);
    expect(tw).toContain('clipPath');
  });

  it('a rect gets no clip-path — it really is a box', () => {
    const page = pageWith('path');
    expect(shapeToCssProps(page.objects['g'], page)['clip-path']).toBeUndefined();
  });

  it('keeps both clips when a path is itself masked', () => {
    const page = pageWith('path');
    const mask = makeDefaultShape({ id: 'm', type: 'circle', name: 'M', frameId: 'g', parentId: 'g',
      x: 500, y: 300, width: 80, height: 60, isMask: true, selrect: { x: 500, y: 300, width: 80, height: 60 } });
    page.objects['m'] = mask;
    page.objects['g'].childIds = ['m', 'p'];
    const html = shapeToHtml(page.objects['g'], page);
    // Outer div carries the ellipse mask, inner div the triangle's own outline — nesting,
    // because one element can only hold one clip-path.
    expect(html).toContain('ellipse(');
    expect(html).toContain("path('M0 0 L80 0 L40 60 Z')");
  });

  it('rebases a path mask onto each clipped element', () => {
    const page = pageWith('path');
    page.objects['p'].isMask = true;
    const photo = makeDefaultShape({ id: 'ph', type: 'rect', name: 'Photo', frameId: 'g', parentId: 'g',
      x: 480, y: 280, width: 200, height: 200, selrect: { x: 480, y: 280, width: 200, height: 200 } });
    page.objects['ph'] = photo;
    page.objects['g'].childIds = ['p', 'ph'];
    const html = frameToHtml(page.objects['g'], page, {});
    const clip = /clip-path:\s*path\('([^']+)'\)/.exec(html)![1];
    // Mask at (500,300), photo at (480,280) → offset (20,20) in the photo's own frame.
    expect(clip).toContain('M20 20');
    expect(clip).toContain('L100 20');
  });
});
