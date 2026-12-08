// Pure sorting, filtering, counter formatting and virtual-window indexing for the atlas panel.
import type { AtlasEntry, FeatureKind } from './contract-mirror.ts';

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
  if (total <= 0 || !(rowHeight > 0)) {
    return { start: 0, end: 0, totalHeightPx: 0 };
  }
  const safeScroll = Math.max(0, Number.isFinite(scrollTop) ? scrollTop : 0);
  const safeViewport = Math.max(rowHeight, Number.isFinite(viewportHeight) ? viewportHeight : 0);
  const firstVisible = Math.floor(safeScroll / rowHeight);
  const visibleCount = Math.ceil(safeViewport / rowHeight) + 1;
  const start = Math.max(0, Math.min(total, firstVisible - overscan));
  const end = Math.max(start, Math.min(total, firstVisible + visibleCount + overscan));
  return { start, end, totalHeightPx: total * rowHeight };
}

/**
 * Returns `entries` ordered newest-first (descending `atMs`, breaking ties by reverse input
 * order so items appended with identical timestamps still appear newest-first).
 * Fast-paths already-descending (zero copy) and monotonically ascending (`O(n)` reverse)
 * arrays so 10,000-entry atlas updates stay well below the 1 ms `ui.update` budget.
 */
export function sortNewestFirst(entries: readonly AtlasEntry[]): readonly AtlasEntry[] {
  const n = entries.length;
  if (n <= 1) return entries;
  let nonIncreasing = true;
  let nonDecreasing = true;
  for (let i = 1; i < n; i++) {
    const prev = entries[i - 1]?.atMs ?? 0;
    const cur = entries[i]?.atMs ?? 0;
    if (cur > prev) nonIncreasing = false;
    else if (cur < prev) nonDecreasing = false;
    if (!nonIncreasing && !nonDecreasing) break;
  }
  if (nonIncreasing) return entries;
  if (nonDecreasing) {
    return [...entries].reverse();
  }
  const indexed = new Array<number>(n);
  for (let i = 0; i < n; i++) indexed[i] = i;
  indexed.sort((a, b) => {
    const dt = (entries[b]?.atMs ?? 0) - (entries[a]?.atMs ?? 0);
    return dt !== 0 ? dt : b - a;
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
  if (s.length <= 3) return s;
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
