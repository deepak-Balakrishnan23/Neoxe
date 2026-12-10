/**
 * Node ids. Client code mints ids up front (grouping, boolean ops, pasting) so it can select
 * the result it just asked for without searching the returned document for it.
 */
export function genId(): string {
  return Math.random().toString(36).slice(2, 10);
}
