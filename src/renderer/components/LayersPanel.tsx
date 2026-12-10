import React, { useState, useRef, useCallback, useEffect, useMemo } from 'react';
import { Shape, Page, VectorChildNode, ChangeOp } from '../../shared/types';
import { useDesignStore } from '../store/useDesignStore';
import { api } from '../ipc/api';
import AssetsPanel from './AssetsPanel';
import TokensPanel from './TokensPanel';
import Icon, { IconName } from './Icon';
import { usePrefs } from '../store/usePrefs';
import { ui } from '../ui';
import Menu, { MenuEntry } from './Menu';

// ─────────────────────────────────────────────────────────────────────────────

type DropPos = 'before' | 'after' | 'inside';
interface DropTarget { id: string; pos: DropPos }

const TYPE_ICONS: Record<string, IconName> = {
  rect: 'rect', circle: 'ellipse', frame: 'frame', text: 'text',
  image: 'image', svg: 'code', vector: 'code', path: 'pen', bool: 'group', group: 'group',
};

const isContainerShape = (s: Shape) => s.type === 'frame' || s.type === 'group' || s.type === 'vector'
  || s.type === 'bool';   // a bool owns its operands; they stay editable

function ancestorsOf(page: Page, id: string): string[] {
  const out: string[] = [];
  for (let p = page.objects[id]?.parentId; p; p = page.objects[p]?.parentId) out.push(p);
  return out;
}

/** Row ids in on-screen order (top → bottom), skipping collapsed subtrees and filtered rows. */
function visibleOrder(page: Page, collapsed: Set<string>, filter: Set<string> | null): string[] {
  const out: string[] = [];
  const walk = (ids: string[]) => {
    for (const id of [...ids].reverse()) {
      const s = page.objects[id];
      if (!s || (filter && !filter.has(id))) continue;
      out.push(id);
      if (isContainerShape(s) && s.type !== 'vector' && (filter || !collapsed.has(id))) walk(s.childIds);
    }
  };
  walk(page.childIds);
  return out;
}

type SelectMode = 'range' | 'toggle' | null;
interface CtxPos { x: number; y: number; id: string }

export default function LayersPanel() {
  const panelTab = usePrefs(s => s.leftTab);
  const { file, activePage, selectedIds, toggleSelected, setSelectedIds, setFile, clearSelection, vectorEditChildId, setVectorEditShapeId, setVectorEditChildId, groupEditId, setGroupEditId, setSvgEditShapeId, setLivePreviewSvg } = useDesignStore();
  const page = activePage();

  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const [renamingPageId, setRenamingPageId] = useState<string | null>(null);
  const [query, setQuery] = useState<string | null>(null);   // null = search closed
  const [ctx, setCtx] = useState<CtxPos | null>(null);
  const [pageCtx, setPageCtx] = useState<CtxPos | null>(null);
  const [scrollTarget, setScrollTarget] = useState<{ id: string } | null>(null);
  const anchorRef = useRef<string | null>(null);       // shift-click range anchor
  const fromPanelRef = useRef(false);                  // selection change originated here
  const listRef = useRef<HTMLDivElement>(null);

  // Search: matching layers plus their ancestors (so matches keep their place in the tree).
  const filter = useMemo(() => {
    const q = query?.trim().toLowerCase();
    if (!page || !q) return null;
    const set = new Set<string>();
    for (const s of Object.values(page.objects)) {
      if (!s.name.toLowerCase().includes(q)) continue;
      set.add(s.id);
      for (const a of ancestorsOf(page, s.id)) set.add(a);
    }
    return set;
  }, [page, query]);

  // useCallback so LayerRow (memoized) sees a stable handler reference across renders.
  // ⌥-click toggles the whole subtree (Figma).
  const toggleCollapse = useCallback((id: string, deep: boolean) => {
    const p = useDesignStore.getState().activePage();
    setCollapsed(s => {
      const ids = [id];
      if (deep && p) for (let i = 0; i < ids.length; i++) {
        for (const c of p.objects[ids[i]]?.childIds ?? []) if (p.objects[c] && isContainerShape(p.objects[c])) ids.push(c);
      }
      const collapse = !s.has(id);
      const n = new Set(s);
      for (const i of ids) collapse ? n.add(i) : n.delete(i);
      return n;
    });
  }, []);

  const expandAncestors = (p: Page, ids: string[]) => {
    const anc = new Set(ids.flatMap(id => ancestorsOf(p, id)));
    setCollapsed(s => [...anc].some(a => s.has(a)) ? new Set([...s].filter(x => !anc.has(x))) : s);
  };

  // Selection changed on the canvas → reveal it: expand ancestors, scroll the row into view.
  useEffect(() => {
    if (fromPanelRef.current) { fromPanelRef.current = false; return; }
    const p = useDesignStore.getState().activePage();
    if (!p || selectedIds.size === 0) return;
    expandAncestors(p, [...selectedIds]);
    setScrollTarget({ id: [...selectedIds][0] });
  }, [selectedIds]);

  // Runs after the render that applied the expansion above, so the row exists.
  useEffect(() => {
    if (!scrollTarget) return;
    listRef.current?.querySelector(`[data-layer-id="${CSS.escape(scrollTarget.id)}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [scrollTarget]);

  // ⌘R (dispatched by Canvas): inline-rename that layer, revealing it first.
  useEffect(() => {
    const onRename = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      const p = useDesignStore.getState().activePage();
      if (!p?.objects[id]) return;
      usePrefs.getState().set({ leftTab: 'layers', leftPanelCollapsed: false });
      if (filter && !filter.has(id)) setQuery(null);
      expandAncestors(p, [id]);
      setRenamingId(id);
      setScrollTarget({ id });
    };
    window.addEventListener('layers:rename', onRename);
    return () => window.removeEventListener('layers:rename', onRename);
  }, [filter]);

  // ── Visibility & lock ───────────────────────────────────────────────────────
  const toggleAttr = useCallback(async (shape: Shape, attr: 'hidden' | 'locked') => {
    if (!page) return;
    const res = await api.applyChanges({
      pageId: page.id,
      ops: [{ op: 'set', id: shape.id, attr, val: !shape[attr] }],
    });
    if (res.ok && res.data) setFile(res.data);
  }, [page, setFile]);

  // ── Rename layer ────────────────────────────────────────────────────────────
  const commitRename = useCallback(async (id: string, name: string) => {
    if (!page) return;
    const res = await api.applyChanges({
      pageId: page.id,
      ops: [{ op: 'set', id, attr: 'name', val: name.trim() || 'Layer' }],
    });
    if (res.ok && res.data) setFile(res.data);
    setRenamingId(null);
  }, [page, setFile]);

  // ── Drag-to-reorder ─────────────────────────────────────────────────────────
  const handleDragStart = useCallback((id: string) => { setDraggingId(id); }, []);

  const handleDragOver = useCallback((e: React.DragEvent, targetId: string, isContainer: boolean) => {
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget as HTMLElement;
    const { top, height } = el.getBoundingClientRect();
    const relY = e.clientY - top;
    let pos: DropPos;
    if (isContainer && relY > height * 0.25 && relY < height * 0.75) pos = 'inside';
    else if (relY < height / 2) pos = 'before';
    else pos = 'after';
    setDropTarget({ id: targetId, pos });
  }, []);

  const handleDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault();
    if (!draggingId || !dropTarget || !page || draggingId === dropTarget.id) {
      setDraggingId(null); setDropTarget(null); return;
    }
    const target = page.objects[dropTarget.id];
    const dragged = page.objects[draggingId];
    if (!target || !dragged) { setDraggingId(null); setDropTarget(null); return; }

    let newParentId: string | null;
    let index: number;

    if (dropTarget.pos === 'inside') {
      newParentId = dropTarget.id;
      index = 0;
    } else {
      newParentId = target.parentId;
      const siblings = newParentId ? (page.objects[newParentId]?.childIds ?? []) : page.childIds;
      // Panel shows reversed order, so 'before' in panel = higher index in childIds
      const targetIdx = siblings.indexOf(dropTarget.id);
      index = dropTarget.pos === 'before' ? targetIdx + 1 : targetIdx;
      // Adjust if dragged is in same parent and before target
      const dragSiblings = dragged.parentId ? (page.objects[dragged.parentId]?.childIds ?? []) : page.childIds;
      if (dragged.parentId === newParentId && dragSiblings.indexOf(draggingId) < targetIdx) index--;
    }

    const res = await api.applyChanges({
      pageId: page.id,
      ops: [{ op: 'move', id: draggingId, parentId: newParentId, index: Math.max(0, index) }],
    });
    if (res.ok && res.data) setFile(res.data);
    setDraggingId(null); setDropTarget(null);
  }, [draggingId, dropTarget, page, setFile]);

  const handleDragEnd = () => { setDraggingId(null); setDropTarget(null); };

  // Stable row callbacks so memoized LayerRows don't re-render just because the panel did.
  // Plain click = select only; ⌘/Ctrl = toggle; ⇧ = range from the anchor over visible rows.
  const onSelectRow = useCallback((id: string, mode: SelectMode) => {
    const page = useDesignStore.getState().activePage();
    if (!page) return;
    // Exit any vector / SVG anchor edit mode when selecting a different layer
    setVectorEditShapeId(null);
    setVectorEditChildId(null);
    setSvgEditShapeId(null);
    setLivePreviewSvg(null);
    const s = page.objects[id];
    const par = s?.parentId ? page.objects[s.parentId] : null;
    if (par?.isSVGImport && groupEditId !== par.id) setGroupEditId(par.id);
    fromPanelRef.current = true;
    if (mode === 'range' && anchorRef.current) {
      const order = visibleOrder(page, collapsed, filter);
      const a = order.indexOf(anchorRef.current), b = order.indexOf(id);
      if (a !== -1 && b !== -1) { setSelectedIds(order.slice(Math.min(a, b), Math.max(a, b) + 1)); return; }
    }
    anchorRef.current = id;
    toggleSelected(id, mode === 'toggle');
  }, [collapsed, filter, groupEditId, setVectorEditShapeId, setVectorEditChildId, setSvgEditShapeId, setLivePreviewSvg, setGroupEditId, toggleSelected, setSelectedIds]);

  const onRowContextMenu = useCallback((e: React.MouseEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();
    if (!useDesignStore.getState().selectedIds.has(id)) onSelectRow(id, null);
    setCtx({ x: e.clientX, y: e.clientY, id });
  }, [onSelectRow]);

  const onSelectVectorChildRow = useCallback((shapeId: string, childId: string) => {
    setVectorEditShapeId(shapeId);
    setVectorEditChildId(childId);
  }, [setVectorEditShapeId, setVectorEditChildId]);

  if (!page) return (
    <div style={styles.panel}>
      <FileHeader />
      <div style={ui.empty}>No file open</div>
    </div>
  );

  const rootIds = [...page.childIds].reverse();

  // Layer context menu — acts on the whole selection, like Figma.
  const layerMenuItems = (shape: Shape): MenuEntry[] => {
    const run = async (ops: ChangeOp[], after?: () => void) => {
      if (ops.length === 0) return;
      const res = await api.applyChanges({ pageId: page.id, ops });
      if (res.ok && res.data) { setFile(res.data); after?.(); }
    };
    const sel = () => [...useDesignStore.getState().selectedIds].filter(id => page.objects[id]);
    const setAll = (attr: 'hidden' | 'locked') =>
      run(sel().map(id => ({ op: 'set' as const, id, attr, val: !shape[attr] })));
    // Same ops as the canvas's Bring to front / Send to back.
    const restack = (front: boolean) => run(sel().map(id => {
      const s = page.objects[id];
      const siblings = s.parentId ? (page.objects[s.parentId]?.childIds ?? []) : page.childIds;
      return { op: 'move' as const, id, parentId: s.parentId ?? null, index: front ? siblings.length - 1 : 0 };
    }));
    const del = () => {
      const ids = sel();
      const set = new Set(ids);
      return run(ids.filter(id => !ancestorsOf(page, id).some(a => set.has(a))).map(id => ({ op: 'del' as const, id })), clearSelection);
    };
    return [
      { label: 'Rename', hint: '⌘R', onSelect: () => setRenamingId(shape.id) },
      'sep',
      { label: 'Bring to front', hint: '⌘⌥]', onSelect: () => void restack(true) },
      { label: 'Send to back', hint: '⌘⌥[', onSelect: () => void restack(false) },
      'sep',
      { label: shape.hidden ? 'Show' : 'Hide', hint: '⇧⌘H', onSelect: () => void setAll('hidden') },
      { label: shape.locked ? 'Unlock' : 'Lock', hint: '⇧⌘L', onSelect: () => void setAll('locked') },
      'sep',
      { label: 'Delete', hint: '⌫', onSelect: () => void del() },
    ];
  };

  const pageMenuItems = (pageId: string): MenuEntry[] => [
    { label: 'Rename', onSelect: () => setRenamingPageId(pageId) },
    { label: 'Duplicate page', onSelect: async () => {
      const res = await api.duplicatePage(pageId);
      if (res.ok && res.data) { setFile(res.data); clearSelection(); }
    } },
    ...(file!.pages.length > 1 ? ['sep' as const, { label: 'Delete page', onSelect: async () => {
      const res = await api.deletePage(pageId);
      if (res.ok && res.data) { setFile(res.data); clearSelection(); }
    } }] : []),
  ];

  return (
    <div style={styles.panel}
      onDragOver={(e) => e.preventDefault()}
      onDrop={panelTab === 'layers' ? handleDrop : undefined}
    >
      <FileHeader />

      {panelTab === 'assets' && <AssetsPanel />}
      {panelTab === 'tokens' && <TokensPanel />}

      {panelTab === 'layers' && <>
      {/* ── Pages (Figma UI3: 40px header, 32px rows, 24px pill) ─────────── */}
      <div style={styles.pageSection}>
        <div style={ui.sectionHeader}>
          <span style={ui.sectionTitle}>Pages</span>
          <button
            className="hover-fill"
            style={ui.iconBtn}
            title="Add new page"
            aria-label="Add new page"
            onClick={async () => {
              const res = await api.addPage();
              if (res.ok && res.data) { setFile(res.data); clearSelection(); }
            }}
          ><Icon name="plus" size={16} strokeWidth={1} /></button>
        </div>
        <div style={styles.pageList}>
        {file!.pages.map(p => {
          const active = p.id === file!.activePageId;
          return (
          <div key={p.id} className="layer-row" style={styles.pageRow}
            onContextMenu={(e) => { e.preventDefault(); setPageCtx({ x: e.clientX, y: e.clientY, id: p.id }); }}
            onClick={async () => {
              if (active) return;
              const res = await api.switchPage(p.id);
              if (res.ok && res.data) { setFile(res.data); clearSelection(); }
            }}
          >
            <div className={active ? undefined : 'hover-fill'} style={{ ...styles.pagePill, background: active ? 'var(--bg-elevated)' : undefined, fontWeight: active ? 550 : 450 }}>
            {renamingPageId === p.id ? (
              <input
                autoFocus
                defaultValue={p.name}
                style={styles.renameInput}
                onFocus={(e) => e.currentTarget.select()}
                onBlur={async (e) => {
                  const res = await api.renamePage(p.id, e.target.value || p.name);
                  if (res.ok && res.data) setFile(res.data);
                  setRenamingPageId(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                  if (e.key === 'Escape') setRenamingPageId(null);
                  e.stopPropagation();
                }}
                onClick={(e) => e.stopPropagation()}
              />
            ) : (
              <span
                style={styles.pageName}
                onDoubleClick={(e) => { e.stopPropagation(); setRenamingPageId(p.id); }}
              >
                {p.name}
              </span>
            )}
            {file!.pages.length > 1 && (
              <button
                className="layer-action"
                style={{ ...ui.iconBtn, opacity: 0, color: 'var(--text-secondary)' }}
                title="Delete page"
                aria-label="Delete page"
                onClick={async (e) => {
                  e.stopPropagation();
                  const res = await api.deletePage(p.id);
                  if (res.ok && res.data) { setFile(res.data); clearSelection(); }
                }}
              ><Icon name="trash" size={16} strokeWidth={1} /></button>
            )}
            </div>
          </div>
        ); })}
        </div>
      </div>

      {/* ── Layers ─────────────────────────────────────────────────────────── */}
      <div style={ui.sectionHeader}>
        {query === null ? <>
          <span style={ui.sectionTitle}>Layers</span>
          <button className="hover-fill" style={ui.iconBtn} title="Search layers" aria-label="Search layers"
            onClick={() => setQuery('')}><Icon name="search" size={16} strokeWidth={1} /></button>
        </> : (
          <div style={{ ...ui.field, flex: 1 }}>
            <span style={ui.fieldLabel}><Icon name="search" size={16} strokeWidth={1} /></span>
            <input
              autoFocus
              value={query}
              placeholder="Find…"
              aria-label="Search layers"
              style={ui.fieldInput}
              onChange={(e) => setQuery(e.target.value)}
              onBlur={() => { if (!query) setQuery(null); }}
              onKeyDown={(e) => { if (e.key === 'Escape') setQuery(null); e.stopPropagation(); }}
            />
          </div>
        )}
      </div>
      <div ref={listRef} style={styles.list} onDragEnd={handleDragEnd}>
        {filter?.size === 0 && <div style={ui.empty}>No matching layers</div>}
        {rootIds.map(id => (
          <LayerRow
            key={id}
            id={id}
            depth={0}
            inSelection={false}
            collapsed={collapsed}
            renamingId={renamingId}
            draggingId={draggingId}
            dropTarget={dropTarget}
            filter={filter}
            onSelect={onSelectRow}
            onContextMenu={onRowContextMenu}
            onToggleCollapse={toggleCollapse}
            onToggleAttr={toggleAttr}
            onStartRename={setRenamingId}
            onCommitRename={commitRename}
            onDragStart={handleDragStart}
            onDragOver={handleDragOver}
            vectorEditChildId={vectorEditChildId}
            onSelectVectorChild={onSelectVectorChildRow}
          />
        ))}
      </div>
      {ctx && page.objects[ctx.id] && (
        <Menu x={ctx.x} y={ctx.y} minWidth={200} onClose={() => setCtx(null)} items={layerMenuItems(page.objects[ctx.id])} />
      )}
      {pageCtx && (
        <Menu x={pageCtx.x} y={pageCtx.y} minWidth={180} onClose={() => setPageCtx(null)} items={pageMenuItems(pageCtx.id)} />
      )}
      </>}
    </div>
  );
}

// ── File header (Figma UI3: 64px + divider; 13/550 file name, status line,
// 32px "minimize" button that collapses the left panel) ─────────────────────

function FileHeader() {
  const { tabs, activeTabId, renameTab } = useDesignStore();
  const setPrefs = usePrefs(s => s.set);
  const tab = tabs.find(t => t.id === activeTabId);
  const [editing, setEditing] = useState(false);
  if (!tab) return null;
  return (
    <div style={styles.fileHeader}>
      <div style={styles.fileRow}>
        {editing ? (
          <input
            autoFocus
            defaultValue={tab.filename}
            style={{ ...ui.input, flex: 1, fontSize: 13, fontWeight: 550 }}
            onFocus={e => e.currentTarget.select()}
            onBlur={e => { void renameTab(tab.id, e.target.value); setEditing(false); }}
            onKeyDown={e => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              if (e.key === 'Escape') setEditing(false);
              e.stopPropagation();
            }}
          />
        ) : (
          <button style={styles.fileName} title="Rename file" onClick={() => setEditing(true)}>{tab.filename}</button>
        )}
        <button className="hover-fill" style={{ ...ui.iconBtn32, marginLeft: 'auto' }} title="Hide left panel (⌘\\)"
          aria-label="Hide left panel" onClick={() => setPrefs({ leftPanelCollapsed: true })}>
          <Icon name="panel-left" size={16} strokeWidth={1} />
        </button>
      </div>
      <div style={styles.fileStatus}>{tab.isDirty ? 'Unsaved changes' : tab.savedFilePath ? 'Saved' : 'Draft'}</div>
    </div>
  );
}

// ── LayerRow ────────────────────────────────────────────────────────────────

interface RowProps {
  id: string;
  depth: number;
  /** An ancestor is selected → Figma tints descendants with bg-selected-secondary. */
  inSelection: boolean;
  collapsed: Set<string>;
  renamingId: string | null;
  draggingId: string | null;
  dropTarget: DropTarget | null;
  /** Search result set (matches + ancestors); null = no search. */
  filter: Set<string> | null;
  onSelect: (id: string, mode: SelectMode) => void;
  onContextMenu: (e: React.MouseEvent, id: string) => void;
  onToggleCollapse: (id: string, deep: boolean) => void;
  onToggleAttr: (shape: Shape, attr: 'hidden' | 'locked') => void;
  onStartRename: (id: string) => void;
  onCommitRename: (id: string, name: string) => void;
  onDragStart: (id: string) => void;
  onDragOver: (e: React.DragEvent, id: string, isContainer: boolean) => void;
  vectorEditChildId: string | null;
  onSelectVectorChild: (shapeId: string, childId: string) => void;
}

const LayerRow = React.memo(function LayerRow(props: RowProps) {
  const { id, depth, inSelection, collapsed, renamingId, draggingId, dropTarget } = props;
  // Hooks must run before any early return (rules of hooks) — a shape toggling in/out of
  // existence would otherwise change hook order and corrupt React's hook state.
  const nameRef = useRef<HTMLInputElement>(null);
  const renaming = renamingId === id;
  // Select the whole name when rename mode opens, so typing replaces it (Figma behaviour).
  // Must be an effect, not just onFocus: the double-click that opens the input also applies
  // a native word-selection to it afterwards, which would clobber a select() done on focus.
  useEffect(() => {
    if (renaming && nameRef.current) { nameRef.current.focus(); nameRef.current.select(); }
  }, [renaming]);
  // Per-row subscriptions to THIS shape + its selection. Combined with the engine's
  // structural-sharing snapshots (unchanged shapes keep their object identity), an edit to
  // one shape re-renders only its own row — not the whole tree. (The `page` object identity
  // changes every edit, so taking it as a prop would defeat the memo.)
  const selected = useDesignStore(s => s.selectedIds.has(id));
  const shape = useDesignStore(s => {
    const f = s.file;
    if (!f) return undefined;
    const p = f.pages.find(pg => pg.id === f.activePageId);
    return p?.objects[id];
  });
  if (!shape || (props.filter && !props.filter.has(id))) return null;

  const isContainer = isContainerShape(shape);
  const isCollapsed = !props.filter && collapsed.has(id);   // search shows matches expanded
  const isDragging = draggingId === id;
  const isDropBefore = dropTarget?.id === id && dropTarget.pos === 'before';
  const isDropAfter = dropTarget?.id === id && dropTarget.pos === 'after';
  const isDropInside = dropTarget?.id === id && dropTarget.pos === 'inside';
  const isComponent = !!(shape.componentId || shape.masterId);

  return (
    <>
      {isDropBefore && <div style={styles.dropLine} />}
      <div
        draggable
        className="layer-row"
        data-layer-id={id}
        onContextMenu={(e) => props.onContextMenu(e, id)}
        onDragStart={(e) => { e.stopPropagation(); props.onDragStart(id); }}
        onDragOver={(e) => props.onDragOver(e, id, isContainer)}
        style={{ ...styles.row, opacity: isDragging ? 0.4 : 1 }}
        onClick={(e) => props.onSelect(id, e.shiftKey ? 'range' : (e.metaKey || e.ctrlKey) ? 'toggle' : null)}
      >
       <div style={{
          ...styles.pill,
          paddingLeft: depth * 16,
          background: isDropInside || selected ? 'var(--accent-soft)' : inSelection ? 'var(--accent-soft-2)' : undefined,
          color: isComponent ? 'var(--component-text)' : shape.hidden ? 'var(--text-muted)' : 'var(--text)',
        }}>
        {/* Expand/collapse toggle */}
        <span
          style={{ ...styles.chevron, visibility: isContainer ? 'visible' : 'hidden' }}
          onClick={(e) => { e.stopPropagation(); if (isContainer) props.onToggleCollapse(id, e.altKey); }}
        >
          <Icon name={isCollapsed ? 'chevron-right' : 'chevron-down'} size={16} strokeWidth={1} />
        </span>

        {/* Type icon — tertiary until selected; purple for component master/instance */}
        <span style={{
          ...styles.typeIcon,
          color: isComponent ? 'var(--component-text)' : selected ? 'var(--text)' : 'var(--text-muted)',
        }}>
          <Icon name={isComponent ? 'group' : (TYPE_ICONS[shape.type] ?? 'rect')} size={16} strokeWidth={1} />
        </span>

        {/* Name */}
        {renaming ? (
          <input
            ref={nameRef}
            autoFocus
            defaultValue={shape.name}
            style={styles.renameInput}
            // Select the whole name on focus so typing replaces it (Figma behaviour) —
            // otherwise the caret lands at the end and typed text is appended.
            onFocus={(e) => e.currentTarget.select()}
            onClick={(e) => e.stopPropagation()}
            onBlur={(e) => props.onCommitRename(id, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') props.onCommitRename(id, (e.target as HTMLInputElement).value);
              if (e.key === 'Escape') props.onCommitRename(id, shape.name);
              e.stopPropagation();
            }}
          />
        ) : (
          <span style={{ display: 'flex', alignItems: 'center', gap: 3, overflow: 'hidden', flex: 1 }}>
            <span
              style={styles.name}
              onDoubleClick={(e) => { e.stopPropagation(); props.onStartRename(id); }}
            >
              {shape.name}
            </span>
            {shape.isMask && (
              <svg width="10" height="10" viewBox="0 0 10 10" style={{ flexShrink: 0, opacity: 0.65 }} aria-label="Mask">
                <path d="M1 5a4 4 0 0 1 8 0 4 4 0 0 1-8 0Z" fill="none" stroke="currentColor" strokeWidth="1.4" />
                <path d="M5 1a4 4 0 0 0 0 8Z" fill="currentColor" />
              </svg>
            )}
            {shape.autoLayout && (
              <svg
                width="10" height="10" viewBox="0 0 10 10"
                style={{ flexShrink: 0, opacity: 0.5 }}
                aria-hidden="true"
              >
                {shape.autoLayout.direction === 'horizontal' ? (
                  // → right arrow
                  <path d="M1 5h8M6 2l3 3-3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                ) : (
                  // ↓ down arrow
                  <path d="M5 1v8M2 6l3 3 3-3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                )}
              </svg>
            )}
          </span>
        )}

        {/* Lock & eye (right side) — revealed on hover, pinned when set */}
        <span
          style={{ ...styles.icon, opacity: shape.locked ? 1 : 0 }}
          className="layer-action"
          title={shape.locked ? 'Unlock' : 'Lock'}
          onClick={(e) => { e.stopPropagation(); props.onToggleAttr(shape, 'locked'); }}
        >
          <Icon name={shape.locked ? 'lock' : 'unlock'} size={16} strokeWidth={1} />
        </span>
        <span
          style={{ ...styles.icon, opacity: shape.hidden ? 1 : 0 }}
          className="layer-action"
          title={shape.hidden ? 'Show' : 'Hide'}
          onClick={(e) => { e.stopPropagation(); props.onToggleAttr(shape, 'hidden'); }}
        >
          <Icon name={shape.hidden ? 'eye-off' : 'eye'} size={16} strokeWidth={1} />
        </span>
       </div>
      </div>
      {isDropAfter && <div style={styles.dropLine} />}

      {/* Children */}
      {isContainer && !isCollapsed && shape.type !== 'vector' && [...shape.childIds].reverse().map(childId => (
        <LayerRow key={childId} {...props} id={childId} depth={depth + 1} inSelection={selected || inSelection} />
      ))}
      {shape.type === 'vector' && !isCollapsed && (shape.vectorChildren ?? []).map(child => (
        <VectorChildRow
          key={child.id}
          node={child}
          depth={depth + 1}
          selectedChildId={props.vectorEditChildId}
          shapeId={id}
          onSelectChild={props.onSelectVectorChild}
        />
      ))}
    </>
  );
});

// ── VectorChildRow ──────────────────────────────────────────────────────────

function VectorChildRow({ node, depth, selectedChildId, shapeId, onSelectChild }: {
  node: VectorChildNode;
  depth: number;
  selectedChildId: string | null;
  shapeId: string;
  onSelectChild: (shapeId: string, childId: string) => void;
}) {
  const CHILD_ICONS: Record<string, IconName> = {
    'vector-path': 'pen', 'vector-rect': 'rect', 'vector-circle': 'ellipse',
    'vector-ellipse': 'ellipse', 'vector-group': 'group', 'vector-line': 'pen',
    'vector-poly': 'pen', 'vector-raw': 'code',
  };
  const isSelected = node.id === selectedChildId;
  return (
    <>
      <div style={styles.row} onClick={() => onSelectChild(shapeId, node.id)}>
        <div style={{ ...styles.pill, paddingLeft: depth * 16, background: isSelected ? 'var(--accent-soft)' : undefined }}>
          <span style={{ ...styles.chevron, visibility: 'hidden' }} />
          <span style={{ ...styles.typeIcon, color: isSelected ? 'var(--text)' : 'var(--text-muted)' }}>
            <Icon name={CHILD_ICONS[node.type] ?? 'rect'} size={16} strokeWidth={1} />
          </span>
          <span style={styles.name}>{node.name}</span>
        </div>
      </div>
      {node.type === 'vector-group' && (node.children ?? []).map(child => (
        <VectorChildRow
          key={child.id}
          node={child}
          depth={depth + 1}
          selectedChildId={selectedChildId}
          shapeId={shapeId}
          onSelectChild={onSelectChild}
        />
      ))}
    </>
  );
}

// ── Styles ──────────────────────────────────────────────────────────────────

const styles: Record<string, React.CSSProperties> = {
  panel: {
    width: 241, // Figma UI3: 240 + 1px divider
    background: 'var(--bg-panel)',
    borderRight: '1px solid var(--border)',
    display: 'flex',
    flexDirection: 'column',
    flexShrink: 0,
    overflow: 'hidden',
    userSelect: 'none',
  },
  fileHeader: { height: 65, flexShrink: 0, padding: '8px 8px 8px 12px', borderBottom: '1px solid var(--border)' },
  fileRow: { display: 'flex', alignItems: 'center', height: 32, gap: 4 },
  fileName: {
    background: 'transparent', border: '1px solid transparent', padding: '0 4px', height: 24, cursor: 'pointer',
    fontSize: 13, lineHeight: '22px', fontWeight: 550, letterSpacing: '-0.032px', color: 'var(--text)',
    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0,
  },
  fileStatus: { padding: '0 4px', color: 'var(--text-secondary)', lineHeight: '16px' },
  list: { flex: 1, overflowY: 'auto', minHeight: 0, padding: '4px 0 8px' },
  // Row = 32px hit area with 8px side insets; the visible pill is 24px, r5.
  row: { height: 32, padding: '4px 8px', cursor: 'default' },
  pill: { display: 'flex', alignItems: 'center', height: 24, borderRadius: 5, paddingRight: 0 },
  chevron: { width: 20, height: 24, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', cursor: 'pointer', color: 'var(--text)' },
  typeIcon: { width: 16, height: 24, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' },
  name: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', paddingLeft: 8 },
  renameInput: {
    flex: 1, minWidth: 0, height: 20, marginLeft: 4, background: 'var(--bg-panel)',
    border: '1px solid var(--accent)', borderRadius: 2, color: 'var(--text)', padding: '0 3px', outline: 'none',
  },
  icon: { width: 24, height: 24, flexShrink: 0, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text)' },
  dropLine: { height: 2, background: 'var(--accent)', margin: '0 8px', borderRadius: 1, pointerEvents: 'none' },
  pageSection: { flexShrink: 0, borderBottom: '1px solid var(--border)', paddingBottom: 8 },
  pageList: { maxHeight: 200, overflowY: 'auto' },
  pageRow: { height: 32, padding: '4px 8px', cursor: 'default' },
  pagePill: { display: 'flex', alignItems: 'center', height: 24, borderRadius: 5, padding: '0 0 0 8px' },
  pageName: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
};
