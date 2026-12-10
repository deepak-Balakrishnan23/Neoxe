import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { DocumentEngine } from './mockEngine';
import { makeEmptyFile } from '../shared/sampleFile';
import { makeDefaultShape, DesignFile } from '../shared/types';
import { setTextMeasurer } from '../shared/textMeasure';
import { shapePolygons, polygonsBounds } from '../shared/geometry';

// Two rects (A, B) as children of the default frame on page-1.
function fileWithTwoRects(): DesignFile {
  const f = makeEmptyFile();
  const page = f.pages[0];
  const A = makeDefaultShape({ id: 'A', type: 'rect', name: 'A', frameId: 'frame-1', parentId: 'frame-1', x: 10, y: 10, width: 40, height: 40, selrect: { x: 10, y: 10, width: 40, height: 40 } });
  const B = makeDefaultShape({ id: 'B', type: 'rect', name: 'B', frameId: 'frame-1', parentId: 'frame-1', x: 100, y: 10, width: 40, height: 40, selrect: { x: 100, y: 10, width: 40, height: 40 } });
  page.objects['A'] = A; page.objects['B'] = B;
  page.objects['frame-1'].childIds = ['A', 'B'];
  return f;
}

const objs = (snap: DesignFile) => snap.pages[0].objects;

describe('DocumentEngine — structural-sharing snapshots', () => {
  let eng: DocumentEngine;
  beforeEach(() => { eng = new DocumentEngine(); eng.load(fileWithTwoRects()); });

  it('a pure set() shares untouched shapes and clones only the touched one', () => {
    const s0 = eng.getState()!;
    const s1 = eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'A', attr: 'x', val: 999 }] });
    expect(objs(s1).A.x).toBe(999);          // touched shape updated
    expect(objs(s1).A).not.toBe(objs(s0).A); // touched shape is a fresh object
    expect(objs(s1).B).toBe(objs(s0).B);     // untouched shape shared by reference
  });

  it('previous snapshots stay immutable across later edits', () => {
    const s1 = eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'A', attr: 'x', val: 100 }] });
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'A', attr: 'x', val: 200 }] });
    expect(objs(s1).A.x).toBe(100); // s1 not mutated by the second edit
  });

  it('the rigid-body cascade names moved children, so they are cloned (not stale)', () => {
    // Moving the frame carries A and B; the engine appends child set-ops, so both are touched.
    const s0 = eng.getState()!;
    const s1 = eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'frame-1', attr: 'x', val: 500 }] });
    expect(objs(s1).A.x).toBe(objs(s0).A.x + 500);
    expect(objs(s1).B.x).toBe(objs(s0).B.x + 500);
    expect(objs(s1).A).not.toBe(objs(s0).A);
    expect(objs(s1).B).not.toBe(objs(s0).B);
  });

  it('structural ops (add) fall back to a correct full snapshot', () => {
    const s1 = eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'add', shape: makeDefaultShape({ id: 'C', type: 'rect', name: 'C', frameId: 'frame-1', parentId: 'frame-1', x: 5, y: 5, width: 10, height: 10, selrect: { x: 5, y: 5, width: 10, height: 10 } }) }] });
    expect(objs(s1).C).toBeTruthy();
    expect(objs(s1).A.x).toBe(10); // untouched shapes still correct
  });

  it('undo/redo produce correct values after a shared-snapshot edit', () => {
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'A', attr: 'x', val: 777 }] });
    eng.undo();
    expect(objs(eng.getState()!).A.x).toBe(10);
    eng.redo();
    expect(objs(eng.getState()!).A.x).toBe(777);
  });

  it('images map is shared by reference (not re-cloned every edit)', () => {
    const s0 = eng.getState()!;
    const s1 = eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'A', attr: 'y', val: 50 }] });
    expect(s1.images).toBe(s0.images);
  });
});

describe('DocumentEngine — undo replays side effects', () => {
  it('undo of an auto-layout spacing change restores the children positions', () => {
    const eng = new DocumentEngine();
    const f = fileWithTwoRects();
    f.pages[0].objects['frame-1'].autoLayout = {
      direction: 'vertical', spacing: 10,
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
      justifyContent: 'start', alignItems: 'start',
    };
    eng.load(f);
    // Settle the initial layout so the baseline state is reflow-stable.
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'frame-1', attr: 'name', val: 'AL' }] });
    const before = structuredClone(objs(eng.getState()!));
    // Change spacing — reflow moves B (second child) further down.
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'frame-1', attr: 'autoLayout', val: { ...f.pages[0].objects['frame-1'].autoLayout, spacing: 40 } }] });
    expect(objs(eng.getState()!).B.y).not.toBe(before.B.y);
    // Undo must restore BOTH the spacing attr and the reflowed child positions.
    eng.undo();
    const after = objs(eng.getState()!);
    expect(after['frame-1'].autoLayout!.spacing).toBe(10);
    expect(after.A.y).toBe(before.A.y);
    expect(after.B.y).toBe(before.B.y);
    // Redo re-applies the reflow too.
    eng.redo();
    expect(objs(eng.getState()!)['frame-1'].autoLayout!.spacing).toBe(40);
    expect(objs(eng.getState()!).B.y).toBe(before.A.y + before.A.height + 40);
  });

  it('undo of a master edit reverts its instances; redo re-propagates', () => {
    const eng = new DocumentEngine();
    const f = fileWithTwoRects();
    f.pages[0].objects['A'].componentId = 'comp-1';   // master
    f.pages[0].objects['B'].masterId = 'comp-1';      // instance
    f.pages[0].objects['A'].opacity = 1;
    f.pages[0].objects['B'].opacity = 1;
    eng.load(f);
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'A', attr: 'opacity', val: 0.5 }] });
    expect(objs(eng.getState()!).B.opacity).toBe(0.5); // propagated
    eng.undo();
    expect(objs(eng.getState()!).A.opacity).toBe(1);
    expect(objs(eng.getState()!).B.opacity).toBe(1);   // propagation replayed on undo
    eng.redo();
    expect(objs(eng.getState()!).A.opacity).toBe(0.5);
    expect(objs(eng.getState()!).B.opacity).toBe(0.5); // and on redo
  });

  it('undoing an instance override clears the override flag so master updates flow again', () => {
    const eng = new DocumentEngine();
    const f = fileWithTwoRects();
    f.pages[0].objects['A'].componentId = 'comp-1';
    f.pages[0].objects['B'].masterId = 'comp-1';
    f.pages[0].objects['A'].opacity = 1;
    f.pages[0].objects['B'].opacity = 1;
    eng.load(f);
    // Override the instance, then undo the override.
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'B', attr: 'opacity', val: 0.3 }] });
    expect(objs(eng.getState()!).B.overrides).toHaveProperty('opacity');
    eng.undo();
    expect(objs(eng.getState()!).B.opacity).toBe(1);
    expect('opacity' in (objs(eng.getState()!).B.overrides ?? {})).toBe(false); // flag cleared
    // Master edits reach the instance again.
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'A', attr: 'opacity', val: 0.7 }] });
    expect(objs(eng.getState()!).B.opacity).toBe(0.7);
  });
});

// ── Undo across an auto-layout reflow ─────────────────────────────────────────
// The reflow moves shapes the changeset never named. Undo must restore that geometry
// exactly, including the cases where re-running reflow cannot reconstruct it (because
// the undo removed the very container that was governing the children).

describe('DocumentEngine — undo across auto-layout reflow', () => {
  let eng: DocumentEngine;
  beforeEach(() => { eng = new DocumentEngine(); eng.load(fileWithTwoRects()); });

  const AL = {
    direction: 'horizontal' as const,
    spacing: 0,
    padding: { top: 0, right: 0, bottom: 0, left: 0 },
    justifyContent: 'start' as const,
    alignItems: 'start' as const,
  };

  it('restores child positions when "add auto layout" is undone', () => {
    const s0 = eng.getState()!;
    expect([objs(s0).A.x, objs(s0).A.y]).toEqual([10, 10]);
    expect([objs(s0).B.x, objs(s0).B.y]).toEqual([100, 10]);

    // Converting the frame reflows A and B to the frame's top-left corner.
    const s1 = eng.applyChanges({
      pageId: 'page-1',
      ops: [{ op: 'set', id: 'frame-1', attr: 'autoLayout', val: { ...AL, padding: { top: 0, right: 0, bottom: 0, left: 0 } } }],
    });
    expect([objs(s1).A.x, objs(s1).A.y]).toEqual([0, 0]);
    expect([objs(s1).B.x, objs(s1).B.y]).toEqual([40, 0]);

    eng.undo();
    const u = eng.getState()!;
    expect(u.pages[0].objects['frame-1'].autoLayout).toBeUndefined();
    expect([objs(u).A.x, objs(u).A.y]).toEqual([10, 10]);   // original layout restored
    expect([objs(u).B.x, objs(u).B.y]).toEqual([100, 10]);
  });

  it('redo re-applies the reflow after that undo', () => {
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'frame-1', attr: 'autoLayout', val: AL }] });
    eng.undo();
    eng.redo();
    const r = eng.getState()!;
    expect(r.pages[0].objects['frame-1'].autoLayout).toMatchObject({ direction: 'horizontal' });
    expect([objs(r).A.x, objs(r).A.y]).toEqual([0, 0]);
    expect([objs(r).B.x, objs(r).B.y]).toEqual([40, 0]);
  });

  it('undo/redo round-trips a spacing change inside an auto-layout container', () => {
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'frame-1', attr: 'autoLayout', val: { ...AL, spacing: 8 } }] });
    const before = eng.getState()!;
    expect(objs(before).B.x).toBe(48); // 0 + 40 + 8

    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'frame-1', attr: 'autoLayout', val: { ...AL, spacing: 24 } }] });
    expect(objs(eng.getState()!).B.x).toBe(64);

    eng.undo();
    expect(objs(eng.getState()!).B.x).toBe(48);
    eng.redo();
    expect(objs(eng.getState()!).B.x).toBe(64);
  });

  it('restores the pre-move position when a shape moved INTO a container is undone', () => {
    // Make a second, auto-layout frame and move B into it.
    const bar = makeDefaultShape({
      id: 'bar', type: 'frame', name: 'Bar', frameId: 'bar', parentId: null,
      x: 400, y: 400, width: 200, height: 60,
      selrect: { x: 400, y: 400, width: 200, height: 60 },
      autoLayout: { ...AL, padding: { top: 10, right: 10, bottom: 10, left: 10 } },
    });
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'add', shape: bar }] });
    const s0 = eng.getState()!;
    expect([objs(s0).B.x, objs(s0).B.y]).toEqual([100, 10]);

    const s1 = eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'move', id: 'B', parentId: 'bar', index: 0 }] });
    expect([objs(s1).B.x, objs(s1).B.y]).toEqual([410, 410]); // pulled into bar's flow

    eng.undo();
    const u = eng.getState()!;
    expect(u.pages[0].objects['B'].parentId).toBe('frame-1');
    expect([objs(u).B.x, objs(u).B.y]).toEqual([100, 10]);    // back where the designer left it
  });

  it('restores a hug container size that the reflow shrank', () => {
    eng.applyChanges({
      pageId: 'page-1',
      ops: [
        { op: 'set', id: 'frame-1', attr: 'autoLayout', val: { ...AL, spacing: 10 } },
        { op: 'set', id: 'frame-1', attr: 'widthMode', val: 'hug' },
        { op: 'set', id: 'frame-1', attr: 'heightMode', val: 'hug' },
      ],
    });
    const hugged = eng.getState()!.pages[0].objects['frame-1'];
    expect([hugged.width, hugged.height]).toEqual([90, 40]); // 40 + 10 + 40

    eng.undo();
    const u = eng.getState()!.pages[0].objects['frame-1'];
    expect([u.width, u.height]).toEqual([1440, 1024]);        // original frame size back
  });
});

// ── Components: instances mirror the master's whole subtree ───────────────────
// Every real component is a container (button → label, card → title + body). Cloning only
// the master's root produced empty shells, and master-child edits reached nothing.

function fileWithButtonComponent(): DesignFile {
  const f = makeEmptyFile();
  const page = f.pages[0];
  const btn = makeDefaultShape({
    id: 'btn', type: 'frame', name: 'Button', frameId: 'btn', parentId: null,
    x: 80, y: 80, width: 160, height: 48,
    fills: [{ type: 'solid', color: '#5B5BD6', opacity: 1 }],
    cornerRadii: { tl: 8, tr: 8, br: 8, bl: 8 },
    selrect: { x: 80, y: 80, width: 160, height: 48 },
  });
  const lbl = makeDefaultShape({
    id: 'lbl', type: 'text', name: 'Label', frameId: 'btn', parentId: 'btn',
    x: 104, y: 94, width: 112, height: 20, fills: [],
    paragraphs: [{ align: 'center', spans: [{ text: 'Get started' }] }],
    selrect: { x: 104, y: 94, width: 112, height: 20 },
  });
  const icon = makeDefaultShape({
    id: 'icon', type: 'rect', name: 'Icon', frameId: 'btn', parentId: 'lbl',
    x: 108, y: 98, width: 12, height: 12,
    selrect: { x: 108, y: 98, width: 12, height: 12 },
  });
  btn.childIds = ['lbl'];
  lbl.childIds = ['icon'];   // grandchild, to prove the clone recurses
  page.objects['btn'] = btn; page.objects['lbl'] = lbl; page.objects['icon'] = icon;
  page.childIds = ['frame-1', 'btn'];
  return f;
}

describe('DocumentEngine — component instances', () => {
  let eng: DocumentEngine;
  beforeEach(() => { eng = new DocumentEngine(); eng.load(fileWithButtonComponent()); });

  const makeComp = () => {
    const f = eng.createComponent('btn', 'page-1')!;
    return f.pages[0].objects['btn'].componentId!;
  };
  const instanceRoot = (snap: DesignFile) =>
    Object.values(snap.pages[0].objects).find(s => s.masterId)!;
  const nodeMirroring = (snap: DesignFile, masterNodeId: string) =>
    Object.values(snap.pages[0].objects).find(s => s.masterNodeId === masterNodeId)!;

  it('clones the master subtree, translated to the drop point', () => {
    const cid = makeComp();
    const snap = eng.createInstance(cid, 'page-1', 400, 300)!;
    const root = instanceRoot(snap);
    expect(root.childIds).toHaveLength(1);                  // label came along
    expect([root.x, root.y]).toEqual([400, 300]);

    const lbl = nodeMirroring(snap, 'lbl');
    expect(lbl.paragraphs?.[0].spans[0].text).toBe('Get started');
    // Offset preserved: label sat 24px right / 14px below the master's origin.
    expect([lbl.x, lbl.y]).toEqual([424, 314]);
    expect(lbl.parentId).toBe(root.id);

    const icon = nodeMirroring(snap, 'icon');               // grandchild too
    expect([icon.x, icon.y]).toEqual([428, 318]);
    expect(icon.parentId).toBe(lbl.id);
  });

  it('gives every cloned node a fresh id and leaves the master untouched', () => {
    const cid = makeComp();
    const snap = eng.createInstance(cid, 'page-1', 400, 300)!;
    const ids = Object.keys(snap.pages[0].objects);
    expect(new Set(ids).size).toBe(ids.length);
    expect(snap.pages[0].objects['btn'].childIds).toEqual(['lbl']);
    expect([snap.pages[0].objects['btn'].x, snap.pages[0].objects['btn'].y]).toEqual([80, 80]);
    expect(instanceRoot(snap).componentId).toBeUndefined();  // an instance is not a master
  });

  it('nests the instance into the frame it was dropped on', () => {
    const cid = makeComp();
    const snap = eng.createInstance(cid, 'page-1', 400, 300, 'frame-1')!;
    const root = instanceRoot(snap);
    expect(root.parentId).toBe('frame-1');
    expect(snap.pages[0].objects['frame-1'].childIds).toContain(root.id);
    expect(snap.pages[0].childIds).not.toContain(root.id);
    // The instance root is itself a frame, so it becomes its children's nearest frame.
    expect(snap.pages[0].objects[root.id].frameId).toBe(root.id);
    expect(nodeMirroring(snap, 'lbl').frameId).toBe(root.id);
  });

  it('propagates a master CHILD edit to every instance', () => {
    const cid = makeComp();
    eng.createInstance(cid, 'page-1', 400, 300);
    eng.createInstance(cid, 'page-1', 400, 400);

    const snap = eng.applyChanges({
      pageId: 'page-1',
      ops: [{ op: 'set', id: 'lbl', attr: 'paragraphs', val: [{ align: 'center', spans: [{ text: 'Start free trial' }] }] }],
    });
    const labels = Object.values(snap.pages[0].objects).filter(s => s.masterNodeId === 'lbl');
    expect(labels).toHaveLength(2);
    for (const l of labels) expect(l.paragraphs?.[0].spans[0].text).toBe('Start free trial');
  });

  it('propagates a master ROOT style edit but never its position', () => {
    const cid = makeComp();
    eng.createInstance(cid, 'page-1', 400, 300);
    let snap = eng.applyChanges({
      pageId: 'page-1',
      ops: [{ op: 'set', id: 'btn', attr: 'fills', val: [{ type: 'solid', color: '#0F1020', opacity: 1 }] }],
    });
    expect((instanceRoot(snap).fills[0] as { color: string }).color).toBe('#0F1020');

    // Moving the master must not drag its instances along.
    snap = eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'btn', attr: 'x', val: 900 }] });
    const root = instanceRoot(snap);
    expect([root.x, root.y]).toEqual([400, 300]);
    // ...and the instance's own label stays put with it.
    expect(nodeMirroring(snap, 'lbl').x).toBe(424);
  });

  it("rebases a master child's move into each instance's own frame", () => {
    const cid = makeComp();
    eng.createInstance(cid, 'page-1', 400, 300);
    // Nudge the label 10px right inside the master.
    const snap = eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'lbl', attr: 'x', val: 114 }] });
    expect(nodeMirroring(snap, 'lbl').x).toBe(434);   // 424 + 10, not 114
  });

  it('respects a local override on an instance child', () => {
    const cid = makeComp();
    const s0 = eng.createInstance(cid, 'page-1', 400, 300)!;
    const lblId = Object.values(s0.pages[0].objects).find(s => s.masterNodeId === 'lbl')!.id;

    // Designer retypes this one instance's label...
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: lblId, attr: 'paragraphs', val: [{ align: 'center', spans: [{ text: 'Custom' }] }] }] });
    // ...then the master changes. The override must win.
    const snap = eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'lbl', attr: 'paragraphs', val: [{ align: 'center', spans: [{ text: 'Master text' }] }] }] });
    expect(snap.pages[0].objects[lblId].paragraphs?.[0].spans[0].text).toBe('Custom');
  });

  it('resetOverrides re-pulls the master across the whole subtree', () => {
    const cid = makeComp();
    const s0 = eng.createInstance(cid, 'page-1', 400, 300)!;
    const lblId = Object.values(s0.pages[0].objects).find(s => s.masterNodeId === 'lbl')!.id;
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: lblId, attr: 'paragraphs', val: [{ align: 'center', spans: [{ text: 'Custom' }] }] }] });

    const snap = eng.resetOverrides(instanceRoot(s0).id, 'page-1')!;
    expect(snap.pages[0].objects[lblId].paragraphs?.[0].spans[0].text).toBe('Get started');
    expect([snap.pages[0].objects[lblId].x, snap.pages[0].objects[lblId].y]).toEqual([424, 314]);
  });

  it('detach resolves the whole subtree and stops tracking the master', () => {
    const cid = makeComp();
    const s0 = eng.createInstance(cid, 'page-1', 400, 300)!;
    const rootId = instanceRoot(s0).id;
    const lblId = Object.values(s0.pages[0].objects).find(s => s.masterNodeId === 'lbl')!.id;

    const snap = eng.detachInstance(rootId, 'page-1')!;
    expect(snap.pages[0].objects[rootId].masterId).toBeUndefined();
    expect(snap.pages[0].objects[lblId].masterNodeId).toBeUndefined();
    expect(snap.pages[0].objects[lblId].paragraphs?.[0].spans[0].text).toBe('Get started');

    // A later master edit must no longer reach the detached copy.
    const after = eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'lbl', attr: 'paragraphs', val: [{ align: 'center', spans: [{ text: 'Changed' }] }] }] });
    expect(after.pages[0].objects[lblId].paragraphs?.[0].spans[0].text).toBe('Get started');
  });

  it('refuses to nest an instance inside its own master', () => {
    const cid = makeComp();
    const snap = eng.createInstance(cid, 'page-1', 400, 300, 'btn')!;
    const root = instanceRoot(snap);
    expect(root.parentId).toBeNull();                       // fell back to the page root
    expect(snap.pages[0].objects['btn'].childIds).toEqual(['lbl']);
  });
});

describe('DocumentEngine — no-op changesets', () => {
  let eng: DocumentEngine;
  beforeEach(() => { eng = new DocumentEngine(); eng.load(fileWithTwoRects()); });

  it('does not burn a history slot when a set writes the value it already had', () => {
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'A', attr: 'x', val: 500 }] });
    // Re-applying the same value (e.g. Align on an already-aligned selection) must not
    // become its own undo step.
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'A', attr: 'x', val: 500 }] });
    eng.undo();
    expect(objs(eng.getState()!).A.x).toBe(10);   // straight back to the original
  });

  it('still records a real change mixed in with no-ops', () => {
    eng.applyChanges({
      pageId: 'page-1',
      ops: [
        { op: 'set', id: 'A', attr: 'x', val: 10 },   // unchanged
        { op: 'set', id: 'B', attr: 'x', val: 777 },  // changed
      ],
    });
    eng.undo();
    const u = eng.getState()!;
    expect(objs(u).B.x).toBe(100);
    expect(objs(u).A.x).toBe(10);
  });
});

// ── Document-level operations must be undoable ────────────────────────────────
// Creating a component, dropping an instance, adding/deleting a page and editing a token
// used to bypass the history entirely: ⌘Z silently reverted whatever unrelated edit was on
// top of the stack while the new instance/page/token stayed behind.

describe('DocumentEngine — undo for document-level operations', () => {
  let eng: DocumentEngine;
  beforeEach(() => { eng = new DocumentEngine(); eng.load(fileWithButtonComponent()); });

  const count = (f: DesignFile) => Object.keys(f.pages[0].objects).length;

  it('undoes an instance drop instead of an earlier edit', () => {
    const cid = eng.createComponent('btn', 'page-1')!.pages[0].objects['btn'].componentId!;
    // An unrelated edit that must SURVIVE the undo of the instance.
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'lbl', attr: 'x', val: 640 }] });
    const before = count(eng.getState()!);

    eng.createInstance(cid, 'page-1', 700, 400);
    expect(count(eng.getState()!)).toBeGreaterThan(before);

    eng.undo();
    const u = eng.getState()!;
    expect(count(u)).toBe(before);            // the instance is gone…
    expect(u.pages[0].objects['lbl'].x).toBe(640);  // …and the earlier edit survived
  });

  it('redoes the instance drop', () => {
    const cid = eng.createComponent('btn', 'page-1')!.pages[0].objects['btn'].componentId!;
    const before = count(eng.getState()!);
    eng.createInstance(cid, 'page-1', 700, 400);
    const after = count(eng.getState()!);
    eng.undo();
    eng.redo();
    expect(count(eng.getState()!)).toBe(after);
    expect(Object.values(eng.getState()!.pages[0].objects).some(s => s.masterId === cid)).toBe(true);
  });

  it('undoes component creation, including the library entry', () => {
    eng.createComponent('btn', 'page-1');
    expect(Object.keys(eng.getState()!.components)).toHaveLength(1);
    eng.undo();
    const u = eng.getState()!;
    expect(Object.keys(u.components)).toHaveLength(0);
    expect(u.pages[0].objects['btn'].componentId).toBeUndefined();
  });

  it('undoes adding a page', () => {
    eng.addPage();
    expect(eng.getState()!.pages).toHaveLength(2);
    eng.undo();
    expect(eng.getState()!.pages).toHaveLength(1);
    expect(eng.getState()!.activePageId).toBe('page-1');
  });

  it('undoes deleting a page, restoring all of its shapes', () => {
    eng.addPage();
    const newPageId = eng.getState()!.pages[1].id;
    eng.applyChanges({
      pageId: newPageId,
      ops: [{ op: 'add', shape: makeDefaultShape({ id: 'ZZ', type: 'rect', name: 'Keeper', frameId: newPageId, x: 5, y: 5, width: 9, height: 9, selrect: { x: 5, y: 5, width: 9, height: 9 } }) }],
    });
    eng.deletePage(newPageId);
    expect(eng.getState()!.pages).toHaveLength(1);

    eng.undo();
    const u = eng.getState()!;
    expect(u.pages).toHaveLength(2);
    expect(u.pages[1].objects['ZZ'].name).toBe('Keeper');   // the page came back intact
  });

  it('undoes renaming a page and changing its background', () => {
    eng.renamePage('page-1', 'Renamed');
    eng.setPageBackground('page-1', '#123456');
    expect(eng.getState()!.pages[0].background).toBe('#123456');
    eng.undo();
    expect(eng.getState()!.pages[0].background).not.toBe('#123456');
    eng.undo();
    expect(eng.getState()!.pages[0].name).toBe('Page 1');
  });

  it('undoes a token edit AND the values it wrote into bound shapes', () => {
    eng.addToken('color.brand', 'color', '#111111');
    // Bind the token to the button's fill, then change the token.
    eng.bindToken('btn', 'page-1', 'fills.0.color', 'color.brand');
    expect((eng.getState()!.pages[0].objects['btn'].fills[0] as { color: string }).color).toBe('#111111');

    const tokenId = eng.getState()!.tokens[0].id;
    eng.updateToken(tokenId, { $value: '#EEEEEE' });
    expect((eng.getState()!.pages[0].objects['btn'].fills[0] as { color: string }).color).toBe('#EEEEEE');

    eng.undo();   // undo the token value change
    const u = eng.getState()!;
    expect(u.tokens[0].$value).toBe('#111111');
    expect((u.pages[0].objects['btn'].fills[0] as { color: string }).color).toBe('#111111');
  });

  it('undoes adding a token', () => {
    eng.addToken('spacing.md', 'spacing', 16);
    expect(eng.getState()!.tokens).toHaveLength(1);
    eng.undo();
    expect(eng.getState()!.tokens).toHaveLength(0);
  });

  it('undoes a colour-style edit', () => {
    eng.addColor('Brand', '#5B5BD6', 1);
    const id = eng.getState()!.colors[0].id;
    eng.updateColor(id, { color: '#000000' });
    expect(eng.getState()!.colors[0].color).toBe('#000000');
    eng.undo();
    expect(eng.getState()!.colors[0].color).toBe('#5B5BD6');
    eng.undo();
    expect(eng.getState()!.colors).toHaveLength(0);
  });

  it('undoes detach, putting the instance link back', () => {
    const cid = eng.createComponent('btn', 'page-1')!.pages[0].objects['btn'].componentId!;
    const snap = eng.createInstance(cid, 'page-1', 700, 400)!;
    const rootId = Object.values(snap.pages[0].objects).find(s => s.masterId === cid)!.id;
    eng.detachInstance(rootId, 'page-1');
    expect(eng.getState()!.pages[0].objects[rootId].masterId).toBeUndefined();
    eng.undo();
    expect(eng.getState()!.pages[0].objects[rootId].masterId).toBe(cid);
  });

  it('undoes setting the prototype start frame', () => {
    eng.setPrototypeStart('frame-1');
    expect(eng.getState()!.prototypeStartFrameId).toBe('frame-1');
    eng.undo();
    expect(eng.getState()!.prototypeStartFrameId).toBeUndefined();
  });
});

// ── Component variants & component properties ────────────────────────────────
// Switching an instance between variants has to rebuild it from a different master while
// keeping the designer's local edits — that's what makes a variant set usable.

function fileWithButtonVariants(): DesignFile {
  const f = makeEmptyFile();
  const page = f.pages[0];
  const mk = (id: string, name: string, colour: string) => {
    const btn = makeDefaultShape({
      id, type: 'frame', name, frameId: id, parentId: null,
      x: 0, y: 0, width: 160, height: 48,
      fills: [{ type: 'solid', color: colour, opacity: 1 }],
      selrect: { x: 0, y: 0, width: 160, height: 48 },
    });
    const lbl = makeDefaultShape({
      id: `${id}-lbl`, type: 'text', name: 'Label', frameId: id, parentId: id,
      x: 24, y: 14, width: 112, height: 20, fills: [],
      paragraphs: [{ align: 'center', spans: [{ text: 'Get started' }] }],
      selrect: { x: 24, y: 14, width: 112, height: 20 },
    });
    btn.childIds = [`${id}-lbl`];
    page.objects[id] = btn;
    page.objects[`${id}-lbl`] = lbl;
    page.childIds.push(id);
  };
  mk('bp', 'Button / Primary', '#5B5BD6');
  mk('bg', 'Button / Ghost', '#FFFFFF');
  return f;
}

describe('DocumentEngine — component variants', () => {
  let eng: DocumentEngine;
  let primaryCid: string;
  let ghostCid: string;

  beforeEach(() => {
    eng = new DocumentEngine();
    eng.load(fileWithButtonVariants());
    primaryCid = eng.createComponent('bp', 'page-1')!.pages[0].objects['bp'].componentId!;
    ghostCid = eng.createComponent('bg', 'page-1')!.pages[0].objects['bg'].componentId!;
  });

  const combine = () => eng.combineAsVariants([primaryCid, ghostCid])!;
  const instanceRoot = (f: DesignFile) => Object.values(f.pages[0].objects).find(s => s.masterId)!;
  const labelOf = (f: DesignFile, rootId: string) => {
    const root = f.pages[0].objects[rootId];
    const lbl = root.childIds.map(id => f.pages[0].objects[id]).find(s => s.name === 'Label')!;
    return lbl.paragraphs![0].spans[0].text;
  };

  it('combines two masters into a set with an inferred Variant property', () => {
    const f = combine();
    const sets = Object.values(f.componentSets ?? {});
    expect(sets).toHaveLength(1);
    expect(sets[0].name).toBe('Button');
    expect(sets[0].propertyDefs[0].values).toEqual(['Primary', 'Ghost']);
    expect(f.components[primaryCid].setId).toBe(sets[0].id);
    expect(f.components[ghostCid].setId).toBe(sets[0].id);
  });

  it('refuses to combine a single component, or one already in a set', () => {
    expect(eng.combineAsVariants([primaryCid])).toBeNull();
    combine();
    expect(eng.combineAsVariants([primaryCid, ghostCid])).toBeNull();
  });

  it('seeds instances created after the set with their variant values', () => {
    combine();
    const f = eng.createInstance(primaryCid, 'page-1', 400, 400)!;
    expect(instanceRoot(f).componentProps).toEqual({ Variant: 'Primary' });
  });

  it('back-fills instances that already existed when the set was made', () => {
    eng.createInstance(ghostCid, 'page-1', 400, 400);
    const f = combine();
    expect(instanceRoot(f).componentProps).toEqual({ Variant: 'Ghost' });
  });

  it('swaps an instance to the sibling variant, keeping its position', () => {
    combine();
    const s0 = eng.createInstance(primaryCid, 'page-1', 400, 300)!;
    const oldRoot = instanceRoot(s0);
    expect((oldRoot.fills[0] as { color: string }).color).toBe('#5B5BD6');

    const s1 = eng.setInstanceVariant(oldRoot.id, 'page-1', 'Variant', 'Ghost')!;
    const newRoot = instanceRoot(s1);
    expect(newRoot.masterId).toBe(ghostCid);
    expect((newRoot.fills[0] as { color: string }).color).toBe('#FFFFFF');
    expect([newRoot.x, newRoot.y]).toEqual([400, 300]);
    expect(newRoot.componentProps).toEqual({ Variant: 'Ghost' });
    expect(labelOf(s1, newRoot.id)).toBe('Get started');
  });

  it('carries a retyped label across the swap', () => {
    combine();
    const s0 = eng.createInstance(primaryCid, 'page-1', 400, 300)!;
    const rootId = instanceRoot(s0).id;
    const lblId = s0.pages[0].objects[rootId].childIds[0];
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: lblId, attr: 'paragraphs', val: [{ align: 'center', spans: [{ text: 'Book a demo' }] }] }] });

    const s1 = eng.setInstanceVariant(rootId, 'page-1', 'Variant', 'Ghost')!;
    const newRoot = instanceRoot(s1);
    expect(labelOf(s1, newRoot.id)).toBe('Book a demo');   // the override survived
  });

  it('keeps the instance at its z-order position inside its parent', () => {
    combine();
    // Put the instance between two siblings in a frame.
    const s0 = eng.createInstance(primaryCid, 'page-1', 10, 10, 'frame-1')!;
    const rootId = instanceRoot(s0).id;
    eng.applyChanges({
      pageId: 'page-1',
      ops: [{ op: 'add', shape: makeDefaultShape({ id: 'after', type: 'rect', name: 'After', frameId: 'frame-1', parentId: 'frame-1', x: 0, y: 0, width: 5, height: 5, selrect: { x: 0, y: 0, width: 5, height: 5 } }) }],
    });
    const idx = eng.getState()!.pages[0].objects['frame-1'].childIds.indexOf(rootId);
    const s1 = eng.setInstanceVariant(rootId, 'page-1', 'Variant', 'Ghost')!;
    const newRoot = instanceRoot(s1);
    expect(s1.pages[0].objects['frame-1'].childIds.indexOf(newRoot.id)).toBe(idx);
  });

  it('is a single undo step, restoring the original variant', () => {
    combine();
    const s0 = eng.createInstance(primaryCid, 'page-1', 400, 300)!;
    const rootId = instanceRoot(s0).id;
    eng.setInstanceVariant(rootId, 'page-1', 'Variant', 'Ghost');
    eng.undo();
    const u = eng.getState()!;
    const back = u.pages[0].objects[rootId];
    expect(back).toBeDefined();
    expect(back.masterId).toBe(primaryCid);
    expect((back.fills[0] as { color: string }).color).toBe('#5B5BD6');
  });

  it('refuses a combination the set does not contain', () => {
    combine();
    const s0 = eng.createInstance(primaryCid, 'page-1', 400, 300)!;
    expect(eng.setInstanceVariant(instanceRoot(s0).id, 'page-1', 'Variant', 'Nope')).toBeNull();
    // …and leaves the instance untouched.
    expect(instanceRoot(eng.getState()!).masterId).toBe(primaryCid);
  });

  it('releases a set, leaving the components independent', () => {
    const f = combine();
    const setId = Object.keys(f.componentSets!)[0];
    const r = eng.releaseVariantSet(setId)!;
    expect(r.componentSets).toEqual({});
    expect(r.components[primaryCid].setId).toBeUndefined();
    eng.undo();
    expect(Object.keys(eng.getState()!.componentSets!)).toEqual([setId]);
  });
});

describe('DocumentEngine — component properties', () => {
  let eng: DocumentEngine;
  let cid: string;

  beforeEach(() => {
    eng = new DocumentEngine();
    eng.load(fileWithButtonVariants());
    cid = eng.createComponent('bp', 'page-1')!.pages[0].objects['bp'].componentId!;
  });

  const instanceRoot = (f: DesignFile) => Object.values(f.pages[0].objects).find(s => s.masterId)!;

  it('declares a text property and drives the mapped node per instance', () => {
    eng.defineComponentProperty(cid, { name: 'Label', type: 'text', defaultValue: 'Get started', targetNodeId: 'bp-lbl', targetField: 'text' });
    const s0 = eng.createInstance(cid, 'page-1', 400, 300)!;
    const rootId = instanceRoot(s0).id;
    expect(s0.pages[0].objects[rootId].componentProps).toEqual({ Label: 'Get started' });

    const s1 = eng.setInstanceProp(rootId, 'page-1', 'Label', 'Join the waitlist')!;
    const lbl = s1.pages[0].objects[s1.pages[0].objects[rootId].childIds[0]];
    expect(lbl.paragraphs![0].spans[0].text).toBe('Join the waitlist');
    expect(s1.pages[0].objects[rootId].componentProps!.Label).toBe('Join the waitlist');
    // Recorded as an override, so a master edit can't clobber it.
    expect('paragraphs' in (lbl.overrides ?? {})).toBe(true);
  });

  it('a boolean property hides and shows the mapped node', () => {
    eng.defineComponentProperty(cid, { name: 'Show label', type: 'boolean', defaultValue: true, targetNodeId: 'bp-lbl', targetField: 'visible' });
    const s0 = eng.createInstance(cid, 'page-1', 400, 300)!;
    const rootId = instanceRoot(s0).id;
    const lblId = s0.pages[0].objects[rootId].childIds[0];

    const off = eng.setInstanceProp(rootId, 'page-1', 'Show label', false)!;
    expect(off.pages[0].objects[lblId].hidden).toBe(true);
    const on = eng.setInstanceProp(rootId, 'page-1', 'Show label', true)!;
    expect(on.pages[0].objects[lblId].hidden).toBe(false);
  });

  it('setting a property is one undo step', () => {
    eng.defineComponentProperty(cid, { name: 'Label', type: 'text', defaultValue: 'Get started', targetNodeId: 'bp-lbl', targetField: 'text' });
    const s0 = eng.createInstance(cid, 'page-1', 400, 300)!;
    const rootId = instanceRoot(s0).id;
    const lblId = s0.pages[0].objects[rootId].childIds[0];
    eng.setInstanceProp(rootId, 'page-1', 'Label', 'Changed');
    eng.undo();
    const u = eng.getState()!;
    expect(u.pages[0].objects[lblId].paragraphs![0].spans[0].text).toBe('Get started');
    expect(u.pages[0].objects[rootId].componentProps!.Label).toBe('Get started');
  });

  it('ignores a property whose target node is gone', () => {
    eng.defineComponentProperty(cid, { name: 'Label', type: 'text', defaultValue: 'x', targetNodeId: 'nope', targetField: 'text' });
    const s0 = eng.createInstance(cid, 'page-1', 400, 300)!;
    expect(eng.setInstanceProp(instanceRoot(s0).id, 'page-1', 'Label', 'y')).toBeNull();
  });

  it('undoes declaring a property', () => {
    eng.defineComponentProperty(cid, { name: 'Label', type: 'text', defaultValue: 'x', targetNodeId: 'bp-lbl', targetField: 'text' });
    expect(eng.getState()!.components[cid].properties).toHaveLength(1);
    eng.undo();
    expect(eng.getState()!.components[cid].properties ?? []).toHaveLength(0);
  });
});


// ── Text boxes refit when content changes outside the text editor ─────────────
// Only the text editor used to refit a text box, so a master label edit, or a text
// component property, changed the glyphs and left the box its old size — a hug-width
// button stopped matching its own label.

describe('DocumentEngine — text refit', () => {
  let eng: DocumentEngine;

  // Stand-in for canvas measurement: 8px per character, 20px tall per line.
  beforeEach(() => {
    setTextMeasurer(shape => {
      const text = (shape.paragraphs ?? []).flatMap(p => p.spans.map(s => s.text)).join('\n');
      const lines = text.split('\n');
      if (shape.textAutoWidth === true) {
        return { width: Math.max(...lines.map(l => l.length)) * 8, height: 20 * lines.length };
      }
      const perLine = Math.max(1, Math.floor(shape.width / 8));
      return { width: shape.width, height: 20 * Math.max(1, Math.ceil(text.length / perLine)) };
    });
    eng = new DocumentEngine();
    eng.load(fileWithButtonComponent());
  });
  afterEach(() => setTextMeasurer(null));

  const hugButton = () => {
    // Make the master a hug-width auto-layout button around its label.
    eng.applyChanges({
      pageId: 'page-1',
      ops: [
        { op: 'set', id: 'btn', attr: 'autoLayout', val: { direction: 'horizontal', padding: { top: 10, right: 20, bottom: 10, left: 20 }, justifyContent: 'center', alignItems: 'center' } },
        { op: 'set', id: 'btn', attr: 'widthMode', val: 'hug' },
        { op: 'set', id: 'btn', attr: 'heightMode', val: 'hug' },
        { op: 'set', id: 'lbl', attr: 'widthMode', val: 'hug' },
        { op: 'set', id: 'lbl', attr: 'heightMode', val: 'hug' },
        { op: 'set', id: 'lbl', attr: 'textAutoWidth', val: true },
        { op: 'del', id: 'icon' },
      ],
    });
  };

  it('refits an auto-width text box when its content is set directly', () => {
    hugButton();
    const snap = eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'lbl', attr: 'paragraphs', val: [{ align: 'center', spans: [{ text: 'Go' }] }] }] });
    expect(snap.pages[0].objects['lbl'].width).toBe(16);       // 2 chars × 8
    expect(snap.pages[0].objects['btn'].width).toBe(16 + 40);  // + padding, via hug
  });

  it('undo restores both the text and the box it was fitted to', () => {
    hugButton();
    const before = eng.getState()!.pages[0].objects['btn'].width;
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'lbl', attr: 'paragraphs', val: [{ align: 'center', spans: [{ text: 'A much longer label' }] }] }] });
    expect(eng.getState()!.pages[0].objects['btn'].width).not.toBe(before);
    eng.undo();
    const u = eng.getState()!;
    expect(u.pages[0].objects['lbl'].paragraphs![0].spans[0].text).toBe('Get started');
    expect(u.pages[0].objects['btn'].width).toBe(before);
  });

  it('refits a text style change, not just content', () => {
    hugButton();
    const wide = eng.applyChanges({
      pageId: 'page-1',
      ops: [{ op: 'set', id: 'lbl', attr: 'textStyle', val: { ...eng.getState()!.pages[0].objects['lbl'].textStyle, fontSize: 32 } }],
    });
    // The stub measures by character count, so the box is refitted (height recomputed).
    expect(wide.pages[0].objects['lbl'].height).toBe(20);
    expect(wide.pages[0].objects['lbl'].width).toBe('Get started'.length * 8);
  });

  it('refits an INSTANCE label when the master label changes', () => {
    hugButton();
    const cid = eng.createComponent('btn', 'page-1')!.pages[0].objects['btn'].componentId!;
    const s0 = eng.createInstance(cid, 'page-1', 500, 500)!;
    const rootId = Object.values(s0.pages[0].objects).find(s => s.masterId === cid)!.id;
    const instLblId = s0.pages[0].objects[rootId].childIds[0];

    const snap = eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'lbl', attr: 'paragraphs', val: [{ align: 'center', spans: [{ text: 'Go' }] }] }] });
    expect(snap.pages[0].objects[instLblId].paragraphs![0].spans[0].text).toBe('Go');
    expect(snap.pages[0].objects[instLblId].width).toBe(16);        // refitted, not stale
    expect(snap.pages[0].objects[rootId].width).toBe(16 + 40);      // and the button re-hugged
  });

  it('leaves an overridden instance label alone', () => {
    hugButton();
    const cid = eng.createComponent('btn', 'page-1')!.pages[0].objects['btn'].componentId!;
    const s0 = eng.createInstance(cid, 'page-1', 500, 500)!;
    const rootId = Object.values(s0.pages[0].objects).find(s => s.masterId === cid)!.id;
    const instLblId = s0.pages[0].objects[rootId].childIds[0];
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: instLblId, attr: 'paragraphs', val: [{ align: 'center', spans: [{ text: 'Custom' }] }] }] });

    const snap = eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'lbl', attr: 'paragraphs', val: [{ align: 'center', spans: [{ text: 'Go' }] }] }] });
    expect(snap.pages[0].objects[instLblId].paragraphs![0].spans[0].text).toBe('Custom');
    expect(snap.pages[0].objects[instLblId].width).toBe(6 * 8);     // fitted to ITS own text
  });

  it('setting a text component property refits and re-hugs', () => {
    hugButton();
    const cid = eng.createComponent('btn', 'page-1')!.pages[0].objects['btn'].componentId!;
    eng.defineComponentProperty(cid, { name: 'Label', type: 'text', defaultValue: 'Get started', targetNodeId: 'lbl', targetField: 'text' });
    const s0 = eng.createInstance(cid, 'page-1', 500, 500)!;
    const rootId = Object.values(s0.pages[0].objects).find(s => s.masterId === cid)!.id;

    const snap = eng.setInstanceProp(rootId, 'page-1', 'Label', 'Hi')!;
    expect(snap.pages[0].objects[rootId].width).toBe(2 * 8 + 40);
    eng.undo();
    expect(eng.getState()!.pages[0].objects[rootId].width).toBe('Get started'.length * 8 + 40);
  });

  it('does not touch a fixed-width text box width, only its height', () => {
    hugButton();
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'lbl', attr: 'textAutoWidth', val: false }, { op: 'set', id: 'lbl', attr: 'width', val: 80 }] });
    const snap = eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'lbl', attr: 'paragraphs', val: [{ align: 'left', spans: [{ text: 'a'.repeat(30) }] }] }] });
    expect(snap.pages[0].objects['lbl'].width).toBe(80);            // width preserved
    expect(snap.pages[0].objects['lbl'].height).toBe(60);           // 30 chars / 10 per line → 3 lines
  });
});

// ── Boolean / path operations ────────────────────────────────────────────────
// A bool OWNS its operands: they stay editable in the layer tree and the outline recomputes
// when any of them changes.

function fileWithTwoOverlappingSquares(): DesignFile {
  const f = makeEmptyFile();
  const page = f.pages[0];
  const mk = (id: string, x: number, y: number) => makeDefaultShape({
    id, type: 'rect', name: id, frameId: 'page-1', parentId: null,
    x, y, width: 100, height: 100, selrect: { x, y, width: 100, height: 100 },
    fills: [{ type: 'solid', color: '#5B5BD6', opacity: 1 }],
  });
  page.objects['A'] = mk('A', 0, 0);
  page.objects['B'] = mk('B', 50, 50);
  page.childIds = ['frame-1', 'A', 'B'];
  return f;
}

describe('DocumentEngine — boolean operations', () => {
  let eng: DocumentEngine;
  beforeEach(() => { eng = new DocumentEngine(); eng.load(fileWithTwoOverlappingSquares()); });

  const boolOf = (f: DesignFile) => Object.values(f.pages[0].objects).find(s => s.type === 'bool')!;

  // Every stored `content` array is relative to its own shape's origin — the canvas renderer
  // translates to the shape's top-left before tracing it. A bool computed in page space has
  // to be rebased, or the outline draws (and hit-tests) at double its offset. This is
  // invisible at (0, 0), so pin it down away from the origin.
  const offsetFixture = () => {
    const f = fileWithTwoOverlappingSquares();
    const p = f.pages[0];
    for (const [id, x, y] of [['A', 500, 300], ['B', 550, 350]] as const) {
      p.objects[id].x = x; p.objects[id].y = y;
      p.objects[id].selrect = { x, y, width: 100, height: 100 };
    }
    return f;
  };

  it('stores bool content relative to the bool origin', () => {
    eng.load(offsetFixture());
    const b = boolOf(eng.booleanOp('union', ['A', 'B'], 'page-1')!);
    expect({ x: b.x, y: b.y }).toEqual({ x: 500, y: 300 });
    const xs = b.content!.flatMap(sg => sg.coords.filter((_, i) => i % 2 === 0));
    const ys = b.content!.flatMap(sg => sg.coords.filter((_, i) => i % 2 === 1));
    expect(Math.min(...xs)).toBeCloseTo(0, 6);
    expect(Math.min(...ys)).toBeCloseTo(0, 6);
    // Lifting it back through shapePolygons must land on the reported bounds.
    expect(polygonsBounds(shapePolygons(b))).toEqual({ x: 500, y: 300, width: 150, height: 150 });
  });

  it('keeps content relative after an operand moves', () => {
    eng.load(offsetFixture());
    const id = boolOf(eng.booleanOp('union', ['A', 'B'], 'page-1')!).id;
    const snap = eng.applyChanges({ pageId: 'page-1', ops: [
      { op: 'set', id: 'B', attr: 'x', val: 700 }, { op: 'set', id: 'B', attr: 'y', val: 300 },
    ] });
    const b = snap.pages[0].objects[id];
    expect(b.x).toBe(500);
    expect(b.width).toBe(300);                                    // 500..800, now disjoint
    const xs = b.content!.flatMap(sg => sg.coords.filter((_, i) => i % 2 === 0));
    expect(Math.min(...xs)).toBeCloseTo(0, 6);
    expect(polygonsBounds(shapePolygons(b)).x).toBe(500);
  });

  it('recomputes when only the origin moves (content itself unchanged)', () => {
    eng.load(offsetFixture());
    const id = boolOf(eng.booleanOp('union', ['A', 'B'], 'page-1')!).id;
    // Sliding BOTH operands the same way leaves the relative content identical but moves the
    // origin; an early-out that only compared content would leave the bool behind.
    const snap = eng.applyChanges({ pageId: 'page-1', ops: [
      { op: 'set', id: 'A', attr: 'x', val: 600 }, { op: 'set', id: 'B', attr: 'x', val: 650 },
    ] });
    expect(snap.pages[0].objects[id].x).toBe(600);
  });

  it('recomputes the outline when the operation itself changes', () => {
    const id = boolOf(eng.booleanOp('difference', ['A', 'B'], 'page-1')!).id;
    const diffW = eng.getState()!.pages[0].objects[id].width;
    expect(diffW).toBe(100);                                       // A minus B
    const snap = eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id, attr: 'boolType', val: 'union' }] });
    const b = snap.pages[0].objects[id];
    expect(b.boolType).toBe('union');
    expect(b.width).toBe(150);                                     // A ∪ B spans 0..150
    expect(b.name).toBe('Union');                                  // auto name follows the op
  });

  it('never clobbers a name the designer typed', () => {
    const id = boolOf(eng.booleanOp('difference', ['A', 'B'], 'page-1')!).id;
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id, attr: 'name', val: 'Moon icon' }] });
    const snap = eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id, attr: 'boolType', val: 'union' }] });
    expect(snap.pages[0].objects[id].name).toBe('Moon icon');
    expect(snap.pages[0].objects[id].width).toBe(150);              // still recomputed
  });

  it('undoes an operation change in one step, outline and all', () => {
    const id = boolOf(eng.booleanOp('difference', ['A', 'B'], 'page-1')!).id;
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id, attr: 'boolType', val: 'union' }] });
    eng.undo();
    const b = eng.getState()!.pages[0].objects[id];
    expect(b.boolType).toBe('difference');
    expect(b.width).toBe(100);
    expect(b.name).toBe('Subtract');
  });

  it('resizing a bool scales its operands, and the box follows', () => {
    const id = boolOf(eng.booleanOp('union', ['A', 'B'], 'page-1')!).id;
    const b0 = eng.getState()!.pages[0].objects[id];
    expect({ w: b0.width, h: b0.height }).toEqual({ w: 150, h: 150 });   // A(0,0,100) ∪ B(50,50,100)
    // Drag the SE handle to double it — the operands have to scale, or the recompute would
    // snap the box straight back to 150 and the resize would silently do nothing.
    const snap = eng.applyChanges({ pageId: 'page-1', ops: [
      { op: 'set', id, attr: 'width', val: 300 }, { op: 'set', id, attr: 'height', val: 300 },
    ] });
    const b = snap.pages[0].objects[id];
    expect({ w: b.width, h: b.height }).toEqual({ w: 300, h: 300 });
    expect(snap.pages[0].objects['A'].width).toBe(200);
    expect(snap.pages[0].objects['B'].x).toBe(100);
    expect(snap.pages[0].objects['B'].width).toBe(200);
  });

  it('undoes a bool resize in one step', () => {
    const id = boolOf(eng.booleanOp('union', ['A', 'B'], 'page-1')!).id;
    eng.applyChanges({ pageId: 'page-1', ops: [
      { op: 'set', id, attr: 'width', val: 300 }, { op: 'set', id, attr: 'height', val: 300 },
    ] });
    eng.undo();
    const p = eng.getState()!.pages[0];
    expect(p.objects[id].width).toBe(150);
    expect(p.objects['A'].width).toBe(100);
    expect(p.objects['B'].x).toBe(50);
  });

  it('travels with auto-layout: the operands follow the bool', () => {
    // Put the bool inside a hug row alongside a label. The layout engine positions the bool;
    // its operands must come along, or the recompute would snap the outline back to where
    // the operands still are and the icon would detach from the button it sits in.
    const f = fileWithTwoOverlappingSquares();
    eng.load(f);
    const id = boolOf(eng.booleanOp('union', ['A', 'B'], 'page-1')!).id;
    eng.applyChanges({ pageId: 'page-1', ops: [
      { op: 'add', shape: makeDefaultShape({ id: 'row', type: 'frame', name: 'Row', frameId: 'page-1',
        parentId: null, x: 600, y: 400, width: 10, height: 10, selrect: { x: 600, y: 400, width: 10, height: 10 },
        autoLayout: { direction: 'horizontal', spacing: 20, padding: { top: 10, right: 10, bottom: 10, left: 10 },
          justifyContent: 'start', alignItems: 'start' },
        widthMode: 'hug', heightMode: 'hug' }) },
    ] });
    const snap = eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'move', id, parentId: 'row', index: 0 }] });
    const p = snap.pages[0];
    const b = p.objects[id];
    // Laid out at the row's content origin.
    expect({ x: b.x, y: b.y }).toEqual({ x: 610, y: 410 });
    expect({ w: b.width, h: b.height }).toEqual({ w: 150, h: 150 });   // outline size preserved
    // The operands moved with it, keeping their offsets inside the bool.
    expect({ x: p.objects['A'].x, y: p.objects['A'].y }).toEqual({ x: 610, y: 410 });
    expect({ x: p.objects['B'].x, y: p.objects['B'].y }).toEqual({ x: 660, y: 460 });
    // The row hugged the icon.
    expect({ w: p.objects['row'].width, h: p.objects['row'].height }).toEqual({ w: 170, h: 170 });
  });

  it('uses the caller-supplied id so the result can be selected', () => {
    eng.load(offsetFixture());
    const f = eng.booleanOp('union', ['A', 'B'], 'page-1', 'my-bool')!;
    expect(f.pages[0].objects['my-bool']?.type).toBe('bool');
    expect(f.pages[0].childIds).toContain('my-bool');
  });

  it('creates a bool that owns its operands', () => {
    const f = eng.booleanOp('union', ['A', 'B'], 'page-1')!;
    const b = boolOf(f);
    expect(b.boolType).toBe('union');
    expect(b.childIds).toEqual(['A', 'B']);
    expect(f.pages[0].objects['A'].parentId).toBe(b.id);
    expect(f.pages[0].childIds).not.toContain('A');
    expect(b.content!.length).toBeGreaterThan(3);
  });

  it('sizes the bool to the combined outline', () => {
    const u = boolOf(eng.booleanOp('union', ['A', 'B'], 'page-1')!);
    expect([u.x, u.y, u.width, u.height]).toEqual([0, 0, 150, 150]);
    eng.undo();
    const i = boolOf(eng.booleanOp('intersection', ['A', 'B'], 'page-1')!);
    expect([i.x, i.y, i.width, i.height]).toEqual([50, 50, 50, 50]);
  });

  it('subtracts in z-order — the shapes above come out of the bottom one', () => {
    const d = boolOf(eng.booleanOp('difference', ['A', 'B'], 'page-1')!);
    // A is below B in childIds, so the result is A minus B: still anchored at A's corner.
    expect([d.x, d.y]).toEqual([0, 0]);
    expect(d.width).toBe(100);
  });

  it('takes the bottom operand’s paint', () => {
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'A', attr: 'fills', val: [{ type: 'solid', color: '#ABCDEF', opacity: 1 }] }] });
    const b = boolOf(eng.booleanOp('union', ['A', 'B'], 'page-1')!);
    expect((b.fills[0] as { color: string }).color).toBe('#ABCDEF');
  });

  it('refuses fewer than two shapes, or shapes with different parents', () => {
    expect(eng.booleanOp('union', ['A'], 'page-1')).toBeNull();
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'move', id: 'B', parentId: 'frame-1', index: 0 }] });
    expect(eng.booleanOp('union', ['A', 'B'], 'page-1')).toBeNull();
  });

  it('recomputes the outline when an operand moves', () => {
    const f = eng.booleanOp('intersection', ['A', 'B'], 'page-1')!;
    const id = boolOf(f).id;
    expect(eng.getState()!.pages[0].objects[id].width).toBe(50);
    // Slide B so the overlap shrinks.
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'B', attr: 'x', val: 75 }] });
    expect(eng.getState()!.pages[0].objects[id].width).toBe(25);
  });

  it('recomputes when an operand is resized, and undo restores the outline', () => {
    const id = boolOf(eng.booleanOp('union', ['A', 'B'], 'page-1')!).id;
    const before = eng.getState()!.pages[0].objects[id].width;
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'B', attr: 'width', val: 200 }] });
    expect(eng.getState()!.pages[0].objects[id].width).toBe(250);
    eng.undo();
    expect(eng.getState()!.pages[0].objects[id].width).toBe(before);
  });

  it('changing boolType re-runs the operation', () => {
    const id = boolOf(eng.booleanOp('union', ['A', 'B'], 'page-1')!).id;
    expect(eng.getState()!.pages[0].objects[id].width).toBe(150);
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id, attr: 'boolType', val: 'intersection' }] });
    // boolType alone is not geometry, so nudge an operand to trigger the recompute.
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'B', attr: 'x', val: 50 }] });
    expect(eng.getState()!.pages[0].objects[id].boolType).toBe('intersection');
  });

  it('is a single undo step', () => {
    const before = eng.getState()!.pages[0].childIds.length;
    eng.booleanOp('union', ['A', 'B'], 'page-1');
    eng.undo();
    const u = eng.getState()!;
    expect(Object.values(u.pages[0].objects).some(s => s.type === 'bool')).toBe(false);
    expect(u.pages[0].childIds.length).toBe(before);
    expect(u.pages[0].objects['A'].parentId).toBeNull();
  });

  it('release hands the operands back and drops the bool', () => {
    const id = boolOf(eng.booleanOp('union', ['A', 'B'], 'page-1')!).id;
    const r = eng.releaseBoolean(id, 'page-1')!;
    expect(r.pages[0].objects[id]).toBeUndefined();
    expect(r.pages[0].objects['A'].parentId).toBeNull();
    expect(r.pages[0].childIds).toContain('A');
    expect(r.pages[0].childIds).toContain('B');
    eng.undo();
    expect(eng.getState()!.pages[0].objects[id]).toBeDefined();
  });

  it('nests: a bool can be an operand of another bool', () => {
    const inner = boolOf(eng.booleanOp('union', ['A', 'B'], 'page-1')!).id;
    eng.applyChanges({
      pageId: 'page-1',
      ops: [{ op: 'add', shape: makeDefaultShape({ id: 'C', type: 'rect', name: 'C', frameId: 'page-1', x: 0, y: 0, width: 40, height: 400, selrect: { x: 0, y: 0, width: 40, height: 400 } }) }],
    });
    const outer = eng.booleanOp('difference', [inner, 'C'], 'page-1');
    expect(outer).not.toBeNull();
    const outerBool = Object.values(outer!.pages[0].objects).find(s => s.type === 'bool' && s.id !== inner)!;
    expect(outerBool.childIds).toContain(inner);
    expect(outerBool.content!.length).toBeGreaterThan(3);
  });
});

// ── Adding a missing variant ─────────────────────────────────────────────────

describe('DocumentEngine — addVariantMember', () => {
  let eng: DocumentEngine;
  let primaryCid: string;
  let ghostCid: string;
  let setId: string;

  beforeEach(() => {
    eng = new DocumentEngine();
    eng.load(fileWithButtonVariants());
    primaryCid = eng.createComponent('bp', 'page-1')!.pages[0].objects['bp'].componentId!;
    ghostCid = eng.createComponent('bg', 'page-1')!.pages[0].objects['bg'].componentId!;
    setId = Object.keys(eng.combineAsVariants([primaryCid, ghostCid])!.componentSets!)[0];
  });

  it('duplicates a member into a new combination', () => {
    const f = eng.addVariantMember(setId, primaryCid, { Variant: 'Secondary' })!;
    const set = f.componentSets![setId];
    expect(Object.keys(set.variants)).toHaveLength(3);
    const added = Object.entries(set.variants).find(([, row]) => row.Variant === 'Secondary')!;
    expect(f.components[added[0]].setId).toBe(setId);
    expect(f.components[added[0]].name).toBe('Button / Variant=Secondary');
    // It is a real master with its own subtree, not an instance.
    const root = f.pages[0].objects[f.components[added[0]].shapeId];
    expect(root.componentId).toBe(added[0]);
    expect(root.masterId).toBeUndefined();
    expect(root.childIds).toHaveLength(1);
  });

  it('parks the new master beside the one it came from', () => {
    const f = eng.addVariantMember(setId, primaryCid, { Variant: 'Secondary' })!;
    const src = f.pages[0].objects['bp'];
    const added = Object.entries(f.componentSets![setId].variants).find(([, r]) => r.Variant === 'Secondary')!;
    const root = f.pages[0].objects[f.components[added[0]].shapeId];
    expect(root.x).toBe(src.x + src.width + 40);
  });

  it('refuses a combination the set already has', () => {
    expect(eng.addVariantMember(setId, primaryCid, { Variant: 'Ghost' })).toBeNull();
  });

  it('is undoable', () => {
    eng.addVariantMember(setId, primaryCid, { Variant: 'Secondary' });
    expect(Object.keys(eng.getState()!.componentSets![setId].variants)).toHaveLength(3);
    eng.undo();
    const u = eng.getState()!;
    expect(Object.keys(u.componentSets![setId].variants)).toHaveLength(2);
    expect(Object.keys(u.components)).toHaveLength(2);
  });

  it('the new member is then reachable from an instance', () => {
    eng.addVariantMember(setId, primaryCid, { Variant: 'Secondary' });
    const s0 = eng.createInstance(primaryCid, 'page-1', 400, 300)!;
    const rootId = Object.values(s0.pages[0].objects).find(s => s.masterId === primaryCid)!.id;
    const swapped = eng.setInstanceVariant(rootId, 'page-1', 'Variant', 'Secondary');
    expect(swapped).not.toBeNull();
    const inst = Object.values(swapped!.pages[0].objects).find(s => s.masterId && s.componentProps?.Variant === 'Secondary');
    expect(inst).toBeDefined();
  });
});

// ── Document rename stays out of the undo history ────────────────────────────

describe('DocumentEngine — renameFile', () => {
  it('does not consume an undo step', () => {
    const eng = new DocumentEngine();
    eng.load(fileWithTwoRects());
    eng.applyChanges({ pageId: 'page-1', ops: [{ op: 'set', id: 'A', attr: 'x', val: 999 }] });
    eng.renameFile('My Site');
    expect(eng.getState()!.name).toBe('My Site');
    eng.undo();
    const u = eng.getState()!;
    expect(u.name).toBe('My Site');          // the rename stands…
    expect(objs(u).A.x).toBe(10);            // …and ⌘Z undid the design change
  });
});

describe('DocumentEngine — duplicatePage', () => {
  it('deep-copies with fresh, consistent ids after the original, made active; undo removes it', () => {
    const eng = new DocumentEngine();
    eng.load(fileWithTwoRects());
    const f = eng.duplicatePage('page-1')!;
    expect(f.pages).toHaveLength(2);
    const [orig, copy] = f.pages;
    expect(copy.name).toBe(`${orig.name} copy`);
    expect(f.activePageId).toBe(copy.id);
    expect(copy.id).not.toBe(orig.id);
    const ids = Object.keys(copy.objects);
    expect(ids).toHaveLength(Object.keys(orig.objects).length);
    for (const id of ids) expect(orig.objects[id]).toBeUndefined();
    for (const [key, s] of Object.entries(copy.objects)) {
      expect(s.id).toBe(key);
      if (s.parentId) expect(copy.objects[s.parentId].childIds).toContain(s.id);
      for (const c of s.childIds) expect(copy.objects[c].parentId).toBe(s.id);
    }
    for (const r of copy.childIds) expect(copy.objects[r].parentId).toBeNull();
    // The original is untouched.
    expect(orig.objects.A.parentId).toBe('frame-1');
    eng.undo();
    const u = eng.getState()!;
    expect(u.pages).toHaveLength(1);
    expect(u.activePageId).toBe('page-1');
  });
});
