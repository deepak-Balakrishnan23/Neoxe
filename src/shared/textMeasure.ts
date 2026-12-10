import type { Shape } from './types';

// ── Injected text measurement ─────────────────────────────────────────────────
// Measuring text needs a canvas, which the pure shared modules must not import — they have
// to stay runnable in Node for their unit tests. The renderer registers a measurer once at
// startup (see renderer/ipc/api.ts); until it does, callers get null and fall back to the
// shape's declared box, which is the old behaviour.

export interface TextBox { width: number; height: number }
export type TextMeasurer = (shape: Shape) => TextBox;

let _measure: TextMeasurer | null = null;

export function setTextMeasurer(fn: TextMeasurer | null): void {
  _measure = fn;
}

/** The box a text shape needs for its current content, style and sizing mode. */
export function measureText(shape: Shape): TextBox | null {
  return _measure ? _measure(shape) : null;
}

/**
 * The height a text shape needs when the layout gives it `width`. A shape set to FILL wraps
 * to whatever width it is handed, regardless of the auto-width flag it was authored with —
 * that is what "fill" means for text.
 */
export function measureTextHeightAt(shape: Shape, width: number): number | null {
  if (!_measure) return null;
  return _measure({
    ...shape,
    width,
    textAutoWidth: shape.widthMode === 'fill' ? false : shape.textAutoWidth,
  }).height;
}
