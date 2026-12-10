import { DesignFile, ChangeSet, IPCResponse, TokenType, DesignToken, ComponentPropertyDef } from '../../shared/types';
import { makeEmptyFile } from '../../shared/sampleFile';
import { DocumentEngine, EngineSession } from '../mockEngine';
import { setTextMeasurer } from '../../shared/textMeasure';
import type { BoolOp } from '../../shared/geometry';
import { fitTextSize } from '../canvas/textLayout';

// In-browser document engine facade. The app is a pure web app — the engine runs in the
// renderer; disk open/save live in io/fileIO.ts (File System Access API + fallbacks).
const engine = new DocumentEngine();

// Register the one canvas-backed text measurer the shared modules use: the auto-layout
// engine re-wraps "fill width / hug height" text with it, and the document engine refits a
// text box whenever something other than the text editor rewrites its content.
setTextMeasurer(shape => fitTextSize(shape));

const docApi = {
  newFile: async (): Promise<IPCResponse<DesignFile>> => {
    engine.load(makeEmptyFile());
    return { ok: true, data: engine.getState()! };
  },
  loadFile: async (file: DesignFile): Promise<IPCResponse<DesignFile>> => {
    engine.load(file);
    return { ok: true, data: engine.getState()! };
  },
  getState: async (): Promise<IPCResponse<DesignFile>> => {
    const s = engine.getState();
    return s ? { ok: true, data: s } : { ok: false, error: 'no file loaded' };
  },
  applyChanges: async (cs: ChangeSet): Promise<IPCResponse<DesignFile>> => {
    // applyChanges already returns the (possibly structurally-shared) snapshot — use it
    // directly instead of a second getState() that would force a full clone.
    return { ok: true, data: engine.applyChanges(cs) };
  },
  undo: async (): Promise<IPCResponse<DesignFile>> => {
    engine.undo();
    return { ok: true, data: engine.getState()! };
  },
  redo: async (): Promise<IPCResponse<DesignFile>> => {
    engine.redo();
    return { ok: true, data: engine.getState()! };
  },
};

// ── Component & asset management ─────────────────────────────────────────────

const compMock = {
  createComponent: async (shapeId: string, pageId: string): Promise<IPCResponse<DesignFile>> => {
    const f = engine.createComponent(shapeId, pageId);
    return f ? { ok: true, data: f } : { ok: false, error: 'failed' };
  },
  createInstance: async (componentId: string, pageId: string, x: number, y: number, parentId: string | null = null): Promise<IPCResponse<DesignFile>> => {
    const f = engine.createInstance(componentId, pageId, x, y, parentId);
    return f ? { ok: true, data: f } : { ok: false, error: 'failed' };
  },
  detachInstance: async (shapeId: string, pageId: string): Promise<IPCResponse<DesignFile>> => {
    const f = engine.detachInstance(shapeId, pageId);
    return f ? { ok: true, data: f } : { ok: false, error: 'failed' };
  },
  resetOverrides: async (shapeId: string, pageId: string): Promise<IPCResponse<DesignFile>> => {
    const f = engine.resetOverrides(shapeId, pageId);
    return f ? { ok: true, data: f } : { ok: false, error: 'failed' };
  },
  // ── Boolean / path operations ─────────────────────────────────────────────
  booleanOp: async (op: BoolOp, shapeIds: string[], pageId: string, newId?: string): Promise<IPCResponse<DesignFile>> => {
    const f = engine.booleanOp(op, shapeIds, pageId, newId);
    return f ? { ok: true, data: f } : { ok: false, error: 'select two or more shapes with the same parent' };
  },
  releaseBoolean: async (shapeId: string, pageId: string): Promise<IPCResponse<DesignFile>> => {
    const f = engine.releaseBoolean(shapeId, pageId);
    return f ? { ok: true, data: f } : { ok: false, error: 'failed' };
  },

  // ── Variants & component properties ──────────────────────────────────────
  combineAsVariants: async (componentIds: string[]): Promise<IPCResponse<DesignFile>> => {
    const f = engine.combineAsVariants(componentIds);
    return f ? { ok: true, data: f } : { ok: false, error: 'need two or more components that are not already in a set' };
  },
  releaseVariantSet: async (setId: string): Promise<IPCResponse<DesignFile>> => {
    const f = engine.releaseVariantSet(setId);
    return f ? { ok: true, data: f } : { ok: false, error: 'no such set' };
  },
  addVariantMember: async (setId: string, fromComponentId: string, values: Record<string, string>): Promise<IPCResponse<DesignFile>> => {
    const f = engine.addVariantMember(setId, fromComponentId, values);
    return f ? { ok: true, data: f } : { ok: false, error: 'could not add that variant' };
  },
  setInstanceVariant: async (shapeId: string, pageId: string, propName: string, value: string): Promise<IPCResponse<DesignFile>> => {
    const f = engine.setInstanceVariant(shapeId, pageId, propName, value);
    return f ? { ok: true, data: f } : { ok: false, error: 'that combination has no variant' };
  },
  defineComponentProperty: async (componentId: string, def: Omit<ComponentPropertyDef, 'id'>): Promise<IPCResponse<DesignFile>> => {
    const f = engine.defineComponentProperty(componentId, def);
    return f ? { ok: true, data: f } : { ok: false, error: 'failed' };
  },
  removeComponentProperty: async (componentId: string, name: string): Promise<IPCResponse<DesignFile>> => {
    const f = engine.removeComponentProperty(componentId, name);
    return f ? { ok: true, data: f } : { ok: false, error: 'failed' };
  },
  setInstanceProp: async (shapeId: string, pageId: string, name: string, value: string | boolean): Promise<IPCResponse<DesignFile>> => {
    const f = engine.setInstanceProp(shapeId, pageId, name, value);
    return f ? { ok: true, data: f } : { ok: false, error: 'failed' };
  },

  addColor: async (name: string, color: string, opacity: number): Promise<IPCResponse<DesignFile>> => {
    const f = engine.addColor(name, color, opacity);
    return f ? { ok: true, data: f } : { ok: false, error: 'failed' };
  },
  updateColor: async (id: string, patch: { name?: string; color?: string; opacity?: number }): Promise<IPCResponse<DesignFile>> => {
    const f = engine.updateColor(id, patch);
    return f ? { ok: true, data: f } : { ok: false, error: 'failed' };
  },
  deleteColor: async (id: string): Promise<IPCResponse<DesignFile>> => {
    const f = engine.deleteColor(id);
    return f ? { ok: true, data: f } : { ok: false, error: 'failed' };
  },
  addTypography: async (name: string, style: Record<string, unknown>): Promise<IPCResponse<DesignFile>> => {
    const f = engine.addTypography(name, style as any);
    return f ? { ok: true, data: f } : { ok: false, error: 'failed' };
  },
  deleteTypography: async (id: string): Promise<IPCResponse<DesignFile>> => {
    const f = engine.deleteTypography(id);
    return f ? { ok: true, data: f } : { ok: false, error: 'failed' };
  },
};

// ── Token management ──────────────────────────────────────────────────────────

const tokenMock = {
  addToken: async (name: string, type: TokenType, value: string | number): Promise<IPCResponse<DesignFile>> => {
    const f = engine.addToken(name, type, value);
    return f ? { ok: true, data: f } : { ok: false, error: 'failed' };
  },
  updateToken: async (id: string, patch: Partial<DesignToken>): Promise<IPCResponse<DesignFile>> => {
    const f = engine.updateToken(id, patch);
    return f ? { ok: true, data: f } : { ok: false, error: 'failed' };
  },
  deleteToken: async (id: string): Promise<IPCResponse<DesignFile>> => {
    const f = engine.deleteToken(id);
    return f ? { ok: true, data: f } : { ok: false, error: 'failed' };
  },
  bindToken: async (shapeId: string, pageId: string, path: string, tokenName: string): Promise<IPCResponse<DesignFile>> => {
    const f = engine.bindToken(shapeId, pageId, path, tokenName);
    return f ? { ok: true, data: f } : { ok: false, error: 'failed' };
  },
  unbindToken: async (shapeId: string, pageId: string, path: string): Promise<IPCResponse<DesignFile>> => {
    const f = engine.unbindToken(shapeId, pageId, path);
    return f ? { ok: true, data: f } : { ok: false, error: 'failed' };
  },
  switchTheme: async (themeId: string): Promise<IPCResponse<DesignFile>> => {
    const f = engine.switchTheme(themeId);
    return f ? { ok: true, data: f } : { ok: false, error: 'failed' };
  },
};

// ── Page management ───────────────────────────────────────────────────────────

const pageMock = {
  addPage: async (): Promise<IPCResponse<DesignFile>> => {
    const f = engine.addPage();
    return f ? { ok: true, data: f } : { ok: false, error: 'no file' };
  },
  deletePage: async (pageId: string): Promise<IPCResponse<DesignFile>> => {
    const f = engine.deletePage(pageId);
    return f ? { ok: true, data: f } : { ok: false, error: 'cannot delete only page' };
  },
  switchPage: async (pageId: string): Promise<IPCResponse<DesignFile>> => {
    const f = engine.switchPage(pageId);
    return f ? { ok: true, data: f } : { ok: false, error: 'page not found' };
  },
  renamePage: async (pageId: string, name: string): Promise<IPCResponse<DesignFile>> => {
    const f = engine.renamePage(pageId, name);
    return f ? { ok: true, data: f } : { ok: false, error: 'page not found' };
  },
  setPageBackground: async (pageId: string, color: string): Promise<IPCResponse<DesignFile>> => {
    const f = engine.setPageBackground(pageId, color);
    return f ? { ok: true, data: f } : { ok: false, error: 'page not found' };
  },
};

export const api = {
  newFile: () => docApi.newFile(),
  // Load an already-parsed document (from disk Open in io/fileIO.ts) into the engine.
  loadFile: (file: DesignFile) => docApi.loadFile(file),

  // ── Multi-tab session management ──────────────────────────────────────────────
  // Each tab owns an isolated document + undo/redo history. The store stashes the
  // active session out and swaps another in when switching tabs.
  exportSession: (): EngineSession => engine.exportSession(),
  loadSession: (session: EngineSession): DesignFile | null => {
    engine.loadSession(session);
    return engine.getState();
  },
  getState: () => docApi.getState(),
  applyChanges: (cs: ChangeSet) => docApi.applyChanges(cs),
  undo: () => docApi.undo(),
  redo: () => docApi.redo(),
  // Component & assets
  createComponent: (shapeId: string, pageId: string) => compMock.createComponent(shapeId, pageId),
  createInstance: (componentId: string, pageId: string, x: number, y: number, parentId: string | null = null) => compMock.createInstance(componentId, pageId, x, y, parentId),
  detachInstance: (shapeId: string, pageId: string) => compMock.detachInstance(shapeId, pageId),
  resetOverrides: (shapeId: string, pageId: string) => compMock.resetOverrides(shapeId, pageId),
  // Boolean / path operations
  booleanOp: (op: BoolOp, shapeIds: string[], pageId: string, newId?: string) => compMock.booleanOp(op, shapeIds, pageId, newId),
  releaseBoolean: (shapeId: string, pageId: string) => compMock.releaseBoolean(shapeId, pageId),
  // Variants & component properties
  combineAsVariants: (componentIds: string[]) => compMock.combineAsVariants(componentIds),
  releaseVariantSet: (setId: string) => compMock.releaseVariantSet(setId),
  addVariantMember: (setId: string, fromComponentId: string, values: Record<string, string>) => compMock.addVariantMember(setId, fromComponentId, values),
  setInstanceVariant: (shapeId: string, pageId: string, propName: string, value: string) => compMock.setInstanceVariant(shapeId, pageId, propName, value),
  defineComponentProperty: (componentId: string, def: Omit<ComponentPropertyDef, 'id'>) => compMock.defineComponentProperty(componentId, def),
  removeComponentProperty: (componentId: string, name: string) => compMock.removeComponentProperty(componentId, name),
  setInstanceProp: (shapeId: string, pageId: string, name: string, value: string | boolean) => compMock.setInstanceProp(shapeId, pageId, name, value),
  addColor: (name: string, color: string, opacity: number) => compMock.addColor(name, color, opacity),
  updateColor: (id: string, patch: { name?: string; color?: string; opacity?: number }) => compMock.updateColor(id, patch),
  deleteColor: (id: string) => compMock.deleteColor(id),
  addTypography: (name: string, style: Record<string, unknown>) => compMock.addTypography(name, style),
  deleteTypography: (id: string) => compMock.deleteTypography(id),
  // Design tokens
  addToken: (name: string, type: TokenType, value: string | number) => tokenMock.addToken(name, type, value),
  updateToken: (id: string, patch: Partial<DesignToken>) => tokenMock.updateToken(id, patch),
  deleteToken: (id: string) => tokenMock.deleteToken(id),
  bindToken: (shapeId: string, pageId: string, path: string, tokenName: string) => tokenMock.bindToken(shapeId, pageId, path, tokenName),
  unbindToken: (shapeId: string, pageId: string, path: string) => tokenMock.unbindToken(shapeId, pageId, path),
  switchTheme: (themeId: string) => tokenMock.switchTheme(themeId),
  // Prototype
  setPrototypeStart: async (frameId: string): Promise<IPCResponse<DesignFile>> => {
    const f = engine.setPrototypeStart(frameId);
    return f ? { ok: true, data: f } : { ok: false, error: 'failed' };
  },
  renameFile: async (name: string): Promise<IPCResponse<DesignFile>> => {
    const f = engine.renameFile(name);
    return f ? { ok: true, data: f } : { ok: false, error: 'failed' };
  },
  // Page management always goes through the browser mock for now
  addPage: () => pageMock.addPage(),
  deletePage: (pageId: string) => pageMock.deletePage(pageId),
  switchPage: (pageId: string) => pageMock.switchPage(pageId),
  renamePage: (pageId: string, name: string) => pageMock.renamePage(pageId, name),
  setPageBackground: (pageId: string, color: string) => pageMock.setPageBackground(pageId, color),
  duplicatePage: async (pageId: string): Promise<IPCResponse<DesignFile>> => {
    const f = engine.duplicatePage(pageId);
    return f ? { ok: true, data: f } : { ok: false, error: 'page not found' };
  },
};
