// The product map editor's outline: rows in reading order, each with a depth
// (0 theme, 1 area, 2 sub-area). Pure, so tests can run it.

/** One node as the editor saves it. */
export type MapNodeInput = { id: string; parentId: string | null; name: string; position: number };

/** One outline row. depth 0 is a theme, 1 an area, 2 a sub-area. count is the requests placed on this node itself. */
export type EditorRow = { id: string; name: string; count: number; depth: number };

export const MAX_DEPTH = 2;

/** The end (exclusive) of the row at i and everything under it. */
export function subtreeEnd(rows: EditorRow[], i: number): number {
  let j = i + 1;
  while (j < rows.length && rows[j]!.depth > rows[i]!.depth) j++;
  return j;
}

/** Parent ids from depths, in outline order. */
export function flatten(rows: EditorRow[]): MapNodeInput[] {
  const stack: string[] = [];
  return rows.map((r, pos) => {
    stack.length = r.depth;
    const parentId = r.depth ? stack[r.depth - 1] ?? null : null;
    stack[r.depth] = r.id;
    return { id: r.id, parentId, name: r.name, position: pos };
  });
}

/** Shift a block's depth by d; null when it would leave 0..MAX_DEPTH. */
function shift(block: EditorRow[], d: number): EditorRow[] | null {
  const out = block.map((r) => ({ ...r, depth: r.depth + d }));
  return out.every((r) => r.depth >= 0 && r.depth <= MAX_DEPTH) ? out : null;
}

/** Indent a row (and what sits under it) under the row above. */
export function indentRows(rows: EditorRow[], id: string): EditorRow[] | null {
  const i = rows.findIndex((r) => r.id === id);
  if (i <= 0) return null;
  const r = rows[i]!;
  if (r.depth + 1 > rows[i - 1]!.depth + 1) return null;
  const end = subtreeEnd(rows, i);
  const moved = shift(rows.slice(i, end), 1);
  return moved ? [...rows.slice(0, i), ...moved, ...rows.slice(end)] : null;
}

/** Outdent a row (and what sits under it). The siblings below it become its children. */
export function outdentRows(rows: EditorRow[], id: string): EditorRow[] | null {
  const i = rows.findIndex((r) => r.id === id);
  if (i < 0 || rows[i]!.depth === 0) return null;
  const end = subtreeEnd(rows, i);
  const moved = shift(rows.slice(i, end), -1)!;
  const next = [...rows.slice(0, i), ...moved, ...rows.slice(end)];
  // Siblings below now sit one level under it; keep them within the limit.
  const end2 = subtreeEnd(next, i);
  return next.slice(i, end2).every((x) => x.depth <= MAX_DEPTH) ? next : null;
}

/** Move a row (with what sits under it) past its neighbour; at the edge it crosses into the next parent. */
export function moveRows(rows: EditorRow[], id: string, dir: -1 | 1): EditorRow[] | null {
  const i = rows.findIndex((r) => r.id === id);
  if (i < 0) return null;
  const d = rows[i]!.depth;
  const end = subtreeEnd(rows, i);
  const block = rows.slice(i, end);
  const rest = [...rows.slice(0, i), ...rows.slice(end)];
  if (dir < 0) {
    // The nearest row above at depth ≤ d.
    let k = i - 1;
    while (k >= 0 && rows[k]!.depth > d) k--;
    if (k < 0) return null;
    if (rows[k]!.depth === d) return [...rest.slice(0, k), ...block, ...rest.slice(k)];
    // No sibling above: become the last child of the parent's previous sibling.
    let p = k - 1;
    while (p >= 0 && rows[p]!.depth > rows[k]!.depth) p--;
    if (p < 0 || rows[p]!.depth !== rows[k]!.depth) return null;
    return [...rest.slice(0, k), ...block, ...rest.slice(k)];
  }
  if (end >= rows.length) return null;
  const nxt = rows[end]!;
  if (nxt.depth === d) {
    const nEnd = subtreeEnd(rows, end) - block.length;
    return [...rest.slice(0, nEnd), ...block, ...rest.slice(nEnd)];
  }
  // No sibling below (the next row is a parent's sibling): become its first child.
  if (nxt.depth !== d - 1) return null;
  const at = end - block.length + 1;
  return [...rest.slice(0, at), ...block, ...rest.slice(at)];
}

/** Drop `dragId` (with what sits under it) before `overId`, at that row's level; dropped on a row above its own level, it becomes that row's first child. */
export function dropRows(rows: EditorRow[], dragId: string, overId: string): EditorRow[] | null {
  const i = rows.findIndex((r) => r.id === dragId);
  if (i < 0 || dragId === overId) return null;
  const end = subtreeEnd(rows, i);
  if (rows.slice(i, end).some((r) => r.id === overId)) return null;
  const rest = [...rows.slice(0, i), ...rows.slice(end)];
  const o = rest.findIndex((r) => r.id === overId);
  if (o < 0) return null;
  const over = rest[o]!;
  const d = rows[i]!.depth;
  const into = d > over.depth;
  const block = shift(rows.slice(i, end), (into ? over.depth + 1 : over.depth) - d);
  if (!block) return null;
  const at = into ? o + 1 : o;
  return [...rest.slice(0, at), ...block, ...rest.slice(at)];
}
