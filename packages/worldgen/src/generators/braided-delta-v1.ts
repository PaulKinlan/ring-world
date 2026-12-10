// Pluggable Braided River Delta world generator (`'braided-delta-v1'`, #2219).
// Sweeping alluvial braided river-delta islands, shallow sunlit sand shoals (-1.5..-6 m),
// meandering oxbow lagoons, and softly rising outer floodplain bluffs (pairs with bathymetry
// & `?flags=water-caustics`).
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
import { evalBraidedDeltaTileWasm } from './braided-delta-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

interface DeltaEval {
  readonly heightM: number;
  readonly channelMask: number;
  readonly bluffMask: number;
}

function deltaUplandAmpM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  if (ctx.spec.ends === 'caps') {
    return clamp(r * 0.022, 36, 120);
  }
  return clamp(r * 0.00018, 95, 220);
}

function braidWaveCountS(ctx: RingContext): number {
  // Strictly even integer so both `phaseA` (`braidCount` cycles) and `phaseA * 0.5`
  // (`braidCount / 2` integer oxbow cycles) wrap with exact C-infinity continuity across s = 0 / C.
  return Math.max(6, Math.min(28, Math.round(ctx.builderPeriodS * 0.55) * 2));
}

function evalDeltaSample(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  octaves: number,
): DeltaEval {
  const uplandAmp = deltaUplandAmpM(ctx);
  const braidCount = braidWaveCountS(ctx);
  const absU = Math.abs(uNorm);

  // 1. Macro alluvial floodplain & gently rising outer river bluffs near ±u.
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 2.0;
  const macroFbm = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);

  const bluffMask = smoothstep(0.62, 0.94, absU + macroFbm * 0.12);
  const floodplainMask = 1 - bluffMask;

  // 2. Interlacing braided distributary channels carving shallow sunlit waterways around
  // elongated teardrop alluvial islands & golden sand shoals.
  const phaseA = sNorm * TWO_PI * braidCount + ctx.builderBandPhase;
  const phaseB = sNorm * TWO_PI * (braidCount + 3) + ctx.builderBandPhase * 1.7 + 1.1;
  const braidU1 = uNorm * 3.8 + 0.65 * dsin(phaseA) + macroFbm * 0.95;
  const braidU2 = uNorm * 5.2 - 0.58 * dcos(phaseB) - macroFbm * 0.85;

  // Distance to nearest braid channel center (0 at channel thalweg, 1 at island ridge).
  const dist1 = Math.abs(floorMod(braidU1, 1) - 0.5) * 2;
  const dist2 = Math.abs(floorMod(braidU2, 1) - 0.5) * 2;
  const chan1 = 1 - smoothstep(0.08, 0.34, dist1);
  const chan2 = 1 - smoothstep(0.06, 0.28, dist2);
  const channelMask = Math.max(chan1, chan2 * 0.88) * floodplainMask;

  // 3. Curved oxbow lagoons tucked into broad alluvial islands.
  const oxbowSignal = dsin(phaseA * 0.5 + uNorm * 7.5 + macroFbm * 3.2);
  const oxbowMask =
    smoothstep(0.76, 0.93, oxbowSignal) *
    smoothstep(0.32, 0.62, Math.min(dist1, dist2)) *
    floodplainMask;

  // 4. Fine sandbar ripple & meadow relief.
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  let localDetail = 0;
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
    localDetail = fbm2(ctx.fbmSeed, lx, ly, localOct);
  }

  // Alluvial island crowns (+1.5..+16 m), shallow braided channels (-1.6..-5.8 m), oxbows (-1.8..-4.2 m),
  // and rising outer valley bluffs.
  const islandCrownH =
    (2.4 + 11.5 * Math.min(dist1, dist2) + 5.5 * (macroFbm * 0.5 + 0.5)) * floodplainMask +
    localDetail * (2.6 + bluffMask * uplandAmp * 0.14);
  const bluffH =
    bluffMask * (0.28 + 0.62 * smoothstep(0.68, 0.98, absU) + 0.22 * macroFbm) * uplandAmp;

  const channelBedH = -1.6 - 4.4 * channelMask + localDetail * 0.65;
  const oxbowBedH = -1.8 - 2.4 * oxbowMask + localDetail * 0.35;

  const dryH = islandCrownH + bluffH;
  const waterCut = Math.max(channelMask, oxbowMask);
  const waterH = channelMask >= oxbowMask ? channelBedH : oxbowBedH;
  const heightM = dryH * (1 - waterCut) + waterH * waterCut;

  return { heightM, channelMask: waterCut, bluffMask };
}

function classifyDeltaMaterial(
  ctx: RingContext,
  heightM: number,
  channelMask: number,
  bluffMask: number,
): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  if (heightM < 3.4 || (channelMask > 0.18 && heightM < 5.0)) return ids.sand;
  if (bluffMask > 0.62 && heightM > 42) return ids.rock;
  return ids.grass;
}

function deltaHeightAt(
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
  return evalDeltaSample(ctx, sWrapM, sNorm, safeU, uNorm, octaves).heightM;
}

function deltaMaterialAt(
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
  const sample = evalDeltaSample(ctx, sWrapM, sNorm, safeU, uNorm, TERRAIN_OCTAVES);
  const h = heightM !== undefined && Number.isFinite(heightM) ? heightM : sample.heightM;
  return classifyDeltaMaterial(ctx, h, sample.channelMask, sample.bluffMask);
}

function deltaSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const sample = evalDeltaSample(ctx, sWrapM, safeS, uM, safeU, 3);
  const material = classifyDeltaMaterial(ctx, sample.heightM, sample.channelMask, sample.bluffMask);
  const water = sample.heightM <= SEA_LEVEL_M;
  const mat = ctx.materialsById[material];
  const baseRgb = mat ? mat.baseColorRGB : ([0.26, 0.48, 0.24] as const);
  const albedo: readonly [number, number, number] = water
    ? [0.09, 0.36, 0.42]
    : material === ctx.materialIds.sand
      ? [0.78, 0.72, 0.56]
      : [clamp(baseRgb[0], 0, 1), clamp(baseRgb[1], 0, 1), clamp(baseRgb[2], 0, 1)];
  return { heightM: sample.heightM, albedo, water, material };
}

const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colPhaseA = new Float64Array(TILE_HEIGHT_SAMPLES);
const colSinA = new Float64Array(TILE_HEIGHT_SAMPLES);
const colCosB = new Float64Array(TILE_HEIGHT_SAMPLES);

function deltaGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(`braided-delta-v1: tile coordinates (${ts}, ${tu}) must be safe integers`);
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
  const uplandAmp = deltaUplandAmpM(ctx);
  const braidCount = braidWaveCountS(ctx);

  const wasmTile = evalBraidedDeltaTileWasm(
    ctx,
    step,
    wrappedTs,
    tu,
    safeOct,
    uplandAmp,
    braidCount,
  );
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
    const phaseA = sNorm * TWO_PI * braidCount + ctx.builderBandPhase;
    const phaseB = sNorm * TWO_PI * (braidCount + 3) + ctx.builderBandPhase * 1.7 + 1.1;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colPhaseA[col] = phaseA;
    colSinA[col] = 0.65 * dsin(phaseA);
    colCosB[col] = 0.58 * dcos(phaseB);
  }

  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;

  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    const absU = Math.abs(uNorm);
    const macroY = uNorm * 2.0;
    const ly = uM * INV_LOCAL_CELL0;
    const rowU1 = uNorm * 3.8;
    const rowU2 = uNorm * 5.2;
    const rowOxbowU = uNorm * 7.5;
    const rowBluffSlope = 0.28 + 0.62 * smoothstep(0.68, 0.98, absU);

    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const macroFbm = fbm2(ctx.builderSeed, colMacroX[col] as number, macroY, ctx.builderOctaves);
      const bluffMask = smoothstep(0.62, 0.94, absU + macroFbm * 0.12);
      const floodplainMask = 1 - bluffMask;

      const braidU1 = rowU1 + (colSinA[col] as number) + macroFbm * 0.95;
      const braidU2 = rowU2 - (colCosB[col] as number) - macroFbm * 0.85;

      const dist1 = Math.abs(floorMod(braidU1, 1) - 0.5) * 2;
      const dist2 = Math.abs(floorMod(braidU2, 1) - 0.5) * 2;
      const chan1 = 1 - smoothstep(0.08, 0.34, dist1);
      const chan2 = 1 - smoothstep(0.06, 0.28, dist2);
      const channelMask = Math.max(chan1, chan2 * 0.88) * floodplainMask;

      const oxbowSignal = dsin((colPhaseA[col] as number) * 0.5 + rowOxbowU + macroFbm * 3.2);
      const oxbowMask =
        smoothstep(0.76, 0.93, oxbowSignal) *
        smoothstep(0.32, 0.62, Math.min(dist1, dist2)) *
        floodplainMask;

      let localDetail = 0;
      if (localOct) {
        localDetail = fbm2(ctx.fbmSeed, colLx[col] as number, ly, localOct);
      }

      const islandCrownH =
        (2.4 + 11.5 * Math.min(dist1, dist2) + 5.5 * (macroFbm * 0.5 + 0.5)) * floodplainMask +
        localDetail * (2.6 + bluffMask * uplandAmp * 0.14);
      const bluffH = bluffMask * (rowBluffSlope + 0.22 * macroFbm) * uplandAmp;

      const channelBedH = -1.6 - 4.4 * channelMask + localDetail * 0.65;
      const oxbowBedH = -1.8 - 2.4 * oxbowMask + localDetail * 0.35;

      const dryH = islandCrownH + bluffH;
      const waterCut = Math.max(channelMask, oxbowMask);
      const waterH = channelMask >= oxbowMask ? channelBedH : oxbowBedH;
      const h = dryH * (1 - waterCut) + waterH * waterCut;

      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyDeltaMaterial(ctx, h, waterCut, bluffMask);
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

function deltaGenerateOverview(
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
      const sample = deltaSampleCoarse(ctx, sNorm, uNorm);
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

function deltaGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const evalAtAbs = (sAbsM: number, uM: number): number => {
    const sWrapM = floorMod(sAbsM, C);
    return evalDeltaSample(
      ctx,
      sWrapM,
      sWrapM / C,
      uM,
      clamp(uM * ctx.invHalfWidthM, -1, 1),
      TERRAIN_OCTAVES,
    ).heightM;
  };
  const sampleAt = (ts0: number, s: number, u: number): number =>
    deltaHeightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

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

/** Built-in Braided River Delta pluggable world generator (`'braided-delta-v1'`, #2219). */
export const braidedDeltaV1Generator: WorldGenerator = Object.freeze({
  id: 'braided-delta-v1',
  label: 'Braided Delta',
  summary:
    'Sweeping alluvial braided river-delta islands, sunlit shallow sand shoals, meandering oxbow lagoons, and gently rising outer bluffs.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: deltaHeightAt,
  materialAt: deltaMaterialAt,
  sampleCoarse: deltaSampleCoarse,
  generateTile: deltaGenerateTile,
  generateOverview: deltaGenerateOverview,
  groundFor: deltaGroundFor,
});
