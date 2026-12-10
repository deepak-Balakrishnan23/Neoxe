import React, { useState } from 'react';
import { DesignToken, TokenType, Shape } from '../../shared/types';
import { useDesignStore } from '../store/useDesignStore';
import { api } from '../ipc/api';
import { resolveToken, activeTheme, isAlias, exportTokensW3C } from '../../shared/tokens';
import Icon from './Icon';
import { ui } from '../ui';
import { T } from '../theme';

const TYPE_DOT: Record<TokenType, string> = {
  color: '◉', dimension: '↔', number: '#', fontFamily: 'T',
  fontWeight: 'B', spacing: '⊟', borderRadius: '⌜', opacity: '◐',
};

export default function TokensPanel() {
  const { file, setFile, selectedIds, activePage, showToast } = useDesignStore();
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState<TokenType>('color');
  const [newValue, setNewValue] = useState('#0D99FF');

  if (!file) return <div style={ui.empty}>No file open</div>;

  const theme = activeTheme(file);

  // Group tokens by their first path segment
  const groups: Record<string, DesignToken[]> = {};
  for (const t of file.tokens) {
    const g = t.name.split('.')[0];
    (groups[g] ??= []).push(t);
  }

  const selectedShape = selectedIds.size === 1
    ? activePage()?.objects[[...selectedIds][0]] ?? null
    : null;

  const addToken = async () => {
    const value = newType === 'color' ? newValue : (isAlias(newValue) ? newValue : Number(newValue) || newValue);
    const res = await api.addToken(newName, newType, value);
    if (res.ok && res.data) setFile(res.data);
    setAdding(false); setNewName(''); setNewValue(newType === 'color' ? '#0D99FF' : '0');
  };

  return (
    <div style={styles.panel}>
      {/* Theme switcher */}
      <div style={{ ...ui.sectionHeader, borderBottom: `1px solid ${T.border}`, flexShrink: 0 }}>
        <span style={ui.sectionTitle}>Theme</span>
        <select
          style={{ ...ui.select, width: 128 }}
          value={file.activeThemeId}
          onChange={async e => {
            const res = await api.switchTheme(e.target.value);
            if (res.ok && res.data) setFile(res.data);
          }}
        >
          <option value="default">Default</option>
          {file.themes.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </div>

      <div style={styles.scroll}>
        <div style={ui.sectionHeader}>
          <span style={ui.sectionTitle}>Tokens</span>
          <button className="hover-fill" style={ui.iconBtn} title="Export W3C JSON" onClick={() => exportTokens(file)}>
            <Icon name="export" size={16} strokeWidth={1} />
          </button>
          <button className={adding ? undefined : 'hover-fill'} style={{ ...ui.iconBtn, ...(adding ? styles.btnOn : {}) }}
            title="Add token" onClick={() => setAdding(!adding)}>
            <Icon name="plus" size={16} strokeWidth={1} />
          </button>
        </div>

        {/* Add token */}
        {adding && (
          <div style={styles.addForm}>
            <input style={ui.input} placeholder="Name (e.g. color.primary)"
              value={newName} onChange={e => setNewName(e.target.value)} autoFocus
              onKeyDown={e => e.stopPropagation()} />
            <select style={ui.select} value={newType}
              onChange={e => setNewType(e.target.value as TokenType)}>
              {Object.keys(TYPE_DOT).map(t => <option key={t} value={t}>{t}</option>)}
            </select>
            <input style={ui.input} placeholder="Value or {alias}"
              value={newValue} onChange={e => setNewValue(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') addToken(); e.stopPropagation(); }} />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button style={ui.secondaryBtn} onClick={() => setAdding(false)}>Cancel</button>
              <button style={ui.primaryBtn} onClick={addToken}>Add</button>
            </div>
          </div>
        )}

        {file.tokens.length === 0 && !adding && <div style={ui.empty}>No tokens yet</div>}

        {Object.entries(groups).map(([groupName, tokens]) => (
          <div key={groupName}>
            <div style={styles.groupHeader}>{groupName}</div>
            {tokens.map(token => {
              const resolved = resolveToken(token.name, file.tokens, theme);
              const aliased = isAlias(token.$value);
              return (
                <TokenRow
                  key={token.id}
                  token={token}
                  resolved={resolved}
                  aliased={aliased}
                  shortName={token.name.split('.').slice(1).join('.') || token.name}
                  canApply={!!selectedShape}
                  onApply={async () => {
                    if (!selectedShape) return;
                    const page = activePage()!;
                    const { path, reason } = bindingPathFor(token.$type, selectedShape);
                    if (!path) {
                      // Never fail silently — a click that does nothing reads as a broken tool.
                      showToast(reason ?? `Can't apply a ${token.$type} token to this layer`);
                      return;
                    }
                    const res = await api.bindToken(selectedShape.id, page.id, path, token.name);
                    if (res.ok && res.data) setFile(res.data);
                    else showToast('Could not apply token');
                  }}
                  onDelete={async () => {
                    const res = await api.deleteToken(token.id);
                    if (res.ok && res.data) setFile(res.data);
                  }}
                />
              );
            })}
          </div>
        ))}

        {selectedShape && file.tokens.length > 0 && (
          <div style={{ ...ui.empty, color: T.textMuted }}>
            Click a token’s link button to apply it to “{selectedShape.name}”
          </div>
        )}
      </div>
    </div>
  );
}

// Where a token of each type binds on a given shape. Returning a reason (instead of just
// null) lets the panel explain why a click did nothing — the old code silently ignored
// spacing / typography / opacity tokens entirely, and pointed borderRadius at a
// `Shape.borderRadius` property that does not exist, so the binding was dead data.
function bindingPathFor(type: TokenType, shape: Shape): { path: string | null; reason?: string } {
  const isText = shape.type === 'text';
  switch (type) {
    case 'color':
      if (isText) return { path: 'textStyle.color' };
      if (shape.fills.some(f => f.type === 'solid')) return { path: 'fills.0.color' };
      if (shape.strokes.length > 0) return { path: 'strokes.0.color' };
      return { path: null, reason: 'Add a solid fill or stroke first' };
    case 'borderRadius':
      // Fans out to all four corners — see setFanOut in shared/tokens.ts.
      if (shape.type === 'rect' || shape.type === 'frame') return { path: 'cornerRadii' };
      return { path: null, reason: 'Corner radius applies to frames and rectangles' };
    case 'spacing':
      if (shape.autoLayout) return { path: 'autoLayout.spacing' };
      return { path: null, reason: 'Add auto layout to bind a spacing token' };
    case 'dimension':
      if (isText) return { path: 'textStyle.fontSize' };
      return { path: null, reason: 'Dimension tokens bind to a text layer\'s font size' };
    case 'fontFamily':
      if (isText) return { path: 'textStyle.fontFamily' };
      return { path: null, reason: 'Select a text layer' };
    case 'fontWeight':
      if (isText) return { path: 'textStyle.fontWeight' };
      return { path: null, reason: 'Select a text layer' };
    case 'opacity':
      return { path: 'opacity' };
    case 'number':
      return { path: null, reason: 'Give the token a specific type to bind it' };
  }
}

// ── TokenRow ──────────────────────────────────────────────────────────────────

function TokenRow({ token, resolved, aliased, shortName, canApply, onApply, onDelete }: {
  token: DesignToken;
  resolved: string | number | null;
  aliased: boolean;
  shortName: string;
  canApply: boolean;
  onApply: () => void;
  onDelete: () => void;
}) {
  const isColor = token.$type === 'color';
  return (
    <div style={styles.row}>
      <div className="hover-fill" style={styles.pill}>
        {isColor ? (
          <div style={{ ...ui.swatch, background: String(resolved ?? '#000') }} />
        ) : (
          <span style={styles.typeDot}>{TYPE_DOT[token.$type]}</span>
        )}
        <span style={styles.tokenName}>{shortName}</span>
        <span style={styles.tokenValue}>
          {aliased ? <span style={styles.aliasTag}>{String(token.$value)}</span> : String(resolved)}
        </span>
        {canApply && (
          <button style={ui.iconBtn} title="Apply to selection" onClick={onApply}>
            <Icon name="link" size={16} strokeWidth={1} />
          </button>
        )}
        <button style={styles.rowBtn} title="Delete token" onClick={onDelete}>
          <Icon name="minus" size={16} strokeWidth={1} />
        </button>
      </div>
    </div>
  );
}

// ── Export ────────────────────────────────────────────────────────────────────

function exportTokens(file: { tokens: DesignToken[] }) {
  const json = JSON.stringify(exportTokensW3C(file.tokens), null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'tokens.json';
  a.click();
  URL.revokeObjectURL(url);
}

const styles: Record<string, React.CSSProperties> = {
  panel: { flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' },
  scroll: { flex: 1, overflowY: 'auto' },
  btnOn: { background: T.accentSoft, color: T.accentTextOnSoft },
  groupHeader: {
    height: 32, display: 'flex', alignItems: 'center', padding: '0 8px 0 16px',
    color: T.textSecondary, fontWeight: 550,
  },
  // Figma list grammar: 32px row with 8px side inset, 24px r5 pill, content at the 16px gutter.
  row: { height: 32, padding: '4px 8px' },
  pill: { display: 'flex', alignItems: 'center', gap: 8, height: 24, borderRadius: T.rMd, padding: '0 0 0 8px' },
  typeDot: { width: 14, textAlign: 'center', color: T.textSecondary, flexShrink: 0 },
  tokenName: { flex: 1, minWidth: 0, color: T.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  tokenValue: { color: T.textSecondary, fontFamily: T.mono, flexShrink: 0, maxWidth: 80, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  aliasTag: { color: T.accentHover },
  rowBtn: { ...ui.iconBtn, color: T.textSecondary },
  addForm: { display: 'flex', flexDirection: 'column', gap: 8, padding: '0 8px 12px 16px' },
};
