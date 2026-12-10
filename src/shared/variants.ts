// ── Component variants & component properties ─────────────────────────────────
// A component SET is a family of component masters that differ only by the value of one or
// more variant properties ("Variant=Primary, Size=Large"). An instance of any member can be
// switched to a sibling by picking a different value, which is what makes a design system
// usable instead of a pile of near-duplicate components.
//
// This module is pure: name parsing, set inference and sibling matching. The document
// mutations live in the engine so they can be recorded for undo.

export type ComponentPropertyType = 'variant' | 'text' | 'boolean';

export interface ComponentPropertyDef {
  id: string;
  name: string;                       // "Variant", "Size", "Label", "Show icon"
  type: ComponentPropertyType;
  values?: string[];                  // variant only — the allowed values, in order
  defaultValue: string | boolean;
  // text / boolean only: the node inside the master this property drives, and how.
  targetNodeId?: string;
  targetField?: 'text' | 'visible';
}

export interface ComponentSet {
  id: string;
  name: string;                                       // "Button"
  propertyDefs: ComponentPropertyDef[];               // variant properties only
  variants: Record<string, Record<string, string>>;   // componentId → { propName: value }
}

export const DEFAULT_VARIANT_PROP = 'Variant';

/**
 * Split a component name into its base name and its variant properties, accepting both
 * conventions a designer is likely to have already used:
 *
 *   "Button / Primary"                  → base "Button",  { Variant: "Primary" }
 *   "Button/Size=Large, State=Hover"    → base "Button",  { Size: "Large", State: "Hover" }
 *   "Size=Large, State=Hover"           → base "",        { Size: "Large", State: "Hover" }
 *   "Card"                              → base "Card",    { Variant: "Card" }
 */
export function parseVariantName(name: string): { base: string; props: Record<string, string> } {
  const raw = (name ?? '').trim();
  // Explicit Prop=Value pairs anywhere in the name win.
  if (raw.includes('=')) {
    const segments = raw.split('/').map(s => s.trim()).filter(Boolean);
    // The property pairs live in the last slash-segment that contains an '='.
    let pairIdx = -1;
    for (let i = segments.length - 1; i >= 0; i--) { if (segments[i].includes('=')) { pairIdx = i; break; } }
    const base = segments.slice(0, pairIdx).join(' / ');
    const props: Record<string, string> = {};
    for (const pair of segments[pairIdx].split(',')) {
      const eq = pair.indexOf('=');
      if (eq === -1) continue;
      const key = pair.slice(0, eq).trim();
      const val = pair.slice(eq + 1).trim();
      if (key) props[key] = val;
    }
    if (Object.keys(props).length > 0) return { base, props };
  }
  // Slash convention: everything before the last segment is the base, the last is the value.
  const parts = raw.split('/').map(s => s.trim()).filter(Boolean);
  if (parts.length >= 2) {
    return { base: parts.slice(0, -1).join(' / '), props: { [DEFAULT_VARIANT_PROP]: parts[parts.length - 1] } };
  }
  return { base: raw, props: { [DEFAULT_VARIANT_PROP]: raw || 'Default' } };
}

export interface SetMember { componentId: string; name: string }

/**
 * Build a component set from the masters the designer selected. Property values keep the
 * order the members were given in, and a member missing a property that its siblings have
 * gets that property's first value, so the set is always fully specified.
 */
export function inferComponentSet(id: string, members: SetMember[]): ComponentSet | null {
  if (members.length < 2) return null;

  const parsed = members.map(m => ({ ...m, ...parseVariantName(m.name) }));

  // Set name = the longest common base, else the first member's base.
  const bases = parsed.map(p => p.base).filter(Boolean);
  const name = bases.length ? commonPrefixName(bases) || bases[0] : 'Component';

  // Collect property names in first-seen order, and each one's values in first-seen order.
  const order: string[] = [];
  const values = new Map<string, string[]>();
  for (const p of parsed) {
    for (const [k, v] of Object.entries(p.props)) {
      if (!values.has(k)) { values.set(k, []); order.push(k); }
      const list = values.get(k)!;
      if (!list.includes(v)) list.push(v);
    }
  }

  const propertyDefs: ComponentPropertyDef[] = order.map((k, i) => ({
    id: `${id}-p${i}`,
    name: k,
    type: 'variant',
    values: values.get(k)!,
    defaultValue: values.get(k)![0],
  }));

  const variants: Record<string, Record<string, string>> = {};
  for (const p of parsed) {
    const row: Record<string, string> = {};
    for (const def of propertyDefs) {
      row[def.name] = p.props[def.name] ?? (def.defaultValue as string);
    }
    variants[p.componentId] = row;
  }

  return { id, name, propertyDefs, variants };
}

/** The set a component belongs to, if any. */
export function setForComponent(
  sets: Record<string, ComponentSet>,
  componentId: string,
): ComponentSet | null {
  for (const set of Object.values(sets)) {
    if (set.variants[componentId]) return set;
  }
  return null;
}

/**
 * The sibling component matching `current` with one property changed. Returns null when the
 * combination doesn't exist — a sparse set is legal, and the UI should say so rather than
 * swap to something arbitrary.
 */
export function matchVariant(
  set: ComponentSet,
  current: Record<string, string>,
  propName: string,
  value: string,
): string | null {
  const want = { ...current, [propName]: value };
  for (const [componentId, row] of Object.entries(set.variants)) {
    if (set.propertyDefs.every(d => row[d.name] === want[d.name])) return componentId;
  }
  return null;
}

/** Every value of `propName` that actually resolves, given the rest of `current`. */
export function reachableValues(
  set: ComponentSet,
  current: Record<string, string>,
  propName: string,
): string[] {
  const def = set.propertyDefs.find(d => d.name === propName);
  if (!def?.values) return [];
  return def.values.filter(v => matchVariant(set, current, propName, v) !== null);
}

/** Compose a member's display name from its variant values, Figma-style. */
export function variantLabel(set: ComponentSet, componentId: string): string {
  const row = set.variants[componentId];
  if (!row) return set.name;
  return set.propertyDefs.map(d => `${d.name}=${row[d.name]}`).join(', ');
}

// ── helpers ──────────────────────────────────────────────────────────────────

// Longest common leading run of whole words, so ["Button Primary","Button Ghost"] → "Button".
function commonPrefixName(names: string[]): string {
  const split = names.map(n => n.split(/\s+/));
  const out: string[] = [];
  for (let i = 0; i < split[0].length; i++) {
    const word = split[0][i];
    if (split.every(w => w[i] === word)) out.push(word);
    else break;
  }
  return out.join(' ');
}
