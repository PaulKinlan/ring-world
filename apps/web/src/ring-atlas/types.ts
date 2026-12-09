// Pure data model, Featured Worlds Gallery, personal bookmark storage (`arcward.atlas.v1`),
// JSON import/export validation, and collision-free `Alt+Shift+Z` guards for `?flags=ring-atlas`.

/** Canonical query flag enabling the Arcward World Atlas & Bookmark Warp Launcher. */
export const RING_ATLAS_FLAG = 'ring-atlas';

/** `localStorage` key storing personal waypoint bookmarks (`<= 50` entries). */
export const RING_ATLAS_STORAGE_KEY = 'arcward.atlas.v1';

/** Maximum number of retained personal waypoint bookmarks. */
export const RING_ATLAS_MAX_BOOKMARKS = 50;

/** Collision-free keyboard shortcut (`Alt+Shift+Z`) toggling the World Atlas dialog. */
export const RING_ATLAS_TOGGLE_KEY = 'KeyZ';

/** CustomEvent dispatched on `document` whenever Atlas open state or bookmark count changes. */
export const RING_ATLAS_STATUS_EVENT = 'arcward:ring-atlas-status';

const MAX_LABEL_CHARS = 64;
const RING_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export type AtlasPathKind = '/r' | '/w';

export interface FeaturedWorldEntry {
  readonly id: string;
  readonly title: string;
  readonly badge: string;
  readonly description: string;
  readonly url: string;
}

export interface RingAtlasBookmark {
  readonly id: string;
  readonly ringKey: string;
  readonly pathKind: AtlasPathKind;
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly label: string;
  readonly createdAt: number;
}

export interface RingAtlasStatus {
  readonly active: boolean;
  readonly open: boolean;
  readonly ringKey: string;
  readonly pathKind: AtlasPathKind;
  readonly bookmarkCount: number;
}

export type BookmarkImportResult =
  | { readonly ok: true; readonly bookmarks: RingAtlasBookmark[]; readonly added: number }
  | { readonly ok: false; readonly error: string };

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += raw[i];
    else if (code === 0x09 || code === 0x0a || code === 0x0d) out += ' ';
  }
  return out.trim();
}

/** Sanitizes a ring slug to safe lowercase `[a-z0-9-]` (defaults to `'amber-hollow'`). */
export function sanitizeRingSlug(raw: unknown, fallback = 'amber-hollow'): string {
  if (typeof raw !== 'string') return fallback;
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return RING_SLUG_RE.test(normalized) ? normalized : fallback;
}

/** Detects whether a pathname targets `/w/...` (shared world) or `/r/...` (untouched ring). */
export function detectAtlasPathKind(pathname: string | null | undefined): AtlasPathKind {
  if (typeof pathname === 'string' && (pathname === '/w' || pathname.startsWith('/w/'))) {
    return '/w';
  }
  return '/r';
}

/** Validates that a launch URL is a safe relative in-app path (rejecting protocol-relative `//` or external origins). */
export function isSafeRelativeAtlasUrl(url: unknown): url is string {
  return typeof url === 'string' && url.startsWith('/') && !url.startsWith('//');
}

/**
 * Builds the 6 curated Featured Worlds Gallery entries, dynamically binding the Living Explore
 * and Shared Multiplayer `/w/` entries to the player's current ring slug.
 */
export function buildFeaturedWorlds(currentRingName?: string | null): FeaturedWorldEntry[] {
  const ring = sanitizeRingSlug(currentRingName, 'amber-hollow');
  return [
    {
      id: 'classic-dawn',
      title: 'Classic Ringworld — Dawn Overlook',
      badge: 'Ringworld',
      description: 'Canonical open ringworld in golden morning sunlight.',
      url: '/r/amber-hollow?t=0.38',
    },
    {
      id: 'oneill-continuous',
      title: "O'Neill Island Three (Continuous)",
      badge: 'Cylinder · Option A',
      description: '32 km × 6.4 km enclosed hollow cylinder with continuous inner terrain.',
      url: '/r/island-three?flags=oneill-cylinder&preset=island-three&ends=caps&bands=1&gen=oneill-habitat-v1',
    },
    {
      id: 'oneill-banded',
      title: "O'Neill Island Three (Banded 3+3 Windows)",
      badge: 'Cylinder · Option B',
      description: 'Three alternating 60° land valleys and 60° sunlit window strips.',
      url: '/r/island-three?flags=oneill-cylinder&preset=island-three-banded&ends=caps&bands=6&gen=oneill-banded-v1',
    },
    {
      id: 'rama-hollow',
      title: 'Rama Hollow Cylinder',
      badge: 'Cylinder · 50 km',
      description: '50 km × 16 km monumental hollow cylinder with axial zero-g skylight.',
      url: '/r/rama-habitat?flags=oneill-cylinder&preset=rama&ends=caps&bands=1&gen=oneill-habitat-v1',
    },
    {
      id: 'living-explore',
      title: 'Living Explore Flagship',
      badge: 'Curated Bundle',
      description:
        'Full curated living-world experience with weather, wildlife, audio & exploration tools.',
      url: `/r/${ring}?flags=living-explore`,
    },
    {
      id: 'shared-multiplayer',
      title: 'Shared Multiplayer World (/w/)',
      badge: 'Shared /w/',
      description: `Switch ${ring} into shared multiplayer mode with live presence, avatars & shared edits.`,
      url: `/w/${ring}?flags=live-presence,explorer-avatars,shared-edits`,
    },
  ];
}

function roundCoord(value: unknown, decimals = 2): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const scale = 10 ** decimals;
  const rounded = Math.round(value * scale) / scale;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Validates and normalizes one raw bookmark record, returning `null` if malformed. */
export function sanitizeBookmark(raw: unknown): RingAtlasBookmark | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? stripControlChars(r.id).slice(0, 64) : '';
  if (!id) return null;
  const ringKey = sanitizeRingSlug(r.ringKey, '');
  if (!ringKey) return null;
  const pathKind: AtlasPathKind = r.pathKind === '/w' ? '/w' : '/r';
  const s = roundCoord(r.s, 2);
  const u = roundCoord(r.u, 2);
  const h = roundCoord(r.h, 2);
  const yaw = roundCoord(r.yaw, 3);
  const pitch = roundCoord(r.pitch, 3);
  if (s === null || u === null || h === null || yaw === null || pitch === null) return null;

  const rawLabel = typeof r.label === 'string' ? stripControlChars(r.label) : '';
  const label = (rawLabel || `${ringKey} (${Math.round(s)}m)`).slice(0, MAX_LABEL_CHARS);
  const createdAt =
    typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) && r.createdAt >= 0
      ? Math.floor(r.createdAt)
      : 0;

  return { id, ringKey, pathKind, s, u, h, yaw, pitch, label, createdAt };
}

/** Builds a clean shareable relative (or origin-prefixed) URL for a saved waypoint bookmark. */
export function buildBookmarkShareUrl(bookmark: RingAtlasBookmark, origin?: string): string {
  const ring = sanitizeRingSlug(bookmark.ringKey);
  const prefix = bookmark.pathKind === '/w' ? '/w' : '/r';
  const qs = new URLSearchParams();
  if (bookmark.pathKind === '/w') {
    qs.set('flags', 'live-presence,explorer-avatars,shared-edits');
  }
  qs.set('s', String(roundCoord(bookmark.s, 2) ?? 0));
  qs.set('u', String(roundCoord(bookmark.u, 2) ?? 0));
  qs.set('h', String(roundCoord(bookmark.h, 2) ?? 0));
  qs.set('yaw', String(roundCoord(bookmark.yaw, 3) ?? 0));
  qs.set('pitch', String(roundCoord(bookmark.pitch, 3) ?? 0));
  const rel = `${prefix}/${ring}?${qs.toString()}`;
  if (typeof origin === 'string' && origin.trim().length > 0 && origin !== 'null') {
    return `${origin.trim().replace(/\/+$/, '')}${rel}`;
  }
  return rel;
}

/** Deduplicates, sanitizes, and caps a bookmark list to `RING_ATLAS_MAX_BOOKMARKS` (`50`). */
export function normalizeBookmarkList(raw: unknown): RingAtlasBookmark[] {
  if (!Array.isArray(raw)) return [];
  const out: RingAtlasBookmark[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const clean = sanitizeBookmark(raw[i]);
    if (!clean || seen.has(clean.id)) continue;
    seen.add(clean.id);
    out.push(clean);
    if (out.length >= RING_ATLAS_MAX_BOOKMARKS) break;
  }
  return out;
}

/** Reads stored bookmarks safely from `localStorage` (`arcward.atlas.v1`). */
export function readStoredBookmarks(
  storage?: Pick<Storage, 'getItem'> | null,
): RingAtlasBookmark[] {
  let target = storage;
  if (target === undefined) {
    try {
      target = typeof window !== 'undefined' ? window.localStorage : null;
    } catch {
      target = null;
    }
  }
  if (!target || typeof target.getItem !== 'function') return [];
  try {
    const raw = target.getItem(RING_ATLAS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return normalizeBookmarkList(parsed);
    if (
      parsed &&
      typeof parsed === 'object' &&
      Array.isArray((parsed as { bookmarks?: unknown }).bookmarks)
    ) {
      return normalizeBookmarkList((parsed as { bookmarks: unknown[] }).bookmarks);
    }
    return [];
  } catch {
    return [];
  }
}

/** Persists sanitized bookmarks safely to `localStorage` (`arcward.atlas.v1`). */
export function writeStoredBookmarks(
  bookmarks: readonly RingAtlasBookmark[],
  storage?: Pick<Storage, 'setItem'> | null,
): boolean {
  let target = storage;
  if (target === undefined) {
    try {
      target = typeof window !== 'undefined' ? window.localStorage : null;
    } catch {
      target = null;
    }
  }
  if (!target || typeof target.setItem !== 'function') return false;
  try {
    const clean = normalizeBookmarkList(bookmarks);
    target.setItem(RING_ATLAS_STORAGE_KEY, JSON.stringify({ v: 1, bookmarks: clean }));
    return true;
  } catch {
    return false;
  }
}

/** Serializes bookmarks into a portable versioned JSON string. */
export function exportBookmarksJson(bookmarks: readonly RingAtlasBookmark[]): string {
  return JSON.stringify({ v: 1, bookmarks: normalizeBookmarkList(bookmarks) }, null, 2);
}

/**
 * Validates and merges imported JSON bookmarks (either `{ v: 1, bookmarks: [...] }` or `[...]`)
 * onto `existing`, strictly bounded to `RING_ATLAS_MAX_BOOKMARKS` (`50`).
 */
export function importBookmarksJson(
  rawJson: string,
  existing: readonly RingAtlasBookmark[] = [],
): BookmarkImportResult {
  if (typeof rawJson !== 'string' || rawJson.trim().length === 0) {
    return { ok: false, error: 'Paste exported Atlas JSON to import.' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: 'Invalid JSON syntax.' };
  }

  let candidateList: unknown;
  if (Array.isArray(parsed)) {
    candidateList = parsed;
  } else if (
    parsed &&
    typeof parsed === 'object' &&
    Array.isArray((parsed as { bookmarks?: unknown }).bookmarks)
  ) {
    candidateList = (parsed as { bookmarks: unknown[] }).bookmarks;
  } else {
    return { ok: false, error: 'Expected a bookmarks array or { v: 1, bookmarks: [...] }.' };
  }

  const incoming = normalizeBookmarkList(candidateList);
  if (incoming.length === 0) {
    return { ok: false, error: 'No valid bookmarks found in JSON.' };
  }

  const base = normalizeBookmarkList(existing);
  const existingIds = new Set(base.map((b) => b.id));
  const merged = [...base];
  let added = 0;
  for (const bm of incoming) {
    if (existingIds.has(bm.id)) continue;
    if (merged.length >= RING_ATLAS_MAX_BOOKMARKS) break;
    existingIds.add(bm.id);
    merged.push(bm);
    added += 1;
  }
  return { ok: true, bookmarks: merged, added };
}

interface KeyLikeEvent {
  readonly code?: string;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly defaultPrevented?: boolean;
  readonly target?: unknown;
  composedPath?: () => unknown[];
}

function isEditableNode(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
  };
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (typeof el.getAttribute === 'function') {
    const role = el.getAttribute('role');
    if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
    const ce = el.getAttribute('contenteditable');
    if (ce !== null && ce !== 'false') return true;
  }
  return false;
}

export interface AtlasKeyDocLike {
  querySelector?: (selectors: string) => Element | null;
  readonly activeElement?: unknown;
  readonly documentElement?: {
    readonly classList?: { contains?: (cls: string) => boolean };
  } | null;
}

/**
 * Guards collision-free `Alt+Shift+Z` toggle against bare `KeyZ` (`transit`),
 * Ctrl/Meta combos, IME composition, key repeat, editable controls (including Shadow DOM),
 * foreign open modal dialogs, and Clean View (`html.aw-clean` / `.aw-ui.aw-clean`).
 */
export function shouldToggleRingAtlas(
  ev: KeyLikeEvent,
  doc?: AtlasKeyDocLike | null,
  ownDialog?: Element | null,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) {
    return false;
  }
  if (ev.code !== RING_ATLAS_TOGGLE_KEY) return false;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;

  if (isEditableNode(ev.target)) return false;
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      for (let i = 0; i < path.length; i++) {
        if (isEditableNode(path[i])) return false;
      }
    } catch {
      // Ignore synthetic event path failures.
    }
  }

  if (doc) {
    try {
      if (isEditableNode(doc.activeElement)) return false;
      if (doc.documentElement?.classList?.contains?.('aw-clean')) return false;
      if (typeof doc.querySelector === 'function') {
        if (doc.querySelector('.aw-ui.aw-clean') !== null) return false;
        const openModal = doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])');
        if (openModal !== null && openModal !== ownDialog) return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}
