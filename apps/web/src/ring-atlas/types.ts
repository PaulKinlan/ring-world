// Pure data model, Featured Worlds Gallery, personal bookmark storage (`arcward.atlas.v1`),
// O'Neill Option B strip geometry & safe teleport planner, landmark catalog & filter,
// 1-click pin link builder, JSON import/export validation, and collision-free `Alt+Shift+Z`
// guards for `?flags=ring-atlas` (v3, #4173, Refs #2219).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { hasByLineage } from '@arcward/worldgen';
import { isSharedRoutePath, withBase } from '../base-path.ts';
import { lineageEntry } from '../shared/generator-lineage.ts';

/** Canonical query flag enabling the Arcward World Atlas & Bookmark Warp Launcher. */
export const RING_ATLAS_FLAG = 'ring-atlas';

/** `localStorage` key storing personal waypoint bookmarks (`<= 50` entries). */
export const RING_ATLAS_STORAGE_KEY = 'arcward.atlas.v1';

/** Maximum number of retained personal waypoint bookmarks. */
export const RING_ATLAS_MAX_BOOKMARKS = 50;

/** Upper bound on alternating Option B strips (`12` land + `12` window = `24`) preventing DOM DoS. */
export const MAX_ATLAS_OPTION_B_STRIPS = 24;

/** Pre-`JSON.parse` byte/character cap for `localStorage` & imported JSON bookmark payloads. */
export const MAX_RING_ATLAS_STORAGE_BYTES = 131_072;

/** Maximum raw array items scanned in `normalizeBookmarkList` to bound malformed-payload work. */
export const MAX_RING_ATLAS_SCAN_ITEMS = 512;

/** Collision-free keyboard shortcut (`Alt+Shift+Z`) toggling the World Atlas dialog. */
export const RING_ATLAS_TOGGLE_KEY = 'KeyZ';

/** CustomEvent dispatched on `document` whenever Atlas open state or bookmark count changes. */
export const RING_ATLAS_STATUS_EVENT = 'arcward:ring-atlas-status';

const MAX_LABEL_CHARS = 64;
const RING_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Validates an origin strictly as `http:` or `https:`, returning `''` for unsafe/invalid origins. */
export function resolveRingAtlasOrigin(rawOrigin: unknown): string {
  if (typeof rawOrigin !== 'string') return '';
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed === 'null') return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.origin === 'null' ? '' : parsed.origin;
  } catch {
    return '';
  }
}

/** Wraps `(pos.ts0, pos.s)` into `[0, circumferenceM)` without IEEE-754 overflow on huge `ts0`/`s`. */
export function wrapAtlasAbsS(pos: RingPos | null | undefined, circumferenceM: number): number {
  if (!pos || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const tilePart =
    Number.isFinite(pos.ts0) && Number.isFinite(tilesPerRing) && tilesPerRing > 0
      ? floorMod(pos.ts0, tilesPerRing) * TILE_BASE_M
      : 0;
  const tileWrapped = Number.isFinite(tilePart) ? floorMod(tilePart, circumferenceM) : 0;
  const sWrapped = Number.isFinite(pos.s) ? floorMod(pos.s, circumferenceM) : 0;
  const sum = tileWrapped + sWrapped;
  const result = Number.isFinite(sum)
    ? floorMod(sum, circumferenceM)
    : floorMod(tileWrapped, circumferenceM);
  return result === 0 ? 0 : result;
}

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
  readonly sectorLabel: string;
  readonly startFrac: number;
  readonly endFrac: number;
}

export type AtlasLandmarkCategory = 'peaks' | 'coasts' | 'structures' | 'strips';

export type AtlasLandmarkFilter = 'all' | AtlasLandmarkCategory;

export interface AtlasLandmarkFilterOption {
  readonly id: AtlasLandmarkFilter;
  readonly label: string;
}

export interface AtlasLandmarkEntry {
  readonly id: string;
  readonly title: string;
  readonly category: AtlasLandmarkCategory;
  readonly badge: string;
  readonly summary: string;
  readonly s: number;
  readonly u: number;
  readonly h: number;
}

export const ATLAS_LANDMARK_FILTERS: readonly AtlasLandmarkFilterOption[] = [
  { id: 'all', label: 'All' },
  { id: 'peaks', label: 'Peaks' },
  { id: 'coasts', label: 'Coasts' },
  { id: 'structures', label: 'Structures' },
  { id: 'strips', label: 'Strips' },
];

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

/**
 * Computes total alternating Option B strip count (handles even `bands: 6` & odd `bands: 3` -> `6`
 * strips = 3L+3W; honors explicit Option A `bands < 2` -> `0`, while defaulting omitted/non-finite
 * `bands` on `ends === 'caps'` + `oneill-banded-v1` to `6` strips = 3L+3W).
 */
export function resolveOptionBStripCount(spec: RingSpec | null | undefined): number {
  if (spec?.ends !== 'caps') return 0;
  if (typeof spec.bands === 'number' && Number.isFinite(spec.bands)) {
    const rawBands = Math.floor(spec.bands);
    if (rawBands < 2) return 0;
    const total = rawBands % 2 === 0 ? rawBands : rawBands * 2;
    return Math.min(MAX_ATLAS_OPTION_B_STRIPS, total);
  }
  return resolveAtlasGeneratorId(spec) === 'oneill-banded-v1' ? 6 : 0;
}

/** Curated peak & coast landmark titles covering all 26 live registered world generators. */
const ATLAS_GENERATOR_LANDMARK_TITLES: Readonly<
  Record<string, { readonly peak: string; readonly coast: string }>
> = {
  'ring-v1': { peak: 'High Arch Summit', coast: 'Spinward Coastal Bay' },
  'oneill-habitat-v1': { peak: 'Cylinder Ridge Crest', coast: 'Axial Reservoir Shore' },
  'oneill-banded-v1': { peak: 'Land-Strip Ridge', coast: 'Mullion Cove Basin' },
  'archipelago-v1': { peak: 'Volcanic Island Peak', coast: 'Archipelago Reef Sound' },
  'canyon-rift-v1': { peak: 'Rift Rim Escarpment', coast: 'Sunken Gorge Confluence' },
  'alpine-fjord-v1': { peak: 'Glacial Horn Summit', coast: 'Deep Fjord Anchorage' },
  'terraced-garden-v1': { peak: 'Upper Terrace Overlook', coast: 'Irrigated Delta Basin' },
  'volcanic-caldera-v1': { peak: 'Caldera Rim Overlook', coast: 'Obsidian Thermal Cove' },
  'coral-atoll-v1': { peak: 'Coral Cay Highpoint', coast: 'Turquoise Lagoon Atoll' },
  'desert-dunes-v1': { peak: 'Star-Dune Crest', coast: 'Oasis Salt-Pan Edge' },
  'glacial-icecap-v1': { peak: 'Nunatak Ice Spire', coast: 'Ice-Shelf Calving Bay' },
  'fist-of-god-v1': { peak: 'Impact Spire Crown', coast: 'Impact Sea Shoreline' },
  'karst-towers-v1': { peak: 'Karst Spire Ridge', coast: 'Limestone River Bend' },
  'braided-delta-v1': { peak: 'Alluvial Bluff Overlook', coast: 'Braided Delta Estuary' },
  'mesa-buttes-v1': { peak: 'Sunlit Mesa Crown', coast: 'Redrock Wash Basin' },
  'basalt-columns-v1': { peak: 'Hexagonal Basalt Headland', coast: 'Columnar Sea Terrace' },
  'salt-flats-v1': { peak: 'Evaporite Rim Ridge', coast: 'Salar Mirror Brine Pan' },
  'cloud-forest-v1': { peak: 'Tepui Emerald Tableland', coast: 'Misty Waterfall Basin' },
  'badlands-hoodoos-v1': { peak: 'Hoodoo Amphitheater Crest', coast: 'Ochre Arroyo Wash' },
  'glacial-lagoons-v1': { peak: 'Moraine Overlook Ridge', coast: 'Iceberg Meltwater Lagoon' },
  'sea-stacks-v1': { peak: 'Sea-Stack Watch Bluff', coast: 'Surf Needle Inlet' },
  'limestone-cenotes-v1': { peak: 'Karst Sinkhole Rim', coast: 'Cenote Emerald Pool' },
  'mangrove-deltas-v1': { peak: 'Tidal Canopy Knoll', coast: 'Mangrove Creek Estuary' },
  'obsidian-steppes-v1': { peak: 'Obsidian Escarpment Crest', coast: 'Black-Glass Tide Flats' },
  'bioluminescent-fjords-v1': { peak: 'Auroral Fjord Overlook', coast: 'Luminous Bay Inlet' },
  'redwood-calderas-v1': { peak: 'Old-Growth Caldera Rim', coast: 'Redwood Mist Tarn' },
};

/** Prototype-safe check for whether `id` has curated Ring Atlas landmark titles. */
export function hasCuratedAtlasGenerator(id: unknown): boolean {
  if (typeof id !== 'string') return false;
  const clean = id.trim().toLowerCase();
  if (!clean) return false;
  return hasByLineage(ATLAS_GENERATOR_LANDMARK_TITLES, clean);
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
  const pairs = Math.floor(stripCount / 2);
  for (let i = 0; i < stripCount; i++) {
    const isWindow = i % 2 === 1;
    const pairNumber = Math.floor(i / 2) + 1;
    out.push({
      index: i,
      pairNumber,
      kind: isWindow ? 'window' : 'land',
      label: isWindow ? `W${pairNumber}` : `L${pairNumber}`,
      sectorLabel: isWindow ? `Window ${pairNumber}/${pairs}` : `Land ${pairNumber}/${pairs}`,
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

/** Builds a shareable coordinate URL preserving ring slug, `/r` vs `/w`, generator, cylinder bands & pose. */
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
  const ring = sanitizeRingSlug(input.ringKey);
  const prefix = input.pathKind === '/w' ? '/w' : '/r';
  const qs = new URLSearchParams();
  if (input.pathKind === '/w') {
    qs.set('flags', 'live-presence,explorer-avatars,shared-edits');
  }
  const gen = resolveAtlasGeneratorId(input.spec);
  if (gen && gen !== 'ring-v1') {
    qs.set('gen', gen);
  }
  if (input.spec?.ends === 'caps') {
    qs.set('ends', 'caps');
    const stripCount = resolveOptionBStripCount(input.spec);
    if (stripCount >= 2) qs.set('bands', String(stripCount));
  }
  qs.set('s', String(roundCoord(input.s, 2) ?? 0));
  qs.set('u', String(roundCoord(input.u, 2) ?? 0));
  qs.set('h', String(roundCoord(input.h, 2) ?? 0));
  qs.set('yaw', String(roundCoord(input.yaw, 3) ?? 0));
  qs.set('pitch', String(roundCoord(input.pitch, 3) ?? 0));
  const rel = withBase(`${prefix}/${ring}?${qs.toString()}`);
  const safeOrigin = resolveRingAtlasOrigin(origin);
  if (safeOrigin) {
    return `${safeOrigin}${rel}`;
  }
  return rel;
}

/**
 * Builds deterministic Atlas landmarks tailored to the active ring or O'Neill cylinder geometry
 * across `peaks`, `coasts`, `structures`, and `strips` (placing solid-land landmarks inside Land
 * Strips on Option B cylinders and normalizing even `6` & odd `3` bands identically).
 */
export function buildAtlasLandmarks(spec: RingSpec | null | undefined): AtlasLandmarkEntry[] {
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
  const stripCount = resolveOptionBStripCount(spec);
  const isBanded = stripCount >= 2;
  const isCyl = spec?.ends === 'caps';
  const gen = resolveAtlasGeneratorId(spec);
  const safeU = (frac: number): number => Math.round(widthM * frac);
  const safeS = (frac: number): number => Math.round(floorMod(frac * circ, circ));
  const safeAlt = (m: number): number => (isCyl ? Math.min(Math.floor(radiusM * 0.8), m) : m);

  // On Option B 3+3 banded cylinders, land centers sit at 1/12, 5/12, 9/12 of circumference.
  const landFrac1 = isBanded ? 0.5 / stripCount : 0.08;
  const landFrac2 = isBanded ? 2.5 / stripCount : 0.42;
  const landFrac3 = isBanded ? 4.5 / stripCount : 0.76;

  const curatedTitles = lineageEntry(ATLAS_GENERATOR_LANDMARK_TITLES, gen);
  const peakTitle = curatedTitles?.peak ?? 'High Arch Summit';
  const coastTitle = curatedTitles?.coast ?? 'Spinward Coastal Bay';

  const entries: AtlasLandmarkEntry[] = [
    {
      id: 'peak-high-arch',
      title: peakTitle,
      category: 'peaks',
      badge: 'Peak',
      summary: `Elevated ridge vista tuned for ${gen} overlooking the horizon curve.`,
      s: safeS(landFrac1),
      u: safeU(0.18),
      h: safeAlt(280),
    },
    {
      id: 'peak-rim-crest',
      title: isCyl ? 'Axial End-Cap Overlook' : 'Rimward Mountain Crest',
      category: 'peaks',
      badge: 'Peak',
      summary: isCyl
        ? 'High-elevation vantage framing the curved end-cap hemisphere.'
        : 'Highland crest with long sightlines toward the ring rim wall.',
      s: safeS(landFrac2),
      u: safeU(-0.22),
      h: safeAlt(360),
    },
    {
      id: 'coast-lagoon-bay',
      title: coastTitle,
      category: 'coasts',
      badge: 'Coast',
      summary: 'Lowland shoreline basin ideal for coastal surf, reflections & reefs.',
      s: safeS(landFrac2),
      u: safeU(0.06),
      h: safeAlt(36),
    },
    {
      id: 'coast-anti-spin-cape',
      title: 'Anti-Spinward Harbor Cape',
      category: 'coasts',
      badge: 'Coast',
      summary: 'Sheltered cape framing low-angle sunlight across calm waters.',
      s: safeS(landFrac3),
      u: safeU(-0.12),
      h: safeAlt(44),
    },
    {
      id: 'struct-meridian-beacon',
      title: isCyl ? 'Zero-G Axial Dock Vista' : 'Rim-Wall Meridian Beacon',
      category: 'structures',
      badge: 'Structure',
      summary: isCyl
        ? 'Central cylindrical landmark corridor beneath the spin axis.'
        : 'Survey outpost aligned with the prime meridian and overhead ring arch.',
      s: safeS(landFrac1),
      u: safeU(-0.08),
      h: safeAlt(120),
    },
    {
      id: 'struct-solar-observatory',
      title: 'Solar Meridian Observatory',
      category: 'structures',
      badge: 'Structure',
      summary: 'High-contrast landmark site oriented along the spinward daylight arc.',
      s: safeS(landFrac3),
      u: safeU(0.14),
      h: safeAlt(140),
    },
  ];

  if (isBanded) {
    const pairs = Math.floor(stripCount / 2);
    for (let p = 0; p < Math.min(3, pairs); p++) {
      const num = p + 1;
      const frac = (p * 2 + 0.5) / stripCount;
      entries.push({
        id: `strip-land-${num}`,
        title: `Land Strip ${num}/${pairs} Center (L${num})`,
        category: 'strips',
        badge: `L${num} · Land`,
        summary: `Centered inside solid O'Neill Land Strip ${num} of ${pairs}.`,
        s: safeS(frac),
        u: 0,
        h: safeAlt(80),
      });
    }
    entries.push({
      id: 'strip-window-1',
      title: `Window Strip 1/${pairs} Edge (W1)`,
      category: 'strips',
      badge: 'W1 · Glass',
      summary:
        '60° sunlit glass window sector — safe-warp nudges walk clicks onto solid land automatically.',
      s: safeS(1.5 / stripCount),
      u: 0,
      h: safeAlt(120),
    });
  } else {
    entries.push(
      {
        id: 'strip-prime-meridian',
        title: 'Prime Meridian Corridor (0°)',
        category: 'strips',
        badge: 'Sector',
        summary: 'Zero-degree circumferential reference meridian.',
        s: 0,
        u: 0,
        h: safeAlt(60),
      },
      {
        id: 'strip-antipode-meridian',
        title: 'Antipodal Meridian Corridor (180°)',
        category: 'strips',
        badge: 'Sector',
        summary: 'Opposite hemisphere meridian halfway around the habitat circumference.',
        s: safeS(0.5),
        u: 0,
        h: safeAlt(60),
      },
    );
  }

  return entries;
}

/** Filters Atlas landmarks by category chip (`all | peaks | coasts | structures | strips`) and search query. */
export function filterAtlasLandmarks(
  landmarks: readonly AtlasLandmarkEntry[],
  filter: AtlasLandmarkFilter,
  query = '',
): AtlasLandmarkEntry[] {
  const q = query.trim().toLowerCase();
  return landmarks.filter((lm) => {
    if (filter !== 'all' && lm.category !== filter) return false;
    if (!q) return true;
    const hay = `${lm.title} ${lm.badge} ${lm.summary} ${lm.category}`.toLowerCase();
    return hay.includes(q);
  });
}

/** Builds a shareable 1-click Pin Link URL for an Atlas landmark or clicked map pin. */
export function buildAtlasPinShareUrl(
  pin: { readonly s: number; readonly u: number; readonly h?: number },
  ringKey: string,
  pathKind: AtlasPathKind,
  spec?: RingSpec | null,
  origin?: string,
): string {
  return buildCurrentCoordShareUrl(
    {
      ringKey,
      pathKind,
      s: pin.s,
      u: pin.u,
      h: typeof pin.h === 'number' && Number.isFinite(pin.h) ? pin.h : 12,
      yaw: 0,
      pitch: 0,
      spec,
    },
    origin,
  );
}

export type BookmarkImportResult =
  | { readonly ok: true; readonly bookmarks: RingAtlasBookmark[]; readonly added: number }
  | { readonly ok: false; readonly error: string };

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if ((code >= 0x20 && code < 0x7f) || code >= 0xa0) out += raw[i];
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
  return isSharedRoutePath(pathname) ? '/w' : '/r';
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
  const entries: FeaturedWorldEntry[] = [
    {
      id: 'classic-dawn',
      title: 'Classic Open Ring — Dawn Overlook',
      badge: 'Open Ring',
      description: 'Canonical open ring in golden morning sunlight.',
      url: '/r/amber-hollow?t=0.38',
    },
    {
      id: 'oneill-continuous',
      title: 'Closed Cylinder (Continuous)',
      badge: 'Cylinder · Option A',
      description: '32 km × 6.4 km enclosed hollow cylinder with continuous inner terrain.',
      url: '/r/closed-cylinder?flags=oneill-cylinder&preset=closed-cylinder&ends=caps&bands=1&gen=oneill-habitat-v1',
    },
    {
      id: 'oneill-banded',
      title: 'Banded Cylinder (3+3 Windows)',
      badge: 'Cylinder · Option B',
      description: 'Three alternating 60° land valleys and 60° sunlit window strips.',
      url: '/r/banded-cylinder?flags=oneill-cylinder&preset=banded-cylinder&ends=caps&bands=6&gen=oneill-banded-v1',
    },
    {
      id: 'deep-cylinder',
      title: 'Deep Hollow Cylinder',
      badge: 'Cylinder · 50 km',
      description: '50 km × 16 km monumental hollow cylinder with axial zero-g skylight.',
      url: '/r/deep-cylinder?flags=oneill-cylinder&preset=deep-cylinder&ends=caps&bands=1&gen=oneill-habitat-v1',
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
  return entries.map((entry) => ({ ...entry, url: withBase(entry.url) }));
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
  const readOwn = (key: string): unknown => (Object.hasOwn(r, key) ? r[key] : undefined);
  const rawId = readOwn('id');
  const id = typeof rawId === 'string' ? stripControlChars(rawId).slice(0, 64) : '';
  if (!id) return null;
  const ringKey = sanitizeRingSlug(readOwn('ringKey'), '');
  if (!ringKey) return null;
  const pathKind: AtlasPathKind = readOwn('pathKind') === '/w' ? '/w' : '/r';
  const s = roundCoord(readOwn('s'), 2);
  const u = roundCoord(readOwn('u'), 2);
  const h = roundCoord(readOwn('h'), 2);
  const yaw = roundCoord(readOwn('yaw'), 3);
  const pitch = roundCoord(readOwn('pitch'), 3);
  if (s === null || u === null || h === null || yaw === null || pitch === null) return null;

  const rawLabelVal = readOwn('label');
  const rawLabel = typeof rawLabelVal === 'string' ? stripControlChars(rawLabelVal) : '';
  const label = (rawLabel || `${ringKey} (${Math.round(s)}m)`).slice(0, MAX_LABEL_CHARS);
  const rawCreatedAt = readOwn('createdAt');
  const createdAt =
    typeof rawCreatedAt === 'number' && Number.isFinite(rawCreatedAt) && rawCreatedAt >= 0
      ? Math.floor(rawCreatedAt)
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
  const rel = withBase(`${prefix}/${ring}?${qs.toString()}`);
  const safeOrigin = resolveRingAtlasOrigin(origin);
  if (safeOrigin) {
    return `${safeOrigin}${rel}`;
  }
  return rel;
}

/** Deduplicates, sanitizes, and caps a bookmark list to `RING_ATLAS_MAX_BOOKMARKS` (`50`). */
export function normalizeBookmarkList(raw: unknown): RingAtlasBookmark[] {
  if (!Array.isArray(raw)) return [];
  const out: RingAtlasBookmark[] = [];
  const seen = new Set<string>();
  const limit = Math.min(raw.length, MAX_RING_ATLAS_SCAN_ITEMS);
  for (let i = 0; i < limit; i++) {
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
    if (typeof raw !== 'string' || !raw || raw.length > MAX_RING_ATLAS_STORAGE_BYTES) return [];
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return normalizeBookmarkList(parsed);
    if (
      parsed &&
      typeof parsed === 'object' &&
      Object.hasOwn(parsed, 'bookmarks') &&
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
  if (rawJson.length > MAX_RING_ATLAS_STORAGE_BYTES) {
    return { ok: false, error: 'Imported Atlas JSON exceeds maximum allowed size.' };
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
    Object.hasOwn(parsed, 'bookmarks') &&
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
  readonly key?: string;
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
    closest?: (selector: string) => unknown;
  };
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (typeof el.getAttribute === 'function') {
    try {
      const role = el.getAttribute('role');
      if (
        role === 'textbox' ||
        role === 'searchbox' ||
        role === 'combobox' ||
        role === 'spinbutton'
      ) {
        return true;
      }
      const ce = el.getAttribute('contenteditable');
      if (ce !== null && ce !== 'false') return true;
    } catch {
      // Ignore synthetic node attribute errors.
    }
  }
  if (typeof el.closest === 'function') {
    try {
      if (el.closest('[contenteditable]:not([contenteditable="false"])')) return true;
    } catch {
      // Ignore synthetic closest errors.
    }
  }
  return false;
}

export interface AtlasKeyDocLike {
  querySelector?: (selectors: string) => Element | null;
  querySelectorAll?: (selectors: string) => ArrayLike<Element>;
  readonly activeElement?: unknown;
  readonly body?: {
    readonly classList?: { contains?: (cls: string) => boolean };
  } | null;
  readonly documentElement?: {
    readonly classList?: { contains?: (cls: string) => boolean };
  } | null;
}

/** True when Arcward Clean View (`html.aw-clean`, `body.aw-clean`, or `.aw-ui.aw-clean`) is active. */
export function isAtlasCleanView(doc?: AtlasKeyDocLike | null): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
    if (typeof doc.querySelector === 'function' && doc.querySelector('.aw-ui.aw-clean') !== null) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Guards capture-phase `Escape` close against IME composition (`isComposing` / `keyCode === 229`),
 * modifier combos, key repeat, Clean View, and higher-stacked foreign modal dialogs.
 */
export function shouldCloseRingAtlasOnEscape(
  ev: KeyLikeEvent,
  doc?: AtlasKeyDocLike | null,
  ownDialog?: Element | null,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) {
    return false;
  }
  if (ev.code !== 'Escape' && ev.key !== 'Escape') return false;
  if (ev.altKey || ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;
  if (isAtlasCleanView(doc)) return false;

  if (doc) {
    try {
      if (typeof doc.querySelectorAll === 'function') {
        const modals = Array.from(
          doc.querySelectorAll('dialog[open], [aria-modal="true"]:not([hidden])'),
        );
        if (modals.length > 0 && ownDialog) {
          const ownIdx = modals.indexOf(ownDialog);
          if (ownIdx >= 0 && ownIdx < modals.length - 1) return false;
          if (ownIdx < 0) return false;
        }
      } else if (typeof doc.querySelector === 'function') {
        const openModal = doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])');
        if (openModal !== null && ownDialog && openModal !== ownDialog) return false;
      }
    } catch {
      return false;
    }
  }
  return true;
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
      if (isAtlasCleanView(doc)) return false;
      if (typeof doc.querySelectorAll === 'function') {
        const modals = Array.from(
          doc.querySelectorAll('dialog[open], [aria-modal="true"]:not([hidden])'),
        );
        if (modals.some((m) => m !== ownDialog)) return false;
      } else if (typeof doc.querySelector === 'function') {
        const openModal = doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])');
        if (openModal !== null && openModal !== ownDialog) return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}
