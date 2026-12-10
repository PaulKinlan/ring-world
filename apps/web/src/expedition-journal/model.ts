// Pure wrap-safe odometer math, deterministic journey milestones, per-ring localStorage sync,
// habitat/generator auto-stamped journal entries, 18-generator naming, search/filter, Markdown
// export, and collision-free `Alt+Shift+1` hotkey guards (#3540, v2 #3927, v3).
import { absS, deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { tAt } from '../world.ts';

export const EXPEDITION_JOURNAL_FLAG = 'expedition-journal';
export const EXPEDITION_JOURNAL_HOTKEY = 'Alt+Shift+1';
export const EXPEDITION_JOURNAL_EVENT = 'arcward:expedition-journal';
export const EXPEDITION_JOURNAL_STORAGE_KEY = 'arcward.journal.v1';

/** Any single-tick displacement exceeding 500 m is treated as a teleport and ignored. */
export const MAX_TELEPORT_STEP_M = 500;
export const MAX_JOURNAL_ENTRIES = 100;
/** Pre-`JSON.parse` byte/character cap for localStorage journal persistence to prevent DoS. */
export const MAX_EXPEDITION_JOURNAL_STORAGE_BYTES = 131_072;
/** Maximum persisted ring records kept in localStorage journal payloads. */
export const MAX_EXPEDITION_JOURNAL_RINGS = 64;
/** Maximum sanitized character length for dynamic labels in travelogues & entries. */
export const MAX_EXPEDITION_JOURNAL_LABEL_CHARS = 96;
const MAX_TICK_DT_S = 5;
const MAX_NOTE_LENGTH = 240;

/** Strips C0/DEL/C1 control characters, collapses whitespace, and caps length for safe display. */
export function sanitizeExpeditionText(
  raw: unknown,
  maxLen: number = MAX_EXPEDITION_JOURNAL_LABEL_CHARS,
): string {
  if (typeof raw !== 'string') return '';
  let cleaned = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if ((code >= 0 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)) {
      cleaned += ' ';
    } else {
      cleaned += raw[i];
    }
  }
  const normalized = cleaned.replace(/\s+/g, ' ').trim();
  return normalized.length > maxLen ? normalized.slice(0, maxLen).trimEnd() : normalized;
}

/** Validates an origin strictly as `http:` or `https:`, rejecting `javascript:`/`file:`/`data:`. */
export function resolveExpeditionJournalOrigin(rawOrigin: unknown): string {
  if (typeof rawOrigin !== 'string') return 'https://arcward.app';
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed === 'null') return 'https://arcward.app';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'https://arcward.app';
    return parsed.origin === 'null' ? 'https://arcward.app' : parsed.origin;
  } catch {
    return 'https://arcward.app';
  }
}

/** Validates a stored or supplied deep-link URL as `http(s):` or single-slash relative path. */
export function sanitizeExpeditionDeepLinkUrl(rawUrl: unknown): string | undefined {
  if (typeof rawUrl !== 'string') return undefined;
  const trimmed = sanitizeExpeditionText(rawUrl, 512);
  if (!trimmed) return undefined;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

/** Wraps `(pos.ts0, pos.s)` into `[0, circumferenceM)` without IEEE-754 overflow on huge `ts0`/`s`. */
export function wrapExpeditionAbsS(
  pos: RingPos | null | undefined,
  circumferenceM: number,
): number {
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

/** Overflow-safe signed delta along `s` preserving canonical `deltaPosS` on normal coordinates. */
export function wrapExpeditionDeltaS(from: RingPos, to: RingPos, circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const maxSafeTile = 1e11;
  if (
    Number.isFinite(from.ts0) &&
    Number.isFinite(to.ts0) &&
    Number.isFinite(from.s) &&
    Number.isFinite(to.s) &&
    Math.abs(from.ts0) <= maxSafeTile &&
    Math.abs(to.ts0) <= maxSafeTile &&
    Math.abs(from.s) <= circumferenceM * 4 &&
    Math.abs(to.s) <= circumferenceM * 4
  ) {
    const fast = deltaPosS(from, to, circumferenceM);
    if (Number.isFinite(fast)) return fast === 0 ? 0 : fast;
  }
  const a = wrapExpeditionAbsS(from, circumferenceM);
  const b = wrapExpeditionAbsS(to, circumferenceM);
  let d = floorMod(b - a, circumferenceM);
  if (d > circumferenceM * 0.5) d -= circumferenceM;
  return d === 0 ? 0 : d;
}

export type HabitatGeometryClass = 'Open Ring' | 'Island Three' | 'Deep Cylinder';
export type JournalFilterMode = 'all' | 'open-ring' | 'oneill' | 'pinned' | 'this-world';

export const JOURNAL_FILTER_MODES: readonly JournalFilterMode[] = [
  'all',
  'open-ring',
  'oneill',
  'pinned',
  'this-world',
];

/** Human-readable titles covering all 26 live `@arcward/worldgen` generators. */
export const JOURNAL_GENERATOR_LABELS: Readonly<Record<string, string>> = {
  'ring-v1': 'Classic Open Ring',
  'oneill-habitat-v1': "O'Neill Valley",
  'topopolis-v1': 'Topopolis',
  'oneill-banded-v1': "O'Neill Banded",
  'archipelago-v1': 'Tropical Archipelago',
  'canyon-rift-v1': 'Canyon Rift',
  'alpine-fjord-v1': 'Alpine Fjords',
  'terraced-garden-v1': 'Terraced Gardens',
  'volcanic-caldera-v1': 'Volcanic Calderas',
  'coral-atoll-v1': 'Coral Atolls',
  'desert-dunes-v1': 'Desert Dunes',
  'glacial-icecap-v1': 'Glacial Icecaps',
  'karst-towers-v1': 'Karst Towers',
  'braided-delta-v1': 'Braided Delta',
  'fist-of-god-v1': 'Caldera Impact Spire',
  'mesa-buttes-v1': 'Mesa Buttes',
  'basalt-columns-v1': 'Basalt Columns',
  'salt-flats-v1': 'Mirror Salt Flats',
  'cloud-forest-v1': 'Cloud Forest',
  'badlands-hoodoos-v1': 'Painted Badlands & Hoodoos',
  'glacial-lagoons-v1': 'Iceberg Glacial Lagoons',
  'sea-stacks-v1': 'Sea Stacks',
  'limestone-cenotes-v1': 'Limestone Cenotes',
  'mangrove-deltas-v1': 'Mangrove Deltas',
  'obsidian-steppes-v1': 'Obsidian Steppes',
  'bioluminescent-fjords-v1': 'Bioluminescent Fjords',
  'redwood-calderas-v1': 'Redwood Calderas',
};

/** Prototype-safe check for whether `id` has a curated Expedition Journal generator label. */
export function hasCuratedJournalGenerator(id: unknown): boolean {
  if (typeof id !== 'string') return false;
  const key = id.trim().toLowerCase();
  if (!key) return false;
  return Object.hasOwn(JOURNAL_GENERATOR_LABELS, key);
}

/** Returns a human-readable generator label for any built-in or custom generator ID (prototype-safe). */
export function formatJournalGeneratorName(id: string | null | undefined): string {
  const key = typeof id === 'string' && id.trim().length > 0 ? id.trim() : 'ring-v1';
  const lowerKey = key.toLowerCase();
  if (Object.hasOwn(JOURNAL_GENERATOR_LABELS, lowerKey)) {
    const known = JOURNAL_GENERATOR_LABELS[lowerKey];
    if (known) return known;
  }
  const cleaned = key.replace(/-v\d+$/i, '');
  const words = cleaned
    .split(/[-_\s]+/)
    .filter((w) => w.length > 0)
    .map((w) => {
      if (w.toLowerCase() === 'oneill') return "O'Neill";
      return `${w[0]?.toUpperCase() ?? ''}${w.slice(1)}`;
    });
  return words.length > 0 ? words.join(' ') : 'Classic Open Ring';
}

/** Normalizes a journal search query cleanly for case-insensitive matching. */
export function normalizeJournalSearchQuery(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

/** True when a habitat geometry class is a closed O'Neill-family cylinder (`Island Three` or `Deep Cylinder`). */
export function isJournalOneillHabitat(habitatClass: HabitatGeometryClass): boolean {
  return habitatClass === 'Island Three' || habitatClass === 'Deep Cylinder';
}

export type ExpeditionMilestoneId =
  | 'first-steps'
  | 'took-flight'
  | 'one-km-foot'
  | 'ten-km-airborne'
  | 'high-altitude'
  | 'coastal-shore'
  | 'oneill-microgravity'
  | 'twilight-horizon';

export interface ExpeditionMilestoneDef {
  readonly id: ExpeditionMilestoneId;
  readonly label: string;
  readonly description: string;
}

export const EXPEDITION_MILESTONES: readonly ExpeditionMilestoneDef[] = [
  {
    id: 'first-steps',
    label: 'First Steps',
    description: 'Walk at least 10 m across the world floor.',
  },
  {
    id: 'took-flight',
    label: 'Took Flight',
    description: 'Lift off into sustained aerial flight.',
  },
  {
    id: 'one-km-foot',
    label: '1 km on Foot',
    description: 'Explore 1,000 m on foot in a single ring.',
  },
  {
    id: 'ten-km-airborne',
    label: '10 km Airborne',
    description: 'Fly 10 km across valleys, seas, or cylinder skies.',
  },
  {
    id: 'high-altitude',
    label: 'High Altitude > 2 km',
    description: 'Climb above 2,000 m altitude.',
  },
  {
    id: 'coastal-shore',
    label: 'Coastal Shore',
    description: 'Reach sea-level shoreline elevation (|h| <= 8 m).',
  },
  {
    id: 'oneill-microgravity',
    label: "O'Neill Microgravity < 0.5 g",
    description: 'Ascend toward an O’Neill cylinder axis below 0.50 g.',
  },
  {
    id: 'twilight-horizon',
    label: 'Twilight Horizon',
    description: 'Witness dawn or dusk along the solar terminator.',
  },
];

export interface ExpeditionRecord {
  readonly walkDistanceM: number;
  readonly flightDistanceM: number;
  readonly peakAltitudeM: number;
  readonly peakSpeedMps: number;
  readonly timeExploringS: number;
  /** Minimum effective gravity experienced on a closed O'Neill cylinder (`null` on open rings). */
  readonly minGravityG: number | null;
  /** Map of unlocked milestone ID -> unlock epoch ms. */
  readonly milestones: Partial<Record<ExpeditionMilestoneId, number>>;
}

export interface ExpeditionJournalEntry {
  readonly id: string;
  readonly ringKey: string;
  readonly worldName: string;
  readonly createdAtMs: number;
  readonly note: string;
  readonly pinned: boolean;
  readonly generator: string;
  readonly habitatClass: HabitatGeometryClass;
  readonly stripLabel: string | null;
  readonly posS: number;
  readonly posU: number;
  readonly altitudeM: number;
  readonly gravityG: number | null;
  readonly mode: string;
  readonly deepLinkUrl?: string;
}

export interface ExpeditionStorePayload {
  readonly v: 1;
  readonly rings: Record<string, ExpeditionRecord>;
  readonly entries?: readonly ExpeditionJournalEntry[];
}

export interface ExpeditionSampleInput {
  readonly spec: RingSpec;
  readonly prevPos: RingPos | null;
  readonly pos: RingPos;
  readonly mode: string;
  readonly dtS: number;
  readonly timeS: number;
  readonly nowMs: number;
}

export function createEmptyExpeditionRecord(): ExpeditionRecord {
  return {
    walkDistanceM: 0,
    flightDistanceM: 0,
    peakAltitudeM: 0,
    peakSpeedMps: 0,
    timeExploringS: 0,
    minGravityG: null,
    milestones: {},
  };
}

/** Stable per-ring persistence key derived from ring seed and canonical name. */
export function ringJournalKey(spec: Pick<RingSpec, 'name' | 'seed'> | null | undefined): string {
  if (!spec) return 'ring:default';
  const name =
    typeof spec.name === 'string' && spec.name.trim() ? spec.name.trim().toLowerCase() : 'ring';
  const seed =
    typeof spec.seed === 'bigint'
      ? spec.seed.toString(16)
      : typeof spec.seed === 'number' && Number.isFinite(spec.seed)
        ? String(Math.trunc(spec.seed))
        : '0';
  return `${name}:${seed}`;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

/** Effective centrifugal gravity in Earth-g inside a closed O'Neill cylinder (`null` on open rings). */
export function computeCylinderGravityG(spec: RingSpec, altitudeM: number): number | null {
  if (spec.ends !== 'caps') return null;
  const g0 = Number.isFinite(spec.gravityG) && spec.gravityG > 0 ? spec.gravityG : 1;
  const radiusM =
    Number.isFinite(spec.radiusM) && spec.radiusM > 0
      ? spec.radiusM
      : Math.max(1, spec.circumferenceM / (2 * Math.PI));
  const h = Number.isFinite(altitudeM) ? altitudeM : 0;
  return g0 * clamp(1 - h / radiusM, 0, 1);
}

/** Resolves the active world generator ID (`spec.generator ?? 'ring-v1'`). */
export function resolveJournalGeneratorId(
  spec: Pick<RingSpec, 'generator'> | null | undefined,
): string {
  const raw = spec?.generator;
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : 'ring-v1';
}

/**
 * Resolves O'Neill Option B band-pair count normalizing both even (`bands: 6`) and odd (`bands: 3`)
 * specs to `3` pairs (`6` alternating `3L+3W` strips); honors explicit Option A (`bands: 1` -> `0`)
 * while defaulting omitted/non-finite `bands` on `oneill-banded-v1` to `3` pairs (`0` for Open Rings).
 */
export function resolveJournalBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const rounded = Math.round(raw);
    return Math.min(12, rounded % 2 === 0 ? rounded / 2 : rounded);
  }
  if (resolveJournalGeneratorId(spec).toLowerCase() === 'oneill-banded-v1') return 3;
  return 0;
}

/** Classifies habitat geometry cleanly as `'Open Ring'`, `'Island Three'`, or `'Deep Cylinder'`. */
export function resolveJournalHabitatClass(
  spec:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'radiusM' | 'circumferenceM'>
    | null
    | undefined,
): HabitatGeometryClass {
  if (spec?.ends !== 'caps') return 'Open Ring';
  const gen = resolveJournalGeneratorId(spec);
  const radiusM = Number.isFinite(spec.radiusM) ? spec.radiusM : 0;
  const circM = Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 0;
  const bandPairs = resolveJournalBandPairs(spec);
  if (bandPairs === 0 && (gen === 'rama-sea-v1' || radiusM >= 6_000 || circM >= 38_000)) {
    return 'Deep Cylinder';
  }
  return 'Island Three';
}

/** Resolves live O'Neill strip label (`Land Strip k/N`, `Window Strip k/N`, `Continuous Land`, or `null` on Open Ring). */
export function resolveJournalStripLabel(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  pos: RingPos | null | undefined,
): string | null {
  if (spec?.ends !== 'caps') return null;
  const pairs = resolveJournalBandPairs(spec);
  if (pairs === 0) return 'Continuous Land';
  const totalBands = pairs * 2;
  const circ =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 1;
  const wrapped = wrapExpeditionAbsS(pos, circ);
  const frac = Number.isFinite(wrapped) && wrapped >= 0 && wrapped < circ ? wrapped / circ : 0;
  const idx = Math.floor(frac * totalBands) % totalBands;
  const num = Math.floor(idx / 2) + 1;
  return idx % 2 === 0 ? `Land Strip ${num}/${pairs}` : `Window Strip ${num}/${pairs}`;
}

export interface CreateJournalEntryInput {
  readonly spec: RingSpec;
  readonly pos: RingPos;
  readonly mode: string;
  readonly note?: string;
  readonly worldName?: string;
  readonly deepLinkUrl?: string;
  readonly nowMs: number;
  readonly id?: string;
}

/** Creates an auto-stamped expedition journal entry capturing generator, habitat class, strip, altitude & gravity. */
export function createJournalEntry(input: CreateJournalEntryInput): ExpeditionJournalEntry {
  const { spec, pos, mode, nowMs } = input;
  const safePos: RingPos = {
    ts0: Number.isFinite(pos?.ts0) ? pos.ts0 : 0,
    s: Number.isFinite(pos?.s) ? pos.s : 0,
    u: Number.isFinite(pos?.u) ? pos.u : 0,
    h: Number.isFinite(pos?.h) ? pos.h : 0,
  };
  const rawAbs = absS(safePos);
  const posS = Number.isFinite(rawAbs)
    ? rawAbs
    : Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
      ? wrapExpeditionAbsS(safePos, spec.circumferenceM)
      : 0;
  const altitudeM = safePos.h;
  const gravityG = computeCylinderGravityG(spec, altitudeM);
  const ringKey = ringJournalKey(spec);
  const worldName =
    sanitizeExpeditionText(input.worldName) || sanitizeExpeditionText(spec.name) || 'Arcward Ring';
  const rawNote = sanitizeExpeditionText(input.note, MAX_NOTE_LENGTH);
  const note = rawNote.length > 0 ? rawNote : 'Waypoint logged';
  const createdAtMs = Number.isFinite(nowMs) && nowMs > 0 ? Math.trunc(nowMs) : 0;
  const cleanId = sanitizeExpeditionText(input.id, 64);
  const id =
    cleanId.length > 0
      ? cleanId
      : `ej-${createdAtMs.toString(36)}-${Math.abs(Math.round(posS)).toString(36)}`;
  const safeDeepLink = sanitizeExpeditionDeepLinkUrl(input.deepLinkUrl);
  return {
    id,
    ringKey,
    worldName,
    createdAtMs,
    note,
    pinned: false,
    generator: resolveJournalGeneratorId(spec),
    habitatClass: resolveJournalHabitatClass(spec),
    stripLabel: resolveJournalStripLabel(spec, safePos),
    posS,
    posU: safePos.u,
    altitudeM,
    gravityG,
    mode: sanitizeExpeditionText(mode, 32) || 'walk',
    ...(safeDeepLink ? { deepLinkUrl: safeDeepLink } : {}),
  };
}

/** Filters journal entries cleanly by habitat/bookmark filter and optional case-insensitive search query. */
export function filterJournalEntries(
  entries: readonly ExpeditionJournalEntry[],
  filter: JournalFilterMode,
  currentRingKey: string,
  rawQuery = '',
): readonly ExpeditionJournalEntry[] {
  let base: readonly ExpeditionJournalEntry[];
  if (filter === 'this-world') {
    base = entries.filter((e) => e.ringKey === currentRingKey);
  } else if (filter === 'pinned') {
    base = entries.filter((e) => e.pinned);
  } else if (filter === 'open-ring') {
    base = entries.filter((e) => e.habitatClass === 'Open Ring');
  } else if (filter === 'oneill') {
    base = entries.filter((e) => isJournalOneillHabitat(e.habitatClass));
  } else {
    base = entries;
  }

  const q = normalizeJournalSearchQuery(rawQuery);
  if (!q) return base;
  return base.filter((e) => {
    const genName = formatJournalGeneratorName(e.generator);
    const haystack = [
      e.note,
      e.worldName,
      e.generator,
      genName,
      e.habitatClass,
      e.stripLabel ?? '',
      e.mode,
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

/** True when local day fraction lies in dawn (`[0.21, 0.28]`) or dusk (`[0.72, 0.79]`) twilight. */
export function isTwilightDayFraction(dayFraction: number): boolean {
  const f = floorMod(Number.isFinite(dayFraction) ? dayFraction : 0.5, 1);
  return (f >= 0.21 && f <= 0.28) || (f >= 0.72 && f <= 0.79);
}

/**
 * Advances the session odometer with a wrap-safe `deltaPosS` displacement check (`<= 500 m`
 * teleport guard) and unlocks any newly reached deterministic Journey Logbook Milestones.
 */
export function stepExpeditionRecord(
  prev: ExpeditionRecord,
  input: ExpeditionSampleInput,
): { readonly next: ExpeditionRecord; readonly newlyUnlocked: readonly ExpeditionMilestoneId[] } {
  const { spec, prevPos, pos, mode, timeS, nowMs } = input;
  const safeDt =
    Number.isFinite(input.dtS) && input.dtS > 0 ? Math.min(MAX_TICK_DT_S, input.dtS) : 0;
  const circ =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 1;
  const altM = Number.isFinite(pos.h) ? pos.h : 0;
  const isWalk = mode === 'walk';

  let stepM = 0;
  let teleported = false;
  if (prevPos) {
    const ds = wrapExpeditionDeltaS(prevPos, pos, circ);
    const du = (Number.isFinite(pos.u) ? pos.u : 0) - (Number.isFinite(prevPos.u) ? prevPos.u : 0);
    const dh = altM - (Number.isFinite(prevPos.h) ? prevPos.h : 0);
    const dist = Math.hypot(ds, du, dh);
    if (Number.isFinite(dist) && dist > MAX_TELEPORT_STEP_M) {
      teleported = true;
    } else if (Number.isFinite(dist) && dist >= 0) {
      stepM = dist;
    }
  }

  const walkDistanceM = prev.walkDistanceM + (isWalk && !teleported ? stepM : 0);
  const flightDistanceM = prev.flightDistanceM + (!isWalk && !teleported ? stepM : 0);
  const peakAltitudeM = Math.max(prev.peakAltitudeM, altM);
  const instantSpeed = !teleported && safeDt >= 0.05 ? stepM / safeDt : 0;
  const peakSpeedMps = Math.max(prev.peakSpeedMps, instantSpeed);
  const timeExploringS = prev.timeExploringS + safeDt;

  const currentG = computeCylinderGravityG(spec, altM);
  const minGravityG =
    currentG !== null
      ? prev.minGravityG === null
        ? currentG
        : Math.min(prev.minGravityG, currentG)
      : prev.minGravityG;

  let twilight = false;
  try {
    twilight = isTwilightDayFraction(tAt(spec, pos, timeS));
  } catch {
    twilight = false;
  }

  const totalDistM = walkDistanceM + flightDistanceM;
  const checks: Record<ExpeditionMilestoneId, boolean> = {
    'first-steps': walkDistanceM >= 10,
    'took-flight': flightDistanceM >= 25 || (!isWalk && altM >= 15),
    'one-km-foot': walkDistanceM >= 1_000,
    'ten-km-airborne': flightDistanceM >= 10_000,
    'high-altitude': peakAltitudeM >= 2_000,
    'coastal-shore': Math.abs(altM) <= 8 && totalDistM >= 5,
    'oneill-microgravity': spec.ends === 'caps' && minGravityG !== null && minGravityG < 0.5,
    'twilight-horizon': twilight,
  };

  const nextMilestones: Partial<Record<ExpeditionMilestoneId, number>> = { ...prev.milestones };
  const newlyUnlocked: ExpeditionMilestoneId[] = [];
  for (const def of EXPEDITION_MILESTONES) {
    if (nextMilestones[def.id] === undefined && checks[def.id]) {
      nextMilestones[def.id] = nowMs;
      newlyUnlocked.push(def.id);
    }
  }

  return {
    next: {
      walkDistanceM,
      flightDistanceM,
      peakAltitudeM,
      peakSpeedMps,
      timeExploringS,
      minGravityG,
      milestones: nextMilestones,
    },
    newlyUnlocked,
  };
}

function sanitizeRecord(raw: unknown): ExpeditionRecord {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return createEmptyExpeditionRecord();
  const o = raw as Record<string, unknown>;
  const own = (k: string) => (Object.hasOwn(o, k) ? o[k] : undefined);
  const num = (v: unknown, min = 0) =>
    typeof v === 'number' && Number.isFinite(v) && v >= min ? v : min;
  const rawMinG = own('minGravityG');
  const minGravityG =
    typeof rawMinG === 'number' && Number.isFinite(rawMinG) && rawMinG >= 0 ? rawMinG : null;
  const milestones: Partial<Record<ExpeditionMilestoneId, number>> = {};
  const rawMs = own('milestones');
  if (rawMs && typeof rawMs === 'object' && !Array.isArray(rawMs)) {
    const src = rawMs as Record<string, unknown>;
    for (const def of EXPEDITION_MILESTONES) {
      const ts = Object.hasOwn(src, def.id) ? src[def.id] : undefined;
      if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
        milestones[def.id] = ts;
      }
    }
  }
  const rawPeakAlt = own('peakAltitudeM');
  return {
    walkDistanceM: num(own('walkDistanceM')),
    flightDistanceM: num(own('flightDistanceM')),
    peakAltitudeM: typeof rawPeakAlt === 'number' && Number.isFinite(rawPeakAlt) ? rawPeakAlt : 0,
    peakSpeedMps: num(own('peakSpeedMps')),
    timeExploringS: num(own('timeExploringS')),
    minGravityG,
    milestones,
  };
}

/** Merges two per-ring journal records losslessly (for cross-tab `storage` sync). */
export function mergeExpeditionRecords(a: ExpeditionRecord, b: ExpeditionRecord): ExpeditionRecord {
  const milestones: Partial<Record<ExpeditionMilestoneId, number>> = { ...a.milestones };
  for (const def of EXPEDITION_MILESTONES) {
    const ta = a.milestones[def.id];
    const tb = b.milestones[def.id];
    if (ta !== undefined && tb !== undefined) milestones[def.id] = Math.min(ta, tb);
    else if (tb !== undefined) milestones[def.id] = tb;
  }
  const minGravityG =
    a.minGravityG !== null && b.minGravityG !== null
      ? Math.min(a.minGravityG, b.minGravityG)
      : (a.minGravityG ?? b.minGravityG);
  return {
    walkDistanceM: Math.max(a.walkDistanceM, b.walkDistanceM),
    flightDistanceM: Math.max(a.flightDistanceM, b.flightDistanceM),
    peakAltitudeM: Math.max(a.peakAltitudeM, b.peakAltitudeM),
    peakSpeedMps: Math.max(a.peakSpeedMps, b.peakSpeedMps),
    timeExploringS: Math.max(a.timeExploringS, b.timeExploringS),
    minGravityG,
    milestones,
  };
}

function isSafeRingStoreKey(key: string): boolean {
  const trimmed = key.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= 128 &&
    trimmed !== '__proto__' &&
    trimmed !== 'constructor' &&
    trimmed !== 'prototype'
  );
}

function sanitizeEntry(raw: unknown): ExpeditionJournalEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const own = (k: string) => (Object.hasOwn(o, k) ? o[k] : undefined);
  const id = sanitizeExpeditionText(own('id'), 64);
  const ringKey = sanitizeExpeditionText(own('ringKey'), 128);
  if (!id || !ringKey) return null;
  const rawHab = own('habitatClass');
  const habitatClass: HabitatGeometryClass =
    rawHab === 'Deep Cylinder' || rawHab === 'Rama'
      ? 'Deep Cylinder'
      : rawHab === 'Island Three'
        ? 'Island Three'
        : 'Open Ring';
  const rawGrav = own('gravityG');
  const gravityG =
    typeof rawGrav === 'number' && Number.isFinite(rawGrav) && rawGrav >= 0 ? rawGrav : null;
  const deepLinkUrl = sanitizeExpeditionDeepLinkUrl(own('deepLinkUrl'));
  const rawCreated = own('createdAtMs');
  const rawPosS = own('posS');
  const rawPosU = own('posU');
  const rawAlt = own('altitudeM');
  return {
    id,
    ringKey,
    worldName: sanitizeExpeditionText(own('worldName')) || 'Arcward Ring',
    createdAtMs:
      typeof rawCreated === 'number' && Number.isFinite(rawCreated) && rawCreated >= 0
        ? Math.trunc(rawCreated)
        : 0,
    note: sanitizeExpeditionText(own('note'), MAX_NOTE_LENGTH) || 'Waypoint logged',
    pinned: own('pinned') === true,
    generator: sanitizeExpeditionText(own('generator'), 64) || 'ring-v1',
    habitatClass,
    stripLabel: sanitizeExpeditionText(own('stripLabel'), 64) || null,
    posS: typeof rawPosS === 'number' && Number.isFinite(rawPosS) ? rawPosS : 0,
    posU: typeof rawPosU === 'number' && Number.isFinite(rawPosU) ? rawPosU : 0,
    altitudeM: typeof rawAlt === 'number' && Number.isFinite(rawAlt) ? rawAlt : 0,
    gravityG,
    mode: sanitizeExpeditionText(own('mode'), 32) || 'walk',
    ...(deepLinkUrl ? { deepLinkUrl } : {}),
  };
}

/** Merges two journal entry lists losslessly by ID (newest first, capped at `MAX_JOURNAL_ENTRIES`). */
export function mergeJournalEntries(
  a: readonly ExpeditionJournalEntry[],
  b: readonly ExpeditionJournalEntry[],
): readonly ExpeditionJournalEntry[] {
  const byId = new Map<string, ExpeditionJournalEntry>();
  for (const item of a) byId.set(item.id, item);
  for (const item of b) {
    const prev = byId.get(item.id);
    if (!prev) {
      byId.set(item.id, item);
    } else {
      byId.set(item.id, {
        ...prev,
        ...item,
        pinned: prev.pinned || item.pinned,
      });
    }
  }
  return Array.from(byId.values())
    .sort((x, y) => y.createdAtMs - x.createdAtMs)
    .slice(0, MAX_JOURNAL_ENTRIES);
}

export function loadJournalStore(
  storage: Pick<Storage, 'getItem'> | null | undefined,
): ExpeditionStorePayload {
  const emptyRings = Object.create(null) as Record<string, ExpeditionRecord>;
  if (!storage || typeof storage.getItem !== 'function') {
    return { v: 1, rings: emptyRings, entries: [] };
  }
  try {
    const raw = storage.getItem(EXPEDITION_JOURNAL_STORAGE_KEY);
    if (!raw || raw.length > MAX_EXPEDITION_JOURNAL_STORAGE_BYTES) {
      return { v: 1, rings: emptyRings, entries: [] };
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { v: 1, rings: emptyRings, entries: [] };
    }
    const rec = parsed as Record<string, unknown>;
    const ringsRaw = Object.hasOwn(rec, 'rings') ? rec.rings : undefined;
    const rings: Record<string, ExpeditionRecord> = Object.create(null) as Record<
      string,
      ExpeditionRecord
    >;
    if (ringsRaw && typeof ringsRaw === 'object' && !Array.isArray(ringsRaw)) {
      let ringCount = 0;
      for (const [k, val] of Object.entries(ringsRaw as Record<string, unknown>)) {
        if (ringCount >= MAX_EXPEDITION_JOURNAL_RINGS) break;
        if (!Object.hasOwn(ringsRaw, k) || !isSafeRingStoreKey(k)) continue;
        rings[k] = sanitizeRecord(val);
        ringCount += 1;
      }
    }
    const entries: ExpeditionJournalEntry[] = [];
    const rawEntries = Object.hasOwn(rec, 'entries') ? rec.entries : undefined;
    if (Array.isArray(rawEntries)) {
      for (const rawEntry of rawEntries) {
        const clean = sanitizeEntry(rawEntry);
        if (clean) entries.push(clean);
        if (entries.length >= MAX_JOURNAL_ENTRIES) break;
      }
    }
    entries.sort((x, y) => y.createdAtMs - x.createdAtMs);
    return { v: 1, rings, entries };
  } catch {
    return { v: 1, rings: emptyRings, entries: [] };
  }
}

export function saveJournalStore(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  store: ExpeditionStorePayload,
): boolean {
  if (!storage || typeof storage.setItem !== 'function') return false;
  try {
    storage.setItem(EXPEDITION_JOURNAL_STORAGE_KEY, JSON.stringify(store));
    return true;
  } catch {
    return false;
  }
}

export function formatDistanceMetric(meters: number): string {
  const safe = Math.max(0, Number.isFinite(meters) ? meters : 0);
  if (safe >= 1000) return `${(safe / 1000).toFixed(2)} km`;
  return `${Math.round(safe)} m`;
}

export function formatDurationMetric(seconds: number): string {
  const total = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

/** Formats signed altitude cleanly as metres or kilometres. */
export function formatAltitudeMetric(altitudeM: number): string {
  const safe = Number.isFinite(altitudeM) ? altitudeM : 0;
  const abs = Math.abs(safe);
  const sign = safe < -0.5 ? '-' : '';
  if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(2)} km`;
  return `${sign}${Math.round(abs)} m`;
}

/** Formats a clean, shareable Markdown travelogue postcard with deep-link URL. */
export function formatExpeditionTravelogue(input: {
  readonly worldName: string;
  readonly isCylinder: boolean;
  readonly record: ExpeditionRecord;
  readonly deepLinkUrl: string;
  readonly generator?: string;
  readonly habitatClass?: HabitatGeometryClass;
  readonly stripLabel?: string | null;
}): string {
  const { worldName, isCylinder, record, deepLinkUrl, generator, habitatClass, stripLabel } = input;
  const unlocked = EXPEDITION_MILESTONES.filter((m) => record.milestones[m.id] !== undefined);
  const lines = [
    `# Arcward Expedition Travelogue — ${worldName}`,
    '',
    `- **Habitat:** ${habitatClass ?? (isCylinder ? "O'Neill Cylinder" : 'Open Ring')}`,
  ];
  if (generator) {
    lines.push(`- **Generator:** ${formatJournalGeneratorName(generator)} (\`${generator}\`)`);
  }
  if (stripLabel) {
    lines.push(`- **Cylinder Strip:** ${stripLabel}`);
  }
  lines.push(
    `- **Walk Distance:** ${formatDistanceMetric(record.walkDistanceM)}`,
    `- **Flight Distance:** ${formatDistanceMetric(record.flightDistanceM)}`,
    `- **Peak Altitude:** ${Math.round(record.peakAltitudeM)} m`,
    `- **Peak Speed:** ${record.peakSpeedMps.toFixed(1)} m/s`,
    `- **Time Exploring:** ${formatDurationMetric(record.timeExploringS)}`,
  );
  if (isCylinder && record.minGravityG !== null) {
    lines.push(`- **Min Gravity Experienced:** ${record.minGravityG.toFixed(2)} g`);
  }
  lines.push(
    `- **Milestones (${unlocked.length}/${EXPEDITION_MILESTONES.length}):** ${
      unlocked.length > 0 ? unlocked.map((m) => m.label).join(', ') : 'None yet'
    }`,
    `- **Deep Link:** ${deepLinkUrl}`,
  );
  return lines.join('\n');
}

/** Formats filtered expedition journal entries as a clean, shareable Markdown field log. */
export function formatJournalEntriesMarkdown(input: {
  readonly entries: readonly ExpeditionJournalEntry[];
  readonly filter: JournalFilterMode;
  readonly worldName: string;
  readonly query?: string;
}): string {
  const { entries, filter, worldName, query } = input;
  const filterLabel =
    filter === 'pinned'
      ? 'Pinned'
      : filter === 'open-ring'
        ? 'Open Ring'
        : filter === 'oneill'
          ? "O'Neill"
          : filter === 'this-world'
            ? `This World (${worldName})`
            : 'All Worlds';
  const trimmedQuery = typeof query === 'string' ? query.trim() : '';
  const lines = [`# Arcward Expedition Log — ${filterLabel} (${entries.length})`];
  if (trimmedQuery) {
    lines.push(`_Search: "${trimmedQuery}"_`);
  }
  lines.push('');
  if (entries.length === 0) {
    lines.push('_No journal entries matched this filter._');
    return lines.join('\n');
  }
  for (const e of entries) {
    const pinPrefix = e.pinned ? '★ ' : '';
    const genName = formatJournalGeneratorName(e.generator);
    const stripPart = e.stripLabel ? ` · ${e.stripLabel}` : '';
    const gravPart = e.gravityG !== null ? ` · ${e.gravityG.toFixed(2)} g` : '';
    lines.push(
      `- **${pinPrefix}${e.worldName}** (${genName} · \`${e.generator}\` · ${e.habitatClass}${stripPart}) — ${e.note}`,
    );
    lines.push(
      `  - Coord: \`s=${Math.round(e.posS)} m, u=${Math.round(e.posU)} m\`, Alt: \`${formatAltitudeMetric(e.altitudeM)}\`${gravPart} (${e.mode})`,
    );
    if (e.deepLinkUrl) {
      lines.push(`  - Link: ${e.deepLinkUrl}`);
    }
  }
  return lines.join('\n');
}

/** True when Clean View is active on `html.aw-clean`, `body.aw-clean`, or `.aw-ui.aw-clean`. */
export function isExpeditionJournalCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore classList errors on minimal stubs.
  }
  try {
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore body classList errors on minimal stubs.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
    } catch {
      // Ignore querySelector failures on minimal stubs.
    }
  }
  return false;
}

/**
 * Guards collision-free `Alt+Shift+1` (`Digit1`, explicitly rejecting bare `Digit1` ring-class
 * switch and `Shift+1`) against IME, repeat, editable/Shadow DOM targets, open modals, and `.aw-clean`.
 */
export function shouldIgnoreExpeditionJournalHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (e.code !== 'Digit1') return true;
  const rawTarget =
    typeof e.composedPath === 'function' ? (e.composedPath()[0] ?? e.target) : e.target;
  if (
    isEditableKeyTarget(rawTarget as EventTarget | null | undefined) ||
    isEditableKeyTarget(doc.activeElement)
  ) {
    return true;
  }
  if (hasOpenModalDialog(doc)) return true;
  if (isExpeditionJournalCleanViewActive(doc)) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') != null) {
        return true;
      }
    } catch {
      // Ignore querySelector failures on minimal stubs.
    }
  }
  return false;
}

/**
 * Guards capture-phase `Escape` closing the Expedition Journal dialog against IME composition,
 * repeat, modifiers, editable inputs inside the dialog, higher modal dialogs, and Clean View.
 */
export function shouldHandleExpeditionJournalEscape(
  e: KeyboardEvent,
  doc: Document | null | undefined,
  ownDialog: HTMLDialogElement | null = null,
): boolean {
  if (!e || !doc) return false;
  if (e.code !== 'Escape') return false;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return false;
  if (e.altKey || e.shiftKey || e.ctrlKey || e.metaKey) return false;
  let rawTarget: unknown = null;
  try {
    rawTarget = typeof e.composedPath === 'function' ? (e.composedPath()[0] ?? e.target) : e.target;
  } catch {
    rawTarget = null;
  }
  const isOutsideOwnDialog = (node: unknown): boolean => {
    if (!ownDialog || !node || typeof ownDialog.contains !== 'function') return true;
    try {
      return !ownDialog.contains(node as Node);
    } catch {
      return true;
    }
  };
  const noActiveDoc = { activeElement: null };
  try {
    if (
      (isOutsideOwnDialog(rawTarget) &&
        isEditableKeyTarget(rawTarget as EventTarget | null | undefined, noActiveDoc)) ||
      (isOutsideOwnDialog(doc.activeElement) &&
        isEditableKeyTarget(doc.activeElement as EventTarget | null | undefined, noActiveDoc))
    ) {
      return false;
    }
  } catch {
    // Ignore editable check failures on minimal stubs.
  }
  if (isExpeditionJournalCleanViewActive(doc)) return false;
  if (ownDialog && typeof doc.querySelectorAll === 'function') {
    try {
      const openDialogs = Array.from(doc.querySelectorAll('dialog[open]'));
      if (openDialogs.length > 0 && openDialogs[openDialogs.length - 1] !== ownDialog) {
        return false;
      }
    } catch {
      // Ignore querySelectorAll failures on minimal stubs.
    }
  }
  return true;
}
