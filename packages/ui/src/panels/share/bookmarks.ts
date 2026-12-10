// Pure storage and export helpers for personal vista bookmarks in `share` (#301).
// Never hardcodes ring class names (`packages/ui/AGENTS.md`: classes are an open set).
import { formatAddress } from '@arcward/address';
import { formatDayClock } from '../../format.ts';
import type { UiState } from '../../types.ts';

/** `localStorage` key storing the explorer's personal saved vistas across rings. */
export const BOOKMARKS_STORAGE_KEY = 'arcward.vista-bookmarks.v1';

/** Maximum number of saved vistas kept in browser storage. */
export const MAX_BOOKMARKS = 24;
/** Upper bound on raw stored JSON length before parsing. */
const MAX_BOOKMARKS_STORAGE_BYTES = 64 * 1024;

export interface VistaBookmark {
  readonly id: string;
  readonly label: string;
  /** Canonical relative `/r/...` or `/w/...` world path from `@arcward/address`. */
  readonly path: string;
  readonly ring: string;
  readonly ringClass: string;
  readonly sector?: string;
  readonly t?: number;
  readonly savedAt: number;
}

export type BookmarkStorage = Pick<Storage, 'getItem' | 'setItem'>;

function sliceSafe(s: string, max: number): string {
  if (s.length <= max) return s;
  const end =
    max > 0 && s.charCodeAt(max - 1) >= 0xd800 && s.charCodeAt(max - 1) <= 0xdbff ? max - 1 : max;
  return s.slice(0, end);
}

function isSafeBookmarkPath(path: string): boolean {
  if (!path.startsWith('/r/') && !path.startsWith('/w/')) return false;
  for (let i = 0; i < path.length; i++) {
    const code = path.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f || code === 0x28 || code === 0x29) return false;
  }
  return true;
}

function isBookmark(v: unknown): v is VistaBookmark {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  if (
    !Object.hasOwn(o, 'id') ||
    !Object.hasOwn(o, 'label') ||
    !Object.hasOwn(o, 'path') ||
    !Object.hasOwn(o, 'ring') ||
    !Object.hasOwn(o, 'ringClass') ||
    !Object.hasOwn(o, 'savedAt')
  ) {
    return false;
  }
  if (Object.hasOwn(o, 'sector') && o.sector !== undefined && typeof o.sector !== 'string') {
    return false;
  }
  if (
    Object.hasOwn(o, 't') &&
    o.t !== undefined &&
    (typeof o.t !== 'number' || !Number.isFinite(o.t))
  ) {
    return false;
  }
  return (
    typeof o.id === 'string' &&
    o.id.length > 0 &&
    typeof o.label === 'string' &&
    o.label.length > 0 &&
    typeof o.path === 'string' &&
    isSafeBookmarkPath(o.path) &&
    typeof o.ring === 'string' &&
    typeof o.ringClass === 'string' &&
    typeof o.savedAt === 'number' &&
    Number.isFinite(o.savedAt)
  );
}

/** Reads and validates saved vistas from storage; returns `[]` if missing or malformed. */
export function loadBookmarks(storage: BookmarkStorage | null | undefined): VistaBookmark[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(BOOKMARKS_STORAGE_KEY);
    if (!raw || raw.length > MAX_BOOKMARKS_STORAGE_BYTES) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: VistaBookmark[] = [];
    for (const item of parsed) {
      if (isBookmark(item)) out.push(item);
      if (out.length >= MAX_BOOKMARKS) break;
    }
    return out;
  } catch {
    return [];
  }
}

/** Persists saved vistas to storage, ignoring storage quota or privacy-mode failures. */
export function saveBookmarks(
  storage: BookmarkStorage | null | undefined,
  bookmarks: readonly VistaBookmark[],
): boolean {
  if (!storage || !Array.isArray(bookmarks)) return false;
  try {
    storage.setItem(BOOKMARKS_STORAGE_KEY, JSON.stringify(bookmarks.slice(0, MAX_BOOKMARKS)));
    return true;
  } catch {
    return false;
  }
}

/** Builds a new bookmark entry for the active view state and optional custom label. */
export function createBookmark(
  state: Pick<UiState, 'ring' | 'address' | 'dayFraction'>,
  customLabel?: string,
  now = Date.now(),
): VistaBookmark {
  const safeNow = Number.isFinite(now) ? now : Date.now();
  const path = formatAddress(state.address);
  const trimmed = typeof customLabel === 'string' ? customLabel.trim() : '';
  const defaultLabel = state.address.sector
    ? `${state.ring.name} · ${state.address.sector}`
    : `${state.ring.name} · ${formatDayClock(state.dayFraction)}`;
  const entry: VistaBookmark = {
    id: `${Math.trunc(safeNow).toString(36)}-${Math.abs(hashPath(path)).toString(36)}`,
    label: trimmed.length > 0 ? sliceSafe(trimmed, 64) : defaultLabel,
    path,
    ring: state.ring.name,
    ringClass: state.ring.ringClass,
    savedAt: safeNow,
    ...(state.address.sector !== undefined ? { sector: state.address.sector } : {}),
    ...(state.address.t !== undefined && Number.isFinite(state.address.t)
      ? { t: state.address.t }
      : {}),
  };
  return entry;
}

function hashPath(path: string): number {
  let h = 2166136261;
  for (let i = 0; i < path.length; i++) {
    h ^= path.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function safeBookmarkUrl(origin: string, path: string): string {
  try {
    const u = new URL(path, origin);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return path;
    return u.href;
  } catch {
    return path;
  }
}

/** Prepends `entry`, deduplicating any existing bookmark for the exact same canonical path. */
export function upsertBookmark(
  list: readonly VistaBookmark[],
  entry: VistaBookmark,
  max = MAX_BOOKMARKS,
): VistaBookmark[] {
  if (!Number.isFinite(max) || max <= 0) return [];
  const safeList = Array.isArray(list) ? list : [];
  const rest = safeList.filter((b) => b && b.path !== entry.path);
  return [entry, ...rest].slice(0, Math.floor(max));
}

/** Removes the bookmark matching `id`. */
export function removeBookmark(list: readonly VistaBookmark[], id: string): VistaBookmark[] {
  if (!Array.isArray(list)) return [];
  return list.filter((b) => b && b.id !== id);
}

function escapeMarkdownHref(href: string): string {
  return href
    .replace(/[\r\n\t]+/g, '')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\s/g, '%20');
}

/** Formats all saved vistas as a paste-ready Markdown link list for comparing rings. */
export function formatBookmarksMarkdown(
  origin: string,
  bookmarks: readonly VistaBookmark[],
): string {
  if (!Array.isArray(bookmarks)) return '';
  return bookmarks
    .map((b) => {
      const href = escapeMarkdownHref(safeBookmarkUrl(origin, b.path));
      const cleaned = b.label
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/[[\]]/g, '')
        .trim();
      const safeLabel = cleaned || b.ring || b.path;
      return `- [${safeLabel}](${href})`;
    })
    .join('\n');
}

/** Formats all saved vistas as a JSON array with absolute URLs. */
export function formatBookmarksJson(origin: string, bookmarks: readonly VistaBookmark[]): string {
  const safeList = Array.isArray(bookmarks) ? bookmarks : [];
  return JSON.stringify(
    safeList.map((b) => ({
      label: b.label,
      ring: b.ring,
      ringClass: b.ringClass,
      ...(b.sector !== undefined ? { sector: b.sector } : {}),
      url: safeBookmarkUrl(origin, b.path),
      savedAt: b.savedAt,
    })),
    null,
    2,
  );
}
