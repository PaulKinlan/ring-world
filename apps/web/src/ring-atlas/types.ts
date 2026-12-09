// Pure data model, Featured Worlds Gallery, personal bookmark storage (`arcward.atlas.v1`),
// O'Neill Option B strip geometry & safe teleport planner, JSON import/export validation,
// and collision-free `Alt+Shift+Z` guards for `?flags=ring-atlas` (v2, #3812).
import { formatAddress } from '@arcward/address';
import {
  floorMod,
  fromAbsS,
  type RingOverrides,
  type RingSpec,
  type WorldAddress,
} from '@arcward/core';
import {
  isCleanViewActive,
  isEditableKeyTarget,
  type KeyboardGuardDocumentLike,
} from '../keyboard-guards.ts';
import { sectorOf } from '../world.ts';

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
  readonly generatorId: string;
  readonly habitatBadge: string;
}

export interface AtlasStripSegment {
  readonly index: number;
  readonly pairNumber: number;
  readonly kind: 'land' | 'window';
  readonly label: string;
  readonly startFrac: number;
  readonly endFrac: number;
}

export interface AtlasTeleportResult {
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly mode: 'walk' | 'fly';
  readonly adjusted: 'none' | 'snapped-to-land' | 'window-fly';
  readonly reason: string;
}

/** Resolves the active world generator ID from `RingSpec` (`ring-v1` fallback). */
export function resolveAtlasGeneratorId(spec: RingSpec | null | undefined): string {
  const raw = typeof spec?.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return raw || 'ring-v1';
}

/** Computes total alternating Option B strip count (handles both even `bands: 6` & odd `bands: 3` -> `6` strips = 3L+3W). */
export function resolveOptionBStripCount(spec: RingSpec | null | undefined): number {
  if (spec?.ends !== 'caps') return 0;
  const rawBands =
    typeof spec.bands === 'number' && Number.isFinite(spec.bands) ? Math.floor(spec.bands) : 1;
  if (rawBands < 2) return 0;
  return rawBands % 2 === 0 ? rawBands : rawBands * 2;
}

/** Formats a concise habitat badge label for the Ring Atlas header. */
export function resolveAtlasHabitatBadge(spec: RingSpec | null | undefined): string {
  if (spec?.ends !== 'caps') return 'Open Ring';
  const stripCount = resolveOptionBStripCount(spec);
  if (stripCount >= 2) {
    const pairs = Math.floor(stripCount / 2);
    return `O'Neill ${pairs}+${pairs} Banded`;
  }
  return "O'Neill Solid";
}

/** Returns alternating Land (`0, 2, ...`) and 60° Glass Window (`1, 3, ...`) strips for Option B cylinders. */
export function describeAtlasStrips(spec: RingSpec | null | undefined): AtlasStripSegment[] {
  const stripCount = resolveOptionBStripCount(spec);
  if (stripCount < 2) return [];
  const out: AtlasStripSegment[] = [];
  for (let i = 0; i < stripCount; i++) {
    const isWindow = i % 2 === 1;
    const pairNumber = Math.floor(i / 2) + 1;
    out.push({
      index: i,
      pairNumber,
      kind: isWindow ? 'window' : 'land',
      label: isWindow ? `W${pairNumber}` : `L${pairNumber}`,
      startFrac: i / stripCount,
      endFrac: (i + 1) / stripCount,
    });
  }
  return out;
}

/** True when `sAbsM` falls on an Option B transparent glass window strip (handles even & odd `bands`). */
export function isAtlasCoordinateOnWindowStrip(
  spec: RingSpec | null | undefined,
  sAbsM: number,
): boolean {
  const stripCount = resolveOptionBStripCount(spec);
  if (stripCount < 2) return false;
  const circ =
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 1;
  const wrapped = floorMod(Number.isFinite(sAbsM) ? sAbsM : 0, circ);
  const idx = Math.floor((wrapped / circ) * stripCount) % stripCount;
  return idx % 2 === 1;
}

/**
 * Resolves a safe ring/cylinder teleport destination for a clicked Atlas map coordinate.
 * On Option B cylinders (`ends === 'caps' && bands >= 2`), clicking a glass window strip in `walk`
 * mode snaps cleanly to the nearest adjacent Land Strip edge with a clear status reason; in `fly`
 * mode, keeps the target coordinate at safe interior flight altitude (`<= 0.86 * R`).
 */
export function resolveSafeAtlasTeleport(
  spec: RingSpec | null | undefined,
  targetS: number,
  targetU: number,
  currentMode: 'walk' | 'fly' = 'walk',
): AtlasTeleportResult {
  const circ =
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 262_144;
  const widthM =
    typeof spec?.widthM === 'number' && Number.isFinite(spec.widthM) && spec.widthM > 0
      ? spec.widthM
      : 64_000;
  const radiusM =
    typeof spec?.radiusM === 'number' && Number.isFinite(spec.radiusM) && spec.radiusM > 0
      ? spec.radiusM
      : 41_721;

  const wrappedS = floorMod(Number.isFinite(targetS) ? targetS : 0, circ);
  const maxAbsU = spec?.ends === 'caps' ? widthM * 0.42 : widthM * 0.48;
  const safeU = Math.max(-maxAbsU, Math.min(maxAbsU, Number.isFinite(targetU) ? targetU : 0));
  const stripCount = resolveOptionBStripCount(spec);

  if (stripCount >= 2 && isAtlasCoordinateOnWindowStrip(spec, wrappedS)) {
    const stripWidthM = circ / stripCount;
    const stripIndex = Math.floor((wrappedS / circ) * stripCount) % stripCount;
    if (currentMode === 'fly') {
      const flyH = Math.min(radiusM * 0.82, Math.max(40, Math.min(180, radiusM * 0.08)));
      return {
        s: roundCoord(wrappedS, 2) ?? wrappedS,
        u: roundCoord(safeU, 2) ?? safeU,
        h: roundCoord(flyH, 2) ?? flyH,
        mode: 'fly',
        adjusted: 'window-fly',
        reason: `Over glass window strip W${Math.floor(stripIndex / 2) + 1} — holding safe flight altitude (${Math.round(flyH)} m).`,
      };
    }

    const stripStartM = stripIndex * stripWidthM;
    const stripEndM = (stripIndex + 1) * stripWidthM;
    const distStart = wrappedS - stripStartM;
    const distEnd = stripEndM - wrappedS;
    const insetM = Math.min(32, stripWidthM * 0.12);
    const snappedRaw = distStart <= distEnd ? stripStartM - insetM : stripEndM + insetM;
    const snappedS = floorMod(snappedRaw, circ);
    return {
      s: roundCoord(snappedS, 2) ?? snappedS,
      u: roundCoord(safeU, 2) ?? safeU,
      h: 12,
      mode: 'walk',
      adjusted: 'snapped-to-land',
      reason: `Snapped off glass window strip W${Math.floor(stripIndex / 2) + 1} onto nearest land strip edge (walk mode).`,
    };
  }

  const defaultH =
    currentMode === 'fly'
      ? Math.min(radiusM * 0.82, Math.max(40, Math.min(160, radiusM * 0.08)))
      : 12;
  return {
    s: roundCoord(wrappedS, 2) ?? wrappedS,
    u: roundCoord(safeU, 2) ?? safeU,
    h: roundCoord(defaultH, 2) ?? defaultH,
    mode: currentMode,
    adjusted: 'none',
    reason: `Teleported to s ${Math.round(wrappedS)} m · u ${Math.round(safeU)} m.`,
  };
}

const RAD_TO_DEG = 180 / Math.PI;

function resolveShareRingSpec(ringKey: string, spec?: RingSpec | null): RingSpec {
  const circumferenceM =
    spec &&
    typeof spec.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 262_144;
  const widthM =
    spec && typeof spec.widthM === 'number' && Number.isFinite(spec.widthM) && spec.widthM >= 0
      ? spec.widthM
      : 64_000;
  const radiusM =
    spec && typeof spec.radiusM === 'number' && Number.isFinite(spec.radiusM) && spec.radiusM > 0
      ? spec.radiusM
      : 41_721;
  const ringClass =
    spec?.ringClass === 'small' || spec?.ringClass === 'bishop' || spec?.ringClass === 'great'
      ? spec.ringClass
      : 'great';
  return {
    ...(spec ?? {}),
    name: ringKey,
    circumferenceM,
    widthM,
    radiusM,
    ringClass,
  } as RingSpec;
}

function formatOriginUrl(relPath: string, origin?: string): string {
  if (typeof origin === 'string' && origin.trim().length > 0 && origin !== 'null') {
    return `${origin.trim().replace(/\/+$/, '')}${relPath}`;
  }
  return relPath;
}

function buildCanonicalCoordShareUrl(
  input: {
    readonly ringKey: string;
    readonly pathKind: AtlasPathKind;
    readonly s: number;
    readonly u: number;
    readonly h: number;
    readonly yaw: number;
    readonly pitch: number;
    readonly spec?: RingSpec | null;
  },
  origin?: string,
): string {
  const ring = sanitizeRingSlug(input.ringKey);
  const resolvedSpec = resolveShareRingSpec(ring, input.spec);
  const circ = resolvedSpec.circumferenceM;
  const halfW = resolvedSpec.widthM * 0.5;
  const wrappedS = floorMod(Number.isFinite(input.s) ? input.s : 0, circ);
  const clampedU = Math.max(-halfW, Math.min(halfW, Number.isFinite(input.u) ? input.u : 0));
  const safeH = Number.isFinite(input.h) ? Math.max(0, input.h) : 0;
  const sec = sectorOf(resolvedSpec, fromAbsS(wrappedS, circ, clampedU, safeH));

  const overrides: RingOverrides = {};
  if (resolvedSpec.ringClass === 'small' || resolvedSpec.ringClass === 'bishop') {
    overrides.ringClass = resolvedSpec.ringClass;
  }
  if (resolvedSpec.ends === 'caps') {
    if (Number.isFinite(resolvedSpec.radiusM) && resolvedSpec.radiusM > 0) {
      overrides.radiusM = resolvedSpec.radiusM;
    }
    if (Number.isFinite(resolvedSpec.widthM) && resolvedSpec.widthM > 0) {
      overrides.widthM = resolvedSpec.widthM;
    }
  }

  const flags: string[] = [];
  if (resolvedSpec.ends === 'caps') {
    flags.push('oneill-cylinder');
  }
  if (input.pathKind === '/w') {
    flags.push('live-presence', 'explorer-avatars', 'shared-edits');
  }

  const yawRad = Number.isFinite(input.yaw) ? input.yaw : 0;
  const pitchRad = Number.isFinite(input.pitch) ? input.pitch : 0;
  const addr: WorldAddress = {
    ring,
    shared: input.pathKind === '/w',
    sector: sec.sector,
    x: roundCoord(sec.x, 3) ?? 0,
    y: roundCoord(sec.y, 3) ?? 0,
    look: [floorMod(yawRad * RAD_TO_DEG, 360), Math.max(-90, Math.min(90, pitchRad * RAD_TO_DEG))],
    overrides,
    flags,
  };
  if (safeH > 0) {
    addr.alt = roundCoord(safeH, 1) ?? 0;
  }
  const gen = resolveAtlasGeneratorId(input.spec);
  if (input.spec && gen && gen !== 'ring-v1') {
    addr.gen = gen;
  }

  return formatOriginUrl(formatAddress(addr), origin);
}

/** Builds a canonical `@arcward/address` shareable coordinate URL preserving ring, sector, pose & generator. */
export function buildCurrentCoordShareUrl(
  input: {
    readonly ringKey: string;
    readonly pathKind: AtlasPathKind;
    readonly s: number;
    readonly u: number;
    readonly h: number;
    readonly yaw: number;
    readonly pitch: number;
    readonly spec?: RingSpec | null;
  },
  origin?: string,
): string {
  return buildCanonicalCoordShareUrl(input, origin);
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

/** Builds a canonical `@arcward/address` shareable URL for a saved waypoint bookmark. */
export function buildBookmarkShareUrl(
  bookmark: RingAtlasBookmark,
  origin?: string,
  spec?: RingSpec | null,
): string {
  return buildCanonicalCoordShareUrl(
    {
      ringKey: bookmark.ringKey,
      pathKind: bookmark.pathKind,
      s: bookmark.s,
      u: bookmark.u,
      h: bookmark.h,
      yaw: bookmark.yaw,
      pitch: bookmark.pitch,
      spec,
    },
    origin,
  );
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

  const guardDoc = doc as KeyboardGuardDocumentLike | null | undefined;
  if (isEditableKeyTarget(ev as never, guardDoc)) return false;
  if (doc) {
    try {
      if (isCleanViewActive(guardDoc)) return false;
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
