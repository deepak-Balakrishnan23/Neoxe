import { Shape, Page, Fill, Shadow, PathSegment, Stroke, StrokeCap, visiblePaints } from './types';
import { sanitizeSvgMarkup } from './sanitizeSvg';

// ── Code generation: shape → CSS / SVG / HTML / React / Tailwind ───────────────

// Convert a hex + opacity to a CSS color string.
function cssColor(hex: string, opacity = 1): string {
  if (opacity >= 1) return hex;
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
  const n = parseInt(full, 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return `rgba(${r}, ${g}, ${b}, ${round(opacity, 2)})`;
}

function round(n: number, d = 0): number {
  const f = Math.pow(10, d);
  return Math.round(n * f) / f;
}

function fillToCss(fill: Fill): string {
  if (fill.type === 'solid') return cssColor(fill.color, fill.opacity);
  if (fill.type === 'linear-gradient') {
    const angle = Math.round(Math.atan2(fill.endY - fill.startY, fill.endX - fill.startX) * 180 / Math.PI + 90);
    const stops = fill.stops.map(s => `${cssColor(s.color, s.opacity)} ${round(s.offset * 100)}%`).join(', ');
    return `linear-gradient(${angle}deg, ${stops})`;
  }
  if (fill.type === 'radial-gradient') {
    const stops = fill.stops.map(s => `${cssColor(s.color, s.opacity)} ${round(s.offset * 100)}%`).join(', ');
    return `radial-gradient(circle, ${stops})`;
  }
  return 'transparent';
}

function shadowToCss(s: Shadow): string {
  const inset = s.type === 'inner' ? 'inset ' : '';
  return `${inset}${s.offsetX}px ${s.offsetY}px ${s.blur}px ${s.spread}px ${cssColor(s.color, s.opacity)}`;
}

// ── CSS generation ────────────────────────────────────────────────────────────

// A bound design token becomes a CSS custom property, so handed-off code references the
// design system instead of a frozen hex/px literal. `color.brand` → `var(--color-brand)`.
export function tokenCssVar(name: string): string {
  return `var(--${name.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase()})`;
}

function boundVar(shape: Shape, path: string): string | null {
  const t = shape.tokenBindings?.[path];
  return t ? tokenCssVar(t) : null;
}

export function shapeToCssProps(shape: Shape, page?: Page): Record<string, string> {
  shape = visiblePaints(shape);
  const props: Record<string, string> = {};

  // Position relative to the PARENT container (what you'd paste into real CSS),
  // not the page-absolute canvas coordinate — matching Figma's inspect output.
  const parent = page && shape.parentId ? page.objects[shape.parentId] : null;
  // A child of an auto-layout frame is placed by flex/grid, so absolute left/top would
  // fight the layout (and silently break it when pasted). Only shapes in a plain frame —
  // or explicitly marked "absolute position" — get coordinates.
  const inFlow = !!parent?.autoLayout && shape.layoutPositioning !== 'absolute';
  if (inFlow) {
    props['position'] = 'relative';
  } else {
    props['position'] = 'absolute';
    props['left'] = `${round(shape.x - (parent?.x ?? 0))}px`;
    props['top'] = `${round(shape.y - (parent?.y ?? 0))}px`;
  }

  // Sizing. Hug → size to content; Fill → grow into the parent's free space. Emitting a
  // fixed pixel size for these produced code that could not respond the way the design did.
  const horizontal = (parent?.autoLayout?.direction ?? 'horizontal') !== 'vertical';
  const wMode = shape.widthMode ?? 'fixed';
  const hMode = shape.heightMode ?? 'fixed';
  if (inFlow && wMode === 'hug') props['width'] = 'fit-content';
  else if (inFlow && wMode === 'fill' && horizontal) props['flex'] = '1 1 0';
  else if (inFlow && wMode === 'fill') props['align-self'] = 'stretch';
  else props['width'] = `${round(shape.width)}px`;

  if (inFlow && hMode === 'hug') props['height'] = 'fit-content';
  else if (inFlow && hMode === 'fill' && !horizontal) props['flex'] = '1 1 0';
  else if (inFlow && hMode === 'fill') props['align-self'] = 'stretch';
  else props['height'] = `${round(shape.height)}px`;

  if (shape.minWidth != null) props['min-width'] = `${round(shape.minWidth)}px`;
  if (shape.maxWidth != null) props['max-width'] = `${round(shape.maxWidth)}px`;
  if (shape.minHeight != null) props['min-height'] = `${round(shape.minHeight)}px`;
  if (shape.maxHeight != null) props['max-height'] = `${round(shape.maxHeight)}px`;

  const tf = [
    shape.rotation ? `rotate(${shape.rotation}deg)` : '',
    shape.flipX ? 'scaleX(-1)' : '',
    shape.flipY ? 'scaleY(-1)' : '',
  ].filter(Boolean).join(' ');
  if (tf) props['transform'] = tf;
  if (shape.opacity < 1) props['opacity'] = String(round(shape.opacity, 2));
  if (shape.blendMode !== 'normal') props['mix-blend-mode'] = shape.blendMode;

  // Background
  if (shape.fills.length > 0) {
    const solid = shape.fills.find(f => f.type === 'solid');
    const grad = shape.fills.find(f => f.type !== 'solid');
    if (grad) props['background'] = fillToCss(grad);
    else if (solid) props['background'] = boundVar(shape, 'fills.0.color') ?? fillToCss(solid);
  }

  // Border (single stroke → border)
  if (shape.strokes.length > 0) {
    const st = shape.strokes[0];
    const col = boundVar(shape, 'strokes.0.color') ?? cssColor(st.color, st.opacity);
    // Outside stroke → outline (paints outside the box, follows border-radius, no layout
    // shift). Inside/center → border (box-sizing: border-box keeps it inside the box).
    props[st.align === 'outer' ? 'outline' : 'border'] = `${st.width}px ${st.style} ${col}`;
  }

  // Corner radius. This used to be emitted only by the inline-HTML path, so every rounded
  // button and card lost its radius in the CSS / React / Tailwind handoff.
  if (shape.type === 'circle') props['border-radius'] = '50%';
  else {
    const radius = boundVar(shape, 'cornerRadii') ?? cornerRadiusCss(shape);
    if (radius) props['border-radius'] = radius;
  }

  // Shadows. text-shadow has no inset concept, so inner shadows are dropped there (emitting
  // them produced invalid CSS); box-shadow keeps them (shadowToCss adds `inset`).
  const drops = shape.shadows.filter(s => !s.hidden);
  if (drops.length > 0) {
    if (shape.type === 'text') {
      const outer = drops.filter(s => s.type !== 'inner');
      if (outer.length > 0) props['text-shadow'] = outer.map(shadowToCss).join(', ');
    } else {
      props['box-shadow'] = drops.map(shadowToCss).join(', ');
    }
  }

  // Blur
  if (shape.blur && !shape.blur.hidden) {
    if (shape.blur.type === 'layer-blur') props['filter'] = `blur(${shape.blur.value}px)`;
    else props['backdrop-filter'] = `blur(${shape.blur.value}px)`;
  }

  // Layout — emitted from the Figma-style Auto Layout settings (the app's single
  // layout model). horizontal/vertical/wrap map to flexbox, grid to CSS grid.
  if (shape.type === 'frame' && shape.autoLayout) {
    const al = shape.autoLayout;
    if (al.direction === 'grid') {
      props['display'] = 'grid';
      props['grid-template-columns'] = `repeat(${Math.max(1, Math.floor(al.columns ?? 2))}, 1fr)`;
      props['gap'] = `${al.spacing ?? 0}px`;
    } else {
      props['display'] = 'flex';
      const base = al.direction === 'vertical' ? 'column' : 'row';
      props['flex-direction'] = al.reversed ? `${base}-reverse` : base;
      if (al.direction === 'wrap') props['flex-wrap'] = 'wrap';
      props['justify-content'] = mapJustify(al.justifyContent);
      props['align-items'] = mapAlign(al.alignItems);
      if (al.spacing) props['gap'] = boundVar(shape, 'autoLayout.spacing') ?? `${al.spacing}px`;
      else if (boundVar(shape, 'autoLayout.spacing')) props['gap'] = boundVar(shape, 'autoLayout.spacing')!;
    }
    const padVar = boundVar(shape, 'autoLayout.padding');
    props['padding'] = padVar ?? `${al.padding.top}px ${al.padding.right}px ${al.padding.bottom}px ${al.padding.left}px`;
    // W/H already include padding (Figma bakes them in), so the box must size border-box or
    // the emitted padding inflates the element beyond its declared width/height.
    props['box-sizing'] = 'border-box';
    // A container that is itself in a plain (non-auto-layout) frame keeps its coordinates;
    // one inside an auto-layout parent was already set to `relative` above.
    if (!inFlow) {
      delete props['left'];
      delete props['top'];
      props['position'] = 'relative';
    }
  }

  // Typography
  if (shape.type === 'text' && shape.textStyle) {
    const ts = shape.textStyle;
    props['font-family'] = boundVar(shape, 'textStyle.fontFamily') ?? ts.fontFamily;
    props['font-size'] = boundVar(shape, 'textStyle.fontSize') ?? `${ts.fontSize}px`;
    props['font-weight'] = boundVar(shape, 'textStyle.fontWeight') ?? String(ts.fontWeight);
    props['line-height'] = String(ts.lineHeight);
    if (ts.letterSpacing) props['letter-spacing'] = `${ts.letterSpacing}px`;
    props['color'] = boundVar(shape, 'textStyle.color') ?? cssColor(ts.color, ts.opacity);
    if (ts.textDecoration !== 'none') props['text-decoration'] = ts.textDecoration;
    if (ts.textTransform !== 'none') props['text-transform'] = ts.textTransform;
    const align = shape.paragraphs?.[0]?.align;
    if (align && align !== 'left') props['text-align'] = align;
  }

  // A path / bool / vector is not a box: without this it exported as a filled RECTANGLE, so a
  // crescent icon came out as a blue square. `content` is already relative to the shape's own
  // origin, which is exactly the frame `clip-path` uses, so it goes in verbatim. Strokes end
  // up drawn inside the clip; the SVG exporters carry the true outline for anyone who needs
  // the vector itself.
  const geom = geometryClipPath(shape);
  if (geom) props['clip-path'] = geom;

  return props;
}

/** The element's own outline as a CSS clip-path, for shapes whose geometry is a path. */
export function geometryClipPath(shape: Shape): string | null {
  if (shape.type !== 'path' && shape.type !== 'bool' && shape.type !== 'vector') return null;
  if (!shape.content?.length) return null;
  return `path('${pathD(shape.content, 0, 0)}')`;
}

function mapJustify(j: string): string {
  const m: Record<string, string> = { start: 'flex-start', end: 'flex-end', center: 'center', 'space-between': 'space-between', 'space-around': 'space-around', 'space-evenly': 'space-evenly' };
  return m[j] ?? j;
}
function mapAlign(a: string): string {
  const m: Record<string, string> = { start: 'flex-start', end: 'flex-end', center: 'center', stretch: 'stretch' };
  return m[a] ?? a;
}

export function shapeToCss(shape: Shape, selector?: string, page?: Page): string {
  const props = shapeToCssProps(shape, page);
  const body = Object.entries(props).map(([k, v]) => `  ${k}: ${v};`).join('\n');
  const sel = selector ?? `.${cssClassName(shape)}`;
  return `${sel} {\n${body}\n}`;
}

export function cssClassName(shape: Shape): string {
  return shape.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || shape.type;
}

// ── Stroke geometry (shared by the canvas renderer and SVG export) ─────────────

/**
 * Stroke align (inside/outside) only means something for closed geometry. Figma strokes an
 * open path centered whatever the align says, and only open paths get caps / arrowheads.
 */
export function strokeIsClosed(shape: Shape): boolean {
  if (shape.type !== 'path' && shape.type !== 'vector') return true;
  const segs = shape.content ?? [];
  // Closed iff the LAST subpath ends with Z (that's where an end cap would go).
  for (let i = segs.length - 1; i >= 0; i--) {
    if (segs[i].verb === 'Z') return true;
    if (segs[i].verb !== 'M') return false;
  }
  return false;
}

export function strokeLineCap(cap: StrokeCap): 'butt' | 'round' | 'square' {
  return cap === 'round' || cap === 'square' ? cap : 'butt';
}

/** Dash pattern for a stroke style, in px of the VISIBLE stroke width. null = solid. */
export function strokeDash(stroke: Pick<Stroke, 'style' | 'width'>): number[] | null {
  if (stroke.style === 'dashed') return [stroke.width * 3, stroke.width * 2];
  if (stroke.style === 'dotted') return [stroke.width, stroke.width];
  return null;
}

/**
 * Figma "line arrow" at the END of a path: two wings at ±30° off the end tangent, length
 * max(6, 3×strokeWidth). Returns [wing, tip, wing] in the path's own coords (draw as a
 * polyline), or null when the path has no usable end direction or ends closed.
 */
export function arrowHead(segs: PathSegment[], strokeWidth: number): [number, number][] | null {
  let cx = NaN, cy = NaN, fx = NaN, fy = NaN, closed = false;
  for (const { verb, coords: c } of segs) {
    if (verb === 'Z') { closed = true; continue; }
    closed = false;
    const n = c.length, ex = c[n - 2], ey = c[n - 1];
    if (verb === 'M') { fx = fy = NaN; cx = ex; cy = ey; continue; }
    // Tangent source: the last control point distinct from the end, else the segment start.
    // A zero-length segment keeps the previous direction (still valid: end == start).
    let px = cx, py = cy;
    for (let i = n - 4; i >= 0; i -= 2) if (c[i] !== ex || c[i + 1] !== ey) { px = c[i]; py = c[i + 1]; break; }
    if (px !== ex || py !== ey) { fx = px; fy = py; }
    cx = ex; cy = ey;
  }
  if (closed || Number.isNaN(fx) || Number.isNaN(cx)) return null;
  const a = Math.atan2(cy - fy, cx - fx);
  const len = Math.max(6, 3 * strokeWidth);
  const wing = (s: number): [number, number] => [cx - len * Math.cos(a + s), cy - len * Math.sin(a + s)];
  return [wing(Math.PI / 6), [cx, cy], wing(-Math.PI / 6)];
}

// ── SVG generation ────────────────────────────────────────────────────────────

export function shapeToSvg(shape: Shape, page: Page): string {
  return renderSvgShape(shape, page);
}

// `images` (imageId → base64 data-url) lets image / imported-SVG nodes embed inline so the
// exported SVG is fully self-contained — no file paths, no external URLs.
function renderSvgShape(shape: Shape, page: Page, images?: Record<string, string>): string {
  shape = visiblePaints(shape);
  const cx = round(shape.x + shape.width / 2), cy = round(shape.y + shape.height / 2);
  const tfParts = [
    shape.rotation ? `rotate(${shape.rotation} ${cx} ${cy})` : '',
    shape.flipX || shape.flipY ? `translate(${cx} ${cy}) scale(${shape.flipX ? -1 : 1} ${shape.flipY ? -1 : 1}) translate(${-cx} ${-cy})` : '',
  ].filter(Boolean).join(' ');
  const transform = tfParts ? ` transform="${tfParts}"` : '';
  const opacity = shape.opacity < 1 ? ` opacity="${round(shape.opacity, 2)}"` : '';

  const fill = shape.fills.find(f => f.type === 'solid');
  const fillAttr = fill && fill.type === 'solid' ? ` fill="${fill.color}"` : ' fill="none"';
  const fillOp = fill && fill.opacity < 1 ? ` fill-opacity="${round(fill.opacity, 2)}"` : '';

  const stroke = shape.strokes[0];
  const closed = strokeIsClosed(shape);
  const align = stroke && closed ? stroke.align : 'center';
  // plain = arrowhead: no dash, no cap (it's a miter-joined polyline).
  const strokeAttrs = (st: Stroke, w: number, plain = false): string => {
    const cap = strokeLineCap(st.cap), dash = plain ? null : strokeDash(st);
    return ` stroke="${st.color}" stroke-width="${round(w, 2)}"`
      + (st.opacity < 1 ? ` stroke-opacity="${round(st.opacity, 2)}"` : '')
      + (!plain && cap !== 'butt' ? ` stroke-linecap="${cap}"` : '')
      + (dash ? ` stroke-dasharray="${dash.map(n => round(n, 2)).join(' ')}"` : '');
  };

  const common = `${fillAttr}${fillOp}${stroke ? strokeAttrs(stroke, stroke.width) : ''}${opacity}${transform}`;

  // Geometry with stroke align / arrowhead. Inside = 2× stroke clipped to the shape; outside =
  // 2× stroke masked to everything but the shape (Figma's own SVG export does the same).
  const paint = (geom: (attrs: string) => string): string => {
    const arrow = stroke && !closed && stroke.cap === 'arrow' && shape.content
      ? arrowHead(shape.content, stroke.width) : null;
    if (!stroke || (align === 'center' && !arrow)) return geom(common);
    let out: string;
    if (align === 'center') out = geom(`${fillAttr}${fillOp}${strokeAttrs(stroke, stroke.width)}`);
    else {
      const id = `stroke-${shape.id}`;
      const B = 100000;
      const def = align === 'inner'
        ? `<clipPath id="${id}">${geom('')}</clipPath>`
        : `<mask id="${id}" maskUnits="userSpaceOnUse" x="${-B}" y="${-B}" width="${2 * B}" height="${2 * B}"><rect x="${-B}" y="${-B}" width="${2 * B}" height="${2 * B}" fill="#fff" />${geom(' fill="#000"')}</mask>`;
      const ref = align === 'inner' ? `clip-path="url(#${id})"` : `mask="url(#${id})"`;
      out = def + geom(`${fillAttr}${fillOp}`) + geom(` fill="none"${strokeAttrs(stroke, stroke.width * 2)} ${ref}`);
    }
    if (arrow) {
      const d = 'M' + arrow.map(([x, y]) => `${round(x + shape.x, 2)} ${round(y + shape.y, 2)}`).join(' L');
      out += `<path d="${d}" fill="none"${strokeAttrs(stroke, stroke.width, true)} />`;
    }
    return `<g${opacity}${transform}>${out}</g>`;
  };

  switch (shape.type) {
    case 'rect':
    case 'frame':
      return paint(a => `<rect x="${round(shape.x)}" y="${round(shape.y)}" width="${round(shape.width)}" height="${round(shape.height)}"${a} />`);
    case 'circle':
      return paint(a => `<ellipse cx="${round(shape.x + shape.width / 2)}" cy="${round(shape.y + shape.height / 2)}" rx="${round(shape.width / 2)}" ry="${round(shape.height / 2)}"${a} />`);
    case 'text': {
      const ts = shape.textStyle;
      const text = (shape.paragraphs ?? []).flatMap(p => p.spans.map(s => s.text)).join('');
      const fontAttr = ts ? ` font-family="${ts.fontFamily}" font-size="${ts.fontSize}" font-weight="${ts.fontWeight}" fill="${ts.color}"` : '';
      return `<text x="${round(shape.x)}" y="${round(shape.y + (ts?.fontSize ?? 16))}"${fontAttr}${opacity}${transform}>${escapeXml(text)}</text>`;
    }
    case 'path':
    case 'bool': {
      // `content` is origin-relative; SVG here is emitted in document space.
      const d = pathD(shape.content ?? [], shape.x, shape.y);
      return paint(a => `<path d="${d}"${a} />`);
    }
    // Imported SVG / vector group: embed the stored inner markup, scaled from its original
    // viewBox to the node's current box and translated to the node's position.
    case 'svg':
    case 'vector': {
      const inner = shape.svgInnerHTML;
      if (inner) {
        const ow = shape.svgOriginalWidth || shape.width || 1;
        const oh = shape.svgOriginalHeight || shape.height || 1;
        const sx = round(shape.width / ow, 4), sy = round(shape.height / oh, 4);
        return `<g transform="translate(${round(shape.x)} ${round(shape.y)}) scale(${sx} ${sy})"${opacity}>${inner}</g>`;
      }
      if (shape.content && shape.content.length) {
        const d = pathD(shape.content, shape.x, shape.y);
        return paint(a => `<path d="${d}"${a} />`);
      }
      return '';
    }
    // Raster image: embed as a base64 data-url (self-contained). Never a file path.
    case 'image': {
      const href = shape.imageId ? images?.[shape.imageId] : undefined;
      if (!href) return '';
      return `<image x="${round(shape.x)}" y="${round(shape.y)}" width="${round(shape.width)}" height="${round(shape.height)}" href="${href}" preserveAspectRatio="none"${opacity}${transform} />`;
    }
    default:
      return '';
  }
}

// Export ONE node to a standalone, self-contained SVG. For an imported SVG node with full
// stored markup, the markup is used directly (most faithful); otherwise the node's subtree
// is rendered. viewBox is the node's own bounds, so the file matches the node's W/H exactly.
export function exportShapeSvg(shape: Shape, page: Page, images?: Record<string, string>): string {
  const w = Math.round(shape.width), h = Math.round(shape.height);
  // CASE 1 — imported SVG: reuse the stored markup directly (most faithful). Prefer the
  // inner markup (clean viewBox control); fall back to the full <svg> content, re-sized.
  if (shape.type === 'svg' && (shape.svgInnerHTML || shape.svgContent)) {
    const ow = shape.svgOriginalWidth || shape.width || w;
    const oh = shape.svgOriginalHeight || shape.height || h;
    if (shape.svgInnerHTML) {
      return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}" viewBox="0 0 ${round(ow)} ${round(oh)}">\n  ${shape.svgInnerHTML}\n</svg>`;
    }
    // Full content fallback: force the outer <svg> to the node's W/H, add a viewBox if missing.
    let s = shape.svgContent!
      .replace(/(<svg\b[^>]*?)\swidth="[^"]*"/i, '$1')
      .replace(/(<svg\b[^>]*?)\sheight="[^"]*"/i, '$1')
      .replace(/<svg\b/i, `<svg width="${w}" height="${h}"`);
    if (!/viewBox=/i.test(s)) s = s.replace(/<svg\b/i, `<svg viewBox="0 0 ${round(ow)} ${round(oh)}"`);
    return s;
  }
  // CASE 2 — frame/group/other: render the node's subtree (images embedded as base64).
  return frameToSvg(shape, page, images);
}

// Render a single frame + its descendants to a self-contained SVG, with the
// viewBox set to the frame's bounds (coordinates stay absolute/page-space).
// images: imageId → base64 data-url, embedded inline for portability.
// Wrap an SVG element in a clipped <g> when a mask applies to it.
function wrapClip(markup: string, clipId: string | null): string {
  return clipId ? `<g clip-path="url(#${clipId})">${markup}</g>` : markup;
}

/**
 * Flatten a subtree for SVG export, resolving masks. Returns the shapes to draw (masks are
 * not drawn), the clipPath id each one needs, and the <defs> that define them.
 */
function flattenForSvg(page: Page, rootIds: string[], seedMask: Shape | null = null): {
  flat: { shape: Shape; clipId: string | null }[];
  defs: string;
} {
  const flat: { shape: Shape; clipId: string | null }[] = [];
  const clipIds = new Map<string, string>();   // mask shape id → clipPath id
  const defs: string[] = [];

  const clipIdFor = (mask: Shape): string => {
    let id = clipIds.get(mask.id);
    if (!id) {
      id = `mask-${mask.id}`;
      clipIds.set(mask.id, id);
      defs.push(`<clipPath id="${id}">${renderSvgShape({ ...mask, opacity: 1, strokes: [] }, page)}</clipPath>`);
    }
    return id;
  };

  const walk = (ids: string[], inherited: Shape | null) => {
    let mask = inherited;
    for (const id of ids) {
      const s = page.objects[id];
      if (!s || s.hidden) continue;
      if (s.isMask) { mask = s; continue; }     // clips the siblings that follow
      flat.push({ shape: s, clipId: mask ? clipIdFor(mask) : null });
      if (s.type === 'bool') continue;           // operands are not painted
      walk(s.childIds, mask);
    }
  };
  walk(rootIds, seedMask);
  return { flat, defs: defs.length ? `<defs>${defs.join('')}</defs>` : '' };
}

export function frameToSvg(frame: Shape, page: Page, images?: Record<string, string>): string {
  const { flat, defs } = flattenForSvg(page, frame.childIds);
  // Frame's own fill draws as the screen background; include it, then the children.
  const body = [
    renderSvgShape(frame, page, images),
    ...flat.map(({ shape, clipId }) => wrapClip(renderSvgShape(shape, page, images), clipId)),
  ].join('\n    ');

  // Emit a FRAME-LOCAL, 0-based SVG: viewBox starts at 0,0 and a single translate group
  // shifts the frame's absolute child coords into frame space. This renders identically in
  // any viewer (browser/Figma/Illustrator) AND re-imports faithfully — the importer keys off
  // the viewBox size and element transforms, so a negative/offset viewBox (the old absolute
  // form) made re-imported content land outside the box and appear empty.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${round(frame.width)}" height="${round(frame.height)}" viewBox="0 0 ${round(frame.width)} ${round(frame.height)}">${defs}\n  <g transform="translate(${round(-frame.x)} ${round(-frame.y)})">\n    ${body}\n  </g>\n</svg>`;
}

// ── DOM-hybrid frame renderer (for the HTML prototype) ─────────────────────────
// Renders a frame and its descendants as absolutely-positioned HTML so a developer
// can open DevTools and inspect the REAL CSS (gradients, shadows, typography…).
// Boxes/text/images become <div>; vector/path/bool/svg nodes embed inline <svg>.
// Coordinates are made frame-relative so the whole thing drops into a sized container.

function propsToInline(props: Record<string, string>): string {
  return Object.entries(props).map(([k, v]) => `${k}:${v}`).join(';');
}

function cornerRadiusCss(shape: Shape): string | null {
  const c = shape.cornerRadii;
  if (!c) return null;
  if (c.tl === c.tr && c.tr === c.br && c.br === c.bl) return c.tl ? `${round(c.tl)}px` : null;
  return `${round(c.tl)}px ${round(c.tr)}px ${round(c.br)}px ${round(c.bl)}px`;
}

function textToHtml(shape: Shape): string {
  const paras = shape.paragraphs ?? [];
  if (paras.length === 0) return '';
  return paras.map(p => {
    const inner = p.spans.map(sp => {
      const st = sp.style;
      const text = escapeXml(sp.text).replace(/\n/g, '<br>');
      if (!st) return text;
      const parts: string[] = [];
      if (st.fontFamily) parts.push(`font-family:${st.fontFamily}`);
      if (st.fontSize) parts.push(`font-size:${round(st.fontSize)}px`);
      if (st.fontWeight) parts.push(`font-weight:${st.fontWeight}`);
      if (st.color) parts.push(`color:${cssColor(st.color, st.opacity ?? 1)}`);
      if (st.letterSpacing) parts.push(`letter-spacing:${st.letterSpacing}px`);
      if (st.textDecoration && st.textDecoration !== 'none') parts.push(`text-decoration:${st.textDecoration}`);
      if (st.textTransform && st.textTransform !== 'none') parts.push(`text-transform:${st.textTransform}`);
      return parts.length ? `<span style="${parts.join(';')}">${text}</span>` : text;
    }).join('');
    const align = p.align && p.align !== 'left' ? `text-align:${p.align}` : '';
    return `<div${align ? ` style="${align}"` : ''}>${inner || '<br>'}</div>`;
  }).join('');
}

/**
 * A CSS `clip-path` describing a mask shape, expressed relative to the clipped element's own
 * top-left (`ox`, `oy` is the element's document origin). The flattened HTML export has no
 * nesting to hang a real mask off, so the clip is applied to each masked sibling directly.
 */
/**
 * Serialise path segments to an SVG `d`, translating origin-relative coords by (ox, oy).
 * Every stored `content` array is relative to its own shape's origin.
 */
function pathD(segs: PathSegment[], ox: number, oy: number): string {
  return segs
    .map(seg => seg.verb + seg.coords.map((c, i) => round(c + (i % 2 === 0 ? ox : oy), 2)).join(' '))
    .join(' ');
}

function maskClipPath(mask: Shape, ox: number, oy: number): string | null {
  const dx = mask.x - ox;
  const dy = mask.y - oy;
  if (mask.type === 'circle') {
    const rx = round(mask.width / 2, 2);
    const ry = round(mask.height / 2, 2);
    return `ellipse(${rx}px ${ry}px at ${round(dx + rx, 2)}px ${round(dy + ry, 2)}px)`;
  }
  if ((mask.type === 'path' || mask.type === 'bool' || mask.type === 'vector') && mask.content?.length) {
    // Mask `content` is relative to the MASK's origin; the clip-path is relative to the
    // CLIPPED element's origin, so shift by the offset between the two.
    return `path('${pathD(mask.content, dx, dy)}')`;
  }
  const r = cornerRadiusCss(mask);
  const inset = `inset(${round(dy, 2)}px ${round(-(dx + mask.width), 2)}px ${round(-(dy + mask.height), 2)}px ${round(dx, 2)}px${r ? ` round ${r}` : ''})`;
  return inset;
}

function shapeToHtmlEl(s: Shape, page: Page, images: Record<string, string> | undefined, ox: number, oy: number, mask?: Shape): string {
  const left = round(s.x - ox), top = round(s.y - oy);
  const w = round(s.width), h = round(s.height);

  // Vector / path / bool → inline SVG positioned over the box (viewBox = page coords).
  if (s.type === 'path' || s.type === 'bool' || s.type === 'vector') {
    const style = `position:absolute;left:${left}px;top:${top}px;width:${w}px;height:${h}px;overflow:visible`;
    return `<svg style="${style}" viewBox="${round(s.x)} ${round(s.y)} ${w} ${h}">${renderSvgShape(s, page)}</svg>`;
  }
  // Imported SVG markup → embed, scaled into the box.
  if (s.type === 'svg' && (s.svgInnerHTML || s.svgContent)) {
    const style = `position:absolute;left:${left}px;top:${top}px;width:${w}px;height:${h}px`;
    if (s.svgInnerHTML) {
      const vb = s.svgOriginalWidth && s.svgOriginalHeight ? `0 0 ${s.svgOriginalWidth} ${s.svgOriginalHeight}` : `0 0 ${w} ${h}`;
      return `<svg style="${style}" viewBox="${vb}" preserveAspectRatio="none">${s.svgInnerHTML}</svg>`;
    }
    // svgContent is RAW imported file text (unlike svgInnerHTML, which was sanitized on
    // import) — sanitize before embedding in the exported/presented HTML or a crafted SVG
    // could run script when the prototype is opened.
    return `<div style="${style};overflow:hidden">${sanitizeSvgMarkup(s.svgContent!)}</div>`;
  }

  const props = shapeToCssProps(s);
  props['left'] = `${left}px`;
  props['top'] = `${top}px`;
  // The prototype flattens the subtree: every descendant is emitted as an
  // absolutely-positioned SIBLING with the engine's final x/y already baked in
  // (flat coordinate model). Re-emitting the auto-layout CSS here would apply
  // layout twice — position:relative puts the div back into block flow (each
  // auto-layout frame pushes the next one down by its own height) and padding
  // inflates the painted box — so strip every flow property and pin absolute.
  delete props['display'];
  delete props['flex-direction'];
  delete props['flex-wrap'];
  delete props['justify-content'];
  delete props['align-items'];
  delete props['gap'];
  delete props['grid-template-columns'];
  delete props['padding'];
  props['position'] = 'absolute';
  // Borders must not grow the box beyond the shape's stored width/height.
  if (props['border']) props['box-sizing'] = 'border-box';
  // The canvas never paints fills behind text glyphs — don't paint them here either.
  if (s.type === 'text') delete props['background'];
  if (s.clipContent) props['overflow'] = 'hidden';
  if (mask) {
    const clip = maskClipPath(mask, s.x, s.y);
    if (clip) props['clip-path'] = clip;
  }

  if (s.type === 'image' && s.imageId && images?.[s.imageId]) {
    props['background-image'] = `url(${images[s.imageId]})`;
    props['background-size'] = '100% 100%';
    props['background-repeat'] = 'no-repeat';
    return `<div style="${propsToInline(props)}"></div>`;
  }
  if (s.type === 'text') {
    return `<div style="${propsToInline(props)}">${textToHtml(s)}</div>`;
  }
  // rect / frame / group / circle / fallback
  return `<div style="${propsToInline(props)}"></div>`;
}

export function frameToHtml(frame: Shape, page: Page, images?: Record<string, string>): string {
  const ox = frame.x, oy = frame.y;
  const flat: Shape[] = [];
  const seen = new Set<string>();
  // Which mask (if any) applies to each emitted shape. A mask clips the siblings after it,
  // and — because the export flattens the tree — everything inside those siblings too.
  const maskFor = new Map<string, Shape>();
  const collect = (id: string, inherited: Shape | null) => {
    if (seen.has(id)) return;
    const s = page.objects[id];
    if (!s || s.hidden) return;
    seen.add(id);
    if (s.isMask) return;                 // a mask paints nothing of its own
    if (inherited) maskFor.set(s.id, inherited);
    flat.push(s);
    // A bool paints only its own combined outline; its operands stay editable but unpainted.
    if (s.type === 'bool') return;
    let childMask: Shape | null = inherited;
    for (const cid of s.childIds) {
      const child = page.objects[cid];
      if (child && !child.hidden && child.isMask) { childMask = child; continue; }
      collect(cid, childMask);
    }
  };
  flat.push(frame); seen.add(frame.id);   // frame fill = screen backdrop
  {
    let m: Shape | null = null;
    for (const cid of frame.childIds) {
      const child = page.objects[cid];
      if (child && !child.hidden && child.isMask) { m = child; continue; }
      collect(cid, m);
    }
  }

  // Adopt loose top-level shapes that visually sit inside this frame. A shape can look
  // like it's "in" a frame while actually being a page-level sibling (drawn before the
  // frame existed, dropped from another frame, etc.). Without this, Present renders those
  // frames blank even though the editor shows content — the "click → blank white screen"
  // report. Other top-level frames are excluded (they're their own screens); the frame's
  // overflow:hidden clips anything that pokes past the edge.
  const cx0 = frame.x, cy0 = frame.y, cx1 = frame.x + frame.width, cy1 = frame.y + frame.height;
  for (const id of page.childIds) {
    const s = page.objects[id];
    if (!s || s.hidden || s.type === 'frame' || seen.has(id)) continue;
    const scx = s.x + s.width / 2, scy = s.y + s.height / 2;
    if (scx >= cx0 && scx <= cx1 && scy >= cy0 && scy <= cy1) collect(id, null);
  }

  const body = flat.map(s => shapeToHtmlEl(s, page, images, ox, oy, maskFor.get(s.id))).join('\n        ');
  return `<div class="frame-root" style="position:relative;width:${round(frame.width)}px;height:${round(frame.height)}px;overflow:hidden">\n        ${body}\n      </div>`;
}

// Full-page SVG export
export function pageToSvg(page: Page, images?: Record<string, string>): string {
  // Compute bounds
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const { flat, defs } = flattenForSvg(page, page.childIds);
  for (const { shape: s } of flat) {
    minX = Math.min(minX, s.selrect.x); minY = Math.min(minY, s.selrect.y);
    maxX = Math.max(maxX, s.selrect.x + s.selrect.width);
    maxY = Math.max(maxY, s.selrect.y + s.selrect.height);
  }
  if (!isFinite(minX)) { minX = 0; minY = 0; maxX = 100; maxY = 100; }

  const w = maxX - minX, h = maxY - minY;
  const body = flat.map(({ shape, clipId }) => wrapClip(renderSvgShape(shape, page, images), clipId)).join('\n    ');
  // 0-based viewBox + translate group (see frameToSvg) so the file round-trips on re-import.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${round(w)}" height="${round(h)}" viewBox="0 0 ${round(w)} ${round(h)}">${defs}\n  <g transform="translate(${round(-minX)} ${round(-minY)})">\n    ${body}\n  </g>\n</svg>`;
}

// ── HTML generation ───────────────────────────────────────────────────────────

// ── HTML + stylesheet ────────────────────────────────────────────────────────
// Emits the markup AND the stylesheet it references. The markup alone used to be
// unusable: it named classes that were defined nowhere. Shapes whose CSS is byte-identical
// share one class, so three identical card instances produce one rule, not three.

export function shapeToHtml(shape: Shape, page: Page): string {
  const rules = new Map<string, string>();   // css body → class name
  const taken = new Set<string>();

  const classFor = (s: Shape, mask?: Shape, dropGeometryClip = false): string => {
    const props = shapeToCssProps(s, page);
    if (dropGeometryClip) delete props['clip-path'];
    if (mask) {
      const clip = maskClipPath(mask, s.x, s.y);
      // One element can carry only one clip-path. When the shape has its own outline AND a
      // mask over it, the caller nests: outer div masks, inner div holds the outline.
      if (clip) props['clip-path'] = clip;
    }
    const body = Object.entries(props).map(([k, v]) => `  ${k}: ${v};`).join('\n');
    const existing = rules.get(body);
    if (existing) return existing;
    const base = cssClassName(s);
    let name = base;
    let i = 2;
    while (taken.has(name)) name = `${base}-${i++}`;
    taken.add(name);
    rules.set(body, name);
    return name;
  };

  const markup = (s: Shape, depth: number, mask?: Shape): string => {
    const pad = '  '.repeat(depth);
    // Own outline + a mask over it → nest, so neither clip is lost.
    if (mask && geometryClipPath(s)) {
      const outer = classFor({ ...s, type: 'rect', content: undefined } as Shape, mask);
      const inner = classFor(s, undefined);
      return `${pad}<div class="${outer}">\n${pad}  <div class="${inner}"></div>\n${pad}</div>`;
    }
    const cls = classFor(s, mask);
    if (s.type === 'text') {
      const text = (s.paragraphs ?? []).flatMap(p => p.spans.map(sp => sp.text)).join('\n');
      return `${pad}<div class="${cls}">${escapeXml(text)}</div>`;
    }
    const kids = s.type === 'bool' ? []
      : s.childIds.map(id => page.objects[id]).filter((c): c is Shape => !!c && !c.hidden);
    if (kids.length === 0) return `${pad}<div class="${cls}"></div>`;
    // A mask child clips its later siblings and is not emitted itself.
    let childMask: Shape | undefined;
    const rendered: string[] = [];
    for (const c of kids) {
      if (c.isMask) { childMask = c; continue; }
      rendered.push(markup(c, depth + 1, childMask));
    }
    if (rendered.length === 0) return `${pad}<div class="${cls}"></div>`;
    return `${pad}<div class="${cls}">\n${rendered.join('\n')}\n${pad}</div>`;
  };

  const body = markup(shape, 0);
  const css = [...rules.entries()].map(([b, n]) => `.${n} {\n${b}\n}`).join('\n\n');
  return `<style>\n${css}\n</style>\n\n${body}`;
}

// ── React ────────────────────────────────────────────────────────────────────
// Renders the whole subtree, and lifts each component instance into its own reusable
// function component — so a page with six buttons emits one <ButtonPrimary /> definition
// and six call sites. Previously this returned a single childless <div>, which meant a
// Button exported as an empty box with no label.

export function shapeToReact(shape: Shape, page: Page): string {
  const defs = new Map<string, string>();       // masterId → component source
  const names = new Map<string, string>();      // masterId → component name
  const taken = new Set<string>();

  const uniqueName = (base: string): string => {
    const root = pascalCase(base) || 'Component';
    let name = root;
    let i = 2;
    while (taken.has(name)) name = `${root}${i++}`;
    taken.add(name);
    return name;
  };

  const node = (s: Shape, depth: number, isComponentRoot: boolean): string => {
    const pad = '  '.repeat(depth);
    if (s.masterId && !isComponentRoot) {
      let name = names.get(s.masterId);
      if (!name) {
        name = uniqueName(s.name);
        names.set(s.masterId, name);
        defs.set(s.masterId, '');               // reserve the slot before recursing
        defs.set(s.masterId, component(s, name));
      }
      return `${pad}<${name} />`;
    }
    const style = cssToReactStyle(shapeToCssProps(s, page), depth + 1);
    const kids = s.type === 'bool' ? []
      : s.childIds.map(id => page.objects[id]).filter((c): c is Shape => !!c && !c.hidden);
    const text = s.type === 'text'
      ? (s.paragraphs ?? []).flatMap(p => p.spans.map(sp => sp.text)).join('\n')
      : '';
    if (!kids.length && !text) return `${pad}<div style={${style}} />`;
    const inner = text
      ? `${pad}  {${JSON.stringify(text)}}`
      : kids.map(c => node(c, depth + 1, false)).join('\n');
    return `${pad}<div style={${style}}>\n${inner}\n${pad}</div>`;
  };

  const component = (s: Shape, name: string): string =>
    `function ${name}() {\n  return (\n${node(s, 2, true)}\n  );\n}`;

  const rootName = uniqueName(shape.name);
  const rootSrc = component(shape, rootName);
  // Definitions first so the root reads top-down like hand-written code.
  return [...defs.values()].concat(rootSrc).join('\n\n');
}

// ── Tailwind ─────────────────────────────────────────────────────────────────

export function shapeToTailwind(shape: Shape, page?: Page): string {
  const classesFor = (s: Shape): string[] => {
    s = visiblePaints(s);
    const classes: string[] = [];
    if (s.flipX) classes.push('-scale-x-100');
    if (s.flipY) classes.push('-scale-y-100');
    const parent = page && s.parentId ? page.objects[s.parentId] : null;
    const inFlow = !!parent?.autoLayout && s.layoutPositioning !== 'absolute';
    // Absolute page coordinates on a flex child were plainly wrong — and meaningless even
    // on a root frame. Only position what the parent doesn't lay out.
    if (!inFlow) {
      classes.push('absolute',
        `left-[${round(s.x - (parent?.x ?? 0))}px]`,
        `top-[${round(s.y - (parent?.y ?? 0))}px]`);
    } else {
      classes.push('relative');
    }
    const horizontal = (parent?.autoLayout?.direction ?? 'horizontal') !== 'vertical';
    const wMode = s.widthMode ?? 'fixed';
    const hMode = s.heightMode ?? 'fixed';
    if (inFlow && wMode === 'hug') classes.push('w-fit');
    else if (inFlow && wMode === 'fill') classes.push(horizontal ? 'flex-1' : 'self-stretch');
    else classes.push(`w-[${round(s.width)}px]`);
    if (inFlow && hMode === 'hug') classes.push('h-fit');
    else if (inFlow && hMode === 'fill') classes.push(horizontal ? 'self-stretch' : 'flex-1');
    else classes.push(`h-[${round(s.height)}px]`);

    const fill = s.fills.find(f => f.type === 'solid');
    if (fill && fill.type === 'solid') classes.push(`bg-[${fill.color}]`);
    if (s.strokes.length > 0) classes.push('border', `border-[${round(s.strokes[0].width)}px]`, `border-[${s.strokes[0].color}]`);
    if (s.type === 'circle') classes.push('rounded-full');
    else {
      const c = s.cornerRadii;
      if (c) {
        if (c.tl === c.tr && c.tr === c.br && c.br === c.bl) { if (c.tl) classes.push(`rounded-[${round(c.tl)}px]`); }
        else classes.push(`rounded-tl-[${round(c.tl)}px]`, `rounded-tr-[${round(c.tr)}px]`, `rounded-br-[${round(c.br)}px]`, `rounded-bl-[${round(c.bl)}px]`);
      }
    }
    if (s.opacity < 1) classes.push(`opacity-[${round(s.opacity, 2)}]`);
    if (s.rotation) classes.push(`rotate-[${s.rotation}deg]`);
    if (s.clipContent) classes.push('overflow-hidden');

    if (s.type === 'frame' && s.autoLayout) {
      const al = s.autoLayout;
      if (al.direction === 'grid') {
        classes.push('grid', `grid-cols-${Math.max(1, Math.floor(al.columns ?? 2))}`);
      } else {
        classes.push('flex');
        if (al.direction === 'vertical') classes.push(al.reversed ? 'flex-col-reverse' : 'flex-col');
        else if (al.reversed) classes.push('flex-row-reverse');
        if (al.direction === 'wrap') classes.push('flex-wrap');
        const jmap: Record<string, string> = { start: 'justify-start', center: 'justify-center', end: 'justify-end', 'space-between': 'justify-between', 'space-around': 'justify-around', 'space-evenly': 'justify-evenly' };
        classes.push(jmap[al.justifyContent] ?? '');
        const amap: Record<string, string> = { start: 'items-start', center: 'items-center', end: 'items-end' };
        classes.push(amap[al.alignItems] ?? '');
      }
      if (al.spacing) classes.push(`gap-[${al.spacing}px]`);
      const p = al.padding;
      if (p.top === p.bottom && p.left === p.right && p.top === p.left) { if (p.top) classes.push(`p-[${p.top}px]`); }
      else {
        if (p.top === p.bottom) { if (p.top) classes.push(`py-[${p.top}px]`); }
        else classes.push(`pt-[${p.top}px]`, `pb-[${p.bottom}px]`);
        if (p.left === p.right) { if (p.left) classes.push(`px-[${p.left}px]`); }
        else classes.push(`pl-[${p.left}px]`, `pr-[${p.right}px]`);
      }
      classes.push('box-border');
    }

    if (s.type === 'text' && s.textStyle) {
      const ts = s.textStyle;
      classes.push(`text-[${round(ts.fontSize)}px]`, `font-[${ts.fontWeight}]`, `text-[${ts.color}]`);
      if (ts.textDecoration === 'underline') classes.push('underline');
      else if (ts.textDecoration === 'line-through') classes.push('line-through');
      if (ts.textTransform === 'uppercase') classes.push('uppercase');
      else if (ts.textTransform === 'lowercase') classes.push('lowercase');
      else if (ts.textTransform === 'capitalize') classes.push('capitalize');
      const align = s.paragraphs?.[0]?.align;
      if (align === 'center') classes.push('text-center');
      else if (align === 'right') classes.push('text-right');
      else if (align === 'justify') classes.push('text-justify');
    }
    return classes.filter(Boolean);
  };

  const node = (s: Shape, depth: number): string => {
    const pad = '  '.repeat(depth);
    const cls = classesFor(s).join(' ');
    // An arbitrary outline is not expressible as a utility class, and forcing it into one
    // would be unreadable — a path shape carries its clip in an inline style instead.
    const geom = geometryClipPath(s);
    const attrs = `className="${cls}"${geom ? ` style={{ clipPath: "${geom.replace(/"/g, '&quot;')}" }}` : ''}`;
    if (s.type === 'text') {
      const text = (s.paragraphs ?? []).flatMap(p => p.spans.map(sp => sp.text)).join('\n');
      return `${pad}<div ${attrs}>${escapeXml(text)}</div>`;
    }
    const kids = (page && s.type !== 'bool')
      ? s.childIds.map(id => page.objects[id]).filter((c): c is Shape => !!c && !c.hidden) : [];
    if (kids.length === 0) return `${pad}<div ${attrs}></div>`;
    return `${pad}<div ${attrs}>\n${kids.map(c => node(c, depth + 1)).join('\n')}\n${pad}</div>`;
  };

  return node(shape, 0);
}

function cssToReactStyle(props: Record<string, string>, depth = 3): string {
  const pad = '  '.repeat(depth);
  const entries = Object.entries(props).map(([k, v]) => {
    const camelKey = k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const val = /^\d+(\.\d+)?$/.test(v) ? v : `'${v}'`;
    return `${pad}  ${camelKey}: ${val}`;
  });
  return `{\n${entries.join(',\n')}\n${pad}}`;
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function pascalCase(s: string): string {
  return s.replace(/[^a-zA-Z0-9]+(.)/g, (_, c) => c.toUpperCase()).replace(/^[a-z]/, c => c.toUpperCase()).replace(/[^a-zA-Z0-9]/g, '') || 'Component';
}

export type CodeFormat = 'css' | 'svg' | 'html' | 'react' | 'tailwind';

export function generateCode(shape: Shape, page: Page, format: CodeFormat): string {
  switch (format) {
    case 'css': return shapeToCss(shape, undefined, page);
    case 'svg': return shapeToSvg(shape, page);
    case 'html': return shapeToHtml(shape, page);
    case 'react': return shapeToReact(shape, page);
    case 'tailwind': return shapeToTailwind(shape, page);
  }
}
