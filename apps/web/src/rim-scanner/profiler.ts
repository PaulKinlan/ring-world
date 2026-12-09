import { normalisePos, type RingPos, type RingSpec } from '@arcward/core';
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

export function resolveRimPreset(presetId: RimScannerPresetId, liveSpec?: RingSpec): PresetShape {
  if (presetId !== 'live') return PRESETS[presetId];
  if (!liveSpec) return PRESETS.great;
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
  const seedLow = Number(liveSpec.seed & 0xffffn);
  return {
    label: `Live (${liveSpec.name || liveSpec.ringClass})`,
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
  const presetId: RimScannerPresetId = input.presetId ?? 'live';
  const shape = resolveRimPreset(presetId, input.spec);
  const rangeM = normZero(
    clamp(finiteOr(input.rangeM, DEFAULT_SCAN_RANGE_M), MIN_SCAN_RANGE_M, MAX_SCAN_RANGE_M),
  );
  const headingRad = finiteOr(input.headingRad, 0);
  const headingDeg = normZero(floorMod(headingRad * RAD_TO_DEG, 360));

  const pos = input.pos
    ? normalisePos(
        {
          ts0: Number.isFinite(input.pos.ts0) ? Number.parseInt(String(input.pos.ts0), 10) || 0 : 0,
          s: finiteOr(input.pos.s, 0),
          u: finiteOr(input.pos.u, 0),
          h: finiteOr(input.pos.h, 12),
        },
        shape.circumferenceM,
      )
    : { ts0: 0, s: 0, u: 0, h: 12 };

  const baseAbsS = pos.ts0 * 262_144 + pos.s;
  const observerElevM = normZero(pos.h);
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
    const uAt = pos.u + dirU * distM;

    const proc = sampleProceduralTerrainM(sAt, uAt, shape);
    const terrainM = normZero(
      input.heightAt ? finiteOr(input.heightAt(sAt, uAt), proc.elevM) : proc.elevM,
    );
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

function isValidPresetId(v: unknown): v is RimScannerPresetId {
  return v === 'live' || v === 'great' || v === 'small' || v === 'bishop';
}

export function loadRimScannerPrefs(storage?: Pick<Storage, 'getItem'> | null): RimScannerPrefs {
  const defaults: RimScannerPrefs = { presetId: 'live', rangeM: DEFAULT_SCAN_RANGE_M };
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    const raw = target?.getItem(RIM_SCANNER_STORAGE_KEY);
    if (!raw) return defaults;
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
    const target = storage === undefined ? globalThis.localStorage : storage;
    target?.setItem(
      RIM_SCANNER_STORAGE_KEY,
      JSON.stringify({
        presetId: isValidPresetId(prefs.presetId) ? prefs.presetId : 'live',
        rangeM: normZero(
          clamp(finiteOr(prefs.rangeM, DEFAULT_SCAN_RANGE_M), MIN_SCAN_RANGE_M, MAX_SCAN_RANGE_M),
        ),
      }),
    );
  } catch {
    // Non-fatal in private browsing or quota-restricted environments.
  }
}
