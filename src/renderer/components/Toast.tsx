import React, { useEffect, useState } from 'react';
import { useDesignStore } from '../store/useDesignStore';
import Icon from './Icon';
import { T } from '../theme';

// Bottom-centre transient toast. Auto-dismisses a few seconds after each showToast().
export default function Toast() {
  const toast = useDesignStore(s => s.toast);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!toast) return;
    setVisible(true);
    const t = setTimeout(() => setVisible(false), 2500);
    return () => clearTimeout(t);
  }, [toast?.id]);

  if (!toast) return null;

  return (
    <div style={{ ...styles.wrap, opacity: visible ? 1 : 0, transform: `translateX(-50%) translateY(${visible ? 0 : 8}px)` }}>
      <span style={styles.check}><Icon name="check" size={16} /></span>
      <span>{toast.message}</span>
    </div>
  );
}

// Figma "visual bell": menu-dark pill, 40px tall, bottom-centred above the toolbelt.
// zIndex sits above ui.overlay (1000) so toasts fired from dialogs stay visible.
const styles: Record<string, React.CSSProperties> = {
  wrap: {
    position: 'fixed', bottom: 72, left: '50%', transform: 'translateX(-50%)',
    zIndex: 1100, display: 'flex', alignItems: 'center', gap: 8,
    height: 40, padding: '0 16px', whiteSpace: 'nowrap',
    background: T.menuBg, color: T.menuText, borderRadius: T.rMd, boxShadow: T.shadowPopover,
    transition: 'opacity .18s ease, transform .18s ease', pointerEvents: 'none',
  },
  check: { display: 'flex', flexShrink: 0 },
};
