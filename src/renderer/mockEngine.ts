import { DesignFile, ChangeSet, ChangeOp, Shape, Page, makeDefaultPage, makeDefaultShape, ColorEntry, ComponentEntry, TextStyle, DesignToken, TokenType, VectorChildNode, PathSegment } from '../shared/types';
import { applyTokensToFile } from '../shared/tokens';
import { inferComponentSet, setForComponent, matchVariant, ComponentPropertyDef } from '../shared/variants';
import { applyAutoLayoutToPage } from '../shared/autoLayout';
import { cascadeConstraints, Box } from '../shared/constraints';
import { measureText } from '../shared/textMeasure';
import { booleanShapes, polygonsToSegments, polygonsBounds, BoolOp, Polygon } from '../shared/geometry';

function uid() { return Math.random().toString(36).slice(2, 10); }

/**
 * Attributes whose change can alter a boolean outline: the operands' geometry, plus the
 * bool's OWN operation — switching Subtract to Union has to re-run the clipper.
 */
const GEOM_TOUCH_ATTRS = new Set([
  'x', 'y', 'width', 'height', 'rotation', 'content', 'cornerRadii', 'type', 'hidden', 'boolType',
]);

const BOOL_NAMES: Record<string, string> = {
  union: 'Union', difference: 'Subtract', intersection: 'Intersect', exclusion: 'Exclude',
};

/**
 * Turn document-space polygons into a `content` array in the shape's own frame. Every stored
 * `content` is origin-relative (the renderer translates to the shape's top-left before
 * tracing it), so a boolean result computed in page space has to be rebased on the way in.
 */
function localizedContent(polys: Polygon[], ox: number, oy: number): PathSegment[] {
  return polygonsToSegments(polys.map(poly => poly.map(pt => ({ x: pt.x - ox, y: pt.y - oy }))));
}

/** How deep a shape sits in the page tree — used to recompute nested bools innermost-first. */
function depthOf(page: Page, id: string): number {
  let d = 0;
  let cur = page.objects[id]?.parentId ?? null;
  while (cur) { d++; cur = page.objects[cur]?.parentId ?? null; }
  return d;
}

// Properties propagated from master to instances (unless overridden). Covers appearance,
// content AND the layout/sizing properties an instance must inherit for a master edit to
// actually show up — changing a Button master's padding, radius or hug mode has to reach
// every instance, not just its fill.
const PROPAGATED_ATTRS = new Set([
  'fills', 'strokes', 'shadows', 'blur', 'opacity', 'blendMode',
  'textStyle', 'paragraphs', 'content', 'type', 'textAutoWidth',
  'autoLayout', 'cornerRadii', 'cornerSmoothing', 'clipContent',
  'widthMode', 'heightMode', 'layoutPositioning',
  'minWidth', 'maxWidth', 'minHeight', 'maxHeight',
  'width', 'height', 'hidden',
  'imageId', 'svgContent', 'svgInnerHTML', 'vectorChildren',
]);

// Position is propagated only for nodes INSIDE the component (moving an icon within a Card
// master should move it in every instance). The instance ROOT's x/y is deliberately never
// propagated — that's where each instance individually lives on the canvas.
const DESCENDANT_POSITION_ATTRS = new Set(['x', 'y']);

// Document-level fields an inverse op may restore. These are all small (a handful of
// entries), so keeping a copy in the history costs almost nothing — unlike `pages`, which
// gets explicit insert/remove ops instead.
type FileListKey = 'components' | 'colors' | 'typographies' | 'tokens' | 'themes' | 'componentSets';
type FileScalarKey = 'name' | 'activeThemeId' | 'prototypeStartFrameId' | 'activePageId';

type InverseOp =
  | { op: 'set'; id: string; attr: string; val: unknown }
  | { op: 'setPath'; id: string; path: string; val: unknown }
  | { op: 'setImage'; id: string; dataUrl: string | null }
  | { op: 'setVectorChild'; id: string; childId: string; attr: string; val: unknown }
  | { op: 'add'; shape: Shape }
  | { op: 'addTree'; rootId: string; shapes: Record<string, Shape> }
  | { op: 'del'; id: string }
  | { op: 'move'; id: string; parentId: string | null; index: number }
  // ── document-level (component library, tokens, pages, …) ───────────────────
  | { op: 'setFileList'; key: FileListKey; val: unknown }
  | { op: 'setFileScalar'; key: FileScalarKey; val: unknown }
  | { op: 'setPageField'; pageId: string; key: 'name' | 'background'; val: unknown }
  | { op: 'insertPage'; index: number; page: Page }
  | { op: 'removePage'; pageId: string };

interface UndoEntry {
  // The page whose shapes the ops touch. Document-level entries (a new page, a token edit)
  // still name a page so undo/redo can re-run the deterministic side effects against it.
  pageId: string;
  inverseOps: InverseOp[];
  // Master attrs whose instance propagation must be replayed after the ops are
  // (un)applied. Propagation mutates instances (possibly on other pages) without
  // inverse ops; it's deterministic from the master's current value, so undo/redo
  // re-run it after restoring the master instead of recording per-instance inverses.
  propagations?: { shapeId: string; attr: string }[];
}

// A complete editing session: the document plus its undo/redo history. Used to give
// each open tab fully isolated canvas/pages/history — the store stashes inactive tabs'
// sessions and swaps the active one in/out of the engine on tab switch.
export interface EngineSession {
  file: DesignFile | null;
  undoStack: unknown[];
  redoStack: unknown[];
}

function findVectorChild(children: VectorChildNode[], id: string): VectorChildNode | null {
  for (const c of children) {
    if (c.id === id) return c;
    if (c.type === 'vector-group' && c.children) {
      const f = findVectorChild(c.children, id);
      if (f) return f;
    }
  }
  return null;
}

function updateVectorChild(
  children: VectorChildNode[],
  childId: string,
  attr: string,
  val: unknown,
): { updated: VectorChildNode[]; found: boolean } {
  let found = false;
  const updated = children.map(c => {
    if (c.id === childId) { found = true; return { ...c, [attr]: val }; }
    if (c.type === 'vector-group' && c.children) {
      const r = updateVectorChild(c.children, childId, attr, val);
      if (r.found) { found = true; return { ...c, children: r.updated }; }
    }
    return c;
  });
  return { updated, found };
}

export class DocumentEngine {
  private file: DesignFile | null = null;
  private undoStack: UndoEntry[] = [];
  private redoStack: UndoEntry[] = [];
  // The last snapshot handed to the UI. Used for structural sharing: an incremental snapshot
  // reuses this one's unchanged shape/page objects by reference (see incrementalSnapshot).
  private lastSnapshot: DesignFile | null = null;

  load(file: DesignFile) {
    this.file = structuredClone(file);
    this.undoStack = [];
    this.redoStack = [];
    this.lastSnapshot = null;
    // Settle auto layout up front so the baseline every undo entry is measured against is
    // already reflow-stable. Otherwise a document saved by an older version (or hand-edited)
    // would shift on its first edit and undo could not return to the state on disk.
    for (const page of this.file.pages) this.reflow(page);
  }

  // Snapshot the active session (document + history) so it can be parked while another
  // tab is edited.
  exportSession(): EngineSession {
    return {
      file: this.file ? structuredClone(this.file) : null,
      undoStack: structuredClone(this.undoStack),
      redoStack: structuredClone(this.redoStack),
    };
  }

  // Make a previously-exported session the active one.
  loadSession(session: EngineSession) {
    this.file = session.file ? structuredClone(session.file) : null;
    this.undoStack = structuredClone(session.undoStack ?? []) as UndoEntry[];
    this.redoStack = structuredClone(session.redoStack ?? []) as UndoEntry[];
    this.lastSnapshot = null;
  }

  getState(): DesignFile | null {
    return this.file ? this.snapshot() : null;
  }

  // UI snapshot: deep-clone everything EXCEPT the images map, which is shared by reference.
  // Image values are large base64 data-URLs and are effectively immutable, so cloning the
  // whole map on every edit dominated the hot path (a drag = ~60 full-document clones/sec).
  // Safe because: (a) the top-level object still gets a fresh identity, so React re-renders;
  // (b) the id-keyed image cache (loadImage) picks up new images regardless of map identity;
  // (c) nothing compares images-map identity to detect changes; (d) undo replays ops, it
  // doesn't hold file snapshots. Session parking (exportSession) still deep-clones fully for
  // true tab isolation.
  private snapshot(): DesignFile {
    const file = this.file!;
    const { images, ...rest } = file;
    const clone = structuredClone(rest) as DesignFile;
    clone.images = images;
    this.lastSnapshot = clone;
    return clone;
  }

  // Structural-sharing snapshot for the hot path (pure `set` edits: drag/resize/color/text).
  // Only the shapes named in `touched` are cloned; every other shape/page keeps the SAME
  // object reference as the previous snapshot. That lets React (and the per-row layer
  // selectors) skip everything that didn't change, instead of every shape getting a fresh
  // identity on every edit. Callers guarantee this is only used when the change is a pure
  // set with no structural ops, no component propagation, and no auto-layout reflow — so the
  // touched set is provably complete and reuse is safe. Falls back to a full snapshot() if
  // there's no prior snapshot to share from.
  private incrementalSnapshot(pageId: string, touched: Set<string>): DesignFile {
    const prev = this.lastSnapshot;
    if (!prev) return this.snapshot();
    const file = this.file!;
    const pages = file.pages.map(p => {
      const prevPage = prev.pages.find(pp => pp.id === p.id);
      // Untouched page → reuse the previous snapshot's (already-isolated) page object.
      if (p.id !== pageId || !prevPage) {
        return prevPage ?? { ...p, objects: structuredClone(p.objects), childIds: [...p.childIds] };
      }
      // Touched page → new objects map; clone only touched (or newly-seen) shapes.
      const objects: Record<string, Shape> = {};
      for (const id in p.objects) {
        const prevObj = prevPage.objects[id];
        objects[id] = (touched.has(id) || !prevObj) ? structuredClone(p.objects[id]) : prevObj;
      }
      return { ...p, objects, childIds: [...p.childIds] };
    });
    // File-level fields (name/colors/tokens/components/…) are unchanged by a shape set, so
    // they're shared by reference — same immutability contract as `images` (see snapshot()).
    const snap: DesignFile = { ...file, pages, images: file.images };
    this.lastSnapshot = snap;
    return snap;
  }

  applyChanges(changeSet: ChangeSet): DesignFile {
    if (!this.file) throw new Error('no file loaded');
    const page = this.file.pages.find(p => p.id === changeSet.pageId);
    if (!page) throw new Error(`page ${changeSet.pageId} not found`);
    const inverseOps: InverseOp[] = [];
    const masterChanges: { shapeId: string; attr: string }[] = [];

    // Rigid-body cascade (flat coordinate model, Figma-equivalent visuals): moving or
    // rotating a container carries its whole subtree. Every entry point (panel X/Y/R
    // inputs, canvas rotate drag, group rotate) sends plain `set` ops for the CONTAINER
    // only; the engine expands them here into descendant position/rotation ops so
    // behaviour — and undo — is identical everywhere. Callers must NOT send their own
    // descendant ops for these attrs (they'd be applied twice). The auto layout engine
    // NEVER writes rotation and mutates bounds directly, so it bypasses this entirely.
    const ops: ChangeOp[] = [...changeSet.ops];
    {
      // Collect each container's combined (dx, dy, dRot) from this changeset, measured
      // against CURRENT state (before any op applies).
      const tx = new Map<string, { dx: number; dy: number; dRot: number }>();
      // A changeset that RESIZES a shape may also set its x/y (dragging a left/top
      // handle) — that x/y shift repositions the frame's edge, children stay put
      // (Figma resize semantics). Only pure moves/rotations carry the subtree.
      const resized = new Set(changeSet.ops
        .flatMap(o => (o.op === 'set' && (o.attr === 'width' || o.attr === 'height')) ? [o.id] : []));
      for (const op of changeSet.ops) {
        if (op.op !== 'set' || (op.attr !== 'x' && op.attr !== 'y' && op.attr !== 'rotation')) continue;
        const s = page.objects[op.id];
        if (!s || s.childIds.length === 0 || typeof op.val !== 'number') continue;
        if (resized.has(op.id) && op.attr !== 'rotation') continue;
        const t = tx.get(op.id) ?? { dx: 0, dy: 0, dRot: 0 };
        if (op.attr === 'x') t.dx = op.val - s.x;
        else if (op.attr === 'y') t.dy = op.val - s.y;
        else t.dRot = op.val - s.rotation;
        tx.set(op.id, t);
      }
      // Constraint cascade: resizing a PLAIN frame repositions/resizes its children according
      // to their pin settings. Auto-layout frames are handled by the layout engine, and the
      // rigid-body block above deliberately skips resized shapes, so this is the only thing
      // that moved a child when its frame's box changed.
      {
        const resizes = new Map<string, { oldBox: Box; newBox: Box }>();
        for (const op of changeSet.ops) {
          if (op.op !== 'set' || typeof op.val !== 'number') continue;
          if (op.attr !== 'width' && op.attr !== 'height' && op.attr !== 'x' && op.attr !== 'y') continue;
          const s = page.objects[op.id];
          if (!s || s.autoLayout || s.childIds.length === 0) continue;
          if (!resized.has(op.id)) continue;   // only a genuine resize cascades
          const e = resizes.get(op.id)
            ?? { oldBox: { x: s.x, y: s.y, width: s.width, height: s.height },
                 newBox: { x: s.x, y: s.y, width: s.width, height: s.height } };
          (e.newBox as unknown as Record<string, number>)[op.attr] = op.val;
          resizes.set(op.id, e);
        }
        for (const c of cascadeConstraints(page, resizes)) {
          ops.push({ op: 'set', id: c.id, attr: 'x', val: c.x });
          ops.push({ op: 'set', id: c.id, attr: 'y', val: c.y });
          ops.push({ op: 'set', id: c.id, attr: 'width', val: c.width });
          ops.push({ op: 'set', id: c.id, attr: 'height', val: c.height });
        }
      }

      for (const [cid, t] of tx) {
        if (!t.dx && !t.dy && !t.dRot) continue;
        const s = page.objects[cid]!;
        const pcx = s.x + s.width / 2, pcy = s.y + s.height / 2;
        const rad = (t.dRot * Math.PI) / 180, cos = Math.cos(rad), sin = Math.sin(rad);
        const walk = (id: string) => {
          const sh = page.objects[id];
          if (!sh) return;
          for (const chId of sh.childIds) {
            const c = page.objects[chId];
            if (!c) continue;
            // Rotate the child's centre about the container's (old) centre, then apply
            // the container's translation — one rigid transform for the whole subtree.
            const ccx = c.x + c.width / 2, ccy = c.y + c.height / 2;
            const nx = pcx + (ccx - pcx) * cos - (ccy - pcy) * sin + t.dx;
            const ny = pcy + (ccx - pcx) * sin + (ccy - pcy) * cos + t.dy;
            ops.push({ op: 'set', id: chId, attr: 'x', val: Math.round(nx - c.width / 2) });
            ops.push({ op: 'set', id: chId, attr: 'y', val: Math.round(ny - c.height / 2) });
            if (t.dRot) ops.push({ op: 'set', id: chId, attr: 'rotation', val: Math.round((((c.rotation + t.dRot) % 360) + 360) % 360) });
            walk(chId);
          }
        };
        walk(cid);
      }
    }

    for (const op of ops) {
      const inv = this.applyOp(page, op);
      if (inv) inverseOps.unshift(inv);
      // Track changes to master components for propagation. This fires for a master ROOT and
      // for any shape inside one — editing the text of a Button master's label has to reach
      // the label in every instance, not just the master.
      if (op.op === 'set') {
        const shape = page.objects[op.id];
        if (shape) {
          const isMasterNode = !!this.componentRootFor(page, op.id);
          const propagatable = PROPAGATED_ATTRS.has(op.attr)
            || (isMasterNode && op.id !== this.componentRootFor(page, op.id)!.rootId
                && DESCENDANT_POSITION_ATTRS.has(op.attr));
          if (isMasterNode && propagatable) {
            masterChanges.push({ shapeId: op.id, attr: op.attr });
          }
          // If this is a node inside an instance being edited, mark the attr as overridden so
          // a later master edit can't clobber the designer's local change. Record an inverse
          // restoring the PREVIOUS overrides map — without it, undoing the edit reverts the
          // value but leaves the override flag set, permanently blocking future master
          // updates for that attr on this instance.
          const inInstance = !!shape.masterId || !!shape.masterNodeId;
          // A descendant's position IS overridable (nudging an icon inside one instance must
          // survive a later master edit). The instance ROOT's x/y is not: that is simply where
          // this instance sits, and recording it would make "reset overrides" teleport it back
          // onto the master.
          const overridable = PROPAGATED_ATTRS.has(op.attr)
            || (!!shape.masterNodeId && DESCENDANT_POSITION_ATTRS.has(op.attr));
          if (inInstance && overridable) {
            inverseOps.unshift({ op: 'set', id: op.id, attr: 'overrides', val: shape.overrides ? { ...shape.overrides } : undefined });
            shape.overrides = { ...(shape.overrides ?? {}), [op.attr]: op.val };
          }
        }
      }
    }

    // Propagate master changes to all instances across all pages
    for (const { shapeId, attr } of masterChanges) this.propagateMasterAttr(page, shapeId, attr);

    // Anything that rewrote text content or type styling needs its box refitted, on the
    // edited shape AND on the instance nodes propagation just pushed that text into.
    const textTouched = new Set<string>();
    for (const op of ops) {
      if (op.op === 'set' && (op.attr === 'paragraphs' || op.attr === 'textStyle' || op.attr === 'textAutoWidth')) {
        textTouched.add(op.id);
      }
    }
    if (masterChanges.some(m => m.attr === 'paragraphs' || m.attr === 'textStyle')) {
      for (const s of Object.values(page.objects)) {
        if (s.type === 'text' && s.masterNodeId && masterChanges.some(m => m.shapeId === s.masterNodeId)) {
          textTouched.add(s.id);
        }
      }
    }
    const refitInv = textTouched.size ? this.refitText(page, textTouched) : [];

    // Editing an operand of a boolean must update the combined outline.
    const geomTouched = new Set<string>();
    for (const op of ops) {
      if (op.op === 'set' && GEOM_TOUCH_ATTRS.has(op.attr)) geomTouched.add(op.id);
      else if (op.op === 'move') geomTouched.add(op.id);
      else if (op.op === 'add') geomTouched.add(op.shape.id);
    }
    const boolInv = this.recomputeBooleans(page, geomTouched);

    // Re-run Figma-style Auto Layout so containers reflow their children.
    const { changed: autoLayoutChanged, inverse: reflowInverse } = this.reflowWithInverse(page);

    // Don't record a no-op changeset (every op missed its target) — it would make undo
    // silently do nothing and cost the user extra ⌘Z presses to reach a real edit.
    if (inverseOps.length > 0) {
      this.undoStack.push({
        pageId: changeSet.pageId,
        // Undo runs the reflow inverses FIRST (post-reflow state → post-ops state), then the
        // text refit, then the op inverses (post-ops → pre-edit), mirroring the forward order.
        inverseOps: [...reflowInverse, ...boolInv, ...refitInv, ...inverseOps],
        propagations: masterChanges.length ? masterChanges : undefined,
      });
      this.redoStack = [];
    }

    // Choose the snapshot strategy. The incremental (structural-sharing) path is only safe
    // when the touched set is provably complete: a pure `set`/`setVectorChild` change (no
    // add/del/move that reshuffles childIds), no component propagation (which mutates
    // instances on other pages), and no auto-layout reflow (which moves shapes not named in
    // the ops). Anything else → a full snapshot. `ops` includes the rigid-body cascade's
    // descendant `set` ops, so moving a parent still names every moved child.
    const touched = new Set<string>();
    let structural = false;
    for (const op of ops) {
      if (op.op === 'set' || op.op === 'setVectorChild') touched.add(op.id);
      else if (op.op === 'setImage') { /* images are shared by reference — nothing to track */ }
      else structural = true; // add / del / move reshuffles structure
    }
    for (const id of textTouched) touched.add(id);
    const canShare = !structural && masterChanges.length === 0 && !autoLayoutChanged
      && refitInv.length === 0 && boolInv.length === 0 && this.lastSnapshot !== null;
    return canShare ? this.incrementalSnapshot(changeSet.pageId, touched) : this.snapshot();
  }

  // Resolve the page an undo/redo entry should run against. Document-level entries (add/
  // delete page, token edits) may name a page that no longer exists at replay time; falling
  // back keeps the entry from being popped and silently discarded.
  private pageForEntry(entry: UndoEntry): Page | null {
    if (!this.file) return null;
    return this.file.pages.find(p => p.id === entry.pageId)
      ?? this.file.pages.find(p => p.id === this.file!.activePageId)
      ?? this.file.pages[0]
      ?? null;
  }

  undo() {
    if (!this.file || !this.undoStack.length) return;
    const entry = this.undoStack.pop()!;
    const page = this.pageForEntry(entry);
    if (!page) return;
    const redoOps: InverseOp[] = [];
    for (const op of entry.inverseOps) {
      const inv = this.applyOp(page, op);
      if (inv) redoOps.unshift(inv);
    }
    this.redoStack.push({ pageId: entry.pageId, inverseOps: redoOps, propagations: entry.propagations });
    this.replaySideEffects(page, entry.propagations);
  }

  // ── Undo recording for document-level operations ───────────────────────────
  // Creating a component, dropping an instance, adding a page and editing a token used to
  // mutate the document directly with NO history entry — so ⌘Z silently reverted whatever
  // unrelated edit happened to be on top of the stack while the new instance/page/token
  // stayed. Every mutator below now records its own inverse through this helper.
  private record(inverseOps: InverseOp[], pageId?: string) {
    if (inverseOps.length === 0) return;
    this.undoStack.push({ pageId: pageId ?? this.file?.activePageId ?? '', inverseOps });
    this.redoStack = [];
  }

  /**
   * Refit the boxes of text shapes whose content was just rewritten by something other than
   * the text editor — a master edit propagating to its instances, or a text component
   * property being set. Without this the glyphs change but the box keeps its old size, so a
   * hug-width button stops matching its own label. Returns inverse ops for the changes.
   */
  private refitText(page: Page, ids: Iterable<string>): InverseOp[] {
    const inv: InverseOp[] = [];
    for (const id of ids) {
      const s = page.objects[id];
      if (!s || s.type !== 'text') continue;
      const box = measureText(s);
      if (!box) continue;                       // no measurer registered (headless)
      const w = s.textAutoWidth === true && s.widthMode !== 'fill' ? Math.round(box.width) : s.width;
      const h = Math.round(box.height);
      if (s.width === w && s.height === h) continue;
      inv.push({ op: 'set', id, attr: 'width', val: s.width });
      inv.push({ op: 'set', id, attr: 'height', val: s.height });
      s.width = w; s.height = h;
      s.selrect = { x: s.x, y: s.y, width: w, height: h };
    }
    return inv;
  }

  // Snapshot every shape in a subtree, so a bulk mutation (detach / reset overrides) can be
  // reduced to per-attribute inverse ops afterwards.
  private snapshotSubtree(page: Page, rootId: string): Record<string, Shape> {
    return cloneSubtree(page, rootId);
  }

  private subtreeInverse(page: Page, before: Record<string, Shape>): InverseOp[] {
    const inv: InverseOp[] = [];
    for (const [id, prev] of Object.entries(before)) {
      const now = page.objects[id];
      if (!now) continue;
      for (const attr of Object.keys(prev) as (keyof Shape)[]) {
        const a = prev[attr];
        const b = now[attr];
        const same = (a === b) || (typeof a === 'object' && JSON.stringify(a) === JSON.stringify(b));
        if (!same) inv.push({ op: 'set', id, attr: attr as string, val: a });
      }
    }
    return inv;
  }

  // Snapshot a small document-level list so it can be restored on undo.
  private listInverse(key: FileListKey): InverseOp {
    return { op: 'setFileList', key, val: structuredClone(this.file![key]) };
  }

  // Re-resolve token bindings, recording an inverse for every property a binding rewrote.
  // (applyTokensToFile mutates arbitrary bound paths on arbitrary shapes; without this the
  // values it wrote would survive an undo of the token edit that caused them.)
  private applyTokensRecording(): InverseOp[] {
    const inv: InverseOp[] = [];
    if (!this.file) return inv;
    for (const page of this.file.pages) {
      for (const shape of Object.values(page.objects)) {
        if (!shape.tokenBindings) continue;
        for (const path of Object.keys(shape.tokenBindings)) {
          if (path === 'cornerRadii' || path === 'autoLayout.padding') {
            // Fan-out paths write an object; snapshot the whole thing.
            inv.push({ op: 'setPath', id: shape.id, path, val: structuredClone(getByPath(shape, path)) });
          } else {
            inv.push({ op: 'setPath', id: shape.id, path, val: getByPath(shape, path) });
          }
        }
      }
    }
    applyTokensToFile(this.file);
    return inv;
  }

  // ── Page management (not change-op based — file-level mutations) ────────────

  addPage(): DesignFile | null {
    if (!this.file) return null;
    const id = uid();
    const page = makeDefaultPage(id, `Page ${this.file.pages.length + 1}`);
    const prevActive = this.file.activePageId;
    this.file.pages.push(page);
    this.file.activePageId = id;
    this.record([
      { op: 'removePage', pageId: id },
      { op: 'setFileScalar', key: 'activePageId', val: prevActive },
    ], prevActive);
    return this.snapshot();
  }

  deletePage(pageId: string): DesignFile | null {
    if (!this.file || this.file.pages.length <= 1) return null;
    const idx = this.file.pages.findIndex(p => p.id === pageId);
    if (idx === -1) return null;
    const prevActive = this.file.activePageId;
    const [removed] = this.file.pages.splice(idx, 1);
    if (this.file.activePageId === pageId) {
      this.file.activePageId = this.file.pages[Math.max(0, idx - 1)].id;
    }
    // Deleting a page throws away every shape on it — undo must bring the whole page back.
    this.record([
      { op: 'insertPage', index: idx, page: structuredClone(removed) },
      { op: 'setFileScalar', key: 'activePageId', val: prevActive },
    ], this.file.activePageId);
    return this.snapshot();
  }

  switchPage(pageId: string): DesignFile | null {
    if (!this.file) return null;
    if (!this.file.pages.find(p => p.id === pageId)) return null;
    this.file.activePageId = pageId;
    return this.snapshot();
  }

  // Figma "Duplicate page": deep copy with fresh ids, inserted after the original and made
  // active. Copied masters drop `componentId` (the library maps each component to ONE shape);
  // copied instances keep pointing at their original master.
  duplicatePage(pageId: string): DesignFile | null {
    if (!this.file) return null;
    const idx = this.file.pages.findIndex(p => p.id === pageId);
    if (idx === -1) return null;
    const src = this.file.pages[idx];
    const idMap = new Map(Object.keys(src.objects).map(id => [id, uid()]));
    const m = (id: string) => idMap.get(id) ?? id;
    const objects: Record<string, Shape> = {};
    for (const s of Object.values(structuredClone(src.objects))) {
      s.id = m(s.id);
      s.parentId = s.parentId ? m(s.parentId) : null;
      s.frameId = m(s.frameId);
      s.childIds = s.childIds.map(m);
      delete s.componentId;
      for (const it of s.interactions ?? []) if (it.targetFrameId) it.targetFrameId = m(it.targetFrameId);
      objects[s.id] = s;
    }
    const page: Page = { ...src, id: uid(), name: `${src.name} copy`, objects, childIds: src.childIds.map(m) };
    const prevActive = this.file.activePageId;
    this.file.pages.splice(idx + 1, 0, page);
    this.file.activePageId = page.id;
    this.record([
      { op: 'removePage', pageId: page.id },
      { op: 'setFileScalar', key: 'activePageId', val: prevActive },
    ], prevActive);
    return this.snapshot();
  }

  // ── Component management ──────────────────────────────────────────────────

  createComponent(shapeId: string, pageId: string): DesignFile | null {
    if (!this.file) return null;
    const page = this.file.pages.find(p => p.id === pageId);
    if (!page) return null;
    const shape = page.objects[shapeId];
    if (!shape) return null;
    const componentId = uid();
    const prevComponents = structuredClone(this.file.components);
    const prevComponentId = shape.componentId;
    shape.componentId = componentId;
    this.file.components[componentId] = { name: shape.name, pageId, shapeId };
    this.record([
      { op: 'set', id: shapeId, attr: 'componentId', val: prevComponentId },
      { op: 'setFileList', key: 'components', val: prevComponents },
    ], pageId);
    return this.snapshot();
  }

  // An instance mirrors the master's ENTIRE subtree, not just its root. Every real
  // component is a container (a button wrapping a label, a card wrapping a title + body),
  // so cloning only the root produced empty shells — a Button instance was a coloured pill
  // with no text. Each cloned descendant records `masterNodeId` so later master edits can
  // find it, and the whole subtree is translated to the drop point (coordinates are flat/
  // absolute in this model).
  createInstance(
    componentId: string,
    pageId: string,
    x: number,
    y: number,
    parentId: string | null = null,
  ): DesignFile | null {
    if (!this.file) return null;
    const targetPage = this.file.pages.find(p => p.id === pageId);
    if (!targetPage) return null;
    const rootId = this.instantiate(componentId, targetPage, x, y, parentId);
    if (!rootId) return null;
    // Dropping into an auto-layout frame must pull the instance into the flow immediately —
    // and that reflow moves siblings, so its geometry diff belongs in the same undo entry.
    const reflowInv = this.reflowWithInverse(targetPage).inverse;
    // Deleting the root removes the whole subtree (see the 'del' op), so one op suffices.
    this.record([...reflowInv, { op: 'del', id: rootId }], pageId);
    return this.snapshot();
  }

  /**
   * Clone a component master's subtree into `targetPage` at (x, y) and return the new root's
   * id. Records nothing — callers own the undo entry, which lets a variant swap package the
   * delete + the rebuild into one step.
   */
  private instantiate(
    componentId: string,
    targetPage: Page,
    x: number,
    y: number,
    parentId: string | null,
    index?: number,
  ): string | null {
    if (!this.file) return null;
    const comp = this.file.components[componentId];
    if (!comp) return null;
    const masterPage = this.file.pages.find(p => p.id === comp.pageId);
    if (!masterPage) return null;
    const master = masterPage.objects[comp.shapeId];
    if (!master) return null;
    // Never drop an instance inside its own master (that would recurse forever).
    if (parentId && masterPage.id === targetPage.id
        && (parentId === comp.shapeId || isDescendant(masterPage, parentId, comp.shapeId))) {
      parentId = null;
    }

    const dx = x - master.x;
    const dy = y - master.y;

    // Fresh ids for the whole subtree first, so childIds can be rewired in one pass.
    const idMap = new Map<string, string>();
    const assign = (id: string) => {
      if (idMap.has(id)) return;
      idMap.set(id, uid());
      for (const c of masterPage.objects[id]?.childIds ?? []) assign(c);
    };
    assign(comp.shapeId);

    const build = (srcId: string, newParentId: string | null) => {
      const src = masterPage.objects[srcId];
      if (!src) return;
      const clone = structuredClone(src);
      clone.id = idMap.get(srcId)!;
      clone.x = src.x + dx;
      clone.y = src.y + dy;
      clone.selrect = { x: clone.x, y: clone.y, width: clone.width, height: clone.height };
      clone.parentId = newParentId;
      clone.childIds = src.childIds.map(c => idMap.get(c)!).filter(Boolean);
      clone.componentId = undefined;   // a clone is never itself a master
      clone.overrides = {};
      if (srcId === comp.shapeId) {
        clone.masterId = componentId;    // the instance root
        clone.masterNodeId = undefined;
        // Seed the instance with this variant's property values, when it belongs to a set.
        const set = setForComponent(this.file!.componentSets ?? {}, componentId);
        const seeded: Record<string, string | boolean> = set ? { ...set.variants[componentId] } : {};
        for (const def of comp.properties ?? []) seeded[def.name] = def.defaultValue;
        clone.componentProps = Object.keys(seeded).length ? seeded : undefined;
      } else {
        // Keep masterId if this master child was itself an instance of another component
        // (nested instances stay live); otherwise it's a plain mirrored node.
        clone.masterId = src.masterId;
        clone.masterNodeId = srcId;
      }
      targetPage.objects[clone.id] = clone;
      for (const c of src.childIds) build(c, clone.id);
    };
    build(comp.shapeId, parentId);

    const rootId = idMap.get(comp.shapeId)!;
    const parent = parentId ? targetPage.objects[parentId] : null;
    const list = parent ? parent.childIds : targetPage.childIds;
    if (index != null && index >= 0 && index <= list.length) list.splice(index, 0, rootId);
    else list.push(rootId);
    recomputeFrameId(targetPage, rootId);
    return rootId;
  }

  // ── Boolean / path operations ──────────────────────────────────────────────
  // A `bool` node OWNS its operands: they stay in the layer tree, editable, and the engine
  // recomputes the combined outline whenever any of them changes. The renderer draws a bool
  // from its `content` path and never recurses into its children, so nothing double-draws.

  /**
   * Combine shapes with a boolean operation, applied in z-order (bottom-most first, which is
   * what "subtract the top shape from the one below" means to a designer).
   */
  /**
   * Combine shapes into a `bool` node that owns them. The caller may supply the new node's
   * id (same idiom as grouping) so it can select the result without searching for it.
   */
  booleanOp(op: BoolOp, shapeIds: string[], pageId: string, newId?: string): DesignFile | null {
    if (!this.file) return null;
    const page = this.file.pages.find(p => p.id === pageId);
    if (!page) return null;
    // Only shapes that share a parent can combine — otherwise the result would have to live
    // in two places at once.
    const shapes = shapeIds.map(id => page.objects[id]).filter((s): s is Shape => !!s);
    if (shapes.length < 2) return null;
    const parentId = shapes[0].parentId ?? null;
    if (!shapes.every(s => (s.parentId ?? null) === parentId)) return null;

    // z-order: the parent's childIds order is bottom-to-top.
    const siblings = parentId ? page.objects[parentId]!.childIds : page.childIds;
    const ordered = siblings.filter(id => shapeIds.includes(id)).map(id => page.objects[id]!);
    if (ordered.length < 2) return null;

    const polys = booleanShapes(op, ordered);
    const bounds = polygonsBounds(polys);
    const boolId = newId ?? uid();
    const topIndex = Math.max(...ordered.map(sh => siblings.indexOf(sh.id)));

    const boolShape: Shape = makeDefaultShape({
      id: boolId,
      type: 'bool',
      name: BOOL_NAMES[op],
      frameId: ordered[0].frameId,
      parentId,
      x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
      selrect: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
      // The bottom-most operand's paint wins, matching Figma.
      fills: structuredClone(ordered[0].fills),
      strokes: structuredClone(ordered[0].strokes),
      boolType: op,
      content: localizedContent(polys, bounds.x, bounds.y),
    });

    const before = new Map<string, { parentId: string | null; index: number }>();
    for (const sh of ordered) before.set(sh.id, { parentId: sh.parentId ?? null, index: siblings.indexOf(sh.id) });

    // Insert the bool where the topmost operand was, then move the operands inside it.
    const inv: InverseOp[] = [];
    const addInv = this.applyOp(page, { op: 'add', shape: boolShape });
    // Place it at the right depth rather than appended last.
    {
      const list = parentId ? page.objects[parentId]!.childIds : page.childIds;
      const at = list.indexOf(boolId);
      if (at !== -1 && at !== topIndex) { list.splice(at, 1); list.splice(Math.min(topIndex, list.length), 0, boolId); }
    }
    ordered.forEach((sh, i) => {
      const mv = this.applyOp(page, { op: 'move', id: sh.id, parentId: boolId, index: i });
      if (mv) inv.unshift(mv);
    });
    if (addInv) inv.push(addInv);

    const reflowInv = this.reflowWithInverse(page).inverse;
    this.record([...reflowInv, ...inv], pageId);
    return this.snapshot();
  }

  /** Undo the combine: hand the operands back to the bool's parent and drop the bool. */
  releaseBoolean(shapeId: string, pageId: string): DesignFile | null {
    if (!this.file) return null;
    const page = this.file.pages.find(p => p.id === pageId);
    const node = page?.objects[shapeId];
    if (!page || !node || node.type !== 'bool' || node.childIds.length === 0) return null;
    const parentId = node.parentId ?? null;
    const siblings = parentId ? page.objects[parentId]!.childIds : page.childIds;
    const at = siblings.indexOf(shapeId);
    const inv: InverseOp[] = [];
    // Children out first (in order), then the now-empty bool goes away.
    [...node.childIds].forEach((cid, i) => {
      const mv = this.applyOp(page, { op: 'move', id: cid, parentId, index: Math.max(0, at) + i });
      if (mv) inv.unshift(mv);
    });
    const del = this.applyOp(page, { op: 'del', id: shapeId });
    if (del) inv.unshift(del);
    const reflowInv = this.reflowWithInverse(page).inverse;
    this.record([...reflowInv, ...inv], pageId);
    return this.snapshot();
  }

  /**
   * Recompute the outline of every bool whose operands this changeset touched, so editing an
   * operand updates the combined shape live. Returns inverse ops for the changes.
   */
  private recomputeBooleans(page: Page, touched: Set<string>): InverseOp[] {
    if (touched.size === 0) return [];
    // Walk up from each touched shape, collecting the bools that own it.
    const bools = new Set<string>();
    for (const id of touched) {
      let cur: Shape | undefined = page.objects[id];
      while (cur) {
        if (cur.type === 'bool' && cur.childIds.length > 0) bools.add(cur.id);
        cur = cur.parentId ? page.objects[cur.parentId] : undefined;
      }
    }
    const inv: InverseOp[] = [];
    // Deepest first, so a bool nested inside another sees its child's fresh outline.
    const byDepth = [...bools].sort((a, b) => depthOf(page, b) - depthOf(page, a));
    for (const id of byDepth) {
      const node = page.objects[id]!;
      const operands = node.childIds.map(c => page.objects[c]).filter((c): c is Shape => !!c);
      if (operands.length === 0) continue;
      const op = node.boolType ?? 'union';
      // A node still carrying an auto-generated name follows the operation; a name the
      // designer typed is theirs to keep.
      const autoName = Object.values(BOOL_NAMES).includes(node.name) ? BOOL_NAMES[op] : null;
      if (autoName && autoName !== node.name) {
        inv.push({ op: 'set', id, attr: 'name', val: node.name });
        node.name = autoName;
      }
      const polys = booleanShapes(op, operands);
      const bounds = polygonsBounds(polys);
      const content = localizedContent(polys, bounds.x, bounds.y);
      if (bounds.x === node.x && bounds.y === node.y
          && JSON.stringify(content) === JSON.stringify(node.content)) continue;
      inv.push({ op: 'set', id, attr: 'content', val: structuredClone(node.content) });
      inv.push({ op: 'set', id, attr: 'x', val: node.x });
      inv.push({ op: 'set', id, attr: 'y', val: node.y });
      inv.push({ op: 'set', id, attr: 'width', val: node.width });
      inv.push({ op: 'set', id, attr: 'height', val: node.height });
      node.content = content;
      node.x = bounds.x; node.y = bounds.y;
      node.width = bounds.width; node.height = bounds.height;
      node.selrect = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    }
    return inv;
  }

  // ── Component variants ─────────────────────────────────────────────────────

  /**
   * Combine component masters into a variant set. Property names and values are inferred
   * from the components' own names ("Button / Primary", or explicit "Size=Large" pairs), so
   * a designer who already named things sensibly gets a working set with no extra typing.
   */
  combineAsVariants(componentIds: string[]): DesignFile | null {
    if (!this.file) return null;
    const members = componentIds
      .map(id => ({ componentId: id, entry: this.file!.components[id] }))
      .filter((m): m is { componentId: string; entry: ComponentEntry } => !!m.entry)
      // A component already in a set can't join another one.
      .filter(m => !m.entry.setId);
    if (members.length < 2) return null;

    const setId = uid();
    const set = inferComponentSet(setId, members.map(m => ({ componentId: m.componentId, name: m.entry.name })));
    if (!set) return null;

    const inv: InverseOp[] = [this.listInverse('componentSets'), this.listInverse('components')];
    this.file.componentSets = { ...(this.file.componentSets ?? {}), [setId]: set };
    for (const m of members) this.file.components[m.componentId].setId = setId;

    // Seed every existing instance with the variant values of the master it points at, so a
    // set built after the fact still drives the instances already on the canvas.
    const shapeInv: InverseOp[] = [];
    for (const page of this.file.pages) {
      for (const shape of Object.values(page.objects)) {
        if (!shape.masterId || !set.variants[shape.masterId]) continue;
        shapeInv.push({ op: 'set', id: shape.id, attr: 'componentProps', val: shape.componentProps ? { ...shape.componentProps } : undefined });
        shape.componentProps = { ...(shape.componentProps ?? {}), ...set.variants[shape.masterId] };
      }
    }
    this.record([...shapeInv, ...inv]);
    return this.snapshot();
  }

  /** Break a set apart, leaving its members as independent components. */
  releaseVariantSet(setId: string): DesignFile | null {
    if (!this.file?.componentSets?.[setId]) return null;
    const inv: InverseOp[] = [this.listInverse('componentSets'), this.listInverse('components')];
    const next = { ...this.file.componentSets };
    delete next[setId];
    this.file.componentSets = next;
    for (const entry of Object.values(this.file.components)) {
      if (entry.setId === setId) entry.setId = undefined;
    }
    this.record(inv);
    return this.snapshot();
  }

  /**
   * Add a member to a variant set for a combination it doesn't yet have, by duplicating an
   * existing member. Sparse sets are legal, but a designer who picks "Ghost + Large" and finds
   * it missing needs a way forward other than building the component again by hand.
   */
  addVariantMember(setId: string, fromComponentId: string, values: Record<string, string>): DesignFile | null {
    if (!this.file) return null;
    const set = this.file.componentSets?.[setId];
    const from = this.file.components[fromComponentId];
    if (!set || !from || set.variants[fromComponentId] === undefined) return null;
    // Refuse a duplicate combination — the set must stay a function of its properties.
    const exists = Object.values(set.variants).some(row => set.propertyDefs.every(d => row[d.name] === values[d.name]));
    if (exists) return null;

    const masterPage = this.file.pages.find(p => p.id === from.pageId);
    const master = masterPage?.objects[from.shapeId];
    if (!masterPage || !master) return null;

    // Duplicate the master subtree as a new MASTER (fresh ids, no masterId links).
    const idMap = new Map<string, string>();
    const assign = (id: string) => {
      if (idMap.has(id)) return;
      idMap.set(id, uid());
      for (const c of masterPage.objects[id]?.childIds ?? []) assign(c);
    };
    assign(from.shapeId);
    const dx = master.width + 40;   // park it beside the one it came from
    const created: Shape[] = [];
    const build = (srcId: string, newParentId: string | null) => {
      const src = masterPage.objects[srcId];
      if (!src) return;
      const clone = structuredClone(src);
      clone.id = idMap.get(srcId)!;
      clone.x = src.x + dx;
      clone.selrect = { x: clone.x, y: clone.y, width: clone.width, height: clone.height };
      clone.parentId = newParentId;
      clone.childIds = src.childIds.map(c => idMap.get(c)!).filter(Boolean);
      clone.componentId = undefined;
      clone.masterNodeId = undefined;
      clone.overrides = undefined;
      created.push(clone);
      for (const c of src.childIds) build(c, clone.id);
    };
    build(from.shapeId, master.parentId ?? null);

    const rootId = idMap.get(from.shapeId)!;
    const label = set.propertyDefs.map(d => `${d.name}=${values[d.name]}`).join(', ');
    created[0].name = `${set.name} / ${label}`;

    const inv: InverseOp[] = [this.listInverse('componentSets'), this.listInverse('components')];
    for (const sh of created) masterPage.objects[sh.id] = sh;
    const parent = created[0].parentId ? masterPage.objects[created[0].parentId] : null;
    if (parent) parent.childIds.push(rootId); else masterPage.childIds.push(rootId);
    recomputeFrameId(masterPage, rootId);

    const newCid = uid();
    masterPage.objects[rootId].componentId = newCid;
    this.file.components[newCid] = { name: created[0].name, pageId: masterPage.id, shapeId: rootId, setId };
    this.file.componentSets = {
      ...this.file.componentSets,
      [setId]: { ...set, variants: { ...set.variants, [newCid]: { ...values } } },
    };

    const reflowInv = this.reflowWithInverse(masterPage).inverse;
    this.record([...reflowInv, { op: 'del', id: rootId }, ...inv], masterPage.id);
    return this.snapshot();
  }

  /**
   * Switch an instance to the sibling variant selected by `propName = value`.
   *
   * The subtree is rebuilt from the new master rather than patched, because two variants can
   * differ structurally. Overrides and component-property values are carried across by node
   * NAME (the only stable identity across variants), so a retyped label survives the swap.
   */
  setInstanceVariant(shapeId: string, pageId: string, propName: string, value: string): DesignFile | null {
    if (!this.file) return null;
    const page = this.file.pages.find(p => p.id === pageId);
    const inst = page?.objects[shapeId];
    if (!page || !inst?.masterId) return null;
    const set = setForComponent(this.file.componentSets ?? {}, inst.masterId);
    if (!set) return null;

    const current: Record<string, string> = {};
    for (const def of set.propertyDefs) {
      const v = inst.componentProps?.[def.name];
      current[def.name] = typeof v === 'string' ? v : (set.variants[inst.masterId]?.[def.name] ?? String(def.defaultValue));
    }
    const targetComponentId = matchVariant(set, current, propName, value);
    if (!targetComponentId || targetComponentId === inst.masterId) return null;

    // Remember everything worth carrying over before the subtree goes away.
    const carriedProps = { ...(inst.componentProps ?? {}), [propName]: value };
    const overridesByName = new Map<string, Record<string, unknown>>();
    const collect = (id: string) => {
      const s = page.objects[id];
      if (!s) return;
      if (s.overrides && Object.keys(s.overrides).length > 0) {
        // Also carry the VALUES, since the new node starts from a different master.
        const snapshot: Record<string, unknown> = {};
        for (const attr of Object.keys(s.overrides)) snapshot[attr] = structuredClone((s as unknown as Record<string, unknown>)[attr]);
        overridesByName.set(s.name, snapshot);
      }
      s.childIds.forEach(collect);
    };
    collect(shapeId);

    const parentId = inst.parentId;
    const siblings = parentId ? page.objects[parentId]!.childIds : page.childIds;
    const index = siblings.indexOf(shapeId);
    const at = { x: inst.x, y: inst.y };

    // Rebuild: one changeset so the whole swap is a single undo step.
    const before = this.snapshotSubtree(page, shapeId);
    const delInv = this.applyOp(page, { op: 'del', id: shapeId });
    const created = this.instantiate(targetComponentId, page, at.x, at.y, parentId, index);
    if (!created) {
      // Put it back rather than leave a hole.
      if (delInv) this.applyOp(page, delInv);
      return null;
    }

    const newRoot = page.objects[created]!;
    newRoot.componentProps = carriedProps;
    // Re-apply carried overrides by name.
    const reapply = (id: string) => {
      const s = page.objects[id];
      if (!s) return;
      const carried = overridesByName.get(s.name);
      if (carried) {
        for (const [attr, val] of Object.entries(carried)) {
          (s as unknown as Record<string, unknown>)[attr] = structuredClone(val);
        }
        s.overrides = { ...(s.overrides ?? {}), ...Object.fromEntries(Object.keys(carried).map(k => [k, true])) };
        s.selrect = { x: s.x, y: s.y, width: s.width, height: s.height };
      }
      s.childIds.forEach(reapply);
    };
    reapply(created);

    const reflowInv = this.reflowWithInverse(page).inverse;
    // Undo: geometry first, then remove the new subtree, then restore the old one.
    this.record([
      ...reflowInv,
      { op: 'del', id: created },
      { op: 'addTree', rootId: shapeId, shapes: before },
    ], pageId);
    return this.snapshot();
  }

  // ── Component properties (text / boolean) ──────────────────────────────────

  /** Declare a text or boolean property on a component, bound to one node inside it. */
  defineComponentProperty(componentId: string, def: Omit<ComponentPropertyDef, 'id'>): DesignFile | null {
    if (!this.file) return null;
    const entry = this.file.components[componentId];
    if (!entry) return null;
    const inv = [this.listInverse('components')];
    const props = [...(entry.properties ?? [])].filter(p => p.name !== def.name);
    props.push({ ...def, id: uid() });
    entry.properties = props;
    this.record(inv);
    return this.snapshot();
  }

  removeComponentProperty(componentId: string, name: string): DesignFile | null {
    if (!this.file) return null;
    const entry = this.file.components[componentId];
    if (!entry?.properties) return null;
    const inv = [this.listInverse('components')];
    entry.properties = entry.properties.filter(p => p.name !== name);
    this.record(inv);
    return this.snapshot();
  }

  /**
   * Set a text / boolean component property on ONE instance. The value is written straight
   * through to the node the property targets and recorded as an override, so a later master
   * edit can't clobber it.
   */
  setInstanceProp(shapeId: string, pageId: string, name: string, value: string | boolean): DesignFile | null {
    if (!this.file) return null;
    const page = this.file.pages.find(p => p.id === pageId);
    const inst = page?.objects[shapeId];
    if (!page || !inst?.masterId) return null;
    const entry = this.file.components[inst.masterId];
    const def = entry?.properties?.find(p => p.name === name);
    if (!def?.targetNodeId) return null;

    const target = findInstanceNode(page, shapeId, def.targetNodeId);
    if (!target) return null;

    const inv: InverseOp[] = [
      { op: 'set', id: inst.id, attr: 'componentProps', val: inst.componentProps ? { ...inst.componentProps } : undefined },
    ];
    inst.componentProps = { ...(inst.componentProps ?? {}), [name]: value };

    if (def.targetField === 'visible') {
      inv.push({ op: 'set', id: target.id, attr: 'hidden', val: target.hidden });
      inv.push({ op: 'set', id: target.id, attr: 'overrides', val: target.overrides ? { ...target.overrides } : undefined });
      target.hidden = !value;
      target.overrides = { ...(target.overrides ?? {}), hidden: target.hidden };
    } else {
      inv.push({ op: 'set', id: target.id, attr: 'paragraphs', val: structuredClone(target.paragraphs) });
      inv.push({ op: 'set', id: target.id, attr: 'overrides', val: target.overrides ? { ...target.overrides } : undefined });
      const align = target.paragraphs?.[0]?.align ?? 'left';
      target.paragraphs = String(value).split('\n').map(line => ({ align, spans: [{ text: line }] }));
      target.overrides = { ...(target.overrides ?? {}), paragraphs: target.paragraphs };
      inv.unshift(...this.refitText(page, [target.id]));
    }
    const reflowInv = this.reflowWithInverse(page).inverse;
    this.record([...reflowInv, ...inv], pageId);
    return this.snapshot();
  }

  // Detach the WHOLE instance subtree: resolve every mirrored node against its master
  // counterpart, then drop the links so it becomes ordinary geometry.
  detachInstance(shapeId: string, pageId: string): DesignFile | null {
    if (!this.file) return null;
    const page = this.file.pages.find(p => p.id === pageId);
    if (!page) return null;
    const root = page.objects[shapeId];
    if (!root?.masterId) return null;
    const comp = this.file.components[root.masterId];
    const masterPage = comp ? this.file.pages.find(p => p.id === comp.pageId) : null;
    const masterRoot = masterPage?.objects[comp?.shapeId ?? ''] ?? null;

    const resolve = (node: Shape, masterNode: Shape | null) => {
      if (masterNode) {
        for (const attr of PROPAGATED_ATTRS) {
          if (attr in (node.overrides ?? {})) continue;
          // Deep-clone so the detached shape doesn't share the master's arrays.
          const v = (masterNode as unknown as Record<string, unknown>)[attr];
          (node as unknown as Record<string, unknown>)[attr] = (v && typeof v === 'object') ? structuredClone(v) : v;
        }
        node.selrect = { x: node.x, y: node.y, width: node.width, height: node.height };
      }
      node.masterId = undefined;
      node.masterNodeId = undefined;
      node.overrides = undefined;
      for (const cid of node.childIds) {
        const child = page.objects[cid];
        if (!child) continue;
        const mChild = child.masterNodeId && masterPage ? masterPage.objects[child.masterNodeId] ?? null : null;
        resolve(child, mChild);
      }
    };
    const before = this.snapshotSubtree(page, shapeId);
    resolve(root, masterRoot);
    const reflowInv = this.reflowWithInverse(page).inverse;
    this.record([...reflowInv, ...this.subtreeInverse(page, before)], pageId);
    return this.snapshot();
  }

  // Clear local overrides across the whole instance subtree and re-pull every propagated
  // attr from the master, so "reset" actually restores the component's look.
  resetOverrides(shapeId: string, pageId: string): DesignFile | null {
    if (!this.file) return null;
    const page = this.file.pages.find(p => p.id === pageId);
    if (!page) return null;
    const root = page.objects[shapeId];
    if (!root?.masterId) return null;
    const comp = this.file.components[root.masterId];
    if (!comp) return null;
    const masterPage = this.file.pages.find(p => p.id === comp.pageId);
    const masterRoot = masterPage?.objects[comp.shapeId];
    if (!masterPage || !masterRoot) return null;

    const pull = (node: Shape, masterNode: Shape | null, isRoot: boolean) => {
      node.overrides = {};
      if (masterNode) {
        for (const attr of PROPAGATED_ATTRS) {
          const v = (masterNode as unknown as Record<string, unknown>)[attr];
          (node as unknown as Record<string, unknown>)[attr] = (v && typeof v === 'object') ? structuredClone(v) : v;
        }
        if (!isRoot) {
          // Rebase the child's position into this instance's frame.
          node.x = masterNode.x + (root.x - masterRoot.x);
          node.y = masterNode.y + (root.y - masterRoot.y);
        }
        node.selrect = { x: node.x, y: node.y, width: node.width, height: node.height };
      }
      for (const cid of node.childIds) {
        const child = page.objects[cid];
        if (!child) continue;
        pull(child, child.masterNodeId ? masterPage.objects[child.masterNodeId] ?? null : null, false);
      }
    };
    const before = this.snapshotSubtree(page, shapeId);
    pull(root, masterRoot, true);
    const reflowInv = this.reflowWithInverse(page).inverse;
    this.record([...reflowInv, ...this.subtreeInverse(page, before)], pageId);
    return this.snapshot();
  }

  renameFile(name: string): DesignFile | null {
    if (!this.file) return null;
    // Deliberately NOT undoable: renaming the document is a file-level action, not a canvas
    // edit, and putting it in the same history as shape edits means ⌘Z after a rename
    // silently renames instead of undoing the design change the user was looking at.
    this.file.name = name.trim() || 'Untitled';
    return this.snapshot();
  }

  // ── Prototype ─────────────────────────────────────────────────────────────

  setPrototypeStart(frameId: string): DesignFile | null {
    if (!this.file) return null;
    const prev = this.file.prototypeStartFrameId;
    this.file.prototypeStartFrameId = frameId;
    this.record([{ op: 'setFileScalar', key: 'prototypeStartFrameId', val: prev }]);
    return this.snapshot();
  }

  // (Legacy flex/grid layout removed — Figma-style Auto Layout in shared/autoLayout.ts
  // is the single layout model; it reflows inside applyChanges above.)

  // ── Design tokens ───────────────────────────────────────────────────────────

  addToken(name: string, type: TokenType, value: string | number): DesignFile | null {
    if (!this.file) return null;
    const inv = [this.listInverse('tokens')];
    // A NEW array, not push(): shared/tokens.ts memoises its name→token lookup on the array's
    // identity, so mutating in place leaves that cache stale and the edit never reaches the
    // shapes bound to the token.
    this.file.tokens = [...this.file.tokens, { id: uid(), name, $type: type, $value: value }];
    this.record([...this.applyTokensRecording(), ...inv]);
    return this.snapshot();
  }

  updateToken(id: string, patch: Partial<DesignToken>): DesignFile | null {
    if (!this.file) return null;
    const idx = this.file.tokens.findIndex(t => t.id === id);
    if (idx === -1) return null;
    const inv = [this.listInverse('tokens')];
    // New array + new token object (see addToken) so the resolver's cache refreshes.
    const next = [...this.file.tokens];
    next[idx] = { ...next[idx], ...patch };
    this.file.tokens = next;
    this.record([...this.applyTokensRecording(), ...inv]);
    return this.snapshot();
  }

  deleteToken(id: string): DesignFile | null {
    if (!this.file) return null;
    const inv = [this.listInverse('tokens')];
    this.file.tokens = this.file.tokens.filter(t => t.id !== id);
    this.record(inv);
    return this.snapshot();
  }

  // Bind a token to a shape property path, then resolve.
  bindToken(shapeId: string, pageId: string, path: string, tokenName: string): DesignFile | null {
    if (!this.file) return null;
    const page = this.file.pages.find(p => p.id === pageId);
    const shape = page?.objects[shapeId];
    if (!shape) return null;
    const prevBindings = shape.tokenBindings ? { ...shape.tokenBindings } : undefined;
    shape.tokenBindings = { ...(shape.tokenBindings ?? {}), [path]: tokenName };
    this.record([
      ...this.applyTokensRecording(),
      { op: 'set', id: shapeId, attr: 'tokenBindings', val: prevBindings },
    ], pageId);
    return this.snapshot();
  }

  unbindToken(shapeId: string, pageId: string, path: string): DesignFile | null {
    if (!this.file) return null;
    const page = this.file.pages.find(p => p.id === pageId);
    const shape = page?.objects[shapeId];
    if (!shape?.tokenBindings) return null;
    const prevBindings = { ...shape.tokenBindings };
    const next = { ...shape.tokenBindings };
    delete next[path];
    shape.tokenBindings = next;
    this.record([{ op: 'set', id: shapeId, attr: 'tokenBindings', val: prevBindings }], pageId);
    return this.snapshot();
  }

  switchTheme(themeId: string): DesignFile | null {
    if (!this.file) return null;
    const prev = this.file.activeThemeId;
    this.file.activeThemeId = themeId;
    this.record([
      ...this.applyTokensRecording(),
      { op: 'setFileScalar', key: 'activeThemeId', val: prev },
    ]);
    return this.snapshot();
  }

  // ── Color library ─────────────────────────────────────────────────────────

  addColor(name: string, color: string, opacity: number): DesignFile | null {
    if (!this.file) return null;
    const inv = [this.listInverse('colors')];
    this.file.colors.push({ id: uid(), name, color, opacity });
    this.record(inv);
    return this.snapshot();
  }

  updateColor(id: string, patch: Partial<ColorEntry>): DesignFile | null {
    if (!this.file) return null;
    const idx = this.file.colors.findIndex(c => c.id === id);
    if (idx === -1) return null;
    const inv = [this.listInverse('colors')];
    this.file.colors[idx] = { ...this.file.colors[idx], ...patch };
    this.record(inv);
    return this.snapshot();
  }

  deleteColor(id: string): DesignFile | null {
    if (!this.file) return null;
    const inv = [this.listInverse('colors')];
    this.file.colors = this.file.colors.filter(c => c.id !== id);
    this.record(inv);
    return this.snapshot();
  }

  // ── Typography library ─────────────────────────────────────────────────────

  addTypography(name: string, style: Partial<TextStyle>): DesignFile | null {
    if (!this.file) return null;
    const inv = [this.listInverse('typographies')];
    this.file.typographies.push({ id: uid(), name, style });
    this.record(inv);
    return this.snapshot();
  }

  deleteTypography(id: string): DesignFile | null {
    if (!this.file) return null;
    const inv = [this.listInverse('typographies')];
    this.file.typographies = this.file.typographies.filter(t => t.id !== id);
    this.record(inv);
    return this.snapshot();
  }

  renamePage(pageId: string, name: string): DesignFile | null {
    if (!this.file) return null;
    const page = this.file.pages.find(p => p.id === pageId);
    if (!page) return null;
    const prev = page.name;
    page.name = name;
    this.record([{ op: 'setPageField', pageId, key: 'name', val: prev }], pageId);
    return this.snapshot();
  }

  setPageBackground(pageId: string, color: string): DesignFile | null {
    if (!this.file) return null;
    const page = this.file.pages.find(p => p.id === pageId);
    if (!page) return null;
    const prev = page.background;
    page.background = color;
    this.record([{ op: 'setPageField', pageId, key: 'background', val: prev }], pageId);
    return this.snapshot();
  }

  redo() {
    if (!this.file || !this.redoStack.length) return;
    const entry = this.redoStack.pop()!;
    const page = this.pageForEntry(entry);
    if (!page) return;
    const undoOps: InverseOp[] = [];
    for (const op of entry.inverseOps) {
      const inv = this.applyOp(page, op);
      if (inv) undoOps.unshift(inv);
    }
    this.undoStack.push({ pageId: entry.pageId, inverseOps: undoOps, propagations: entry.propagations });
    this.replaySideEffects(page, entry.propagations);
  }

  // Deterministic post-op side effects, shared by applyChanges / undo / redo. Master
  // propagation and auto-layout reflow are pure functions of the document's current
  // attrs, so re-running them after replaying (inverse) ops reproduces the exact
  // pre/post-edit geometry — no per-instance or per-child inverse ops needed. Undo is
  // safe because every recorded state was itself reflow-stable when it was created.
  private replaySideEffects(page: Page, propagations?: { shapeId: string; attr: string }[]) {
    if (propagations) for (const { shapeId, attr } of propagations) this.propagateMasterAttr(page, shapeId, attr);
    this.reflow(page);
  }

  // Find the component master that owns `shapeId` — the shape itself if it's a master root,
  // otherwise the nearest ancestor carrying a componentId. Returns null for shapes that
  // aren't part of any component.
  private componentRootFor(page: Page, shapeId: string): { componentId: string; rootId: string } | null {
    let node: Shape | undefined = page.objects[shapeId];
    while (node) {
      if (node.componentId) return { componentId: node.componentId, rootId: node.id };
      node = node.parentId ? page.objects[node.parentId] : undefined;
    }
    return null;
  }

  // Push the master's CURRENT value of `attr` to the matching node in every non-overriding
  // instance of its component, across all pages. `shapeId` may be the master ROOT or any
  // descendant of it — a descendant is matched in each instance via `masterNodeId`, which
  // is what makes "edit the label inside the Button master" reach every button on the site.
  private propagateMasterAttr(page: Page, shapeId: string, attr: string) {
    if (!this.file) return;
    const masterShape = page.objects[shapeId];
    if (!masterShape) return;
    const owner = this.componentRootFor(page, shapeId);
    if (!owner) return;
    const { componentId, rootId } = owner;
    const masterRoot = page.objects[rootId];
    if (!masterRoot) return;
    const isRoot = shapeId === rootId;
    // The root's own position is per-instance and must never be pushed.
    if (isRoot && DESCENDANT_POSITION_ATTRS.has(attr)) return;
    const val = (masterShape as unknown as Record<string, unknown>)[attr];

    for (const p of this.file.pages) {
      for (const instRoot of Object.values(p.objects)) {
        if (instRoot.masterId !== componentId) continue;
        const target = isRoot ? instRoot : findInstanceNode(p, instRoot.id, shapeId);
        if (!target) continue;
        // Only propagate if this node hasn't locally overridden this attr. Use
        // `attr in overrides` (not truthiness) so a deliberate falsy override — opacity:0,
        // content:"" — isn't treated as "unset" and clobbered by the master.
        if (attr in (target.overrides ?? {})) continue;
        if (DESCENDANT_POSITION_ATTRS.has(attr)) {
          // Positions are absolute in this model, so a master child's x/y is rebased into
          // the instance's frame instead of copied (a copy would teleport it onto the master).
          const offset = attr === 'x' ? instRoot.x - masterRoot.x : instRoot.y - masterRoot.y;
          (target as unknown as Record<string, unknown>)[attr] = (val as number) + offset;
        } else {
          (target as unknown as Record<string, unknown>)[attr] =
            (val && typeof val === 'object') ? structuredClone(val) : val;
        }
        target.selrect = { x: target.x, y: target.y, width: target.width, height: target.height };
      }
    }
  }

  // Loop until stable in case a hug parent's resize cascades up through nested
  // containers. Skips entirely when the page has no auto-layout container.
  private reflow(page: Page): boolean {
    if (!Object.values(page.objects).some(s => s.autoLayout)) return false;
    let changed = false;
    for (let i = 0; i < 6; i++) { if (!applyAutoLayoutToPage(page)) break; changed = true; }
    return changed;
  }

  // Reflow, capturing an inverse op for every geometry field the reflow actually moved.
  //
  // Reflow is a pure function of the document's auto-layout CONFIG, so for a changeset that
  // only tweaks that config (spacing, padding, direction, a child's size) undo can restore
  // the config and simply re-run reflow. That stops being true the moment a changeset
  // ADDS or REMOVES an `autoLayout` (or moves a shape in/out of a container): after undo
  // there is no longer a container governing those shapes, so re-running reflow cannot put
  // them back and the pre-edit positions are gone for good — "add auto layout, ⌘Z" used to
  // destroy the frame's original layout. Recording the geometry diff makes undo exact for
  // every case instead of only the config-tweak case.
  private reflowWithInverse(page: Page): { changed: boolean; inverse: InverseOp[] } {
    // Groups need settling even on a page with no auto layout at all — a group's box is the
    // union of its children wherever it lives.
    if (!Object.values(page.objects).some(s => s.autoLayout || s.type === 'group')) {
      return { changed: false, inverse: [] };
    }
    const before = new Map<string, { x: number; y: number; width: number; height: number }>();
    for (const id in page.objects) {
      const s = page.objects[id];
      before.set(id, { x: s.x, y: s.y, width: s.width, height: s.height });
    }
    const changed = this.reflow(page);
    if (!changed) return { changed, inverse: [] };
    const inverse: InverseOp[] = [];
    for (const [id, b] of before) {
      const s = page.objects[id];
      if (!s) continue;
      if (s.x !== b.x) inverse.push({ op: 'set', id, attr: 'x', val: b.x });
      if (s.y !== b.y) inverse.push({ op: 'set', id, attr: 'y', val: b.y });
      if (s.width !== b.width) inverse.push({ op: 'set', id, attr: 'width', val: b.width });
      if (s.height !== b.height) inverse.push({ op: 'set', id, attr: 'height', val: b.height });
    }
    return { changed, inverse };
  }

  private applyOp(page: Page, op: ChangeOp | InverseOp): InverseOp | null {
    switch (op.op) {
      case 'set': {
        const shape = page.objects[op.id];
        if (!shape) return null;
        const prev = (shape as unknown as Record<string, unknown>)[op.attr];
        (shape as unknown as Record<string, unknown>)[op.attr] = op.val;
        shape.selrect = { x: shape.x, y: shape.y, width: shape.width, height: shape.height };
        // Writing the value it already had is not an edit. Recording it anyway burned a
        // history slot, so pressing Align/Distribute on an already-aligned selection cost the
        // designer an extra ⌘Z that appeared to do nothing. Only skip when both sides are
        // primitives — deep-comparing fills/paragraphs on every set would tax the drag path.
        if (prev === op.val && (prev === null || typeof prev !== 'object')) return null;
        return { op: 'set', id: op.id, attr: op.attr, val: prev };
      }
      case 'setPath': {
        const shape = page.objects[op.id];
        if (!shape) return null;
        const prev = getByPath(shape, op.path);
        if (!setDeepPath(shape, op.path, op.val)) return null;
        shape.selrect = { x: shape.x, y: shape.y, width: shape.width, height: shape.height };
        return { op: 'setPath', id: op.id, path: op.path, val: prev };
      }
      case 'setFileList': {
        if (!this.file) return null;
        const prev = structuredClone(this.file[op.key]);
        (this.file as unknown as Record<string, unknown>)[op.key] = structuredClone(op.val);
        return { op: 'setFileList', key: op.key, val: prev };
      }
      case 'setFileScalar': {
        if (!this.file) return null;
        const prev = this.file[op.key];
        (this.file as unknown as Record<string, unknown>)[op.key] = op.val;
        return { op: 'setFileScalar', key: op.key, val: prev };
      }
      case 'setPageField': {
        if (!this.file) return null;
        const target = this.file.pages.find(p => p.id === op.pageId);
        if (!target) return null;
        const prev = target[op.key];
        (target as unknown as Record<string, unknown>)[op.key] = op.val;
        return { op: 'setPageField', pageId: op.pageId, key: op.key, val: prev };
      }
      case 'insertPage': {
        if (!this.file) return null;
        if (this.file.pages.some(p => p.id === op.page.id)) return null;
        this.file.pages.splice(Math.min(op.index, this.file.pages.length), 0, structuredClone(op.page));
        return { op: 'removePage', pageId: op.page.id };
      }
      case 'removePage': {
        if (!this.file) return null;
        const idx = this.file.pages.findIndex(p => p.id === op.pageId);
        if (idx === -1) return null;
        const [removed] = this.file.pages.splice(idx, 1);
        // Keep a valid active page after the removal.
        if (this.file.activePageId === op.pageId && this.file.pages.length) {
          this.file.activePageId = this.file.pages[Math.max(0, idx - 1)].id;
        }
        return { op: 'insertPage', index: idx, page: removed };
      }
      case 'setImage': {
        if (!this.file) return null;
        const prev = this.file.images[op.id] ?? null;
        if (op.dataUrl === null) delete this.file.images[op.id];
        else this.file.images[op.id] = op.dataUrl;
        return { op: 'setImage', id: op.id, dataUrl: prev };
      }
      case 'setVectorChild': {
        const shape = page.objects[op.id];
        if (!shape || !shape.vectorChildren) return null;
        const prev = findVectorChild(shape.vectorChildren, op.childId);
        if (!prev) return null;
        const prevVal = (prev as unknown as Record<string, unknown>)[op.attr];
        const { updated, found } = updateVectorChild(shape.vectorChildren, op.childId, op.attr, op.val);
        if (!found) return null;
        shape.vectorChildren = updated;
        return { op: 'setVectorChild', id: op.id, childId: op.childId, attr: op.attr, val: prevVal };
      }
      case 'add': {
        page.objects[op.shape.id] = structuredClone(op.shape);
        const parent = op.shape.parentId ? page.objects[op.shape.parentId] : null;
        if (parent) { if (!parent.childIds.includes(op.shape.id)) parent.childIds.push(op.shape.id); }
        else { if (!page.childIds.includes(op.shape.id)) page.childIds.push(op.shape.id); }
        recomputeFrameId(page, op.shape.id);
        return { op: 'del', id: op.shape.id };
      }
      case 'addTree': {
        const root = op.shapes[op.rootId];
        if (!root) return null;
        for (const shape of Object.values(op.shapes)) {
          page.objects[shape.id] = structuredClone(shape);
        }
        const parent = root.parentId ? page.objects[root.parentId] : null;
        if (parent) { if (!parent.childIds.includes(root.id)) parent.childIds.push(root.id); }
        else { if (!page.childIds.includes(root.id)) page.childIds.push(root.id); }
        recomputeFrameId(page, root.id);
        return { op: 'del', id: root.id };
      }
      case 'del': {
        const shape = page.objects[op.id];
        if (!shape) return null;
        const subtree = cloneSubtree(page, op.id);
        const parent = shape.parentId ? page.objects[shape.parentId] : null;
        if (parent) parent.childIds = parent.childIds.filter(id => id !== op.id);
        else page.childIds = page.childIds.filter(id => id !== op.id);
        for (const id of Object.keys(subtree)) delete page.objects[id];
        return { op: 'addTree', rootId: op.id, shapes: subtree };
      }
      case 'move': {
        const shape = page.objects[op.id];
        if (!shape) return null;
        if (op.parentId === op.id || (op.parentId && isDescendant(page, op.parentId, op.id))) {
          return null;
        }
        const prevParentId = shape.parentId;
        const prevParent = prevParentId ? page.objects[prevParentId] : null;
        const prevIndex = prevParent ? prevParent.childIds.indexOf(op.id) : page.childIds.indexOf(op.id);
        if (prevParent) prevParent.childIds = prevParent.childIds.filter(id => id !== op.id);
        else page.childIds = page.childIds.filter(id => id !== op.id);
        shape.parentId = op.parentId;
        const newParent = op.parentId ? page.objects[op.parentId] : null;
        if (newParent) newParent.childIds.splice(op.index, 0, op.id);
        else page.childIds.splice(op.index, 0, op.id);
        // Recompute the nearest-ancestor-frame cache for the moved subtree.
        recomputeFrameId(page, op.id);
        return { op: 'move', id: op.id, parentId: prevParentId, index: prevIndex };
      }
    }
  }
}

// Walk an instance's subtree for the node mirroring `masterNodeId`. Stops descending into
// nested instances of OTHER components so their own internals aren't mistaken for ours.
function findInstanceNode(page: Page, instanceRootId: string, masterNodeId: string): Shape | null {
  const stack = [...(page.objects[instanceRootId]?.childIds ?? [])];
  while (stack.length) {
    const id = stack.pop()!;
    const s = page.objects[id];
    if (!s) continue;
    if (s.masterNodeId === masterNodeId) return s;
    stack.push(...s.childIds);
  }
  return null;
}

// Read/write a dotted path on a shape ("fills.0.color", "textStyle.fontSize"). Used by the
// token inverse ops, which have to restore whatever property a binding wrote.
function getByPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const key of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

function setDeepPath(obj: unknown, path: string, val: unknown): boolean {
  const parts = path.split('.');
  let cur: unknown = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (cur === null || typeof cur !== 'object') return false;
    cur = (cur as Record<string, unknown>)[parts[i]];
  }
  if (cur === null || typeof cur !== 'object') return false;
  (cur as Record<string, unknown>)[parts[parts.length - 1]] = val;
  return true;
}

function cloneSubtree(page: Page, rootId: string): Record<string, Shape> {
  const out: Record<string, Shape> = {};
  const visit = (id: string) => {
    const shape = page.objects[id];
    if (!shape || out[id]) return;
    out[id] = structuredClone(shape);
    for (const childId of shape.childIds) visit(childId);
  };
  visit(rootId);
  return out;
}

function isDescendant(page: Page, id: string, ancestorId: string): boolean {
  let current = page.objects[id]?.parentId ?? null;
  while (current) {
    if (current === ancestorId) return true;
    current = page.objects[current]?.parentId ?? null;
  }
  return false;
}

// Recompute frameId (nearest ancestor frame, else page) for a shape + its subtree.
function recomputeFrameId(page: Page, id: string) {
  const shape = page.objects[id];
  if (!shape) return;
  if (shape.type === 'frame') {
    shape.frameId = shape.id;
  } else {
    let frameId = page.id;
    let pid = shape.parentId;
    while (pid) {
      const p = page.objects[pid];
      if (!p) break;
      if (p.type === 'frame') { frameId = pid; break; }
      pid = p.parentId;
    }
    shape.frameId = frameId;
  }
  for (const childId of shape.childIds) recomputeFrameId(page, childId);
}
