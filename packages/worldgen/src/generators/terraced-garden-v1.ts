// Pluggable Terraced Garden world generator (`'terraced-garden-v1'`, #2219).
// Monumental stepped agricultural terraces, broad geometric irrigation canals, sunken orchard
// basins, and gentle rolling Builder / Gerard K. O'Neill parkland.
// Pure deterministic math via @arcward/detmath + @arcward/noise (zero Math.sin/cos/exp/pow).
// Seam-free across s = 0 / C and scale-aware across both open rings (`ends: 'rim'`) and
// closed O'Neill cylinders (`ends: 'caps'`).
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
import { fbm2 } from '@arcward/noise';
import {
  LOCAL_CELL0_M,
  type RingContext,
  SEA_LEVEL_M,
  TERRAIN_OCTAVES,
} from '../context/ring-context.ts';
import { overviewTexelCoords } from '../overview/overview.ts';
import { assertTileLevel, octavesForLevel } from '../terrain/layers.ts';
import { gardenLandingRadius } from './terraced-garden-landing.ts';
import { evalTerracedGardenTileWasm } from './terraced-garden-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const TERRACE_STEPS = 8;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

interface GardenEval {
  readonly heightM: number;
  readonly riserMask: number;
  readonly canalMask: number;
}

function gardenAmplitudeM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  if (ctx.spec.ends === 'caps') {
    return clamp(r * 0.032, 55, 220);
  }
  return clamp(r * 0.00032, 240, 520);
}

function gardenCanalCount(ctx: RingContext): number {
  const raw = Math.max(6, Math.min(24, Math.round(ctx.builderPeriodS)));
  // Force even count so `canals * 0.5` is an exact integer harmonic across the s = 0 / C seam (#2723).
  return (raw & 1) === 0 ? raw : raw + 1;
}

// A square landing terrace entirely inside the flat canal bed (|uNorm| < 0.045).
// Measure from both sides of the seam. Mirror this profile in the tile kernel.
function landingDistance(ctx: RingContext, sWrapM: number, uM: number): number {
  return Math.max(Math.min(sWrapM, ctx.spec.circumferenceM - sWrapM), Math.abs(uM));
}

function evalGardenSample(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  octaves: number,
): GardenEval {
  const amp = gardenAmplitudeM(ctx);
  const distance = landingDistance(ctx, sWrapM, uM);
  const radius = gardenLandingRadius(ctx);
  if (distance < radius) {
    const canalMask = smoothstep(radius * 0.5, radius, distance);
    const heightM = 12 * (1 - canalMask) - Math.max(12, amp * 0.09) * canalMask;
    return { heightM, riserMask: 0, canalMask };
  }
  const absU = Math.abs(uNorm);
  const canals = gardenCanalCount(ctx);

  // 1. Smooth macro amphitheatre parkland profile rising from central grand canal toward rim/caps.
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 2.5;
  const macroFbm = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);

  // Transverse valley slope + gentle macro hills, normalized into [0, 1] for crisp stepped tiers.
  const valleySlope = smoothstep(0.06, 0.96, absU);
  const rawProfile = clamp(valleySlope * 0.72 + (macroFbm * 0.5 + 0.5) * 0.28, 0, 1);

  // Monumental stepped agricultural terraces: 76% level arable bench + 20% crisp stone riser.
  const scaled = rawProfile * TERRACE_STEPS;
  const stepIdx = Math.floor(scaled);
  const stepFrac = scaled - stepIdx;
  const smoothRiser = smoothstep(0.76, 0.96, stepFrac);
  const terracedNorm = (stepIdx + smoothRiser) / TERRACE_STEPS;
  // Riser mask peaks strongly across the dressed retaining-wall face (0.76..0.96).
  const riserMask = smoothstep(0.72, 0.84, stepFrac) * (1 - smoothstep(0.92, 0.99, stepFrac));

  // 2. Sunken orchard basins tucked onto mid-elevation terrace benches.
  const orchardWave = dsin(sNorm * TWO_PI * canals * 0.5 + 0.7) * dcos(uNorm * TWO_PI * 3);
  const orchardSink =
    orchardWave > 0.52 && absU > 0.2 && absU < 0.82 && riserMask < 0.2
      ? (orchardWave - 0.52) * amp * 0.08
      : 0;

  // 3. Broad geometric irrigation canals: central axial grand canal + orthogonal feeder canals.
  const mainCanalDist = absU;
  const mainCanalCut = 1 - smoothstep(0.045, 0.085, mainCanalDist);

  const feederPhase = floorMod(sNorm * canals, 1);
  const feederDist = Math.abs(feederPhase - 0.5) * 2;
  const feederReach = 1 - smoothstep(0.72, 0.86, absU);
  const feederCanalCut = (1 - smoothstep(0.035, 0.085, feederDist)) * feederReach;

  const canalMask = Math.max(mainCanalCut, feederCanalCut);
  // Crisp canal stone coping lip along the bank edge.
  const bankLip =
    (smoothstep(0.04, 0.075, mainCanalDist) * (1 - smoothstep(0.085, 0.115, mainCanalDist)) +
      smoothstep(0.03, 0.07, feederDist) *
        (1 - smoothstep(0.085, 0.12, feederDist)) *
        feederReach) *
    0.7;

  // 4. Gentle parkland rolling detail (kept subtle so geometric terraces stay crisp & legible).
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  let detailH = 0;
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
    detailH = fbm2(ctx.fbmSeed, lx, ly, localOct) * amp * 0.045 * (1 - riserMask * 0.65);
  }

  const benchBaseH = 6 + terracedNorm * amp - orchardSink + detailH;
  const canalBedH = -Math.max(12, amp * 0.09);
  const heightM = benchBaseH * (1 - canalMask) + canalBedH * canalMask;

  return {
    heightM,
    riserMask: clamp(Math.max(riserMask, bankLip), 0, 1),
    canalMask,
  };
}

function classifyGardenMaterial(
  ctx: RingContext,
  heightM: number,
  riserMask: number,
  canalMask: number,
): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  const amp = gardenAmplitudeM(ctx);
  if (canalMask > 0.18 || heightM < 3.4) return ids.sand;
  if (riserMask > 0.36) return ids.rock;
  if (ctx.spec.ends !== 'caps' && heightM > amp * 0.96) return ids.snow;
  return ids.grass;
}

function gardenHeightAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  octaves: number = TERRAIN_OCTAVES,
): number {
  const safeTs0 = Number.isFinite(ts0) ? ts0 : 0;
  const safeS = Number.isFinite(s) ? s : 0;
  const safeU = Number.isFinite(u) ? u : 0;
  const c = ctx.spec.circumferenceM;
  const sWrapM = floorMod(safeTs0 * TILE_BASE_M + safeS, c);
  const sNorm = sWrapM / c;
  const uNorm = clamp(safeU * ctx.invHalfWidthM, -1, 1);
  return evalGardenSample(ctx, sWrapM, sNorm, safeU, uNorm, octaves).heightM;
}

function gardenMaterialAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  heightM?: number,
): MaterialId {
  const safeTs0 = Number.isFinite(ts0) ? ts0 : 0;
  const safeS = Number.isFinite(s) ? s : 0;
  const safeU = Number.isFinite(u) ? u : 0;
  const c = ctx.spec.circumferenceM;
  const sWrapM = floorMod(safeTs0 * TILE_BASE_M + safeS, c);
  const sNorm = sWrapM / c;
  const uNorm = clamp(safeU * ctx.invHalfWidthM, -1, 1);
  const sample = evalGardenSample(ctx, sWrapM, sNorm, safeU, uNorm, TERRAIN_OCTAVES);
  const h = heightM !== undefined && Number.isFinite(heightM) ? heightM : sample.heightM;
  return classifyGardenMaterial(ctx, h, sample.riserMask, sample.canalMask);
}

function gardenSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const sample = evalGardenSample(ctx, sWrapM, safeS, uM, safeU, 3);
  const material = classifyGardenMaterial(ctx, sample.heightM, sample.riserMask, sample.canalMask);
  const water = sample.heightM <= SEA_LEVEL_M;
  const mat = ctx.materialsById[material];
  const baseRgb = mat ? mat.baseColorRGB : ([0.28, 0.48, 0.22] as const);
  const albedo: readonly [number, number, number] = water
    ? [0.08, 0.3, 0.44]
    : [clamp(baseRgb[0], 0, 1), clamp(baseRgb[1], 0, 1), clamp(baseRgb[2], 0, 1)];
  return { heightM: sample.heightM, albedo, water, material };
}

const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colOrchardSinS = new Float64Array(TILE_HEIGHT_SAMPLES);
const colFeederDist = new Float64Array(TILE_HEIGHT_SAMPLES);

function gardenGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(
      `terraced-garden-v1: tile coordinates (${ts}, ${tu}) must be safe integers`,
    );
  }
  const step = 1 << level;
  const octaves = octavesForLevel(level);
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  const wrappedTs = ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts;
  const baseSM = wrappedTs * step * TILE_BASE_M;
  const baseUM = tu * step * TILE_BASE_M;

  const amp = gardenAmplitudeM(ctx);
  const canals = gardenCanalCount(ctx);

  const wasmTile = evalTerracedGardenTileWasm(ctx, step, wrappedTs, tu, safeOct, amp, canals);
  if (wasmTile !== null) {
    return {
      key,
      ringKey: ctx.ringKey,
      heights: wasmTile.heights,
      material: wasmTile.material,
      minH: wasmTile.minH,
      maxH: wasmTile.maxH,
    };
  }

  const c = ctx.spec.circumferenceM;
  const invC = 1 / c;
  const canalBedH = -Math.max(12, amp * 0.09);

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
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colOrchardSinS[col] = dsin(sNorm * TWO_PI * canals * 0.5 + 0.7);
    const feederPhase = floorMod(sNorm * canals, 1);
    colFeederDist[col] = Math.abs(feederPhase - 0.5) * 2;
  }

  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;

  const radius = gardenLandingRadius(ctx);
  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    const absU = Math.abs(uNorm);
    const macroY = uNorm * 2.5;
    const ly = uM * INV_LOCAL_CELL0;
    const valleySlope = smoothstep(0.06, 0.96, absU);
    const orchardCosU = dcos(uNorm * TWO_PI * 3);
    const inOrchardBand = absU > 0.2 && absU < 0.82;
    const mainCanalCut = 1 - smoothstep(0.045, 0.085, absU);
    const feederReach = 1 - smoothstep(0.72, 0.86, absU);
    const mainBankLip = smoothstep(0.04, 0.075, absU) * (1 - smoothstep(0.085, 0.115, absU));

    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const macroFbm = fbm2(ctx.builderSeed, colMacroX[col] as number, macroY, ctx.builderOctaves);
      const rawProfile = clamp(valleySlope * 0.72 + (macroFbm * 0.5 + 0.5) * 0.28, 0, 1);
      const scaled = rawProfile * TERRACE_STEPS;
      const stepIdx = Math.floor(scaled);
      const stepFrac = scaled - stepIdx;
      const smoothRiser = smoothstep(0.76, 0.96, stepFrac);
      const terracedNorm = (stepIdx + smoothRiser) / TERRACE_STEPS;
      const riserMask = smoothstep(0.72, 0.84, stepFrac) * (1 - smoothstep(0.92, 0.99, stepFrac));

      let orchardSink = 0;
      if (inOrchardBand && riserMask < 0.2) {
        const orchardWave = (colOrchardSinS[col] as number) * orchardCosU;
        if (orchardWave > 0.52) {
          orchardSink = (orchardWave - 0.52) * amp * 0.08;
        }
      }

      const feederDist = colFeederDist[col] as number;
      const feederCanalCut = (1 - smoothstep(0.035, 0.085, feederDist)) * feederReach;
      const distance = landingDistance(ctx, (colLx[col] as number) * LOCAL_CELL0_M, uM);
      const landing = distance < radius;
      const canalMask = landing
        ? smoothstep(radius * 0.5, radius, distance)
        : Math.max(mainCanalCut, feederCanalCut);
      const feederBankLip =
        smoothstep(0.03, 0.07, feederDist) *
        (1 - smoothstep(0.085, 0.12, feederDist)) *
        feederReach;
      const combinedRiser = clamp(Math.max(riserMask, (mainBankLip + feederBankLip) * 0.7), 0, 1);

      let detailH = 0;
      if (localOct) {
        detailH =
          fbm2(ctx.fbmSeed, colLx[col] as number, ly, localOct) *
          amp *
          0.045 *
          (1 - riserMask * 0.65);
      }

      const benchBaseH = 6 + terracedNorm * amp - orchardSink + detailH;
      const h = (landing ? 12 : benchBaseH) * (1 - canalMask) + canalBedH * canalMask;

      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyGardenMaterial(
          ctx,
          h,
          landing ? 0 : combinedRiser,
          canalMask,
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

function gardenGenerateOverview(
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
      const sample = gardenSampleCoarse(ctx, sNorm, uNorm);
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

function gardenGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const evalAtAbs = (sAbsM: number, uM: number): number => {
    const sWrapM = floorMod(sAbsM, C);
    return evalGardenSample(
      ctx,
      sWrapM,
      sWrapM / C,
      uM,
      clamp(uM * ctx.invHalfWidthM, -1, 1),
      TERRAIN_OCTAVES,
    ).heightM;
  };
  const sampleAt = (ts0: number, s: number, u: number): number =>
    gardenHeightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

  const normalAt = (sAbsM: number, uM: number): readonly [number, number, number] => {
    const e = CAPSULE_NORMAL_EPS_M;
    const dhds = (evalAtAbs(sAbsM + e, uM) - evalAtAbs(sAbsM - e, uM)) / (2 * e);
    const dhdu = (evalAtAbs(sAbsM, uM + e) - evalAtAbs(sAbsM, uM - e)) / (2 * e);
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
        const gH = evalAtAbs(curAbsS, curU);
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

/** Built-in Terraced Garden pluggable world generator (`'terraced-garden-v1'`, #2219). */
export const terracedGardenV1Generator: WorldGenerator = Object.freeze({
  id: 'terraced-garden-v1',
  label: 'Terraced Garden',
  summary:
    'Monumental stepped agricultural terraces, broad geometric irrigation canals, sunken orchard basins, and pastoral Builder parkland.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: gardenHeightAt,
  materialAt: gardenMaterialAt,
  sampleCoarse: gardenSampleCoarse,
  generateTile: gardenGenerateTile,
  generateOverview: gardenGenerateOverview,
  groundFor: gardenGroundFor,
});
