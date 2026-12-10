import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clamp, datan2, dcos, dsin, floorMod } from '@arcward/detmath';

export type RimScannerPresetId = 'live' | 'great' | 'small' | 'bishop';

export type RimBiomeBand =
  | 'OCEAN'
  | 'COAST'
  | 'STEPPE'
  | 'TIMBERLINE'
  | 'ALPINE'
  | 'SPILL_PEAK'
  | 'RIMWALL';

export interface RimProfileSamplePoint {
  readonly index: number;
  readonly distM: number;
  readonly terrainM: number;
  readonly curvatureRiseM: number;
  readonly apparentHeightM: number;
  readonly gradePct: number;
  readonly losAngleDeg: number;
  readonly biome: RimBiomeBand;
}

export interface RimProfileResult {
  readonly presetId: RimScannerPresetId;
  readonly presetLabel: string;
  readonly radiusM: number;
  readonly widthM: number;
  readonly rangeM: number;
  readonly headingDeg: number;
  readonly observerElevM: number;
  readonly endCurvatureRiseM: number;
  readonly steepestGradePct: number;
  readonly horizonCrestAngleDeg: number;
  readonly horizonCrestDistM: number;
  readonly horizonCrestBiome: RimBiomeBand;
  readonly minTerrainM: number;
  readonly maxApparentM: number;
  readonly samples: readonly RimProfileSamplePoint[];
}

export interface RimScannerInput {
  readonly spec?: RingSpec;
  readonly pos?: RingPos;
  readonly headingRad?: number;
  readonly presetId?: RimScannerPresetId;
  readonly rangeM?: number;
  readonly heightAt?: (absS: number, u: number) => number;
}

export interface RimScannerPrefs {
  readonly presetId: RimScannerPresetId;
  readonly rangeM: number;
}

export const RIM_SCANNER_STORAGE_KEY = 'arcward.rim-scanner.v1';
export const MAX_RIM_SCANNER_PREFS_BYTES = 4096;
export const RIM_SCAN_COUNT = 48;
export const DEFAULT_SCAN_RANGE_M = 25_000;
const MIN_SCAN_RANGE_M = 2_000;
const MAX_SCAN_RANGE_M = 50_000;
const RAD_TO_DEG = 180 / Math.PI;

interface PresetShape {
  readonly label: string;
  readonly radiusM: number;
  readonly widthM: number;
  readonly circumferenceM: number;
  readonly oceanFraction: number;
  readonly rimWallHeightM: number;
  readonly seedFactor: number;
}

const PRESETS: Record<Exclude<RimScannerPresetId, 'live'>, PresetShape> = {
  great: {
    label: 'Great Ring',
    radiusM: 153_000_000_000,
    widthM: 1_600_000_000,
    circumferenceM: 2 * Math.PI * 153_000_000_000,
    oceanFraction: 0.5,
    rimWallHeightM: 102_000,
    seedFactor: 1.13,
  },
  small: {
    label: 'Small Ring',
    radiusM: 5_000_000,
    widthM: 320_000,
    circumferenceM: 2 * Math.PI * 5_000_000,
    oceanFraction: 0.45,
    rimWallHeightM: 102_000,
    seedFactor: 1.71,
  },
  bishop: {
    label: 'Bishop Ring',
    radiusM: 1_000_000,
    widthM: 500_000,
    circumferenceM: 2 * Math.PI * 1_000_000,
    oceanFraction: 0.35,
    rimWallHeightM: 102_000,
    seedFactor: 2.37,
  },
};

export function normZero(v: number): number {
  return !Number.isFinite(v) || v === 0 ? 0 : v;
}

function absVal(v: number): number {
  return v < 0 ? -v : v;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** Overflow-safe modular `absS` in `[0, circM)` (finite at `ts0 = 1e305`, `s = 1e308`). */
export function wrapRimScannerAbsS(pos: RingPos | null | undefined, circM: number): number {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return 0;
  if (!Number.isFinite(circM) || circM <= 0) return 0;
  const rawTs0 = Number.isFinite(pos.ts0) ? Math.trunc(pos.ts0) : 0;
  const rawS = Number.isFinite(pos.s) ? pos.s : 0;
  const tilesPerRing = circM / TILE_BASE_M;
  const tilePart = Number.isInteger(tilesPerRing)
    ? floorMod(rawTs0, tilesPerRing) * TILE_BASE_M
    : floorMod(rawTs0, circM) * TILE_BASE_M;
  const tileWrapped = Number.isFinite(tilePart) ? floorMod(tilePart, circM) : 0;
  const sWrapped = Number.isFinite(rawS) ? floorMod(rawS, circM) : 0;
  const sum = tileWrapped + sWrapped;
  const wrapped = Number.isFinite(sum) ? floorMod(sum, circM) : floorMod(tileWrapped, circM);
  return normZero(wrapped);
}

export function resolveRimPreset(presetId: RimScannerPresetId, liveSpec?: RingSpec): PresetShape {
  if (presetId !== 'live') {
    return typeof presetId === 'string' && Object.hasOwn(PRESETS, presetId)
      ? PRESETS[presetId as Exclude<RimScannerPresetId, 'live'>]
      : PRESETS.great;
  }
  if (!liveSpec || typeof liveSpec !== 'object' || Array.isArray(liveSpec)) return PRESETS.great;
  const radiusM =
    Number.isFinite(liveSpec.radiusM) && liveSpec.radiusM > 1000
      ? liveSpec.radiusM
      : PRESETS.great.radiusM;
  const widthM =
    Number.isFinite(liveSpec.widthM) && liveSpec.widthM > 1000
      ? liveSpec.widthM
      : PRESETS.great.widthM;
  const circumferenceM =
    Number.isFinite(liveSpec.circumferenceM) && liveSpec.circumferenceM > 1000
      ? liveSpec.circumferenceM
      : 2 * Math.PI * radiusM;
  const seedLow = typeof liveSpec.seed === 'bigint' ? Number(liveSpec.seed & 0xffffn) : 0;
  return {
    label: `Live (${liveSpec.name || liveSpec.ringClass || 'Ring'})`,
    radiusM,
    widthM,
    circumferenceM,
    oceanFraction: clamp(finiteOr(liveSpec.oceanFraction, 0.5), 0, 0.95),
    rimWallHeightM:
      Number.isFinite(liveSpec.rimWallHeightM) && liveSpec.rimWallHeightM > 1000
        ? liveSpec.rimWallHeightM
        : 102_000,
    seedFactor: 1 + (seedLow % 97) * 0.013,
  };
}

function classifyBiome(elevM: number, nearRimwall: boolean): RimBiomeBand {
  if (nearRimwall) return 'RIMWALL';
  if (elevM <= 0) return 'OCEAN';
  if (elevM < 45) return 'COAST';
  if (elevM < 420) return 'STEPPE';
  if (elevM < 1100) return 'TIMBERLINE';
  if (elevM < 2200) return 'ALPINE';
  return 'SPILL_PEAK';
}

function sampleProceduralTerrainM(
  absS: number,
  u: number,
  shape: PresetShape,
): { readonly elevM: number; readonly nearRimwall: boolean } {
  const halfW = shape.widthM * 0.5;
  const rimDist = halfW - absVal(u);
  if (rimDist <= 2500) {
    const t = clamp(1 - Math.max(0, rimDist) / 2500, 0, 1);
    return {
      elevM: t * Math.min(8000, shape.rimWallHeightM * 0.08),
      nearRimwall: true,
    };
  }
  const sKm = absS * 0.001 * shape.seedFactor;
  const uKm = u * 0.001 * shape.seedFactor;
  const macro = dsin(sKm * 0.075 + uKm * 0.05) * 950 + dcos(uKm * 0.11 - sKm * 0.04) * 650;
  const ridgeRaw = 1 - absVal(dsin(sKm * 0.24 - uKm * 0.19));
  const ridge = ridgeRaw * ridgeRaw * 1750;
  const detail = dsin(sKm * 0.72 + uKm * 0.63) * 160;
  const seaBias = (shape.oceanFraction - 0.35) * 900;
  return {
    elevM: normZero(macro + ridge + detail - seaBias - 120),
    nearRimwall: false,
  };
}

/**
 * Generates a deterministic 48-sample forward topographic cross-section & Ringworld
 * upward ground-curvature rise profile (`0..rangeM`) along the viewer's heading.
 */
export function sampleRimProfile(input: RimScannerInput): RimProfileResult {
  const safeInput: RimScannerInput =
    input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const presetId: RimScannerPresetId = isValidPresetId(safeInput.presetId)
    ? safeInput.presetId
    : 'live';
  const safeSpec =
    safeInput.spec && typeof safeInput.spec === 'object' && !Array.isArray(safeInput.spec)
      ? safeInput.spec
      : undefined;
  const shape = resolveRimPreset(presetId, safeSpec);
  const rangeM = normZero(
    clamp(finiteOr(safeInput.rangeM, DEFAULT_SCAN_RANGE_M), MIN_SCAN_RANGE_M, MAX_SCAN_RANGE_M),
  );
  const headingRad = finiteOr(safeInput.headingRad, 0);
  const headingDeg = normZero(floorMod(headingRad * RAD_TO_DEG, 360));

  const safePos =
    safeInput.pos && typeof safeInput.pos === 'object' && !Array.isArray(safeInput.pos)
      ? safeInput.pos
      : undefined;
  const baseAbsS = safePos ? wrapRimScannerAbsS(safePos, shape.circumferenceM) : 0;
  const posU = safePos ? finiteOr(safePos.u, 0) : 0;
  const observerElevM = normZero(safePos ? finiteOr(safePos.h, 12) : 12);
  const heightAtFn = typeof safeInput.heightAt === 'function' ? safeInput.heightAt : undefined;
  const dirS = dcos(headingRad);
  const dirU = dsin(headingRad);
  const stepM = rangeM / (RIM_SCAN_COUNT - 1);

  const samples: RimProfileSamplePoint[] = [];
  let minTerrainM = Number.POSITIVE_INFINITY;
  let maxApparentM = Number.NEGATIVE_INFINITY;
  let steepestGradePct = 0;
  let horizonCrestAngleDeg = -90;
  let horizonCrestDistM = 0;
  let horizonCrestBiome: RimBiomeBand = 'STEPPE';
  let prevTerrain = 0;

  for (let i = 0; i < RIM_SCAN_COUNT; i += 1) {
    const distM = normZero(i * stepM);
    const sAt = floorMod(baseAbsS + dirS * distM, shape.circumferenceM);
    const uAt = posU + dirU * distM;

    const proc = sampleProceduralTerrainM(sAt, uAt, shape);
    let customElev: number | undefined;
    if (heightAtFn) {
      try {
        customElev = heightAtFn(sAt, uAt);
      } catch {
        customElev = undefined;
      }
    }
    const terrainM = normZero(finiteOr(customElev, proc.elevM));
    const curvatureRiseM = normZero((distM * distM) / (2 * shape.radiusM));
    const apparentHeightM = normZero(terrainM + curvatureRiseM);

    const gradePct = i === 0 ? 0 : normZero(((terrainM - prevTerrain) / Math.max(1, stepM)) * 100);
    prevTerrain = terrainM;

    const losAngleDeg =
      i === 0 ? 0 : normZero(datan2(apparentHeightM - observerElevM, distM) * RAD_TO_DEG);

    const biome = classifyBiome(terrainM, proc.nearRimwall);

    if (terrainM < minTerrainM) minTerrainM = terrainM;
    if (apparentHeightM > maxApparentM) maxApparentM = apparentHeightM;
    if (absVal(gradePct) > absVal(steepestGradePct)) {
      steepestGradePct = gradePct;
    }
    if (i > 0 && losAngleDeg > horizonCrestAngleDeg) {
      horizonCrestAngleDeg = losAngleDeg;
      horizonCrestDistM = distM;
      horizonCrestBiome = biome;
    }

    samples.push({
      index: i,
      distM,
      terrainM,
      curvatureRiseM,
      apparentHeightM,
      gradePct,
      losAngleDeg,
      biome,
    });
  }

  const last = samples[samples.length - 1];
  return {
    presetId,
    presetLabel: shape.label,
    radiusM: shape.radiusM,
    widthM: shape.widthM,
    rangeM,
    headingDeg,
    observerElevM,
    endCurvatureRiseM: last ? last.curvatureRiseM : 0,
    steepestGradePct: normZero(steepestGradePct),
    horizonCrestAngleDeg: normZero(horizonCrestAngleDeg < -89 ? 0 : horizonCrestAngleDeg),
    horizonCrestDistM: normZero(horizonCrestDistM),
    horizonCrestBiome,
    minTerrainM: normZero(Number.isFinite(minTerrainM) ? minTerrainM : 0),
    maxApparentM: normZero(Number.isFinite(maxApparentM) ? maxApparentM : 0),
    samples,
  };
}

export function isValidRimScannerPresetId(v: unknown): v is RimScannerPresetId {
  return v === 'live' || v === 'great' || v === 'small' || v === 'bishop';
}

function isValidPresetId(v: unknown): v is RimScannerPresetId {
  return isValidRimScannerPresetId(v);
}

export function loadRimScannerPrefs(storage?: Pick<Storage, 'getItem'> | null): RimScannerPrefs {
  const defaults: RimScannerPrefs = { presetId: 'live', rangeM: DEFAULT_SCAN_RANGE_M };
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    const raw = target?.getItem(RIM_SCANNER_STORAGE_KEY);
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_RIM_SCANNER_PREFS_BYTES) {
      return defaults;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;
    const rec = parsed as Record<string, unknown>;
    const presetId =
      Object.hasOwn(rec, 'presetId') && isValidPresetId(rec.presetId)
        ? rec.presetId
        : defaults.presetId;
    const rangeM =
      Object.hasOwn(rec, 'rangeM') && typeof rec.rangeM === 'number' && Number.isFinite(rec.rangeM)
        ? normZero(clamp(rec.rangeM, MIN_SCAN_RANGE_M, MAX_SCAN_RANGE_M))
        : defaults.rangeM;
    return { presetId, rangeM };
  } catch {
    return defaults;
  }
}

export function saveRimScannerPrefs(
  prefs: RimScannerPrefs,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const safePrefs =
      prefs && typeof prefs === 'object' && !Array.isArray(prefs) ? prefs : undefined;
    const target = storage === undefined ? globalThis.localStorage : storage;
    target?.setItem(
      RIM_SCANNER_STORAGE_KEY,
      JSON.stringify({
        presetId: isValidPresetId(safePrefs?.presetId) ? safePrefs.presetId : 'live',
        rangeM: normZero(
          clamp(
            finiteOr(safePrefs?.rangeM, DEFAULT_SCAN_RANGE_M),
            MIN_SCAN_RANGE_M,
            MAX_SCAN_RANGE_M,
          ),
        ),
      }),
    );
  } catch {
    // Non-fatal in private browsing or quota-restricted environments.
  }
}
