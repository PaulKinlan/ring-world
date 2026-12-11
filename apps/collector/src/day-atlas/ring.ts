// Daily ring resolution and authoritative sector/feature validation against the day's ring
// (`@arcward/address`, `@arcward/ringspec`, `@arcward/worldgen`, task collector-day-atlas #4922).
import {
  type DailyRing,
  dayNumber,
  dayOf,
  decodeSector,
  encodeSector,
  formatAddress,
  ringOfTheDay,
} from '@arcward/address';
import {
  featureRefKey,
  parseFeatureRefKey,
  parseSectorKey,
  type RingSpec,
  sectorKey,
} from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import {
  type RingContext,
  registerAllWorldGenerators,
  ringContext,
  sectorBoundsFor,
  sectorFeatures,
} from '@arcward/worldgen';

/** First UTC day the Ring of the Day calendar records shared data for (`design 51`). */
export const DAY_ATLAS_EPOCH = '2026-12-11';
const DAY_ATLAS_EPOCH_NUM = dayNumber(DAY_ATLAS_EPOCH) as number;

const MAX_CACHED_RINGS = 4;
const MAX_CACHED_SECTORS_PER_RING = 256;
const POSITIVE_INT_RE = /^[1-9]\d{0,5}$/;

export type DayTimeRelation = 'past' | 'today' | 'future';

export interface DailyRingMeta {
  readonly date: string;
  readonly dayNum: number;
  readonly name: string;
  readonly kind: string;
  readonly ringKey: string;
  readonly address: string;
}

export interface DailyRingRuntime {
  readonly daily: DailyRing;
  readonly meta: DailyRingMeta;
  readonly spec: RingSpec;
  readonly ctx: RingContext;
  readonly featureIdCache: Map<string, ReadonlySet<number>>;
}

export interface ValidatedSector {
  readonly i: number;
  readonly j: number;
  readonly sectorId: string;
  readonly sectorWord: string;
}

export interface ValidatedFeature {
  readonly id: number;
  readonly featureKey: string;
}

export type SectorCheckResult =
  | { readonly ok: true; readonly sector: ValidatedSector }
  | {
      readonly ok: false;
      readonly code: 'invalid_input' | 'unknown_sector';
      readonly error: string;
    };

export type FeatureCheckResult =
  | { readonly ok: true; readonly feature: ValidatedFeature | null }
  | {
      readonly ok: false;
      readonly code: 'invalid_input' | 'unknown_feature';
      readonly error: string;
    };

const ringRuntimeCache = new Map<string, DailyRingRuntime>();

/** Validates an exact `yyyy-mm-dd` UTC calendar date string and returns its day number. */
export function parseDayDate(raw: string): { date: string; dayNum: number } | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const n = dayNumber(trimmed);
  if (n === undefined) return null;
  return { date: trimmed, dayNum: n };
}

/** True when `date` is strictly before the first Ring of the Day calendar date (`2026-12-11`). */
export function isBeforeEpoch(dayNum: number): boolean {
  return dayNum < DAY_ATLAS_EPOCH_NUM;
}

/** Classifies a validated `dayNum` against `nowMs` in UTC (`00:00 UTC` boundary). */
export function classifyDayDate(dayNum: number, nowMs: number): DayTimeRelation {
  const todayNum = dayNumber(dayOf(nowMs)) as number;
  if (dayNum > todayNum) return 'future';
  if (dayNum === todayNum) return 'today';
  return 'past';
}

/** Lightweight metadata for a day's ring (no terrain/worldgen context constructed). */
export function resolveDailyRingMeta(date: string): DailyRingMeta {
  const daily = ringOfTheDay(date);
  const { spec } = ringSpecFromName(daily.address.ring, daily.address.overrides);
  return {
    date: daily.date,
    dayNum: daily.day,
    name: daily.ring,
    kind: daily.kind,
    ringKey: ringKey(spec),
    address: formatAddress(daily.address),
  };
}

/**
 * Resolves and LRU-caches the full `@arcward/worldgen` `RingContext` for a daily ring
 * so repeated survey checks against today's ring never rebuild ring tables.
 */
export function resolveDailyRingRuntime(date: string): DailyRingRuntime {
  const cached = ringRuntimeCache.get(date);
  if (cached) {
    ringRuntimeCache.delete(date);
    ringRuntimeCache.set(date, cached);
    return cached;
  }
  registerAllWorldGenerators();
  const daily = ringOfTheDay(date);
  const { spec } = ringSpecFromName(daily.address.ring, daily.address.overrides);
  const ctx = ringContext(spec);
  const meta: DailyRingMeta = {
    date: daily.date,
    dayNum: daily.day,
    name: daily.ring,
    kind: daily.kind,
    ringKey: ringKey(spec),
    address: formatAddress(daily.address),
  };
  const runtime: DailyRingRuntime = {
    daily,
    meta,
    spec,
    ctx,
    featureIdCache: new Map(),
  };
  if (ringRuntimeCache.size >= MAX_CACHED_RINGS) {
    const oldest = ringRuntimeCache.keys().next().value;
    if (oldest !== undefined) ringRuntimeCache.delete(oldest);
  }
  ringRuntimeCache.set(date, runtime);
  return runtime;
}

/**
 * Parses a sector identifier (canonical `"i/j"` or pronounceable sector word `"tavu-mirel"`)
 * and verifies that sector `(i, j)` exists on `spec` via `sectorBoundsFor`.
 */
export function validateSectorForRing(spec: RingSpec, rawSectorId: unknown): SectorCheckResult {
  if (typeof rawSectorId !== 'string') {
    return { ok: false, code: 'invalid_input', error: 'sectorId must be a string' };
  }
  const trimmed = rawSectorId.trim();
  if (trimmed.length === 0 || trimmed.length > 48) {
    return { ok: false, code: 'invalid_input', error: 'invalid sectorId' };
  }

  let i: number;
  let j: number;
  const parsedKey = parseSectorKey(trimmed);
  if (parsedKey) {
    i = parsedKey.i;
    j = parsedKey.j;
  } else {
    const decoded = decodeSector(trimmed);
    if (!decoded) {
      return { ok: false, code: 'invalid_input', error: 'invalid sectorId format' };
    }
    i = decoded[0];
    j = decoded[1];
  }

  try {
    sectorBoundsFor(spec, i, j);
  } catch {
    return {
      ok: false,
      code: 'unknown_sector',
      error: 'sectorId is outside this ring',
    };
  }

  const sectorId = sectorKey(i, j);
  const sectorWord = encodeSector(i, j);
  return { ok: true, sector: { i, j, sectorId, sectorWord } };
}

function validFeatureIdsForSector(
  runtime: DailyRingRuntime,
  sector: ValidatedSector,
): ReadonlySet<number> {
  const cached = runtime.featureIdCache.get(sector.sectorId);
  if (cached) {
    runtime.featureIdCache.delete(sector.sectorId);
    runtime.featureIdCache.set(sector.sectorId, cached);
    return cached;
  }
  const generated = sectorFeatures(runtime.ctx, sector.i, sector.j);
  const ids = new Set<number>();
  for (const f of generated.features) {
    ids.add(f.id);
  }
  if (runtime.featureIdCache.size >= MAX_CACHED_SECTORS_PER_RING) {
    const oldest = runtime.featureIdCache.keys().next().value;
    if (oldest !== undefined) runtime.featureIdCache.delete(oldest);
  }
  runtime.featureIdCache.set(sector.sectorId, ids);
  return ids;
}

/**
 * Parses an optional `featureId` (positive integer, positive integer string, or canonical
 * `FeatureRef` `"i/j/id"` matching `sector`) and verifies that feature actually exists in
 * `sectorFeatures(runtime.ctx, sector.i, sector.j)`.
 */
export function validateFeatureForRingSector(
  runtime: DailyRingRuntime,
  sector: ValidatedSector,
  rawFeatureId: unknown,
): FeatureCheckResult {
  if (rawFeatureId === undefined || rawFeatureId === null) {
    return { ok: true, feature: null };
  }

  let featureId: number;
  if (typeof rawFeatureId === 'number') {
    if (!Number.isSafeInteger(rawFeatureId) || rawFeatureId < 1 || rawFeatureId > 1_000_000) {
      return { ok: false, code: 'invalid_input', error: 'featureId must be a positive integer' };
    }
    featureId = rawFeatureId;
  } else if (typeof rawFeatureId === 'string') {
    const trimmed = rawFeatureId.trim();
    if (POSITIVE_INT_RE.test(trimmed)) {
      featureId = Number(trimmed);
    } else {
      const ref = parseFeatureRefKey(trimmed);
      if (!ref || ref.id < 1) {
        return { ok: false, code: 'invalid_input', error: 'invalid featureId format' };
      }
      if (ref.i !== sector.i || ref.j !== sector.j) {
        return {
          ok: false,
          code: 'invalid_input',
          error: 'featureId sector does not match sectorId',
        };
      }
      featureId = ref.id;
    }
  } else {
    return { ok: false, code: 'invalid_input', error: 'invalid featureId type' };
  }

  const validIds = validFeatureIdsForSector(runtime, sector);
  if (!validIds.has(featureId)) {
    return {
      ok: false,
      code: 'unknown_feature',
      error: 'featureId does not exist in this sector',
    };
  }

  return {
    ok: true,
    feature: {
      id: featureId,
      featureKey: featureRefKey({ i: sector.i, j: sector.j, id: featureId }),
    },
  };
}
