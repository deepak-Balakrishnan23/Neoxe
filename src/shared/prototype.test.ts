import { describe, it, expect } from 'vitest';
import { makeDefaultShape, Page, DesignFile, Shape } from './types';
import { generatePrototypeHtml } from './prototype';

function frame(id: string, name: string, x: number, w: number, h: number): Shape {
  return makeDefaultShape({ id, type: 'frame', name, frameId: id, parentId: null, x, y: 0, width: w, height: h,
    selrect: { x, y: 0, width: w, height: h }, childIds: [] });
}

function makeFile(): { file: DesignFile; page: Page } {
  // Two screens; a button on screen A navigates to screen B on click.
  const home = frame('home', 'Home', 0, 375, 812);
  const detail = frame('detail', 'Detail', 500, 375, 812);
  const button = makeDefaultShape({
    id: 'btn', type: 'rect', name: 'CTA', frameId: 'home', parentId: 'home',
    x: 40, y: 700, width: 295, height: 56, selrect: { x: 40, y: 700, width: 295, height: 56 },
    fills: [{ type: 'solid', color: '#6E72F5', opacity: 1 }],
    interactions: [{ id: 'i1', trigger: 'click', action: 'navigate', targetFrameId: 'detail', transition: 'slide-left' }],
  });
  home.childIds = ['btn'];
  const page: Page = {
    id: 'p1', name: 'Page 1', background: '#fff',
    childIds: ['home', 'detail'],
    objects: { home, detail, btn: button },
  };
  const file: DesignFile = {
    id: 'f1', name: 'Test', version: 1, pages: [page], activePageId: 'p1',
    images: {}, components: {}, colors: [], typographies: [], tokens: [], themes: [], activeThemeId: 'default',
    prototypeStartFrameId: 'home',
  };
  return { file, page };
}

describe('generatePrototypeHtml', () => {
  const { file, page } = makeFile();
  const html = generatePrototypeHtml(file, page);

  it('is a self-contained HTML document', () => {
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('</html>');
    // no external resources
    expect(html).not.toMatch(/<script src=/);
    expect(html).not.toMatch(/<link [^>]*href=/);
  });

  it('renders each frame as a DOM screen with inspectable CSS (not SVG)', () => {
    expect(html).toContain('id="screen-home"');
    expect(html).toContain('id="screen-detail"');
    expect(html).toContain('class="frame-root"');
    // the button becomes a div with its real background color
    expect(html).toContain('background:#6E72F5');
    // frame body is HTML divs, not an <svg> screen
    expect(html).not.toContain('<svg xmlns="http://www.w3.org/2000/svg"');
  });

  it('emits a click→navigate hotspot positioned frame-relative', () => {
    expect(html).toContain('data-action="navigate"');
    expect(html).toContain('data-target="detail"');
    expect(html).toContain('data-trigger="click"');
    expect(html).toContain('data-transition="slide-left"');
    // frame-relative: button at y=700 inside the frame (not page-absolute weirdness)
    expect(html).toContain('top:700px');
  });

  it('embeds the player runtime with back/forward + fit-to-viewport', () => {
    expect(html).toContain('function fit()');
    expect(html).toContain('function navigate(');
    expect(html).toContain('function goBack()');
    expect(html).toContain('function goForward()');
    expect(html).toContain('START = "home"');
  });

  it('handles a page with no frames without crashing', () => {
    const empty: Page = { id: 'e', name: 'E', background: '#fff', childIds: [], objects: {} };
    const f2: DesignFile = { ...file, pages: [empty], activePageId: 'e' };
    expect(() => generatePrototypeHtml(f2, empty)).not.toThrow();
  });

  it('the embedded runtime parses as valid JavaScript (blank-screen regression)', () => {
    // The runtime lives inside a TS template literal, where a single backslash is
    // cooked away: the URL-guard regex /^https?:\/\//i was emitted as /^https?:///i —
    // a mid-expression line comment. The resulting SyntaxError killed the ENTIRE
    // runtime, so no screen ever got .active and every Present opened blank.
    const m = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(m).toBeTruthy();
    expect(() => new Function(m![1])).not.toThrow();
    // The guard regex must survive with escaped slashes.
    expect(m![1]).toContain('/^https?:\\/\\//i');
  });
});

// ── Overlays / modals ────────────────────────────────────────────────────────
// `overlay` and `close-overlay` were declared in the Interaction type but implemented
// nowhere — no hotspot was emitted and the runtime had no notion of an overlay, so a
// modal or menu built in the editor silently did nothing when presented.

function makeOverlayFile(): { file: DesignFile; page: Page } {
  const home = frame('home', 'Home', 0, 1440, 900);
  const modal = frame('modal', 'Signup Modal', 2000, 480, 300);
  const open = makeDefaultShape({
    id: 'openBtn', type: 'rect', name: 'Open', frameId: 'home', parentId: 'home',
    x: 100, y: 200, width: 160, height: 48, selrect: { x: 100, y: 200, width: 160, height: 48 },
    interactions: [{ id: 'o1', trigger: 'click', action: 'overlay', targetFrameId: 'modal', transition: 'slide-up' }],
  });
  const close = makeDefaultShape({
    id: 'closeBtn', type: 'rect', name: 'Close', frameId: 'modal', parentId: 'modal',
    x: 2420, y: 2020, width: 24, height: 24, selrect: { x: 2420, y: 2020, width: 24, height: 24 },
    interactions: [{ id: 'o2', trigger: 'click', action: 'close-overlay', transition: 'none' }],
  });
  home.childIds = ['openBtn'];
  modal.childIds = ['closeBtn'];
  const page: Page = {
    id: 'p1', name: 'Page 1', background: '#fff',
    childIds: ['home', 'modal'],
    objects: { home, modal, openBtn: open, closeBtn: close },
  };
  const file: DesignFile = {
    id: 'f2', name: 'Overlay Test', version: 1, pages: [page], activePageId: 'p1',
    images: {}, components: {}, colors: [], typographies: [], tokens: [], themes: [], activeThemeId: 'default',
    prototypeStartFrameId: 'home',
  };
  return { file, page };
}

describe('generatePrototypeHtml — overlays', () => {
  const { file, page } = makeOverlayFile();
  const html = generatePrototypeHtml(file, page);

  it('emits an overlay hotspot pointing at the target frame', () => {
    expect(html).toContain('data-action="overlay"');
    expect(html).toContain('data-target="modal"');
    expect(html).toContain('data-transition="slide-up"');
  });

  it('emits a close-overlay hotspot', () => {
    expect(html).toContain('data-action="close-overlay"');
  });

  it('ships the overlay host, scrim and runtime', () => {
    expect(html).toContain('id="overlayHost"');
    expect(html).toContain('id="overlayScrim"');
    expect(html).toContain('function openOverlay(');
    expect(html).toContain('function closeOverlay(');
  });

  it('drops a dead overlay link whose target frame no longer exists', () => {
    const broken = structuredClone(file);
    const bp = broken.pages[0];
    bp.objects['openBtn'].interactions = [
      { id: 'o1', trigger: 'click', action: 'overlay', targetFrameId: 'ghost', transition: 'none' },
    ];
    const out = generatePrototypeHtml(broken, bp);
    expect(out).not.toContain('data-target="ghost"');
  });

  it('navigating closes any open overlay first', () => {
    expect(html).toContain('closeAllOverlays();');
  });

  it('binds hotspots by delegation so cloned overlay content stays clickable', () => {
    expect(html).toContain('function hotspotAt(');
    expect(html).not.toContain("document.querySelectorAll('.hotspot').forEach");
  });
});
