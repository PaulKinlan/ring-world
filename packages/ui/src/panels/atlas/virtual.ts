// Pure sorting, filtering, counter formatting and virtual-window indexing for the atlas panel.
import type { AtlasEntry, FeatureKind } from '@arcward/core';

/** Baseline row height in pixels at `--aw-scale: 1` (13 px root overlay font). */
export const ATLAS_ROW_HEIGHT_PX = 50;
/** Extra rows mounted above and below the viewport to keep scrolling flicker-free. */
export const ATLAS_OVERSCAN_ROWS = 4;

export type AtlasKindFilter = 'all' | FeatureKind;

export interface VisibleRange {
  readonly start: number;
  readonly end: number;
  readonly totalHeightPx: number;
}

/**
 * Computes `[start, end)` indices to render inside a fixed-height scrollable container.
 * Always keeps the DOM node count O(viewportHeight / rowHeight + 2 * overscan), independent
 * of whether the atlas holds 10 or 100,000 entries.
 */
export function visibleRange(
  total: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  overscan = ATLAS_OVERSCAN_ROWS,
): VisibleRange {
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(rowHeight) || rowHeight <= 0) {
    return { start: 0, end: 0, totalHeightPx: 0 };
  }
  const safeTotal = Math.floor(total);
  if (safeTotal <= 0) {
    return { start: 0, end: 0, totalHeightPx: 0 };
  }
  const safeScroll = Math.max(0, Number.isFinite(scrollTop) ? scrollTop : 0);
  const safeViewport = Math.max(rowHeight, Number.isFinite(viewportHeight) ? viewportHeight : 0);
  const safeOverscan =
    Number.isFinite(overscan) && overscan >= 0 ? Math.floor(overscan) : ATLAS_OVERSCAN_ROWS;
  const firstVisible = Math.floor(safeScroll / rowHeight);
  const visibleCount = Math.ceil(safeViewport / rowHeight) + 1;
  const start = Math.max(0, Math.min(safeTotal, firstVisible - safeOverscan));
  const end = Math.max(start, Math.min(safeTotal, firstVisible + visibleCount + safeOverscan));
  return { start, end, totalHeightPx: safeTotal * rowHeight };
}

function finiteAtMs(entry: AtlasEntry | undefined): number {
  const v = entry?.atMs;
  return v !== undefined && Number.isFinite(v) ? v : Number.NEGATIVE_INFINITY;
}

/**
 * Returns `entries` ordered newest-first (descending `atMs`, breaking ties by reverse input
 * order so items appended with identical timestamps still appear newest-first).
 * Fast-paths already-descending (zero copy) and monotonically ascending (`O(n)` reverse)
 * arrays so 10,000-entry atlas updates stay well below the 1 ms `ui.update` budget.
 */
export function sortNewestFirst(entries: readonly AtlasEntry[]): readonly AtlasEntry[] {
  if (!Array.isArray(entries)) return [];
  const n = entries.length;
  if (n <= 1) return entries;
  let strictlyDecreasing = true;
  let nonDecreasing = true;
  let prev = finiteAtMs(entries[0]);
  for (let i = 1; i < n; i++) {
    const cur = finiteAtMs(entries[i]);
    if (cur >= prev) strictlyDecreasing = false;
    if (cur < prev) nonDecreasing = false;
    prev = cur;
    if (!strictlyDecreasing && !nonDecreasing) break;
  }
  if (strictlyDecreasing) return entries;
  if (nonDecreasing) {
    return [...entries].reverse();
  }
  const indexed = new Array<number>(n);
  for (let i = 0; i < n; i++) indexed[i] = i;
  indexed.sort((a, b) => {
    const ta = finiteAtMs(entries[a]);
    const tb = finiteAtMs(entries[b]);
    if (tb !== ta) return tb > ta ? 1 : -1;
    return b - a;
  });
  const out: AtlasEntry[] = [];
  for (let i = 0; i < n; i++) {
    const item = entries[indexed[i] as number];
    if (item) out.push(item);
  }
  return out;
}

/** Filters an already-sorted atlas list to one `FeatureKind`, returning the input unchanged for `'all'`. */
export function filterByKind(
  sorted: readonly AtlasEntry[],
  kind: AtlasKindFilter,
): readonly AtlasEntry[] {
  if (!Array.isArray(sorted)) return [];
  if (kind === 'all') return sorted;
  const out: AtlasEntry[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const e = sorted[i];
    if (e && e.kind === kind) out.push(e);
  }
  return out;
}

/** Formats a non-negative integer count with comma grouping (avoids eager ICU init). */
export function formatCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  const s = String(Math.floor(value));
  if (s.length <= 3 || s.includes('e') || s.includes('E')) return s;
  const first = s.length % 3 || 3;
  let out = s.slice(0, first);
  for (let i = first; i < s.length; i += 3) out += `,${s.slice(i, i + 3)}`;
  return out;
}

/** Formats the "sectors visited" summary, pairing with ring total when available (design 20). */
export function formatSectorsCounter(sectorsVisited: number, totalSectors?: number): string {
  const visited = formatCount(sectorsVisited);
  if (totalSectors !== undefined && Number.isFinite(totalSectors) && totalSectors > 0) {
    return `${visited} / ${formatCount(totalSectors)}`;
  }
  return visited;
}
