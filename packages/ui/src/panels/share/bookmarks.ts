// Pure storage and export helpers for personal vista bookmarks in `share` (#301).
// Never hardcodes ring class names (`packages/ui/AGENTS.md`: classes are an open set).
import { formatAddress } from '@arcward/address';
import { formatDayClock } from '../../format.ts';
import type { UiState } from '../../types.ts';

/** `localStorage` key storing the explorer's personal saved vistas across rings. */
export const BOOKMARKS_STORAGE_KEY = 'arcward.vista-bookmarks.v1';

/** Maximum number of saved vistas kept in browser storage. */
export const MAX_BOOKMARKS = 24;
/** Maximum accepted canonical bookmark path length. */
export const MAX_BOOKMARK_PATH_LEN = 2048;
/** Maximum length of a bookmark label. */
export const MAX_BOOKMARK_LABEL_LEN = 64;
/** Maximum length of a bookmark id. */
export const MAX_BOOKMARK_ID_LEN = 96;
/** Maximum length of a ring name, ring class, or sector stored on a bookmark. */
export const MAX_BOOKMARK_META_LEN = 128;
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

function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function stripControlChars(s: string, maxLen: number): string {
  let out = '';
  let prevSpace = true;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) {
      if (!prevSpace) {
        out += ' ';
        prevSpace = true;
      }
      continue;
    }
    out += s[i];
    prevSpace = false;
  }
  return sliceSafe(out.trim(), maxLen);
}

function isSafeBookmarkPath(path: string): boolean {
  if (path.length === 0 || path.length > MAX_BOOKMARK_PATH_LEN) return false;
  if (!path.startsWith('/r/') && !path.startsWith('/w/')) return false;
  for (let i = 0; i < path.length; i++) {
    const code = path.charCodeAt(i);
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x28 || code === 0x29) {
      return false;
    }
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
  if (
    Object.hasOwn(o, 'sector') &&
    o.sector !== undefined &&
    (typeof o.sector !== 'string' ||
      o.sector.length > MAX_BOOKMARK_META_LEN ||
      hasControlChars(o.sector))
  ) {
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
    o.id.length <= MAX_BOOKMARK_ID_LEN &&
    !hasControlChars(o.id) &&
    typeof o.label === 'string' &&
    o.label.length > 0 &&
    o.label.length <= MAX_BOOKMARK_LABEL_LEN &&
    !hasControlChars(o.label) &&
    typeof o.path === 'string' &&
    isSafeBookmarkPath(o.path) &&
    typeof o.ring === 'string' &&
    o.ring.length <= MAX_BOOKMARK_META_LEN &&
    !hasControlChars(o.ring) &&
    typeof o.ringClass === 'string' &&
    o.ringClass.length <= MAX_BOOKMARK_META_LEN &&
    !hasControlChars(o.ringClass) &&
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
    const valid = bookmarks.filter(isBookmark).slice(0, MAX_BOOKMARKS);
    const json = JSON.stringify(valid);
    if (json.length > MAX_BOOKMARKS_STORAGE_BYTES) return false;
    storage.setItem(BOOKMARKS_STORAGE_KEY, json);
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
  const safeRingName =
    typeof state?.ring?.name === 'string'
      ? stripControlChars(state.ring.name, MAX_BOOKMARK_META_LEN)
      : '';
  const safeRingClass =
    typeof state?.ring?.ringClass === 'string'
      ? stripControlChars(state.ring.ringClass, MAX_BOOKMARK_META_LEN)
      : '';
  const safeSector =
    typeof state?.address?.sector === 'string'
      ? stripControlChars(state.address.sector, MAX_BOOKMARK_META_LEN)
      : '';
  const path =
    state?.address && typeof state.address === 'object' ? formatAddress(state.address) : '/r/';
  const trimmed =
    typeof customLabel === 'string' ? stripControlChars(customLabel, MAX_BOOKMARK_LABEL_LEN) : '';
  const ringLabel = safeRingName || 'arcward';
  const defaultLabel = sliceSafe(
    safeSector.length > 0
      ? `${ringLabel} · ${safeSector}`
      : `${ringLabel} · ${formatDayClock(state?.dayFraction ?? 0)}`,
    MAX_BOOKMARK_LABEL_LEN,
  );
  const entry: VistaBookmark = {
    id: `${Math.trunc(safeNow).toString(36)}-${Math.abs(hashPath(path)).toString(36)}`,
    label: trimmed.length > 0 ? trimmed : defaultLabel,
    path,
    ring: safeRingName,
    ringClass: safeRingClass,
    savedAt: safeNow,
    ...(safeSector.length > 0 ? { sector: safeSector } : {}),
    ...(typeof state?.address?.t === 'number' && Number.isFinite(state.address.t)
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

function stripHrefControlChars(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += s[i];
  }
  return out;
}

function safeBookmarkUrl(origin: string, path: string): string {
  const cleanPath = stripHrefControlChars(path);
  try {
    const u = new URL(cleanPath, origin);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return cleanPath;
    return u.href;
  } catch {
    return cleanPath;
  }
}

/** Prepends `entry`, deduplicating any existing bookmark for the exact same canonical path. */
export function upsertBookmark(
  list: readonly VistaBookmark[],
  entry: VistaBookmark,
  max = MAX_BOOKMARKS,
): VistaBookmark[] {
  if (!Number.isFinite(max) || max <= 0) return [];
  const cap = Math.floor(max);
  const safeList = Array.isArray(list)
    ? list.filter((b) => Boolean(b && typeof b === 'object'))
    : [];
  if (
    !entry ||
    typeof entry !== 'object' ||
    Array.isArray(entry) ||
    typeof entry.path !== 'string'
  ) {
    return safeList.slice(0, cap);
  }
  const rest = safeList.filter((b) => b.path !== entry.path);
  return [entry, ...rest].slice(0, cap);
}

/** Removes the bookmark matching `id`. */
export function removeBookmark(list: readonly VistaBookmark[], id: string): VistaBookmark[] {
  if (!Array.isArray(list)) return [];
  if (typeof id !== 'string') return list.filter((b) => Boolean(b && typeof b === 'object'));
  return list.filter((b) => Boolean(b && typeof b === 'object' && b.id !== id));
}

function escapeMarkdownHref(href: string): string {
  let out = '';
  for (let i = 0; i < href.length; i++) {
    const code = href.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    if (code === 0x28) out += '%28';
    else if (code === 0x29) out += '%29';
    else if (code === 0x20) out += '%20';
    else out += href[i];
  }
  return out;
}

/** Formats all saved vistas as a paste-ready Markdown link list for comparing rings. */
export function formatBookmarksMarkdown(
  origin: string,
  bookmarks: readonly VistaBookmark[],
): string {
  if (!Array.isArray(bookmarks)) return '';
  const lines: string[] = [];
  for (const b of bookmarks) {
    if (!b || typeof b !== 'object' || Array.isArray(b) || typeof b.path !== 'string') continue;
    const href = escapeMarkdownHref(safeBookmarkUrl(origin, b.path));
    const rawLabel = typeof b.label === 'string' ? b.label : '';
    const cleaned = stripControlChars(rawLabel, MAX_BOOKMARK_LABEL_LEN * 2)
      .replace(/[[\]]/g, '')
      .trim();
    const rawRing =
      typeof b.ring === 'string' ? stripControlChars(b.ring, MAX_BOOKMARK_META_LEN) : '';
    const safeLabel = cleaned || rawRing || escapeMarkdownHref(b.path);
    lines.push(`- [${safeLabel}](${href})`);
  }
  return lines.join('\n');
}

/** Formats all saved vistas as a JSON array with absolute URLs. */
export function formatBookmarksJson(origin: string, bookmarks: readonly VistaBookmark[]): string {
  const safeList = Array.isArray(bookmarks)
    ? bookmarks.filter((b): b is VistaBookmark =>
        Boolean(b && typeof b === 'object' && !Array.isArray(b) && typeof b.path === 'string'),
      )
    : [];
  return JSON.stringify(
    safeList.map((b) => ({
      label: typeof b.label === 'string' ? b.label : '',
      ring: typeof b.ring === 'string' ? b.ring : '',
      ringClass: typeof b.ringClass === 'string' ? b.ringClass : '',
      ...(typeof b.sector === 'string' ? { sector: b.sector } : {}),
      url: safeBookmarkUrl(origin, b.path),
      savedAt: typeof b.savedAt === 'number' && Number.isFinite(b.savedAt) ? b.savedAt : 0,
    })),
    null,
    2,
  );
}
