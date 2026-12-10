import React from 'react';
import { Shape, Interaction, Transition } from '../../shared/types';
import { useDesignStore } from '../store/useDesignStore';
import { api } from '../ipc/api';
import { genId } from '../../shared/ids';
import Icon from './Icon';
import { ui } from '../ui';
import { T } from '../theme';

const TRANSITIONS: Transition[] = ['none', 'dissolve', 'slide-left', 'slide-right', 'slide-up', 'smart'];


export default function InteractionsSection({ shape }: { shape: Shape }) {
  const { activePage, setFile, file } = useDesignStore();
  const page = activePage();
  if (!page || !file) return null;

  // Top-level frames on this page = navigable screens
  const frames = page.childIds
    .map(id => page.objects[id])
    .filter(s => s?.type === 'frame');

  const interactions = shape.interactions ?? [];

  const setInteractions = async (next: Interaction[]) => {
    const res = await api.applyChanges({
      pageId: page.id,
      ops: [{ op: 'set', id: shape.id, attr: 'interactions', val: next }],
    });
    if (res.ok && res.data) setFile(res.data);
  };

  // The screen a shape lives on = its top-level ancestor frame. `shape.frameId` is only the
  // NEAREST ancestor frame (a nav bar inside a page frame), so comparing against it picked
  // the shape's own screen as the default target and the new interaction did nothing.
  const screenOf = (id: string): string | null => {
    let cur = page.objects[id];
    let top: string | null = null;
    while (cur) {
      if (cur.type === 'frame') top = cur.id;
      cur = cur.parentId ? page.objects[cur.parentId] : undefined as never;
      if (!cur) break;
    }
    return top;
  };

  const addInteraction = () => {
    const ownScreen = screenOf(shape.id);
    const firstOther = frames.find(f => f.id !== ownScreen)?.id ?? frames[0]?.id;
    setInteractions([...interactions, {
      id: genId(), trigger: 'click', action: 'navigate',
      targetFrameId: firstOther, transition: 'dissolve',
    }]);
  };

  const update = (id: string, patch: Partial<Interaction>) =>
    setInteractions(interactions.map(it => it.id === id ? { ...it, ...patch } : it));

  const remove = (id: string) =>
    setInteractions(interactions.filter(it => it.id !== id));

  const isStart = file.prototypeStartFrameId === shape.id;
  const setStart = async () => {
    const res = await api.setPrototypeStart(shape.id);
    if (res.ok && res.data) setFile(res.data);
  };

  return (
    <div style={s.section}>
      <div style={ui.sectionHeader}>
        <span style={interactions.length ? ui.sectionTitle : ui.sectionTitleEmpty}>Interactions</span>
        <button className="hover-fill" style={ui.iconBtn} onClick={addInteraction} title="Add interaction">
          <Icon name="plus" size={16} strokeWidth={1} />
        </button>
      </div>

      <div style={s.body}>
        {/* Start-frame toggle for frames */}
        {shape.type === 'frame' && (
          <div style={ui.rowFirst}>
            <button className={isStart ? undefined : 'hover-fill'}
              style={{ ...ui.secondaryBtn, ...s.startBtn, ...(isStart ? s.startActive : {}) }} onClick={setStart}>
              <Icon name={isStart ? 'star-filled' : 'star'} size={16} strokeWidth={1} />
              {isStart ? 'Start screen' : 'Set as start screen'}
            </button>
          </div>
        )}

        {interactions.length === 0 && (
          <div style={s.empty}>No interactions. Add a click → navigate.</div>
        )}

        {interactions.map(it => (
          <div key={it.id} style={s.interaction}>
            <div style={ui.rowFirst}>
              <span style={s.tag}>On</span>
              <select style={s.select} value={it.trigger}
                onChange={e => update(it.id, { trigger: e.target.value as any })}>
                <option value="click">Click</option>
                <option value="hover">Hover</option>
              </select>
              <button className="hover-fill" style={s.del} title="Remove interaction" onClick={() => remove(it.id)}>
                <Icon name="minus" size={16} strokeWidth={1} />
              </button>
            </div>
            {/* Action — the runtime supports navigate / back / open-URL; expose all three
                (they were previously unreachable from the UI). */}
            <div style={ui.rowFirst}>
              <span style={s.tag}>Do</span>
              <select style={s.select} value={it.action}
                onChange={e => {
                  const action = e.target.value as Interaction['action'];
                  update(it.id, (action === 'navigate' || action === 'overlay')
                    ? { action, targetFrameId: it.targetFrameId ?? frames[0]?.id }
                    : { action });
                }}>
                <option value="navigate">Navigate to</option>
                <option value="overlay">Open overlay</option>
                <option value="close-overlay">Close overlay</option>
                <option value="back">Go back</option>
                <option value="url">Open URL</option>
              </select>
              <span style={s.slot} />
            </div>
            {(it.action === 'navigate' || it.action === 'overlay') && (
              <div style={ui.rowFirst}>
                <span style={s.tag}>{it.action === 'overlay' ? 'Show' : 'Go to'}</span>
                <select style={s.select} value={it.targetFrameId ?? ''}
                  onChange={e => update(it.id, { targetFrameId: e.target.value })}>
                  {frames.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
                <span style={s.slot} />
              </div>
            )}
            {it.action === 'url' && (
              <div style={ui.rowFirst}>
                <span style={s.tag}>URL</span>
                <input style={{ ...ui.input, flex: 1 }} type="url" placeholder="https://…"
                  value={it.url ?? ''}
                  onChange={e => update(it.id, { url: e.target.value })} />
                <span style={s.slot} />
              </div>
            )}
            {it.action !== 'back' && it.action !== 'close-overlay' && (
              <div style={ui.rowFirst}>
                <span style={s.tag}>Animation</span>
                <select style={s.select} value={it.transition}
                  onChange={e => update(it.id, { transition: e.target.value as Transition })}>
                  {TRANSITIONS.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
                <span style={s.slot} />
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

const s: Record<string, React.CSSProperties> = {
  section: { paddingBottom: 12, borderTop: `1px solid ${T.border}` },
  body: { display: 'flex', flexDirection: 'column', gap: 16 },
  startBtn: { flex: 1 },
  startActive: { background: T.accentSoft, color: T.accentTextOnSoft, outlineColor: 'transparent' },
  empty: { ...ui.empty, paddingTop: 0, paddingBottom: 0 },
  interaction: { display: 'flex', flexDirection: 'column', gap: 8 },
  tag: { ...ui.label, width: 56, flexShrink: 0 },
  select: { ...ui.select, flex: 1 },
  del: { ...ui.iconBtn, color: T.textSecondary },
  slot: { width: 24, flexShrink: 0 },
};
