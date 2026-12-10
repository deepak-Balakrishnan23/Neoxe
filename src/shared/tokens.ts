import { DesignToken, ThemeSet, DesignFile } from './types';

// ── Token resolution ──────────────────────────────────────────────────────────
// Resolves a token's final value, following aliases ("{group.name}") and
// applying the active theme's overrides. Detects cycles.

const ALIAS_RE = /^\{([^}]+)\}$/;

export function isAlias(value: string | number): value is string {
  return typeof value === 'string' && ALIAS_RE.test(value);
}

export function aliasTarget(value: string): string | null {
  const m = ALIAS_RE.exec(value);
  return m ? m[1] : null;
}

// Build a fast lookup map of token name → token, cached per tokens-array identity. Without
// the cache, resolveToken rebuilt the whole map on every call AND on every alias-recursion
// level, making TokensPanel O(n²).
//
// CONTRACT: every mutation must hand this module a NEW tokens array. Mutating the existing
// array in place (push / tokens[i] = …) keeps its identity, so this cache is not invalidated
// and the edit silently never reaches the shapes bound to the token. DocumentEngine's token
// mutators all replace the array for exactly this reason.
const _mapCache = new WeakMap<DesignToken[], Map<string, DesignToken>>();
function tokenMap(tokens: DesignToken[]): Map<string, DesignToken> {
  let m = _mapCache.get(tokens);
  if (!m) {
    m = new Map<string, DesignToken>();
    for (const t of tokens) m.set(t.name, t);
    _mapCache.set(tokens, m);
  }
  return m;
}

// Get the raw value for a token under the active theme (before alias resolution).
function rawValue(
  token: DesignToken,
  theme: ThemeSet | null,
): string | number {
  if (theme && token.name in theme.values) {
    return theme.values[token.name];
  }
  return token.$value;
}

// Resolve a token name to its literal value, following aliases.
export function resolveToken(
  name: string,
  tokens: DesignToken[],
  theme: ThemeSet | null,
  _seen: Set<string> = new Set(),
): string | number | null {
  if (_seen.has(name)) return null; // cycle
  _seen.add(name);

  const map = tokenMap(tokens);
  const token = map.get(name);
  if (!token) return null;

  const raw = rawValue(token, theme);
  if (isAlias(raw)) {
    const target = aliasTarget(raw);
    if (!target) return null;
    return resolveToken(target, tokens, theme, _seen);
  }
  return raw;
}

// Get the active theme object from a file (or null for default).
export function activeTheme(file: DesignFile): ThemeSet | null {
  if (file.activeThemeId === 'default') return null;
  return file.themes.find(t => t.id === file.activeThemeId) ?? null;
}

// ── Apply tokens to shapes ──────────────────────────────────────────────────
// Walk every shape with tokenBindings and write resolved values into the
// shape's properties. Returns true if anything changed.

export function applyTokensToFile(file: DesignFile): boolean {
  const theme = activeTheme(file);
  let changed = false;

  for (const page of file.pages) {
    for (const shape of Object.values(page.objects)) {
      if (!shape.tokenBindings) continue;
      for (const [path, tokenName] of Object.entries(shape.tokenBindings)) {
        const resolved = resolveToken(tokenName, file.tokens, theme);
        if (resolved === null) continue;
        if (setByPath(shape, path, resolved)) changed = true;
      }
      // Keep selrect in sync if x/y/width/height changed
      shape.selrect = { x: shape.x, y: shape.y, width: shape.width, height: shape.height };
    }
  }
  return changed;
}

// Optional Shape properties that legitimately may be absent but are safe for a token to
// create. Everything else must already exist (see the guard in setLeaf).
const CREATABLE_PATHS = new Set(['autoLayout.spacing']);

// Fan-out paths: one binding writes several concrete properties. A radius token means "all
// four corners", a padding token means "all four sides" — expressing them as four separate
// bindings would make the UI unusable.
function setFanOut(shape: any, path: string, value: string | number): boolean | null {
  if (path === 'cornerRadii') {
    const n = Number(value);
    if (!Number.isFinite(n)) return false;
    const cur = shape.cornerRadii;
    if (cur && cur.tl === n && cur.tr === n && cur.br === n && cur.bl === n) return false;
    shape.cornerRadii = { tl: n, tr: n, br: n, bl: n };
    return true;
  }
  if (path === 'autoLayout.padding') {
    const n = Number(value);
    if (!Number.isFinite(n) || !shape.autoLayout) return false;
    const p = shape.autoLayout.padding;
    if (p && p.top === n && p.right === n && p.bottom === n && p.left === n) return false;
    shape.autoLayout.padding = { top: n, right: n, bottom: n, left: n };
    return true;
  }
  return null; // not a fan-out path
}

// Set a value at a dotted/indexed path: "fills.0.color", "textStyle.fontSize", "width".
// Also understands the fan-out paths above.
function setByPath(obj: any, path: string, value: string | number): boolean {
  const fan = setFanOut(obj, path, value);
  if (fan !== null) return fan;

  const parts = path.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (cur[key] === undefined || cur[key] === null) return false;
    cur = cur[key];
  }
  const last = parts[parts.length - 1];
  // Only overwrite a property the target ALREADY has (or one explicitly marked creatable).
  // Otherwise a binding like "fills.0.color" would inject a stray `color` onto a gradient
  // fill (which has `stops`, not `color`), silently corrupting it.
  if (!(last in cur) && !CREATABLE_PATHS.has(path)) return false;
  if (cur[last] === value) return false;
  cur[last] = value;
  return true;
}

// ── Export to W3C JSON ──────────────────────────────────────────────────────
// Produces the standard nested { group: { token: { $type, $value } } } format.

export function exportTokensW3C(tokens: DesignToken[]): Record<string, unknown> {
  const root: Record<string, any> = {};
  for (const t of tokens) {
    const parts = t.name.split('.');
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
      cur[parts[i]] = cur[parts[i]] ?? {};
      cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = {
      $type: t.$type,
      $value: t.$value,
      ...(t.$description ? { $description: t.$description } : {}),
    };
  }
  return root;
}
