import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ui } from '../ui';
import Icon, { IconName } from './Icon';

// The one dropdown/context menu (Figma UI3 menu: #1e1e1e, 13px radius, 24px rows,
// blue hover, 24px check column, secondary-colored shortcut hints).
export type MenuEntry =
  | 'sep'
  | { label: string; hint?: string; icon?: IconName; checked?: boolean; disabled?: boolean; onSelect: () => void };

export default function Menu({ items, x, y, anchor, align = 'left', placement = 'below', onClose, minWidth }: {
  items: MenuEntry[];
  /** Point position (context menus). */
  x?: number; y?: number;
  /** Trigger element to open against (dropdown buttons); clicks on it don't count as outside. */
  anchor?: HTMLElement;
  align?: 'left' | 'right' | 'center';
  placement?: 'below' | 'above';
  onClose: () => void;
  minWidth?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current && !ref.current.contains(t) && !anchor?.contains(t)) onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('mousedown', onDown, true); window.removeEventListener('keydown', onKey, true); };
  }, [onClose, anchor]);

  // Measure, then clamp inside the window.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth, h = el.offsetHeight;
    let left = x ?? 0, top = y ?? 0;
    if (anchor) {
      const a = anchor.getBoundingClientRect();
      left = align === 'right' ? a.right - w : align === 'center' ? a.left + a.width / 2 - w / 2 : a.left;
      top = placement === 'above' ? a.top - h - 8 : a.bottom + 4;
    }
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    if (top + h > window.innerHeight - 8) top = Math.max(8, (anchor ? anchor.getBoundingClientRect().top : top) - h - 4);
    setPos({ left, top: Math.max(8, top) });
  }, [x, y, anchor, align, placement]);

  // Portal to <body>: a transformed or pointer-events:none ancestor (e.g. the floating
  // toolbelt) would otherwise offset `position: fixed` and swallow clicks.
  return createPortal(
    <div ref={ref} role="menu"
      style={{ ...ui.menu, minWidth, left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
      onContextMenu={e => e.preventDefault()}>
      {items.map((it, i) => it === 'sep'
        ? <div key={i} role="separator" style={ui.menuSep} />
        : (
          <div key={i} role="menuitem" className="menu-item" aria-disabled={it.disabled || undefined}
            style={{ ...ui.menuItem, opacity: it.disabled ? 0.4 : 1, paddingLeft: it.icon ? 8 : 24 }}
            onMouseDown={e => { e.preventDefault(); e.stopPropagation(); if (!it.disabled) { onClose(); it.onSelect(); } }}>
            {it.checked && !it.icon && (
              <span style={{ position: 'absolute', left: 6, top: 4, display: 'flex' }}><Icon name="check" size={16} /></span>
            )}
            {it.icon && <Icon name={it.icon} size={16} />}
            <span>{it.label}</span>
            {it.hint && <span className="menu-hint" style={ui.menuHint}>{it.hint}</span>}
          </div>
        ))}
    </div>,
    document.body,
  );
}
