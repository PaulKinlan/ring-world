// Pluggable Desert Dunes world generator (`'desert-dunes-v1'`, #2219).
// Sweeping wind-sculpted barchan & star sand-dune ergs with sharp asymmetric leeward slip-faces,
// carved sandstone yardang mesas, and sunken emerald desert oasis pools.
// Pure deterministic math via @arcward/detmath + @arcward/noise (zero Math.sin/cos/exp/pow).
// Seam-free across s = 0 / C and scale-aware across open rings (`rim`) and O'Neill cylinders (`caps`).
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
import { evalDesertDunesTileWasm } from './desert-dunes-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

interface DunesEval {
  readonly heightM: number;
  readonly mesaMask: number;
  readonly oasisFringe: number;
}

function dunesAmplitudeM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  if (ctx.spec.ends === 'caps') {
    return clamp(r * 0.032, 55, 220);
  }
  return clamp(r * 0.00032, 220, 480);
}

function duneWaveCountS(ctx: RingContext): number {
  return Math.max(8, Math.min(48, Math.round(ctx.builderPeriodS * 2)));
}

/** Asymmetric barchan/star dune ridge profile: gentle windward climb (0..0.72), sharp slip-face (0.72..1). */
function asymmetricDuneWave(phase01: number): number {
  const p = floorMod(phase01, 1);
  if (p < 0.72) {
    return smoothstep(0.0, 0.72, p);
  }
  return 1 - smoothstep(0.72, 1.0, p);
}

function evalDunesSample(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  octaves: number,
): DunesEval {
  const amp = dunesAmplitudeM(ctx);
  const duneCount = duneWaveCountS(ctx);
  const absU = Math.abs(uNorm);

  // 1. Macro desert basin & erg swells (exact C wrap).
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 2.6;
  const macroFbm = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);

  // 2. Asymmetric wind-sculpted barchan & star dune ergs.
  const warp = 0.32 * dsin(uNorm * TWO_PI * 2.0 + ctx.builderBandPhase) + 0.36 * macroFbm;
  const primaryDune = asymmetricDuneWave(sNorm * duneCount + uNorm * 1.4 + warp);
  const starArm = asymmetricDuneWave(sNorm * duneCount * 0.5 - uNorm * 2.2 + macroFbm * 0.5);
  const duneH = (primaryDune * 0.72 + starArm * 0.28) * amp * 0.34;

  // 3. Carved flat-topped sandstone yardang mesas rising above the sand sea.
  const mesaSignal =
    macroFbm + 0.22 * dcos(sNorm * TWO_PI * Math.max(4, Math.round(duneCount * 0.25)));
  const mesaMask = smoothstep(0.36, 0.52, mesaSignal);
  const mesaFlatCap = amp * (0.48 + 0.14 * smoothstep(0.52, 0.76, mesaSignal));

  // 4. Sunken emerald desert oasis pools tucked into interdune depressions.
  const oasisS = Math.max(4, Math.round(ctx.builderPeriodS));
  const oasisWave =
    dsin(sNorm * TWO_PI * oasisS + ctx.builderBandPhase + 0.9) * dcos(uNorm * TWO_PI * 2.5);
  const oasisCore = smoothstep(0.72, 0.92, oasisWave) * (1 - mesaMask);
  const oasisFringe = smoothstep(0.54, 0.74, oasisWave) * (1 - mesaMask);

  // 5. Fine wind-ripple detail (pure fbm2).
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
    detailH = fbm2(ctx.fbmSeed, lx, ly, localOct) * amp * 0.08;
  }

  // Rim / end-cap sandstone escarpment framing.
  const edgeLift =
    absU > 0.86
      ? smoothstep(0.86, 1.0, absU) *
        (ctx.spec.ends === 'caps' ? clamp(ctx.spec.radiusM * 0.035, 50, 220) : amp * 0.45)
      : 0;

  const ergBaseH = 14 + duneH + (macroFbm * 0.5 + 0.5) * amp * 0.18 + detailH + edgeLift;
  const withMesaH =
    ergBaseH * (1 - mesaMask) + (mesaFlatCap + detailH * 0.35 + edgeLift) * mesaMask;
  const oasisDepth = -Math.max(8, amp * 0.045);
  const heightM = withMesaH * (1 - oasisCore) + oasisDepth * oasisCore;

  return { heightM, mesaMask, oasisFringe };
}

function classifyDunesMaterial(
  ctx: RingContext,
  heightM: number,
  mesaMask: number,
  oasisFringe: number,
): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  if (oasisFringe > 0.35 && heightM < 18) return ids.grass;
  if (mesaMask > 0.42) return ids.rock;
  return ids.sand;
}

function dunesHeightAt(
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
  return evalDunesSample(ctx, sWrapM, sNorm, safeU, uNorm, octaves).heightM;
}

function dunesMaterialAt(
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
  const sample = evalDunesSample(ctx, sWrapM, sNorm, safeU, uNorm, TERRAIN_OCTAVES);
  const h = heightM !== undefined && Number.isFinite(heightM) ? heightM : sample.heightM;
  return classifyDunesMaterial(ctx, h, sample.mesaMask, sample.oasisFringe);
}

function dunesSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const sample = evalDunesSample(ctx, sWrapM, safeS, uM, safeU, 3);
  const material = classifyDunesMaterial(ctx, sample.heightM, sample.mesaMask, sample.oasisFringe);
  const water = sample.heightM <= SEA_LEVEL_M;
  const mat = ctx.materialsById[material];
  const baseRgb = mat ? mat.baseColorRGB : ([0.84, 0.7, 0.48] as const);
  const albedo: readonly [number, number, number] = water
    ? [0.06, 0.36, 0.42]
    : material === ctx.materialIds.sand
      ? [0.86, 0.72, 0.48]
      : material === ctx.materialIds.rock
        ? [0.64, 0.38, 0.25]
        : [clamp(baseRgb[0], 0, 1), clamp(baseRgb[1], 0, 1), clamp(baseRgb[2], 0, 1)];
  return { heightM: sample.heightM, albedo, water, material };
}

const colSNorm = new Float64Array(TILE_HEIGHT_SAMPLES);
const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colMesaCosS = new Float64Array(TILE_HEIGHT_SAMPLES);
const colOasisSinS = new Float64Array(TILE_HEIGHT_SAMPLES);

function dunesGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(`desert-dunes-v1: tile coordinates (${ts}, ${tu}) must be safe integers`);
  }
  const step = 1 << level;
  const octaves = octavesForLevel(level);
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  // Exact coarse-LOD wrap: only wrap `ts` when `tilesAround0` is evenly divisible by `step`
  // so non-PoT cylinders (e.g. islandThree tilesAround0 = 320 at level 7, step = 128) do not alias ts = 2 onto ts = 0.
  const wrappedTs = ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts;
  const baseSM = wrappedTs * step * TILE_BASE_M;
  const baseUM = tu * step * TILE_BASE_M;

  const amp = dunesAmplitudeM(ctx);
  const duneCount = duneWaveCountS(ctx);

  const wasmTile = evalDesertDunesTileWasm(ctx, step, wrappedTs, tu, safeOct, amp, duneCount);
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
  const mesaFreq = Math.max(4, Math.round(duneCount * 0.25));
  const oasisS = Math.max(4, Math.round(ctx.builderPeriodS));
  const oasisDepth = -Math.max(8, amp * 0.045);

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
    colSNorm[col] = sNorm;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colMesaCosS[col] = 0.22 * dcos(sNorm * TWO_PI * mesaFreq);
    colOasisSinS[col] = dsin(sNorm * TWO_PI * oasisS + ctx.builderBandPhase + 0.9);
  }

  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;

  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    const absU = Math.abs(uNorm);
    const macroY = uNorm * 2.6;
    const ly = uM * INV_LOCAL_CELL0;
    const rowWarp = 0.32 * dsin(uNorm * TWO_PI * 2.0 + ctx.builderBandPhase);
    const oasisCosU = dcos(uNorm * TWO_PI * 2.5);
    const edgeLift =
      absU > 0.86
        ? smoothstep(0.86, 1.0, absU) *
          (ctx.spec.ends === 'caps' ? clamp(ctx.spec.radiusM * 0.035, 50, 220) : amp * 0.45)
        : 0;

    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const sNorm = colSNorm[col] as number;
      const macroFbm = fbm2(ctx.builderSeed, colMacroX[col] as number, macroY, ctx.builderOctaves);
      const primaryDune = asymmetricDuneWave(
        sNorm * duneCount + uNorm * 1.4 + rowWarp + 0.36 * macroFbm,
      );
      const starArm = asymmetricDuneWave(sNorm * duneCount * 0.5 - uNorm * 2.2 + macroFbm * 0.5);
      const duneH = (primaryDune * 0.72 + starArm * 0.28) * amp * 0.34;

      const mesaSignal = macroFbm + (colMesaCosS[col] as number);
      const mesaMask = smoothstep(0.36, 0.52, mesaSignal);
      const mesaFlatCap = amp * (0.48 + 0.14 * smoothstep(0.52, 0.76, mesaSignal));

      const oasisWave = (colOasisSinS[col] as number) * oasisCosU;
      const oasisCore = smoothstep(0.72, 0.92, oasisWave) * (1 - mesaMask);
      const oasisFringe = smoothstep(0.54, 0.74, oasisWave) * (1 - mesaMask);

      let detailH = 0;
      if (localOct) {
        detailH = fbm2(ctx.fbmSeed, colLx[col] as number, ly, localOct) * amp * 0.08;
      }

      const ergBaseH = 14 + duneH + (macroFbm * 0.5 + 0.5) * amp * 0.18 + detailH + edgeLift;
      const withMesaH =
        ergBaseH * (1 - mesaMask) + (mesaFlatCap + detailH * 0.35 + edgeLift) * mesaMask;
      const h = withMesaH * (1 - oasisCore) + oasisDepth * oasisCore;

      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyDunesMaterial(ctx, h, mesaMask, oasisFringe);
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

function dunesGenerateOverview(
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
      const sample = dunesSampleCoarse(ctx, sNorm, uNorm);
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

function dunesGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const evalAtAbs = (sAbsM: number, uM: number): number => {
    const sWrapM = floorMod(sAbsM, C);
    return evalDunesSample(
      ctx,
      sWrapM,
      sWrapM / C,
      uM,
      clamp(uM * ctx.invHalfWidthM, -1, 1),
      TERRAIN_OCTAVES,
    ).heightM;
  };
  const sampleAt = (ts0: number, s: number, u: number): number =>
    dunesHeightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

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

/** Built-in Desert Dunes pluggable world generator (`'desert-dunes-v1'`, #2219). */
export const desertDunesV1Generator: WorldGenerator = Object.freeze({
  id: 'desert-dunes-v1',
  label: 'Desert Dunes',
  summary:
    'Wind-sculpted asymmetric barchan & star sand-dune ergs, carved sandstone yardang mesas, and sunken emerald desert oasis pools.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: dunesHeightAt,
  materialAt: dunesMaterialAt,
  sampleCoarse: dunesSampleCoarse,
  generateTile: dunesGenerateTile,
  generateOverview: dunesGenerateOverview,
  groundFor: dunesGroundFor,
});
