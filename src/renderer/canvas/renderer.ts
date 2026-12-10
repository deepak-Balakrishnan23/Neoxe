import { Shape, Page, Fill, GradientStop, TextStyle, TextParagraph, Stroke, visiblePaints } from '../../shared/types';
import { arrowHead, strokeDash, strokeIsClosed, strokeLineCap } from '../../shared/codegen';
import { canvasColors as CC } from '../theme';
import { wrapLines } from './textLayout';
import { ensureFontLoaded } from './fontLoader';

// Module-level editing id — set per render frame so drawText can see it without
// threading the value through every function signature.
let _editingTextId: string | null = null;
// Shapes currently owned by a DOM edit overlay (vector/svg/path edit) — the canvas skips
// drawing these so the crisp editable overlay shows instead. Everything else (including
// non-edited vectors) draws on the canvas so the drag preview moves it live.
let _overlayHiddenIds: Set<string> = new Set();

// External drag preview — written by FrameLabels during label-initiated drag, read on
// every rAF tick by draw(). Keyed by shape id; values override the stored position.
export const externalDragPreview: Map<string, ShapePreview> = new Map();

// Visible document rect for viewport culling — set per render frame by renderPage.
// Shapes whose (rotated, effect-padded) AABB misses this rect are skipped, so a frame's
// cost scales with what's on screen instead of the whole document. Derived from device-px
// canvas dims, so in the app it's ~dpr× larger than the true viewport — conservative:
// never wrongly culls, and exports (exact-size canvas, no DPR transform) stay exact.
let _cullRect: { x: number; y: number; w: number; h: number } | null = null;

function isOffscreen(shape: Shape): boolean {
  const r = _cullRect;
  if (!r) return false;
  // Pad by everything that can paint outside the shape's box.
  let pad = 0;
  for (const s of shape.shadows) {
    if (!s.hidden) pad = Math.max(pad, Math.abs(s.offsetX) + s.blur + (s.spread ?? 0), Math.abs(s.offsetY) + s.blur + (s.spread ?? 0));
  }
  for (const st of shape.strokes) pad = Math.max(pad, st.cap === 'arrow' ? Math.max(6, 3 * st.width) : st.width);
  if (shape.blur && !shape.blur.hidden) pad = Math.max(pad, shape.blur.value * 2);
  // Rotated AABB half-extents about the shape's center.
  const cx = shape.x + shape.width / 2, cy = shape.y + shape.height / 2;
  let hw = shape.width / 2, hh = shape.height / 2;
  if (shape.rotation) {
    const rad = (shape.rotation * Math.PI) / 180;
    const cos = Math.abs(Math.cos(rad)), sin = Math.abs(Math.sin(rad));
    [hw, hh] = [hw * cos + hh * sin, hw * sin + hh * cos];
  }
  hw += pad; hh += pad;
  return cx + hw < r.x || cx - hw > r.x + r.w || cy + hh < r.y || cy - hh > r.y + r.h;
}

// A shape can be skipped wholesale only when nothing outside its own box depends on it:
// leaves always; clipping frames (children can't escape the clip). Groups and non-clipping
// frames still recurse so each child gets its own cull test.
function canCullSubtree(shape: Shape): boolean {
  return shape.childIds.length === 0 || (shape.type === 'frame' && shape.clipContent);
}

export interface Viewport {
  x: number;      // canvas-space translation
  y: number;
  zoom: number;   // 1 = 100%
}

// preview: per-shape overrides applied during drag (position/size only)
export type ShapePreview = Partial<Pick<Shape, 'x' | 'y' | 'width' | 'height' | 'rotation'>>;

// Pixel grid behind the artwork. Drawn in SCREEN space at hairline width so the lines stay
// crisp at any zoom, and skipped once the spacing is too tight to read (otherwise it just
// greys the canvas out). Never drawn on the export path — see the skipBackground branch.
function drawGrid(ctx: CanvasRenderingContext2D, viewport: Viewport, size: number) {
  const step = size * viewport.zoom;
  if (step < 4) return;
  // The caller may have applied a devicePixelRatio transform; work in its logical units.
  const t = ctx.getTransform();
  const w = ctx.canvas.width / (t.a || 1);
  const h = ctx.canvas.height / (t.d || 1);
  const startX = viewport.x - Math.ceil(viewport.x / step) * step;
  const startY = viewport.y - Math.ceil(viewport.y / step) * step;
  ctx.save();
  ctx.strokeStyle = 'rgba(120,120,135,0.18)';
  ctx.lineWidth = 1 / (t.a || 1);
  ctx.beginPath();
  for (let x = startX; x <= w; x += step) { const px = Math.round(x) + 0.5; ctx.moveTo(px, 0); ctx.lineTo(px, h); }
  for (let y = startY; y <= h; y += step) { const py = Math.round(y) + 0.5; ctx.moveTo(0, py); ctx.lineTo(w, py); }
  ctx.stroke();
  ctx.restore();
}

export function renderPage(
  ctx: CanvasRenderingContext2D,
  page: Page,
  viewport: Viewport,
  selectedIds: Set<string>,
  images: Record<string, HTMLImageElement>,
  preview?: Map<string, ShapePreview>,
  marquee?: { x: number; y: number; width: number; height: number } | null,
  editingTextId?: string | null,
  skipBackground?: boolean,
  hiddenOverlayIds?: Set<string>,
  // Optional pixel grid drawn behind the artwork (never in exports).
  grid?: { size: number } | null,
) {
  _editingTextId = editingTextId ?? null;
  _overlayHiddenIds = hiddenOverlayIds ?? new Set();
  const { width, height } = ctx.canvas;

  // Opaque background fill already overwrites the whole canvas, so clearRect is only needed
  // for the transparent (export) path.
  if (skipBackground) {
    ctx.clearRect(0, 0, width, height);
  } else {
    ctx.fillStyle = page.background || CC.backdrop;
    ctx.fillRect(0, 0, width, height);
    if (grid && grid.size >= 2) drawGrid(ctx, viewport, grid.size);
  }

  ctx.save();
  ctx.translate(viewport.x, viewport.y);
  ctx.scale(viewport.zoom, viewport.zoom);

  // Visible doc rect (device-px dims → conservative in the app, exact for exports).
  _cullRect = {
    x: -viewport.x / viewport.zoom,
    y: -viewport.y / viewport.zoom,
    w: width / viewport.zoom,
    h: height / viewport.zoom,
  };

  // Draw root shapes in order (with preview overrides + instance resolution)
  {
    // Root-level shapes: a mask here clips the shapes drawn after it, same rule as inside a
    // frame or group.
    let clipDepth = 0;
    for (const id of page.childIds) {
      let shape = page.objects[id];
      if (!shape || shape.hidden) continue;
      if (preview?.has(id)) shape = { ...shape, ...preview.get(id) };
      if (shape.isMask) {
        ctx.save();
        ctx.beginPath();
        traceShapePath(ctx, shape);
        ctx.clip();
        clipDepth++;
        continue;
      }
      drawShape(ctx, shape, page, images, preview);
    }
    while (clipDepth-- > 0) ctx.restore();
  }

  ctx.restore();

  // Selection overlays are rendered as SVG in Canvas.tsx — no canvas drawing here.

  // Marquee
  if (marquee) {
    ctx.save();
    ctx.strokeStyle = CC.accent;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.fillStyle = CC.accentFill;
    ctx.fillRect(marquee.x, marquee.y, marquee.width, marquee.height);
    ctx.strokeRect(marquee.x, marquee.y, marquee.width, marquee.height);
    ctx.restore();
  }

  _editingTextId = null;
  _overlayHiddenIds = new Set();
  _cullRect = null;
}

function drawShape(
  ctx: CanvasRenderingContext2D,
  shape: Shape,
  page: Page,
  images: Record<string, HTMLImageElement>,
  preview?: Map<string, ShapePreview>,
) {
  shape = visiblePaints(shape); // hidden fills/strokes (eye toggled off) don't paint
  // Viewport culling: skip everything the viewport can't see. Groups/non-clipping
  // frames fall through even when their own box is off-screen — their children carry
  // absolute coords and are culled individually on recursion.
  if (isOffscreen(shape) && canCullSubtree(shape)) return;
  ctx.save();
  ctx.globalAlpha = shape.opacity;
  ctx.globalCompositeOperation = blendModeToComposite(shape.blendMode);

  // Shadows
  if (shape.shadows.length > 0) {
    const s = shape.shadows.find(sh => !sh.hidden && sh.type === 'drop');
    if (s) {
      const [r, g, b] = hexToRgb(s.color);
      ctx.shadowColor = `rgba(${r},${g},${b},${s.opacity})`;
      ctx.shadowOffsetX = s.offsetX;
      ctx.shadowOffsetY = s.offsetY;
      ctx.shadowBlur = s.blur;
    }
  }

  // Layer blur
  if (shape.blur && !shape.blur.hidden && shape.blur.type === 'layer-blur') {
    ctx.filter = `blur(${shape.blur.value}px)`;
  }

  // Move to shape's top-left in document space, rotating around its center
  ctx.translate(shape.x + shape.width / 2, shape.y + shape.height / 2);
  if (shape.rotation) ctx.rotate((shape.rotation * Math.PI) / 180);
  if (shape.flipX || shape.flipY) ctx.scale(shape.flipX ? -1 : 1, shape.flipY ? -1 : 1);
  // Now (0,0) is the center; shift so top-left is (0,0) for drawing primitives
  ctx.translate(-shape.width / 2, -shape.height / 2);

  if (shape.blur && !shape.blur.hidden && shape.blur.type === 'background-blur' && shape.blur.value > 0) {
    drawBackgroundBlur(ctx, shape, shape.blur.value);
  }

  switch (shape.type) {
    case 'rect':
    case 'frame':
      drawRect(ctx, shape, page, images, preview);
      break;
    case 'circle':
      drawCircle(ctx, shape);
      break;
    case 'text':
      drawText(ctx, shape);
      break;
    case 'image':
      drawImage(ctx, shape, images);
      break;
    case 'svg':
      if (!_overlayHiddenIds.has(shape.id)) drawSVG(ctx, shape);
      break;
    case 'path':
    case 'bool':
      drawPath(ctx, shape);
      break;
    case 'vector':
      // Draw on the canvas so the drag preview moves it live (same as 'svg'). The DOM
      // VectorOverlay only takes over while this shape is being edited.
      if (!_overlayHiddenIds.has(shape.id)) drawVector(ctx, shape);
      break;
    case 'group':
      drawGroup(ctx, shape, page, images, preview);
      break;
  }

  ctx.restore();
}

/**
 * Trace a shape's outline into the current path, in DOCUMENT space. Used for masking, where
 * the mask and the shapes it clips live in the same coordinate frame.
 * Text and images mask by their box; everything else by its real geometry.
 */
export function traceShapePath(ctx: CanvasRenderingContext2D, shape: Shape): void {
  if (shape.type === 'circle') {
    ctx.ellipse(shape.x + shape.width / 2, shape.y + shape.height / 2,
      Math.max(0, shape.width / 2), Math.max(0, shape.height / 2), 0, 0, Math.PI * 2);
    return;
  }
  if ((shape.type === 'path' || shape.type === 'bool' || shape.type === 'vector') && shape.content?.length) {
    // `content` is origin-relative (that's the frame drawPath draws in, after the caller has
    // translated to the shape's top-left); this function works in document space, so lift it.
    const ox = shape.x, oy = shape.y;
    for (const seg of shape.content) {
      const c = seg.coords;
      switch (seg.verb) {
        case 'M': ctx.moveTo(c[0] + ox, c[1] + oy); break;
        case 'L': ctx.lineTo(c[0] + ox, c[1] + oy); break;
        case 'C': ctx.bezierCurveTo(c[0] + ox, c[1] + oy, c[2] + ox, c[3] + oy, c[4] + ox, c[5] + oy); break;
        case 'Q': ctx.quadraticCurveTo(c[0] + ox, c[1] + oy, c[2] + ox, c[3] + oy); break;
        case 'Z': ctx.closePath(); break;
      }
    }
    return;
  }
  addBox(ctx, shape.x, shape.y, shape.width, shape.height, shape.cornerRadii ?? undefined);
}

/** traceShapePath in the shape's LOCAL frame (top-left = 0,0), which is where drawShape draws. */
function traceLocal(ctx: CanvasRenderingContext2D, shape: Shape): void {
  // Path points are transformed as they're added, so a temporary translate is enough.
  ctx.save();
  ctx.translate(-shape.x, -shape.y);
  traceShapePath(ctx, shape);
  ctx.restore();
}

/**
 * Figma background blur: blur whatever is already painted behind the shape, clipped to the
 * shape's outline, before its own fills go on top. The backing store is drawn onto itself
 * (spec'd to behave as if copied first) under an identity transform, so the blur radius is
 * scaled to device px by hand and the source rect is limited to the shape's device AABB.
 */
function drawBackgroundBlur(ctx: CanvasRenderingContext2D, shape: Shape, value: number): void {
  const m = ctx.getTransform();
  const scale = Math.hypot(m.a, m.b);
  const r = value * scale;
  // Device-space AABB of the shape box, padded by the blur reach so edges sample real pixels.
  const pts = [[0, 0], [shape.width, 0], [0, shape.height], [shape.width, shape.height]]
    .map(([x, y]) => ({ x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f }));
  const cw = ctx.canvas.width, ch = ctx.canvas.height;
  const x0 = Math.max(0, Math.floor(Math.min(...pts.map(p => p.x)) - 2 * r));
  const y0 = Math.max(0, Math.floor(Math.min(...pts.map(p => p.y)) - 2 * r));
  const x1 = Math.min(cw, Math.ceil(Math.max(...pts.map(p => p.x)) + 2 * r));
  const y1 = Math.min(ch, Math.ceil(Math.max(...pts.map(p => p.y)) + 2 * r));
  if (x1 <= x0 || y1 <= y0) return;
  ctx.save();
  ctx.beginPath();
  traceLocal(ctx, shape);
  ctx.clip('evenodd');
  ctx.setTransform(1, 0, 0, 1, 0, 0);   // the clip is kept in device space
  ctx.shadowColor = 'transparent';
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = `blur(${r}px)`;
  ctx.drawImage(ctx.canvas, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
  ctx.restore();
}

/**
 * Draw a parent's children, honouring masks: a child marked `isMask` clips every sibling
 * after it (those render above it) and is not painted itself. `escape` re-establishes the
 * document coordinate frame, which both callers need before drawing a child.
 */
function drawMaskedChildren(
  ctx: CanvasRenderingContext2D,
  shape: Shape,
  page: Page,
  images: Record<string, HTMLImageElement>,
  preview: Map<string, ShapePreview> | undefined,
  escape: () => void,
): void {
  const kids = shape.childIds
    .map(id => page.objects[id])
    .filter((c): c is Shape => !!c && !c.hidden)
    .map(c => (preview?.has(c.id) ? { ...c, ...preview.get(c.id)! } : c));

  let clipDepth = 0;
  for (const child of kids) {
    if (child.isMask) {
      // Open a clip that covers the rest of this parent's children. The path has to be traced
      // in DOCUMENT space (that's the frame `traceShapePath` works in), so escape into it —
      // but then put the transform back, or the next sibling's own escape() would apply on
      // top of this one and translate it out of view. A clip region is stored in device space
      // once applied, so setTransform restores the transform WITHOUT dropping the clip; the
      // matching restore() below is what ends it.
      const outer = ctx.getTransform();
      ctx.save();
      escape();
      ctx.beginPath();
      traceShapePath(ctx, child);
      ctx.clip();
      ctx.setTransform(outer);
      clipDepth++;
      continue;   // a mask paints nothing of its own
    }
    ctx.save();
    escape();
    drawShape(ctx, child, page, images, preview);
    ctx.restore();
  }
  while (clipDepth-- > 0) ctx.restore();
}

function drawRect(
  ctx: CanvasRenderingContext2D,
  shape: Shape,
  page: Page,
  images: Record<string, HTMLImageElement>,
  preview?: Map<string, ShapePreview>,
) {
  const { width, height } = shape;
  const radii = shape.cornerRadii ?? undefined;

  // A non-clipping frame reaches here with its own box off-screen (children may still be
  // visible) — skip its fill/stroke, which can't be seen, and only recurse.
  if (!isOffscreen(shape)) {
    applyFills(ctx, shape.fills, 0, 0, width, height, radii);
    for (const stroke of shape.strokes) strokeShape(ctx, stroke, shape);
  }

  // Draw frame children. FLAT coordinate model: children carry absolute document coords
  // and their OWN rotation (a parent rotation is baked into each child by the engine's
  // rotation cascade). So escape this frame's full local transform — translation AND
  // rotation — before drawing them; staying inside the parent's rotation would rotate
  // them twice. (The clip path above intentionally stays in the frame's rotated space.)
  const drawChildren = () => {
    // Inverse of drawShape's translate(cx,cy)·rotate(θ)·scale(flip)·translate(-w/2,-h/2).
    const escape = () => {
      ctx.translate(shape.width / 2, shape.height / 2);
      if (shape.flipX || shape.flipY) ctx.scale(shape.flipX ? -1 : 1, shape.flipY ? -1 : 1); // undo flip (self-inverse)
      if (shape.rotation) ctx.rotate((-shape.rotation * Math.PI) / 180);
      ctx.translate(-(shape.x + shape.width / 2), -(shape.y + shape.height / 2));
    };
    drawMaskedChildren(ctx, shape, page, images, preview, escape);
  };

  if (shape.type === 'frame' && shape.clipContent) {
    ctx.save();
    boxPath(ctx, 0, 0, width, height, radii);
    ctx.clip();
    drawChildren();
    ctx.restore();
  } else if (shape.type === 'frame') {
    drawChildren();
  }
}

function drawCircle(ctx: CanvasRenderingContext2D, shape: Shape) {
  const { width, height } = shape;
  const cx = width / 2;
  const cy = height / 2;
  const rx = width / 2;
  const ry = height / 2;

  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);

  for (let i = shape.fills.length - 1; i >= 0; i--) {
    const fill = shape.fills[i];
    ctx.save();
    ctx.fillStyle = buildFillStyle(ctx, fill, 0, 0, width, height);
    ctx.globalAlpha *= fill.opacity ?? 1; // multiply: keep layer opacity (set in drawShape)
    ctx.fill();
    ctx.restore();
  }

  for (const stroke of shape.strokes) strokeShape(ctx, stroke, shape);
}

function drawText(ctx: CanvasRenderingContext2D, shape: Shape) {
  // The textarea overlay handles rendering while in edit mode
  if (shape.id === _editingTextId) return;

  const style: TextStyle = shape.textStyle ?? {
    fontFamily: 'system-ui, sans-serif',
    fontWeight: 400,
    fontSize: 16,
    lineHeight: 1.2,
    letterSpacing: 0,
    textDecoration: 'none',
    textTransform: 'none',
    color: '#000000',
    opacity: 1,
  };

  const paragraphs: TextParagraph[] = shape.paragraphs ?? [
    { align: 'left', spans: [{ text: shape.name }] },
  ];

  const autoWidth = shape.textAutoWidth === true;

  ctx.save();
  ctx.globalAlpha *= style.opacity;
  ctx.textBaseline = 'alphabetic';

  // Anchor x within the box per alignment
  const anchorX = (align: TextParagraph['align']) =>
    align === 'center' ? shape.width / 2 : align === 'right' ? shape.width : 0;

  let lineTop = 0; // top of current visual line, in shape-local coords
  for (const para of paragraphs) {
    ctx.textAlign = para.align as CanvasTextAlign;
    // Combine the paragraph's spans under the base style (these text shapes carry a
    // single span; per-span overrides only affect color/transform, applied below).
    const span = para.spans[0] ?? { text: '' };
    const s: TextStyle = { ...style, ...(span.style ?? {}) };
    // Kick off loading for not-yet-available fonts; when one arrives, the canvas
    // redraws via FONT_LOADED_EVENT (see Canvas.tsx) instead of staying on fallback.
    ensureFontLoaded(s.fontFamily, s.fontWeight);
    ctx.font = `${s.fontWeight} ${s.fontSize}px ${s.fontFamily}`;
    ctx.fillStyle = s.color;
    ctx.letterSpacing = `${s.letterSpacing ?? 0}px`;

    let text = para.spans.map(sp => sp.text).join('');
    if (s.textTransform === 'uppercase') text = text.toUpperCase();
    else if (s.textTransform === 'lowercase') text = text.toLowerCase();
    else if (s.textTransform === 'capitalize') text = text.replace(/(^|\s)(\p{L})/gu, (_m, sp, ch) => sp + ch.toUpperCase());

    const lineH = s.fontSize * s.lineHeight;
    const ax = anchorX(para.align);
    // Auto-width = one visual line per paragraph. Fixed-width = word-wrap to box width.
    const lines = autoWidth ? [text] : wrapLines(ctx, text, shape.width);
    for (const line of lines) {
      // Baseline kept at fontSize below the line top so the overlay textarea
      // (which uses the same line-height) lands in the same place after commit.
      const baseline = lineTop + s.fontSize;

      // Fill the glyphs
      ctx.fillStyle = s.color;
      ctx.fillText(line, ax, baseline);

      // Stroke the glyph outlines (Figma strokes text just like any other shape)
      for (const stroke of shape.strokes) {
        ctx.save();
        ctx.globalAlpha *= stroke.opacity ?? 1; // already × layer × text-style opacity
        ctx.strokeStyle = stroke.color;
        ctx.lineWidth = stroke.width;
        ctx.lineJoin = 'round';
        if (stroke.style === 'dashed') ctx.setLineDash([stroke.width * 2, stroke.width]);
        else if (stroke.style === 'dotted') ctx.setLineDash([stroke.width, stroke.width * 1.6]);
        ctx.strokeText(line, ax, baseline);
        ctx.restore();
      }

      // Underline / strike-through
      if (s.textDecoration === 'underline' || s.textDecoration === 'line-through') {
        const lineW = ctx.measureText(line).width;
        const x0 = para.align === 'center' ? ax - lineW / 2 : para.align === 'right' ? ax - lineW : ax;
        const ly = s.textDecoration === 'underline'
          ? baseline + s.fontSize * 0.12
          : baseline - s.fontSize * 0.3;
        ctx.save();
        ctx.strokeStyle = s.color;
        ctx.lineWidth = Math.max(1, s.fontSize * 0.06);
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(x0, ly);
        ctx.lineTo(x0 + lineW, ly);
        ctx.stroke();
        ctx.restore();
      }

      lineTop += lineH;
    }
  }
  ctx.restore();
}

function drawImage(
  ctx: CanvasRenderingContext2D,
  shape: Shape,
  images: Record<string, HTMLImageElement>,
) {
  if (!shape.imageId) return;
  const img = images[shape.imageId];
  if (!img) return;
  ctx.drawImage(img, 0, 0, shape.width, shape.height);
}

// SVG nodes: cache HTMLImageElement by shape id to avoid re-creating per frame.
const svgImageCache = new Map<string, HTMLImageElement>();

// Fired when a lazily-rasterized SVG/vector image finishes decoding. Canvas listens and
// requests one repaint — otherwise a freshly-cached image (first draw, or after
// invalidateSvgCache) draws blank until some unrelated repaint happens, which is why an
// imported SVG could "vanish" until the next click.
export const SVG_DECODED_EVENT = 'neouxe:svg-decoded';
function newSvgImage(markup: string): HTMLImageElement {
  const img = new Image();
  img.onload = () => { try { window.dispatchEvent(new Event(SVG_DECODED_EVENT)); } catch { /* SSR/no window */ } };
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(markup);
  return img;
}

export function invalidateSvgCache(id: string) {
  svgImageCache.delete(id);
}

function drawSVG(ctx: CanvasRenderingContext2D, shape: Shape) {
  if (!shape.svgContent) return;
  let img = svgImageCache.get(shape.id);
  if (!img) {
    img = newSvgImage(shape.svgContent);
    svgImageCache.set(shape.id, img);
  }
  if (img.complete && img.naturalWidth > 0) {
    ctx.drawImage(img, 0, 0, shape.width, shape.height);
  }
}

// Draw a vector node (imported SVG element/group) on the canvas. Wrap its stored inner
// markup in an <svg> sized to its original viewBox — mirrors VectorOverlay — and rasterize
// via the same cache so a move/drag preview repositions it in real time.
function drawVector(ctx: CanvasRenderingContext2D, shape: Shape) {
  const ow = shape.svgOriginalWidth || shape.width || 1;
  const oh = shape.svgOriginalHeight || shape.height || 1;
  const markup = shape.svgContent
    ?? (shape.svgInnerHTML
      ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${ow} ${oh}">${shape.svgInnerHTML}</svg>`
      : null);
  if (!markup) return;
  let img = svgImageCache.get(shape.id);
  if (!img) {
    img = newSvgImage(markup);
    svgImageCache.set(shape.id, img);
  }
  if (img.complete && img.naturalWidth > 0) {
    ctx.drawImage(img, 0, 0, shape.width, shape.height);
  }
}

function drawPath(ctx: CanvasRenderingContext2D, shape: Shape) {
  if (!shape.content || shape.content.length === 0) return;

  ctx.beginPath();
  for (const seg of shape.content) {
    switch (seg.verb) {
      case 'M': ctx.moveTo(seg.coords[0], seg.coords[1]); break;
      case 'L': ctx.lineTo(seg.coords[0], seg.coords[1]); break;
      case 'C': ctx.bezierCurveTo(
        seg.coords[0], seg.coords[1],
        seg.coords[2], seg.coords[3],
        seg.coords[4], seg.coords[5],
      ); break;
      case 'Q': ctx.quadraticCurveTo(
        seg.coords[0], seg.coords[1],
        seg.coords[2], seg.coords[3],
      ); break;
      case 'Z': ctx.closePath(); break;
    }
  }

  for (let i = shape.fills.length - 1; i >= 0; i--) {
    const fill = shape.fills[i];
    ctx.save();
    ctx.fillStyle = buildFillStyle(ctx, fill, shape.x, shape.y, shape.width, shape.height);
    ctx.globalAlpha *= fill.opacity ?? 1; // multiply: keep layer opacity (set in drawShape)
    ctx.fill('evenodd');
    ctx.restore();
  }

  for (const stroke of shape.strokes) strokeShape(ctx, stroke, shape);
}

function drawGroup(
  ctx: CanvasRenderingContext2D,
  shape: Shape,
  page: Page,
  images: Record<string, HTMLImageElement>,
  preview?: Map<string, ShapePreview>,
) {
  // Flat model: escape the group's full local transform (see drawRect.drawChildren).
  const escape = () => {
    ctx.translate(shape.width / 2, shape.height / 2);
    if (shape.flipX || shape.flipY) ctx.scale(shape.flipX ? -1 : 1, shape.flipY ? -1 : 1); // undo flip (self-inverse)
    if (shape.rotation) ctx.rotate((-shape.rotation * Math.PI) / 180);
    ctx.translate(-(shape.x + shape.width / 2), -(shape.y + shape.height / 2));
  };
  drawMaskedChildren(ctx, shape, page, images, preview, escape);
}

type CornerRadii = { tl: number; tr: number; br: number; bl: number };

function boxPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, radii?: CornerRadii) {
  ctx.beginPath();
  addBox(ctx, x, y, w, h, radii);
}

/** Append a (rounded) box subpath without starting a new path. */
function addBox(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, radii?: CornerRadii) {
  if (radii && (radii.tl || radii.tr || radii.br || radii.bl)) {
    ctx.roundRect(x, y, w, h, [radii.tl, radii.tr, radii.br, radii.bl]);
  } else {
    ctx.rect(x, y, w, h);
  }
}

function applyFills(
  ctx: CanvasRenderingContext2D,
  fills: Shape['fills'],
  x: number,
  y: number,
  w: number,
  h: number,
  radii?: CornerRadii,
) {
  // Figma stacks fills with index 0 on TOP (front). Paint back-to-front: last array
  // entry first, index 0 last — so lowering fill[0]'s opacity reveals the fills below.
  for (let i = fills.length - 1; i >= 0; i--) {
    const fill = fills[i];
    ctx.save();
    ctx.fillStyle = buildFillStyle(ctx, fill, x, y, w, h);
    ctx.globalAlpha *= fill.opacity ?? 1; // multiply: keep layer opacity (set in drawShape)
    if (radii) {
      boxPath(ctx, 0, 0, w, h, radii);
      ctx.fill();
    } else {
      ctx.fillRect(0, 0, w, h);
    }
    ctx.restore();
  }
}

function buildFillStyle(
  ctx: CanvasRenderingContext2D,
  fill: Fill,
  x: number,
  y: number,
  w: number,
  h: number,
): string | CanvasGradient {
  if (fill.type === 'solid') return fill.color;

  if (fill.type === 'linear-gradient') {
    const grd = ctx.createLinearGradient(
      x + fill.startX * w,
      y + fill.startY * h,
      x + fill.endX * w,
      y + fill.endY * h,
    );
    addGradientStops(grd, fill.stops);
    return grd;
  }

  if (fill.type === 'radial-gradient') {
    const grd = ctx.createRadialGradient(
      x + fill.centerX * w,
      y + fill.centerY * h,
      0,
      x + fill.centerX * w,
      y + fill.centerY * h,
      fill.radius * Math.max(w, h),
    );
    addGradientStops(grd, fill.stops);
    return grd;
  }

  return '#000';
}

function addGradientStops(grd: CanvasGradient, stops: GradientStop[]) {
  for (const stop of stops) {
    const [r, g, b] = hexToRgb(stop.color);
    grd.addColorStop(stop.offset, `rgba(${r},${g},${b},${stop.opacity})`);
  }
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3
    ? clean.split('').map(c => c + c).join('')
    : clean;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// Far enough to cover any stroke/miter: the outer-stroke clip is "everything but the shape".
const OUTSIDE = 1e6;

/**
 * Stroke a shape's outline in its local frame, honouring Figma stroke position:
 *  - center: plain stroke on the outline;
 *  - inside: 2× width clipped to the shape (only the inner half survives);
 *  - outside: 2× width clipped to everything EXCEPT the shape (evenodd big-rect + outline).
 * Open paths always stroke centered and get caps (+ an arrowhead for cap 'arrow', at the end).
 * globalAlpha is MULTIPLIED so layer opacity (set in drawShape) still applies.
 */
function strokeShape(ctx: CanvasRenderingContext2D, stroke: Stroke, shape: Shape) {
  if (!(stroke.width > 0)) return;
  const closed = strokeIsClosed(shape);
  const align = closed ? stroke.align : 'center';
  ctx.save();
  ctx.strokeStyle = stroke.color;
  ctx.globalAlpha *= stroke.opacity ?? 1;
  ctx.lineWidth = align === 'center' ? stroke.width : stroke.width * 2;
  ctx.lineCap = closed ? 'butt' : strokeLineCap(stroke.cap);
  const dash = strokeDash(stroke);
  if (dash) ctx.setLineDash(dash);

  if (align !== 'center') {
    ctx.beginPath();
    if (align === 'outer') ctx.rect(-OUTSIDE, -OUTSIDE, 2 * OUTSIDE, 2 * OUTSIDE);
    traceLocal(ctx, shape);
    ctx.clip('evenodd');
  }
  ctx.beginPath();
  traceLocal(ctx, shape);
  ctx.stroke();

  if (!closed && stroke.cap === 'arrow' && shape.content) {
    const pts = arrowHead(shape.content, stroke.width);
    if (pts) {
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      ctx.lineTo(pts[1][0], pts[1][1]);
      ctx.lineTo(pts[2][0], pts[2][1]);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/**
 * Which of the 8 resize handles to show for a selection of this SCREEN size.
 *
 * Handles are drawn at a fixed screen size, so on a small selection they tile the whole
 * thing and there is nothing left to grab: a 48x21 nav link at 40% zoom is 19x8 on screen,
 * completely covered by its own handles, so click-and-drag became click-and-resize and
 * drag-to-reorder was unreachable. Figma drops the side handles first, then all of them.
 * The interior always stays draggable.
 */
export const HANDLE_SIZE_PX = 8;
const SIDE_HANDLE_MIN_PX = 24;     // below this an edge handle would sit on the interior
const CORNER_HANDLE_MIN_PX = 12;   // below this even the corners crowd each other out

export function visibleHandleIndices(
  r: { width: number; height: number },
): number[] {
  const w = Math.abs(r.width), h = Math.abs(r.height);
  if (w < CORNER_HANDLE_MIN_PX && h < CORNER_HANDLE_MIN_PX) return [];
  const corners = [0, 2, 4, 6];
  const out = [...corners];
  // Indices 1/5 are top/bottom centre (they need vertical room); 3/7 are right/left centre.
  if (h >= SIDE_HANDLE_MIN_PX) out.push(3, 7);
  if (w >= SIDE_HANDLE_MIN_PX) out.push(1, 5);
  return out.sort((a, b) => a - b);
}

export function getHandlePositions(r: { x: number; y: number; width: number; height: number }) {
  const { x, y, width: w, height: h } = r;
  return [
    [x, y],
    [x + w / 2, y],
    [x + w, y],
    [x + w, y + h / 2],
    [x + w, y + h],
    [x + w / 2, y + h],
    [x, y + h],
    [x, y + h / 2],
  ] as [number, number][];
}

// Hoisted to module scope — this was re-allocated once per shape per frame in the draw loop.
const BLEND_COMPOSITE: Partial<Record<Shape['blendMode'], GlobalCompositeOperation>> = {
  normal: 'source-over',
  multiply: 'multiply',
  screen: 'screen',
  overlay: 'overlay',
  darken: 'darken',
  lighten: 'lighten',
  'color-dodge': 'color-dodge',
  'color-burn': 'color-burn',
  'hard-light': 'hard-light',
  'soft-light': 'soft-light',
  difference: 'difference',
  exclusion: 'exclusion',
  hue: 'hue',
  saturation: 'saturation',
  color: 'color',
  luminosity: 'luminosity',
};
function blendModeToComposite(mode: Shape['blendMode']): GlobalCompositeOperation {
  return BLEND_COMPOSITE[mode] ?? 'source-over';
}
