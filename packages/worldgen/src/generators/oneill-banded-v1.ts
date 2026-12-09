// Option B banded O'Neill cylinder habitat generator (`'oneill-banded-v1'`, design 36, #2219).
// Pure deterministic math via @arcward/detmath + @arcward/noise (zero Math.sin/cos/exp/pow,
// zero import.meta.glob -> identical across Node, browsers, and Cloudflare workerd).
//
// Exact shared Option B strip-phase convention with renderer PR 4B & ring-spec.ts:126:
//   bands = 6 (even integer >= 2) -> bandPairs = bands / 2 = 3 (3 land + 3 window strips, 60 deg each)
//   f = floorMod(sAbsM, C) / C in [0, 1)
//   p = floorMod(f * bandPairs, 1) in [0, 1)
//   - p < 0.5  (floor(f * 6) % 2 === 0) -> Land strip (pastoral terrain + beveled cliff shoulders)
//   - p >= 0.5 (floor(f * 6) % 2 === 1) -> Window strip (recessed glazing deck + longitudinal mullions)
import {
  type CapsuleHit,
  type CoarseSample,
  deltaPosS,
  floorMod,
  type Ground,
  type MaterialId,
  normalisePos,
  type OverviewData,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type TileKey,
} from '@arcward/core';
import { clamp, dcos, dhypot, dsin, smoothstep } from '@arcward/detmath';
import { fbm2, ridged2 } from '@arcward/noise';
import {
  LOCAL_CELL0_M,
  type RingContext,
  SEA_LEVEL_M,
  TERRAIN_OCTAVES,
} from '../context/ring-context.ts';
import { overviewTexelCoords } from '../overview/overview.ts';
import { assertTileLevel, octavesForLevel } from '../terrain/layers.ts';
import type { WorldGenerator } from './types.ts';
import { extractOneillTileOutput, getOneillTileRuntime, sumOctaveNorm } from './wasm/runtime.ts';

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const END_CAP_FOOTHILL_START = 0.84;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

/** Classic Island Three total strip count per `ring-spec.ts:126`: 6 alternating 60 deg strips (3 land + 3 window). */
export const DEFAULT_BANDED_STRIPS = 6;
/** Classic Island Three alternating land/window pair count (`DEFAULT_BANDED_STRIPS / 2 = 3`). */
export const DEFAULT_BANDED_PAIRS = 3;
/** Phase half-width of structural retaining-wall/mullion transition around p = 0.0 and p = 0.5. */
export const BAND_MULLION_HALF_PHASE = 0.025;
/** Phase width inside each land strip over which terrain bevels cleanly down to the retaining wall. */
const LAND_SHOULDER_PHASE = 0.065;
/** Recessed elevation of the structural window glazing deck, metres. */
const WINDOW_DECK_HEIGHT_M = -8.0;
/** Raised retaining-wall sill height along p = 0.0 / p = 0.5 edges, metres. */
const MULLION_RIB_HEIGHT_M = 2.5;
/** Cool glazed-steel albedo for window strips in coarse overview samples. */
const WINDOW_GLAZE_ALBEDO: readonly [number, number, number] = [0.14, 0.22, 0.3];
const MULLION_STEEL_ALBEDO: readonly [number, number, number] = [0.36, 0.4, 0.44];

/** Shared Option B strip-phase & window-mask sample at circumferential coordinate `sAbsM`. */
export interface WindowBandSample {
  readonly active: boolean;
  /** Total alternating strips (`bandPairs * 2`, e.g. `6` for classic Island Three). */
  readonly bands: number;
  /** Alternating land/window pair count (`bands / 2`, e.g. `3` for classic Island Three). */
  readonly bandPairs: number;
  /** Periodic strip phase in `[0, 1)`: `< 0.5` land, `>= 0.5` window. */
  readonly phase: number;
  /** True when `active && phase >= 0.5`. */
  readonly isWindow: boolean;
  /** Zero-based strip pair index in `[0, bandPairs - 1]`. */
  readonly stripIndex: number;
  /** Phase distance to the nearest land/window boundary (`0.0`, `0.5`, `1.0`) in `[0, 0.25]`. */
  readonly edgeDistancePhase: number;
  /** Smooth `[0, 1]` mask: `0` interior land, `1` interior window glazing. */
  readonly windowMask: number;
}

/**
 * Resolves the active alternating land/window pair count for a `RingSpec`:
 * - Returns `0` for open rings (`ends !== 'caps'`).
 * - `bands <= 1` (or omitted): Option A continuous land (`0`), except when `generator === 'oneill-banded-v1'`
 *   where it defaults to `DEFAULT_BANDED_PAIRS` (`3`, i.e. 6 strips of 60 deg).
 * - Even `bands >= 2` (canonical `ring-spec.ts:126` contract, e.g. `bands: 6`): returns `bands / 2` pairs (`3`).
 * - Odd `bands >= 3` (defensive compatibility with pair counts): returns `bands` pairs (clamped to `<= 12`).
 */
export function resolveCylinderBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands;
  const isBandedGen = spec.generator === 'oneill-banded-v1';
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const n = Math.floor(raw);
    if (n <= 1) return isBandedGen ? DEFAULT_BANDED_PAIRS : 0;
    const pairs = n % 2 === 0 ? n / 2 : n;
    return Math.min(12, Math.max(1, pairs));
  }
  return isBandedGen ? DEFAULT_BANDED_PAIRS : 0;
}

/**
 * Exact Option B strip phase `p = floorMod((floorMod(s, C) / C) * bandPairs, 1)` in `[0, 1)`.
 * Shared bit-for-bit with the Option B renderer (`p < 0.5` land, `p >= 0.5` window).
 */
export function stripPhaseAt(circumferenceM: number, sAbsM: number, bandPairs: number): number {
  if (
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !Number.isFinite(bandPairs) ||
    bandPairs <= 0
  ) {
    return 0;
  }
  const safeS = Number.isFinite(sAbsM) ? sAbsM : 0;
  const f = floorMod(safeS, circumferenceM) / circumferenceM;
  return floorMod(f * bandPairs, 1);
}

/** True when circumferential coordinate `sAbsM` lies inside a transparent window strip (`p >= 0.5`). */
export function isWindowStrip(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  sAbsM: number,
): boolean {
  if (!spec || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) return false;
  const pairs = resolveCylinderBandPairs(spec);
  if (pairs <= 0) return false;
  return stripPhaseAt(spec.circumferenceM, sAbsM, pairs) >= 0.5;
}

/** Evaluates full Option B strip-phase, strip index, boundary distance, and smooth window mask. */
export function sampleWindowBand(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  sAbsM: number,
): WindowBandSample {
  if (!spec || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) {
    return {
      active: false,
      bands: 0,
      bandPairs: 0,
      phase: 0,
      isWindow: false,
      stripIndex: 0,
      edgeDistancePhase: 0.25,
      windowMask: 0,
    };
  }
  const bandPairs = resolveCylinderBandPairs(spec);
  if (bandPairs <= 0) {
    return {
      active: false,
      bands: 0,
      bandPairs: 0,
      phase: 0,
      isWindow: false,
      stripIndex: 0,
      edgeDistancePhase: 0.25,
      windowMask: 0,
    };
  }
  const safeS = Number.isFinite(sAbsM) ? sAbsM : 0;
  const f = floorMod(safeS, spec.circumferenceM) / spec.circumferenceM;
  const scaled = f * bandPairs;
  const stripIndex = Math.min(bandPairs - 1, Math.max(0, Math.floor(scaled)));
  const phase = floorMod(scaled, 1);
  const isWindow = phase >= 0.5;
  const distToZero = Math.min(phase, 1 - phase);
  const distToHalf = Math.abs(phase - 0.5);
  const edgeDistancePhase = Math.min(distToZero, distToHalf);
  const signedWin = isWindow ? edgeDistancePhase : -edgeDistancePhase;
  const windowMask = smoothstep(-BAND_MULLION_HALF_PHASE, BAND_MULLION_HALF_PHASE, signedWin);
  return {
    active: true,
    bands: bandPairs * 2,
    bandPairs,
    phase,
    isWindow,
    stripIndex,
    edgeDistancePhase,
    windowMask,
  };
}

function reliefAmplitudeM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  return clamp(r * 0.026, 42, 220);
}

function endCapFoothillM(ctx: RingContext, uNorm: number): number {
  const absU = Math.abs(uNorm);
  if (absU <= END_CAP_FOOTHILL_START) return 0;
  const t = smoothstep(END_CAP_FOOTHILL_START, 1.0, absU);
  const peak = clamp(ctx.spec.radiusM * 0.042, 65, 300);
  const terrace = t + 0.05 * dsin(t * TWO_PI * 3);
  return Math.max(0, terrace) * peak;
}

function evalBandedHeightAtPhase(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  phase: number,
  edgeDist: number,
  amp: number,
  octaves: number,
): number {
  const isWindow = phase >= 0.5;
  if (isWindow) {
    // Structural window glazing deck with raised edge mullions & central longitudinal spine rib.
    const edgeRib = 1 - smoothstep(0.0, BAND_MULLION_HALF_PHASE, edgeDist);
    const centerDist = Math.abs(phase - 0.75);
    const centerRib = (1 - smoothstep(0.0, 0.012, centerDist)) * 0.65;
    const ribLift = Math.max(edgeRib, centerRib) * (MULLION_RIB_HEIGHT_M - WINDOW_DECK_HEIGHT_M);
    // Gentle structural sill near end caps.
    const capSill = smoothstep(0.92, 1.0, Math.abs(uNorm)) * 12.0;
    return WINDOW_DECK_HEIGHT_M + ribLift + capSill;
  }

  // Land strip (`phase < 0.5`): pastoral rolling hills + meandering axial stream + beveled cliff shoulder.
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 3.0;
  const macroNoise = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);
  // Center stream along the middle of each land strip (`phase ~= 0.25`).
  const stripCenterOffset = (phase - 0.25) * 4.0; // [-1, 1] across the land strip
  const meander = 0.24 * dsin(uNorm * TWO_PI * 1.5 + ctx.builderBandPhase);
  const distStream = Math.abs(stripCenterOffset - meander);
  const waterBias = (0.32 - clamp(ctx.spec.oceanFraction, 0, 1)) * 0.75;
  const streamCut =
    (1 - smoothstep(0.08, 0.32, distStream)) * clamp(ctx.spec.oceanFraction * 1.25, 0.12, 0.75);
  const macroH = (macroNoise * 0.6 + waterBias - streamCut * 0.55) * amp;

  let localH = 0;
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  if (safeOct > 0) {
    const lx = sWrapM * INV_LOCAL_CELL0;
    const ly = uM * INV_LOCAL_CELL0;
    const localOct =
      safeOct === TERRAIN_OCTAVES
        ? ctx.localOctaves
        : {
            octaves: safeOct,
            lacunarity: ctx.localOctaves.lacunarity,
            gain: ctx.localOctaves.gain,
            firstPeriodX: ctx.localOctaves.firstPeriodX,
            firstPeriodY: 0,
          };
    const hills = fbm2(ctx.fbmSeed, lx, ly, localOct);
    const ridges = ridged2(ctx.ridgedSeed, lx, ly, localOct) - 0.35;
    localH = (hills * 0.72 + ridges * 0.28) * amp * 0.52;
  }

  const capLift = endCapFoothillM(ctx, uNorm);
  const terraceWave =
    0.035 * amp * dcos(uNorm * TWO_PI * 4) * smoothstep(0.25, 0.75, Math.abs(uNorm));
  const rawLandH = macroH + localH + capLift + terraceWave;

  // Beveled cliff/retaining-wall shoulder cleanly tying land strip edges to the mullion sill.
  if (edgeDist < LAND_SHOULDER_PHASE) {
    const interiorT = smoothstep(0.0, LAND_SHOULDER_PHASE, edgeDist);
    const shoulderShelf = MULLION_RIB_HEIGHT_M + 14.0 * smoothstep(0.0, 0.5, interiorT);
    return shoulderShelf + (rawLandH - shoulderShelf) * interiorT;
  }
  return rawLandH;
}

function evalBandedHeight(ctx: RingContext, sAbsM: number, uM: number, octaves: number): number {
  const c = ctx.spec.circumferenceM;
  const sWrapM = floorMod(sAbsM, c);
  const sNorm = sWrapM / c;
  const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
  const pairs = resolveCylinderBandPairs(ctx.spec) || DEFAULT_BANDED_PAIRS;
  const phase = floorMod(sNorm * pairs, 1);
  const edgeDist = Math.min(Math.min(phase, 1 - phase), Math.abs(phase - 0.5));
  const amp = reliefAmplitudeM(ctx);
  return evalBandedHeightAtPhase(ctx, sWrapM, sNorm, uM, uNorm, phase, edgeDist, amp, octaves);
}

function classifyBandedMaterial(
  ctx: RingContext,
  heightM: number,
  uNorm: number,
  phase: number,
  edgeDist: number,
): MaterialId {
  const ids = ctx.materialIds;
  if (phase >= 0.5) return ids.foundation;
  if (edgeDist < BAND_MULLION_HALF_PHASE) return ids.foundation;
  if (edgeDist < LAND_SHOULDER_PHASE * 0.65) return ids.rock;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  const amp = reliefAmplitudeM(ctx);
  if (heightM < 3.5) return ids.sand;
  if (heightM > amp * 1.55) return ids.snow;
  if (Math.abs(uNorm) > 0.94 && heightM > amp * 0.9) return ids.rock;
  if (heightM > amp * 1.12) return ids.rock;
  return ids.grass;
}

function bandedHeightAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  octaves: number = TERRAIN_OCTAVES,
): number {
  const safeTs0 = Number.isFinite(ts0) ? ts0 : 0;
  const safeS = Number.isFinite(s) ? s : 0;
  const safeU = Number.isFinite(u) ? u : 0;
  return evalBandedHeight(ctx, safeTs0 * TILE_BASE_M + safeS, safeU, octaves);
}

function bandedMaterialAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  heightM?: number,
): MaterialId {
  const safeTs0 = Number.isFinite(ts0) ? ts0 : 0;
  const safeS = Number.isFinite(s) ? s : 0;
  const safeU = Number.isFinite(u) ? u : 0;
  const sAbsM = safeTs0 * TILE_BASE_M + safeS;
  const c = ctx.spec.circumferenceM;
  const pairs = resolveCylinderBandPairs(ctx.spec) || DEFAULT_BANDED_PAIRS;
  const phase = stripPhaseAt(c, sAbsM, pairs);
  const edgeDist = Math.min(Math.min(phase, 1 - phase), Math.abs(phase - 0.5));
  const h =
    heightM !== undefined && Number.isFinite(heightM)
      ? heightM
      : evalBandedHeight(ctx, sAbsM, safeU, TERRAIN_OCTAVES);
  const uNorm = clamp(safeU * ctx.invHalfWidthM, -1, 1);
  return classifyBandedMaterial(ctx, h, uNorm, phase, edgeDist);
}

function bandedSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const c = ctx.spec.circumferenceM;
  const sAbsM = safeS * c;
  const uM = safeU * ctx.halfWidthM;
  const pairs = resolveCylinderBandPairs(ctx.spec) || DEFAULT_BANDED_PAIRS;
  const phase = floorMod(safeS * pairs, 1);
  const edgeDist = Math.min(Math.min(phase, 1 - phase), Math.abs(phase - 0.5));
  const amp = reliefAmplitudeM(ctx);
  const heightM = evalBandedHeightAtPhase(ctx, sAbsM, safeS, uM, safeU, phase, edgeDist, amp, 3);
  const material = classifyBandedMaterial(ctx, heightM, safeU, phase, edgeDist);
  const isWindow = phase >= 0.5;
  if (isWindow) {
    const onMullion = edgeDist < BAND_MULLION_HALF_PHASE || Math.abs(phase - 0.75) < 0.012;
    return {
      heightM,
      albedo: onMullion ? MULLION_STEEL_ALBEDO : WINDOW_GLAZE_ALBEDO,
      water: false,
      material,
    };
  }
  const water = heightM <= SEA_LEVEL_M;
  const mat = ctx.materialsById[material];
  const baseRgb = mat ? mat.baseColorRGB : ([0.26, 0.44, 0.22] as const);
  const albedo: readonly [number, number, number] = water
    ? [0.06, 0.2, 0.36]
    : [clamp(baseRgb[0], 0, 1), clamp(baseRgb[1], 0, 1), clamp(baseRgb[2], 0, 1)];
  return { heightM, albedo, water, material };
}

const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colStripOff = new Float64Array(TILE_HEIGHT_SAMPLES);
const colWinBase = new Float64Array(TILE_HEIGHT_SAMPLES);
const colShoulderT = new Float64Array(TILE_HEIGHT_SAMPLES);
const colShoulderShelf = new Float64Array(TILE_HEIGHT_SAMPLES);
const colPhase = new Float64Array(TILE_HEIGHT_SAMPLES);
const colEdgeDist = new Float64Array(TILE_HEIGHT_SAMPLES);
const colWinFlag = new Uint8Array(TILE_HEIGHT_SAMPLES);

function bandedGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(`oneill-banded-v1: tile coordinates (${ts}, ${tu}) must be safe integers`);
  }
  const step = 1 << level;
  const octaves = octavesForLevel(level);
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  const tilesAround0 = ctx.tilesAround0;
  const wrappedTs = tilesAround0 % step === 0 ? floorMod(ts, tilesAround0 / step) : ts;
  const baseSM = wrappedTs * step * TILE_BASE_M;
  const baseUM = tu * step * TILE_BASE_M;

  const c = ctx.spec.circumferenceM;
  const invC = 1 / c;
  const pairs = resolveCylinderBandPairs(ctx.spec) || DEFAULT_BANDED_PAIRS;
  const amp = reliefAmplitudeM(ctx);
  const oceanFrac = clamp(ctx.spec.oceanFraction, 0, 1);
  const waterBias = (0.32 - oceanFrac) * 0.75;
  const streamMul = clamp(ctx.spec.oceanFraction * 1.25, 0.12, 0.75);

  const rt = Math.abs(baseUM) < 1e14 ? getOneillTileRuntime(ctx, safeOct) : null;
  if (rt !== null) {
    let anyLand = 0;
    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const sWrapM = floorMod(baseSM + (col - 1) * step, c);
      const sNorm = sWrapM * invC;
      const phase = floorMod(sNorm * pairs, 1);
      const edgeDist = Math.min(Math.min(phase, 1 - phase), Math.abs(phase - 0.5));
      const isWin = phase >= 0.5;
      rt.colEdgeClass[col] =
        isWin || edgeDist < BAND_MULLION_HALF_PHASE
          ? 1
          : edgeDist < LAND_SHOULDER_PHASE * 0.65
            ? 2
            : 0;
      if (isWin) {
        rt.colWin[col] = 1;
        const edgeRib = 1 - smoothstep(0.0, BAND_MULLION_HALF_PHASE, edgeDist);
        const centerDist = Math.abs(phase - 0.75);
        const centerRib = (1 - smoothstep(0.0, 0.012, centerDist)) * 0.65;
        const ribLift =
          Math.max(edgeRib, centerRib) * (MULLION_RIB_HEIGHT_M - WINDOW_DECK_HEIGHT_M);
        rt.colWinBase[col] = WINDOW_DECK_HEIGHT_M + ribLift;
      } else {
        anyLand = 1;
        rt.colWin[col] = 0;
        rt.colMacroX[col] = sNorm * ctx.builderPeriodS;
        rt.colLx[col] = sWrapM * INV_LOCAL_CELL0;
        rt.colStreamB[col] = (phase - 0.25) * 4.0;
        if (edgeDist < LAND_SHOULDER_PHASE) {
          const interiorT = smoothstep(0.0, LAND_SHOULDER_PHASE, edgeDist);
          rt.colShoulderT[col] = interiorT;
          rt.colShoulderShelf[col] = MULLION_RIB_HEIGHT_M + 14.0 * smoothstep(0.0, 0.5, interiorT);
        } else {
          rt.colShoulderT[col] = -1;
        }
      }
    }
    for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
      const uM = baseUM + (row - 1) * step;
      const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
      rt.rowUNorm[row] = uNorm;
      rt.rowMacroY[row] = uNorm * 3.0;
      rt.rowLy[row] = uM * INV_LOCAL_CELL0;
      rt.rowStreamA[row] = 0.24 * dsin(uNorm * TWO_PI * 1.5 + ctx.builderBandPhase);
      const capLift = endCapFoothillM(ctx, uNorm);
      const terraceWave =
        0.035 * amp * dcos(uNorm * TWO_PI * 4) * smoothstep(0.25, 0.75, Math.abs(uNorm));
      rt.rowBaseH[row] = capLift + terraceWave;
      rt.rowWinSill[row] = smoothstep(0.92, 1.0, Math.abs(uNorm)) * 12.0;
    }
    const ids = ctx.materialIds;
    rt.exports.evalOneillTile(
      ctx.builderOctaves.firstPeriodX,
      ctx.builderOctaves.octaves,
      ctx.builderOctaves.gain,
      sumOctaveNorm(ctx.builderOctaves, ctx.builderOctaves.octaves),
      ctx.localOctaves.firstPeriodX,
      safeOct,
      ctx.localOctaves.gain,
      safeOct > 0 ? sumOctaveNorm(ctx.localOctaves, safeOct) : 1,
      amp,
      0.6,
      waterBias,
      0.08,
      0.32,
      streamMul,
      0.55,
      0.52,
      1.12,
      0.9,
      1,
      anyLand,
      ids.water,
      ids.sand,
      ids.grass,
      ids.rock,
      ids.snow,
      ids.foundation,
    );
    const { heights, material, minH, maxH } = extractOneillTileOutput(rt);
    return {
      key,
      ringKey: ctx.ringKey,
      heights,
      material,
      minH,
      maxH,
    };
  }

  const localOct =
    safeOct === TERRAIN_OCTAVES
      ? ctx.localOctaves
      : safeOct > 0
        ? {
            octaves: safeOct,
            lacunarity: ctx.localOctaves.lacunarity,
            gain: ctx.localOctaves.gain,
            firstPeriodX: ctx.localOctaves.firstPeriodX,
            firstPeriodY: 0,
          }
        : null;

  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    const phase = floorMod(sNorm * pairs, 1);
    const edgeDist = Math.min(Math.min(phase, 1 - phase), Math.abs(phase - 0.5));
    colPhase[col] = phase;
    colEdgeDist[col] = edgeDist;
    if (phase >= 0.5) {
      colWinFlag[col] = 1;
      const edgeRib = 1 - smoothstep(0.0, BAND_MULLION_HALF_PHASE, edgeDist);
      const centerDist = Math.abs(phase - 0.75);
      const centerRib = (1 - smoothstep(0.0, 0.012, centerDist)) * 0.65;
      const ribLift = Math.max(edgeRib, centerRib) * (MULLION_RIB_HEIGHT_M - WINDOW_DECK_HEIGHT_M);
      colWinBase[col] = WINDOW_DECK_HEIGHT_M + ribLift;
    } else {
      colWinFlag[col] = 0;
      colMacroX[col] = sNorm * ctx.builderPeriodS;
      colLx[col] = sWrapM * INV_LOCAL_CELL0;
      colStripOff[col] = (phase - 0.25) * 4.0;
      if (edgeDist < LAND_SHOULDER_PHASE) {
        const interiorT = smoothstep(0.0, LAND_SHOULDER_PHASE, edgeDist);
        colShoulderT[col] = interiorT;
        colShoulderShelf[col] = MULLION_RIB_HEIGHT_M + 14.0 * smoothstep(0.0, 0.5, interiorT);
      } else {
        colShoulderT[col] = -1;
      }
    }
  }

  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;

  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    const macroY = uNorm * 3.0;
    const ly = uM * INV_LOCAL_CELL0;
    const meander = 0.24 * dsin(uNorm * TWO_PI * 1.5 + ctx.builderBandPhase);
    const capLift = endCapFoothillM(ctx, uNorm);
    const terraceWave =
      0.035 * amp * dcos(uNorm * TWO_PI * 4) * smoothstep(0.25, 0.75, Math.abs(uNorm));
    const rowBaseH = capLift + terraceWave;
    const capSill = smoothstep(0.92, 1.0, Math.abs(uNorm)) * 12.0;
    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;
    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      let h: number;
      if (colWinFlag[col] === 1) {
        h = (colWinBase[col] as number) + capSill;
      } else {
        const macroNoise = fbm2(
          ctx.builderSeed,
          colMacroX[col] as number,
          macroY,
          ctx.builderOctaves,
        );
        const distStream = Math.abs((colStripOff[col] as number) - meander);
        const streamCut = (1 - smoothstep(0.08, 0.32, distStream)) * streamMul;
        const macroH = (macroNoise * 0.6 + waterBias - streamCut * 0.55) * amp;
        let localH = 0;
        if (localOct) {
          const lx = colLx[col] as number;
          const hills = fbm2(ctx.fbmSeed, lx, ly, localOct);
          const ridges = ridged2(ctx.ridgedSeed, lx, ly, localOct) - 0.35;
          localH = (hills * 0.72 + ridges * 0.28) * amp * 0.52;
        }
        const rawLandH = macroH + localH + rowBaseH;
        const shT = colShoulderT[col] as number;
        if (shT >= 0) {
          const shelf = colShoulderShelf[col] as number;
          h = shelf + (rawLandH - shelf) * shT;
        } else {
          h = rawLandH;
        }
      }
      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyBandedMaterial(
          ctx,
          h,
          uNorm,
          colPhase[col] as number,
          colEdgeDist[col] as number,
        );
      }
    }
  }

  return {
    key,
    ringKey: ctx.ringKey,
    heights,
    material,
    minH,
    maxH,
  };
}

function bandedGenerateOverview(
  ctx: RingContext,
  width: number,
  height: number,
  rows?: readonly [number, number],
): OverviewData {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const rowStart = rows ? Math.max(0, Math.min(h, Math.floor(rows[0]))) : 0;
  const rowEnd = rows ? Math.max(rowStart, Math.min(h, Math.floor(rows[1]))) : h;
  const rowCount = rowEnd - rowStart;

  const albedo = new Uint8Array(w * rowCount * 4);
  const heights = new Float32Array(w * rowCount);
  for (let ry = 0; ry < rowCount; ry++) {
    const y = rowStart + ry;
    const rowOff = ry * w;
    for (let x = 0; x < w; x++) {
      const { sNorm, uNorm } = overviewTexelCoords(x, y, w, h);
      const sample = bandedSampleCoarse(ctx, sNorm, uNorm);
      const idx = rowOff + x;
      heights[idx] = sample.heightM;
      const px = idx * 4;
      albedo[px] = Math.round(clamp(sample.albedo[0], 0, 1) * 255);
      albedo[px + 1] = Math.round(clamp(sample.albedo[1], 0, 1) * 255);
      albedo[px + 2] = Math.round(clamp(sample.albedo[2], 0, 1) * 255);
      albedo[px + 3] = sample.water ? 255 : 0;
    }
  }
  return {
    ringKey: ctx.ringKey,
    width: w,
    height: h,
    rows: [rowStart, rowEnd],
    albedo,
    heights,
  };
}

function bandedGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const sampleAt = (ts0: number, s: number, u: number): number =>
    bandedHeightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

  const normalAt = (sAbsM: number, uM: number): readonly [number, number, number] => {
    const e = CAPSULE_NORMAL_EPS_M;
    const dhds =
      (evalBandedHeight(ctx, sAbsM + e, uM, TERRAIN_OCTAVES) -
        evalBandedHeight(ctx, sAbsM - e, uM, TERRAIN_OCTAVES)) /
      (2 * e);
    const dhdu =
      (evalBandedHeight(ctx, sAbsM, uM + e, TERRAIN_OCTAVES) -
        evalBandedHeight(ctx, sAbsM, uM - e, TERRAIN_OCTAVES)) /
      (2 * e);
    const inv = 1 / dhypot(dhypot(dhds, dhdu), 1);
    return [-dhds * inv, -dhdu * inv, inv];
  };

  return {
    heightAt: sampleAt,
    sweepCapsule(from: RingPos, to: RingPos): CapsuleHit {
      const ds = deltaPosS(from, to, C);
      const du = to.u - from.u;
      const dh = to.h - from.h;
      const dist = dhypot(dhypot(ds, du), dh);
      const steps = Math.max(1, Math.min(CAPSULE_MAX_SWEEP_STEPS, Math.ceil(dist * 4)));
      const fromAbsS = from.ts0 * TILE_BASE_M + from.s;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const curAbsS = fromAbsS + ds * t;
        const curU = clamp(from.u + du * t, -halfW, halfW);
        const curH = from.h + dh * t;
        const gH = evalBandedHeight(ctx, curAbsS, curU, TERRAIN_OCTAVES);
        if (curH <= gH) {
          const hitPos = normalisePos(
            {
              ts0: Math.floor(curAbsS * INV_TILE_BASE),
              s: curAbsS - Math.floor(curAbsS * INV_TILE_BASE) * TILE_BASE_M,
              u: curU,
              h: gH,
            },
            C,
          );
          return { pos: hitPos, hitNormal: normalAt(curAbsS, curU) };
        }
      }
      return {
        pos: normalisePos({ ts0: to.ts0, s: to.s, u: clamp(to.u, -halfW, halfW), h: to.h }, C),
      };
    },
  };
}

export const oneillBandedV1Generator: WorldGenerator = Object.freeze({
  id: 'oneill-banded-v1',
  label: "O'Neill Island Three (3 Land + 3 Window Bands)",
  summary:
    'Alternating land and transparent window strips with beveled retaining-wall cliffs and longitudinal glazing mullions.',
  supportsEnds: Object.freeze(['caps'] as const),
  heightAt: bandedHeightAt,
  materialAt: bandedMaterialAt,
  sampleCoarse: bandedSampleCoarse,
  generateTile: bandedGenerateTile,
  generateOverview: bandedGenerateOverview,
  groundFor: bandedGroundFor,
});
