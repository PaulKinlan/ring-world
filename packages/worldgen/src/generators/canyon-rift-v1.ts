// Grand Terraced Red-Rock Canyons & Mesa Plateaus pluggable world generator (`'canyon-rift-v1'`, #2219).
// Pure deterministic math via @arcward/detmath + @arcward/noise
// (zero Math.sin/cos/exp/pow/atan2, zero import.meta.glob -> identical across Node, browsers, workerd).
//
// Sweeping high arid sandstone plateaus (+140..+320 m) carved by sinuous deep braided chasm
// rivers (-10..0 m), stepped geological terrace benches, sandy alluvial talus fans, and
// dramatic rim-wall / end-cap escarpments.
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
import { clamp, dhypot, smoothstep } from '@arcward/detmath';
import { fbm2, type Octaves, ridged2 } from '@arcward/noise';
import {
  LOCAL_CELL0_M,
  type RingContext,
  SEA_LEVEL_M,
  TERRAIN_OCTAVES,
} from '../context/ring-context.ts';
import { overviewTexelCoords } from '../overview/overview.ts';
import { assertTileLevel, octavesForLevel } from '../terrain/layers.ts';
import { evalCanyonRiftTileWasm } from './canyon-rift-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';

const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

/** Vertical geological stratum bench thickness, metres. */
const TERRACE_STEP_M = 28.0;
/** Blending strength of stepped sedimentary stratification on dry canyon walls. */
const TERRACE_BLEND = 0.68;

const MESA_SANDSTONE_ALBEDO: readonly [number, number, number] = [0.74, 0.45, 0.28];
const REDROCK_CLIFF_ALBEDO: readonly [number, number, number] = [0.56, 0.28, 0.19];
const RIPARIAN_BENCH_ALBEDO: readonly [number, number, number] = [0.24, 0.46, 0.24];
const CHASM_RIVER_ALBEDO: readonly [number, number, number] = [0.06, 0.26, 0.36];

function plateauScaleM(ctx: RingContext): number {
  if (ctx.spec.ends === 'caps') {
    const r =
      Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
    return clamp(r * 0.048, 120, 240);
  }
  return 220;
}

function escarpmentRiseM(ctx: RingContext, uNorm: number): number {
  const absU = Math.abs(uNorm);
  if (ctx.spec.ends === 'caps') {
    if (absU <= 0.86) return 0;
    const t = smoothstep(0.86, 1.0, absU);
    return t * clamp(ctx.spec.radiusM * 0.05, 80, 280);
  }
  if (absU <= 0.92) return 0;
  const t = smoothstep(0.92, 1.0, absU);
  const cap = Math.min(ctx.spec.rimWallHeightM, 2_800);
  return t * t * cap;
}

/** Monotone smooth-staircase geological terrace stratification for canyon walls & mesa benches. */
function applyGeologicalTerraces(heightM: number): number {
  if (heightM <= 10.0) return heightM;
  const scaled = heightM / TERRACE_STEP_M;
  const tier = Math.floor(scaled);
  const frac = scaled - tier;
  const stepped = (tier + smoothstep(0.18, 0.82, frac)) * TERRACE_STEP_M;
  const fade = smoothstep(10.0, 32.0, heightM);
  return heightM + (stepped - heightM) * (TERRACE_BLEND * fade);
}

interface CanyonOctaveBundle {
  readonly macroOct: Octaves;
  readonly riftOct: Octaves;
  readonly tribOct: Octaves;
  readonly localOct: Octaves | null;
}

function makeCanyonOctaves(ctx: RingContext, octaves: number): CanyonOctaveBundle {
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  const localOct: Octaves | null =
    safeOct <= 0
      ? null
      : safeOct === TERRAIN_OCTAVES
        ? ctx.localOctaves
        : {
            octaves: safeOct,
            lacunarity: ctx.localOctaves.lacunarity,
            gain: ctx.localOctaves.gain,
            firstPeriodX: ctx.localOctaves.firstPeriodX,
            firstPeriodY: 0,
          };
  return {
    macroOct: {
      octaves: 3,
      lacunarity: 2,
      gain: 0.48,
      firstPeriodX: ctx.localPeriodS,
      firstPeriodY: 0,
    },
    riftOct: {
      octaves: 3,
      lacunarity: 2,
      gain: 0.5,
      firstPeriodX: ctx.localPeriodS,
      firstPeriodY: 0,
    },
    tribOct: {
      octaves: 3,
      lacunarity: 2,
      gain: 0.5,
      firstPeriodX: ctx.localPeriodS * 2,
      firstPeriodY: 0,
    },
    localOct,
  };
}

function evalCanyonRiftHeight(
  ctx: RingContext,
  sWrapM: number,
  uM: number,
  uNorm: number,
  scaleM: number,
  bundle: CanyonOctaveBundle,
): number {
  const lx = sWrapM * INV_LOCAL_CELL0;
  const ly = uM * INV_LOCAL_CELL0;

  // 1. Broad undulating high sandstone mesa tableland (`+140..+290 m`).
  const plateauWave = fbm2(ctx.builderSeed ^ 0x3b2c1a9f, lx, ly, bundle.macroOct);
  const plateauH = scaleM * (0.86 + 0.34 * plateauWave);

  // 2. Primary & tributary sinuous chasm network via zero-contour folds `|fbm2|`.
  const primaryField = Math.abs(fbm2(ctx.fbmSeed ^ 0x61c88647, lx, ly, bundle.riftOct));
  const tribField = Math.abs(fbm2(ctx.ridgedSeed ^ 0x9e3779b9, lx * 2, ly * 2, bundle.tribOct));

  // Steep-walled primary canyon carving all the way down to a braided river bed (-9 m).
  const primaryCarve = 1 - smoothstep(0.035, 0.19, primaryField);
  // Narrower tributary slot gorges cutting cleanly into the mesa flanks.
  const tribCarve = (1 - smoothstep(0.022, 0.115, tribField)) * 0.72;
  const carveMask = Math.max(primaryCarve, tribCarve);

  // Inner river channel cut inside the primary canyon floor (`primaryField < 0.045`).
  const riverBed = (1 - smoothstep(0.015, 0.052, primaryField)) * 10.5;

  // Alluvial fan / sandy talus apron softening transitions near the canyon base.
  const floorBaseM = 2.0 - riverBed;
  const carvedRawM = plateauH + (floorBaseM - plateauH) * carveMask;

  // Apply stratified sedimentary rock terrace benches on canyon walls and mesa flanks.
  const terracedM = applyGeologicalTerraces(carvedRawM);

  // 3. Fine eroded sandstone detail, wind-scoured scree, and mesa caprock ripples.
  let detailM = 0;
  if (bundle.localOct !== null) {
    const fbm = fbm2(ctx.fbmSeed, lx, ly, bundle.localOct);
    const ridge = ridged2(ctx.ridgedSeed, lx, ly, bundle.localOct) - 0.35;
    // Keep chasm river channel smooth while giving walls & mesa caps crisp rocky texture.
    const dryMask = smoothstep(-2, 18, terracedM);
    detailM = (fbm * 0.55 + ridge * 0.45) * (3.5 + dryMask * 22.0);
  }

  return terracedM + detailM + escarpmentRiseM(ctx, uNorm);
}

function classifyCanyonMaterial(ctx: RingContext, heightM: number): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  // Narrow green riparian strips along canyon rivers (+0..+11 m).
  if (heightM < 11.0) return ids.grass;
  // Sandy alluvial benches & warm sandstone mesa flats.
  const scaleM = plateauScaleM(ctx);
  if (heightM < 28.0) return ids.sand;
  if (heightM > scaleM * 0.78) return ids.sand;
  // Steep red-rock stratified canyon walls.
  return ids.rock;
}

function canyonHeightAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  octaves: number = TERRAIN_OCTAVES,
): number {
  const safeTs0 = Number.isFinite(ts0) ? ts0 : 0;
  const safeS = Number.isFinite(s) ? s : 0;
  const safeU = Number.isFinite(u) ? u : 0;
  const sWrapM = floorMod(safeTs0 * TILE_BASE_M + safeS, ctx.spec.circumferenceM);
  const uNorm = clamp(safeU * ctx.invHalfWidthM, -1, 1);
  return evalCanyonRiftHeight(
    ctx,
    sWrapM,
    safeU,
    uNorm,
    plateauScaleM(ctx),
    makeCanyonOctaves(ctx, octaves),
  );
}

function canyonMaterialAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  heightM?: number,
): MaterialId {
  const h =
    heightM !== undefined && Number.isFinite(heightM)
      ? heightM
      : canyonHeightAt(ctx, ts0, s, u, TERRAIN_OCTAVES);
  return classifyCanyonMaterial(ctx, h);
}

function canyonSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const heightM = evalCanyonRiftHeight(
    ctx,
    sWrapM,
    uM,
    safeU,
    plateauScaleM(ctx),
    makeCanyonOctaves(ctx, 3),
  );
  const material = classifyCanyonMaterial(ctx, heightM);
  const water = heightM <= SEA_LEVEL_M;
  if (water) {
    return { heightM, albedo: CHASM_RIVER_ALBEDO, water: true, material };
  }
  let albedo: readonly [number, number, number] = REDROCK_CLIFF_ALBEDO;
  if (material === ctx.materialIds.grass) albedo = RIPARIAN_BENCH_ALBEDO;
  else if (material === ctx.materialIds.sand) albedo = MESA_SANDSTONE_ALBEDO;
  return { heightM, albedo, water: false, material };
}

const colSWrap = new Float64Array(TILE_HEIGHT_SAMPLES);

function canyonGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(`canyon-rift-v1: tile coordinates (${ts}, ${tu}) must be safe integers`);
  }
  const step = 1 << level;
  const octaves = octavesForLevel(level);
  const tilesAround0 = ctx.tilesAround0;
  const wrappedTs = tilesAround0 % step === 0 ? floorMod(ts, tilesAround0 / step) : ts;
  const scaleM = plateauScaleM(ctx);
  const safeLocalOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  const wasmTile = evalCanyonRiftTileWasm(
    ctx,
    step,
    wrappedTs,
    tu,
    safeLocalOct,
    scaleM,
    escarpmentRiseM,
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
  const baseSM = wrappedTs * step * TILE_BASE_M;
  const baseUM = tu * step * TILE_BASE_M;
  const c = ctx.spec.circumferenceM;
  const bundle = makeCanyonOctaves(ctx, octaves);

  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    colSWrap[col] = floorMod(baseSM + (col - 1) * step, c);
  }

  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;

  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;
    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const h = evalCanyonRiftHeight(ctx, colSWrap[col] as number, uM, uNorm, scaleM, bundle);
      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyCanyonMaterial(ctx, h);
      }
    }
  }

  return { key, ringKey: ctx.ringKey, heights, material, minH, maxH };
}

function canyonGenerateOverview(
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
      const sample = canyonSampleCoarse(ctx, sNorm, uNorm);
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

function canyonGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const scaleM = plateauScaleM(ctx);
  const bundle = makeCanyonOctaves(ctx, TERRAIN_OCTAVES);
  const evalAtAbs = (sAbsM: number, uM: number): number => {
    const safeU = clamp(uM, -halfW, halfW);
    return evalCanyonRiftHeight(
      ctx,
      floorMod(sAbsM, C),
      safeU,
      clamp(safeU * ctx.invHalfWidthM, -1, 1),
      scaleM,
      bundle,
    );
  };
  const normalAt = (sAbsM: number, uM: number): readonly [number, number, number] => {
    const e = CAPSULE_NORMAL_EPS_M;
    const dhds = (evalAtAbs(sAbsM + e, uM) - evalAtAbs(sAbsM - e, uM)) / (2 * e);
    const dhdu = (evalAtAbs(sAbsM, uM + e) - evalAtAbs(sAbsM, uM - e)) / (2 * e);
    const inv = 1 / dhypot(dhypot(dhds, dhdu), 1);
    return [-dhds * inv, -dhdu * inv, inv];
  };

  return {
    heightAt(ts0: number, s: number, u: number): number {
      return evalAtAbs(ts0 * TILE_BASE_M + s, u);
    },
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

export const canyonRiftV1Generator: WorldGenerator = Object.freeze({
  id: 'canyon-rift-v1',
  label: 'Grand Terraced Red-Rock Canyons',
  summary:
    'High arid sandstone mesa plateaus carved by sinuous braided chasm rivers, stepped geological terrace benches, and rim escarpments.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: canyonHeightAt,
  materialAt: canyonMaterialAt,
  sampleCoarse: canyonSampleCoarse,
  generateTile: canyonGenerateTile,
  generateOverview: canyonGenerateOverview,
  groundFor: canyonGroundFor,
});
