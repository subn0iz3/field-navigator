// Paging state for a directory listing, DOM-free. A sparse map of fetched
// windows keyed by offset, flattened in order for rendering. `listLength` (the
// total item count) comes from the newest response.

import type { ListPage, ListRow } from "./listModel";

export interface ListWindowState {
  listLength: number;
  windows: Map<number, ListRow[]>;
}

export function emptyListState(): ListWindowState {
  return { listLength: 0, windows: new Map() };
}

export function mergeWindow(state: ListWindowState, page: ListPage): ListWindowState {
  const windows = new Map(state.windows);
  windows.set(page.listOffset, page.rows);

  // Trust the newest listLength; a directory that shrank leaves stale windows
  // beyond its new end, which would otherwise render as phantom rows.
  for (const offset of [...windows.keys()]) {
    if (offset >= page.listLength && offset !== 0) windows.delete(offset);
  }

  return { listLength: page.listLength, windows };
}

export function renderedRows(state: ListWindowState): ListRow[] {
  return [...state.windows.keys()]
    .sort((a, b) => a - b)
    .flatMap((offset) => state.windows.get(offset)!);
}

/**
 * Swap in rows the controller pushed for a list already on screen.
 *
 * A pushed `<listContent>` carries whole replacement rows but no listLength or
 * listOffset, so it must not go through mergeWindow. Rows are matched by id;
 * ids not on screen are ignored (the push may be for another list).
 */
export function replaceRows(state: ListWindowState, rows: ListRow[]): ListWindowState {
  const byId = new Map(rows.filter((r) => r.attrs.id).map((r) => [r.attrs.id, r]));
  if (!byId.size) return state;

  let changed = false;
  const windows = new Map(state.windows);
  for (const [offset, window] of state.windows) {
    let windowChanged = false;
    const next = window.map((row) => {
      const replacement = row.attrs.id ? byId.get(row.attrs.id) : undefined;
      if (!replacement) return row;
      windowChanged = true;
      return replacement;
    });
    if (windowChanged) { windows.set(offset, next); changed = true; }
  }

  // The SAME object when nothing matched, as a cheap "changed?" test.
  return changed ? { listLength: state.listLength, windows } : state;
}

/** Offset of the next unfetched window, or null when the directory is exhausted. */
export function nextOffset(state: ListWindowState, pageSize: number): number | null {
  const have = renderedRows(state).length;
  if (have >= state.listLength) return null;
  const offsets = [...state.windows.keys()].sort((a, b) => a - b);
  const last = offsets.length ? offsets[offsets.length - 1] : -pageSize;
  const next = last + (state.windows.get(last)?.length ?? pageSize);
  return next < state.listLength ? next : null;
}
