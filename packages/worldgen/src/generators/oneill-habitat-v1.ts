// Option A closed O'Neill cylinder habitat generator (`'oneill-habitat-v1'`, design 36, #2219).
// Pure deterministic math via @arcward/detmath + @arcward/noise (zero Math.sin/cos/exp/pow).
// Scales terrain relief to cylinder radius (~±85–200 m instead of ringworld ±2,600 m),
// replaces massive open-ring rim walls with terraced end-cap foothills (|uNorm| > 0.84),
// and preserves exact circumferential tile/noise wrapping across s = 0 / C.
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

function reliefAmplitudeM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  // Cap relief to <= 3% of cylinder radius so interior hills never approach the axis.
  return clamp(r * 0.028, 45, 240);
}

function endCapFoothillM(ctx: RingContext, uNorm: number): number {
  const absU = Math.abs(uNorm);
  if (absU <= END_CAP_FOOTHILL_START) return 0;
  const t = smoothstep(END_CAP_FOOTHILL_START, 1.0, absU);
  const peak = clamp(ctx.spec.radiusM * 0.045, 70, 320);
  // Subtle terraced step near the end-cap rim.
  const terrace = t + 0.06 * dsin(t * TWO_PI * 3);
  return Math.max(0, terrace) * peak;
}

function evalHabitatHeight(ctx: RingContext, sAbsM: number, uM: number, octaves: number): number {
  const c = ctx.spec.circumferenceM;
  const sWrapM = floorMod(sAbsM, c);
  const sNorm = sWrapM / c;
  const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);

  const amp = reliefAmplitudeM(ctx);
  // 1. Macro valley & axial waterway corridor (periodic around cylinder circumference).
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 3.0;
  const macroNoise = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);
  // Gentle meandering central river/canal basin modulated by oceanFraction.
  const meander = 0.22 * dsin(sNorm * TWO_PI * 2 + ctx.builderBandPhase);
  const distChannel = Math.abs(uNorm - meander);
  const waterBias = (0.35 - clamp(ctx.spec.oceanFraction, 0, 1)) * 0.85;
  const channelCut =
    (1 - smoothstep(0.06, 0.26, distChannel)) * clamp(ctx.spec.oceanFraction * 1.4, 0.15, 0.85);
  const macroH = (macroNoise * 0.65 + waterBias - channelCut * 0.65) * amp;

  // 2. Local rolling hills and pastoral ridges (exact integer period `localPeriodS = c / 4096`).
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
    localH = (hills * 0.72 + ridges * 0.28) * amp * 0.55;
  }

  // 3. Smooth end-cap amphitheatre foothills near ±widthM/2.
  const capLift = endCapFoothillM(ctx, uNorm);
  // Subtle harmonic terraced micro-modulation around the cylinder.
  const terraceWave =
    0.04 * amp * dcos(uNorm * TWO_PI * 4) * smoothstep(0.25, 0.75, Math.abs(uNorm));

  return macroH + localH + capLift + terraceWave;
}

function classifyHabitatMaterial(ctx: RingContext, heightM: number, uNorm: number): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  const amp = reliefAmplitudeM(ctx);
  if (heightM < 3.5) return ids.sand;
  if (Math.abs(uNorm) > 0.94 && heightM > amp * 0.95) return ids.rock;
  if (heightM > amp * 1.55) return ids.snow;
  if (heightM > amp * 1.15) return ids.rock;
  return ids.grass;
}

function habitatHeightAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  octaves: number = TERRAIN_OCTAVES,
): number {
  const safeTs0 = Number.isFinite(ts0) ? ts0 : 0;
  const safeS = Number.isFinite(s) ? s : 0;
  const safeU = Number.isFinite(u) ? u : 0;
  const sAbsM = safeTs0 * TILE_BASE_M + safeS;
  return evalHabitatHeight(ctx, sAbsM, safeU, octaves);
}

function habitatMaterialAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  heightM?: number,
): MaterialId {
  const safeU = Number.isFinite(u) ? u : 0;
  const h =
    heightM !== undefined && Number.isFinite(heightM)
      ? heightM
      : habitatHeightAt(ctx, ts0, s, safeU);
  const uNorm = clamp(safeU * ctx.invHalfWidthM, -1, 1);
  return classifyHabitatMaterial(ctx, h, uNorm);
}

function habitatSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sAbsM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const heightM = evalHabitatHeight(ctx, sAbsM, uM, 3);
  const material = classifyHabitatMaterial(ctx, heightM, safeU);
  const water = heightM <= SEA_LEVEL_M;
  const mat = ctx.materialsById[material];
  const baseRgb = mat ? mat.baseColorRGB : ([0.26, 0.44, 0.22] as const);
  const albedo: readonly [number, number, number] = water
    ? [0.06, 0.2, 0.36]
    : [clamp(baseRgb[0], 0, 1), clamp(baseRgb[1], 0, 1), clamp(baseRgb[2], 0, 1)];
  return { heightM, albedo, water, material };
}

const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colMeander = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);

function habitatGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(
      `oneill-habitat-v1: tile coordinates (${ts}, ${tu}) must be safe integers`,
    );
  }
  const step = 1 << level;
  const octaves = octavesForLevel(level);
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  // Exact coarse-LOD wrap: only wrap `ts` when `tilesAround0` is evenly divisible by `step`
  // so non-PoT cylinders (e.g. islandThree tilesAround0 = 320 at level 7, step = 128) do not alias ts = 2 onto ts = 0.
  const wrappedTs = ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts;
  const baseSM = wrappedTs * step * TILE_BASE_M;
  const baseUM = tu * step * TILE_BASE_M;

  const c = ctx.spec.circumferenceM;
  const invC = 1 / c;
  const amp = reliefAmplitudeM(ctx);
  const waterBias = (0.35 - clamp(ctx.spec.oceanFraction, 0, 1)) * 0.85;
  const channelStrength = clamp(ctx.spec.oceanFraction * 1.4, 0.15, 0.85) * 0.65;

  const rt = Math.abs(baseUM) < 1e14 ? getOneillTileRuntime(ctx, safeOct) : null;
  if (rt !== null) {
    rt.colWin.fill(0);
    rt.colEdgeClass.fill(0);
    rt.colShoulderT.fill(-1);
    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const sWrapM = floorMod(baseSM + (col - 1) * step, c);
      const sNorm = sWrapM * invC;
      rt.colMacroX[col] = sNorm * ctx.builderPeriodS;
      rt.colStreamB[col] = 0.22 * dsin(sNorm * TWO_PI * 2 + ctx.builderBandPhase);
      rt.colLx[col] = sWrapM * INV_LOCAL_CELL0;
    }
    for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
      const uM = baseUM + (row - 1) * step;
      const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
      rt.rowUNorm[row] = uNorm;
      rt.rowMacroY[row] = uNorm * 3.0;
      rt.rowLy[row] = uM * INV_LOCAL_CELL0;
      const capLift = endCapFoothillM(ctx, uNorm);
      const terraceWave =
        0.04 * amp * dcos(uNorm * TWO_PI * 4) * smoothstep(0.25, 0.75, Math.abs(uNorm));
      rt.rowBaseH[row] = capLift + terraceWave;
      rt.rowStreamA[row] = uNorm;
      rt.rowWinSill[row] = 0;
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
      0.65,
      waterBias,
      0.06,
      0.26,
      channelStrength,
      1.0,
      0.55,
      1.15,
      0.95,
      0,
      1,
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
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colMeander[col] = 0.22 * dsin(sNorm * TWO_PI * 2 + ctx.builderBandPhase);
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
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
    const capLift = endCapFoothillM(ctx, uNorm);
    const terraceWave =
      0.04 * amp * dcos(uNorm * TWO_PI * 4) * smoothstep(0.25, 0.75, Math.abs(uNorm));
    const rowBaseH = capLift + terraceWave;
    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;
    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const macroNoise = fbm2(
        ctx.builderSeed,
        colMacroX[col] as number,
        macroY,
        ctx.builderOctaves,
      );
      const distChannel = Math.abs(uNorm - (colMeander[col] as number));
      const channelCut = (1 - smoothstep(0.06, 0.26, distChannel)) * channelStrength;
      const macroH = (macroNoise * 0.65 + waterBias - channelCut) * amp;
      let localH = 0;
      if (localOct) {
        const lx = colLx[col] as number;
        const hills = fbm2(ctx.fbmSeed, lx, ly, localOct);
        const ridges = ridged2(ctx.ridgedSeed, lx, ly, localOct) - 0.35;
        localH = (hills * 0.72 + ridges * 0.28) * amp * 0.55;
      }
      const h = macroH + localH + rowBaseH;
      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyHabitatMaterial(ctx, h, uNorm);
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

function habitatGenerateOverview(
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
      const sample = habitatSampleCoarse(ctx, sNorm, uNorm);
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

function habitatGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const sampleAt = (ts0: number, s: number, u: number): number =>
    habitatHeightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

  const normalAt = (sAbsM: number, uM: number): readonly [number, number, number] => {
    const e = CAPSULE_NORMAL_EPS_M;
    const dhds =
      (evalHabitatHeight(ctx, sAbsM + e, uM, TERRAIN_OCTAVES) -
        evalHabitatHeight(ctx, sAbsM - e, uM, TERRAIN_OCTAVES)) /
      (2 * e);
    const dhdu =
      (evalHabitatHeight(ctx, sAbsM, uM + e, TERRAIN_OCTAVES) -
        evalHabitatHeight(ctx, sAbsM, uM - e, TERRAIN_OCTAVES)) /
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
        const gH = evalHabitatHeight(ctx, curAbsS, curU, TERRAIN_OCTAVES);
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

export const oneillHabitatV1Generator: WorldGenerator = Object.freeze({
  id: 'oneill-habitat-v1',
  label: "O'Neill Habitat (Continuous Land)",
  summary:
    'Pastoral closed-cylinder interior with scaled hills, central waterway, and terraced end-cap foothills.',
  supportsEnds: Object.freeze(['caps'] as const),
  heightAt: habitatHeightAt,
  materialAt: habitatMaterialAt,
  sampleCoarse: habitatSampleCoarse,
  generateTile: habitatGenerateTile,
  generateOverview: habitatGenerateOverview,
  groundFor: habitatGroundFor,
});
