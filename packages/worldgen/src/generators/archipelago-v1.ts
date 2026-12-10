// Volcanic Island Chains & Turquoise Atolls pluggable world generator (`'archipelago-v1'`, #2219).
// Pure deterministic math via @arcward/detmath + @arcward/noise + @arcward/rng
// (zero Math.sin/cos/exp/pow/atan2, zero import.meta.glob -> identical across Node, browsers, workerd).
//
// Global deep-cobalt ocean (~78% water) punctuated by ring-seeded crescent coral atolls with
// shallow turquoise lagoon shelves (-1.5..-12 m), volcanic caldera spires (+140..+480 m) with
// summit craters, white-sand spits, and terraced emerald volcanic islets.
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
import { fbm2, type Octaves, ridged2 } from '@arcward/noise';
import { hash2, toUnit } from '@arcward/rng';
import {
  LOCAL_CELL0_M,
  type RingContext,
  SEA_LEVEL_M,
  TERRAIN_OCTAVES,
} from '../context/ring-context.ts';
import { overviewTexelCoords } from '../overview/overview.ts';
import { assertTileLevel, octavesForLevel } from '../terrain/layers.ts';
import { evalArchipelagoTileWasm } from './archipelago-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
/** Periodic site-grid cell size for volcanic islands & crescent atolls (2,048 m = LOCAL_CELL0_M / 2). */
const ATOLL_CELL_M = LOCAL_CELL0_M / 2;
const INV_ATOLL_CELL = 1 / ATOLL_CELL_M;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

/** Deep abyssal ocean basin floor elevation, metres. */
const ABYSS_FLOOR_M = -58.0;
/** Shallow turquoise lagoon & reef shelf floor elevation, metres (pairs with flying bathymetry). */
const LAGOON_FLOOR_M = -4.5;

const SAND_SPIT_ALBEDO: readonly [number, number, number] = [0.88, 0.84, 0.72];
const EMERALD_ISLET_ALBEDO: readonly [number, number, number] = [0.16, 0.44, 0.22];
const VOLCANIC_BASALT_ALBEDO: readonly [number, number, number] = [0.28, 0.27, 0.26];
const SHALLOW_TURQUOISE_ALBEDO: readonly [number, number, number] = [0.09, 0.46, 0.52];
const DEEP_COBALT_ALBEDO: readonly [number, number, number] = [0.03, 0.12, 0.28];

function archipelagoPeakScaleM(ctx: RingContext): number {
  if (ctx.spec.ends === 'caps') {
    const r =
      Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
    return clamp(r * 0.055, 140, 320);
  }
  return 340;
}

function boundaryRiseM(ctx: RingContext, uNorm: number): number {
  const absU = Math.abs(uNorm);
  if (ctx.spec.ends === 'caps') {
    if (absU <= 0.88) return 0;
    const t = smoothstep(0.88, 1.0, absU);
    return t * clamp(ctx.spec.radiusM * 0.045, 70, 260);
  }
  if (absU <= 0.94) return 0;
  const t = smoothstep(0.94, 1.0, absU);
  const cap = Math.min(ctx.spec.rimWallHeightM, 2_400);
  return t * t * cap;
}

/**
 * Evaluates periodic 3x3 ring-seeded volcanic spires & crescent coral atolls at `(sWrapM, uM)`.
 * Wraps cleanly modulo `periodCells = 2 * ctx.localPeriodS` with zero seam across `s = 0 / C`.
 */
function sampleAtollAndCalderaM(
  ctx: RingContext,
  sWrapM: number,
  uM: number,
  peakScaleM: number,
  chainBias: number,
): number {
  const periodCells = Math.max(1, ctx.localPeriodS * 2);
  const gx = sWrapM * INV_ATOLL_CELL;
  const gy = uM * INV_ATOLL_CELL;
  const ix0 = Math.floor(gx);
  const iy0 = Math.floor(gy);
  const seed = ctx.builderSeed ^ 0x51a7c0de;

  let bestH = ABYSS_FLOOR_M;

  for (let dyCell = -1; dyCell <= 1; dyCell++) {
    const cy = iy0 + dyCell;
    for (let dxCell = -1; dxCell <= 1; dxCell++) {
      const rawCx = ix0 + dxCell;
      const cx = floorMod(rawCx, periodCells);

      // Determine whether this cell hosts a hotspot island (biased by macro volcanic chain).
      const spawnU = toUnit(hash2(seed, cx, cy));
      const threshold = 0.56 - chainBias * 0.24; // ~44% of chain cells host an island/atoll
      if (spawnU < threshold) continue;

      const jx = 0.2 + 0.6 * toUnit(hash2(seed ^ 0x13579bdf, cx, cy));
      const jy = 0.2 + 0.6 * toUnit(hash2(seed ^ 0x2468ace1, cx, cy));
      const dx = gx - (rawCx + jx);
      const dy = gy - (cy + jy);
      const dist = dhypot(dx, dy);
      if (dist >= 0.72) continue;

      const kindU = toUnit(hash2(seed ^ 0x369cf258, cx, cy));
      const sizeU = toUnit(hash2(seed ^ 0x7f4a7c15, cx, cy));
      let h = ABYSS_FLOOR_M;

      if (kindU < 0.58) {
        // Crescent coral atoll: shallow turquoise lagoon encircled by a breached white-sand / emerald ring.
        const ringR = 0.19 + 0.16 * sizeU;
        const rimWidth = 0.055 + 0.03 * sizeU;
        const outerShelfR = ringR + rimWidth + 0.14;
        if (dist >= outerShelfR) continue;

        const gapAngle = TWO_PI * toUnit(hash2(seed ^ 0x6b8d2e11, cx, cy));
        const invDist = dist > 1e-6 ? 1 / dist : 0;
        const align = (dx * dcos(gapAngle) + dy * dsin(gapAngle)) * invDist;
        // Breach channel (~45 deg opening) connecting turquoise lagoon to open ocean.
        const breach = smoothstep(0.68, 0.94, align);

        const shelfMask = 1 - smoothstep(ringR + rimWidth * 0.5, outerShelfR, dist);
        const lagoonFloor = ABYSS_FLOOR_M + (LAGOON_FLOOR_M - ABYSS_FLOOR_M) * shelfMask;

        const ringDist = Math.abs(dist - ringR);
        const rimProfile = (1 - smoothstep(0, rimWidth, ringDist)) * (1 - 0.88 * breach);
        const rimHeight = (14 + 34 * sizeU) * rimProfile;
        // Occasional small coral motu islet inside the lagoon.
        const motu = (1 - smoothstep(0, ringR * 0.28, dist)) * (kindU < 0.2 ? 12 : 0);
        h = lagoonFloor + rimHeight + motu;
      } else {
        // Volcanic caldera spire: dramatic terraced basalt cone + concave summit crater + turquoise reef apron.
        const baseR = 0.2 + 0.18 * sizeU;
        const reefR = baseR + 0.16;
        if (dist >= reefR) continue;

        const reefMask = 1 - smoothstep(baseR * 0.75, reefR, dist);
        const reefFloor = ABYSS_FLOOR_M + (LAGOON_FLOOR_M - ABYSS_FLOOR_M) * reefMask;

        const normD = dist / baseR;
        if (normD < 1.0) {
          const cone = 1 - smoothstep(0, 1, normD);
          // Terraced volcanic flanks with subtle stepped shelves.
          const terraceCone = cone + 0.04 * dsin(cone * TWO_PI * 3.5) * cone;
          const peakH = peakScaleM * (0.48 + 0.65 * sizeU);
          // Concave caldera bowl carved into the very summit (`normD < 0.24`).
          const crater = (1 - smoothstep(0.06, 0.24, normD)) * peakH * 0.26;
          h = reefFloor + Math.max(0, terraceCone * peakH - crater);
        } else {
          h = reefFloor;
        }
      }

      if (h > bestH) bestH = h;
    }
  }

  return bestH;
}

function makePeriodicOctaves(octaves: number, periodX: number, gain = 0.5): Octaves {
  return {
    octaves,
    lacunarity: 2,
    gain,
    firstPeriodX: periodX,
    firstPeriodY: 0,
  };
}

function resolveLocalOctaves(ctx: RingContext, octaves: number): Octaves | null {
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  if (safeOct <= 0) return null;
  if (safeOct === TERRAIN_OCTAVES) return ctx.localOctaves;
  return {
    octaves: safeOct,
    lacunarity: ctx.localOctaves.lacunarity,
    gain: ctx.localOctaves.gain,
    firstPeriodX: ctx.localOctaves.firstPeriodX,
    firstPeriodY: 0,
  };
}

function evalArchipelagoHeight(
  ctx: RingContext,
  sWrapM: number,
  uM: number,
  uNorm: number,
  peakScaleM: number,
  chainOct: Octaves,
  localOct: Octaves | null,
): number {
  const lx = sWrapM * INV_LOCAL_CELL0;
  const ly = uM * INV_LOCAL_CELL0;

  // Macro volcanic hotspot chain wave (periodic in s).
  const chainBias = fbm2(ctx.fbmSeed ^ 0x2c1b3c6d, lx, ly, chainOct);

  const islandBaseM = sampleAtollAndCalderaM(ctx, sWrapM, uM, peakScaleM, chainBias);

  // Local rugged volcanic erosion, sandbar ripples, and underwater seamount undulations.
  let detailM = 0;
  if (localOct !== null) {
    const fbm = fbm2(ctx.fbmSeed, lx, ly, localOct);
    const ridge = ridged2(ctx.ridgedSeed, lx, ly, localOct) - 0.35;
    // Scale detail stronger on emerged volcanic rock and gently on sandy shoals / abyss floor.
    const emerge = smoothstep(-14, 18, islandBaseM);
    const detailAmp = 8.0 + emerge * (peakScaleM * 0.16);
    detailM = (fbm * 0.65 + ridge * 0.35) * detailAmp;
  }

  // Abyssal floor swell so deep ocean basins have gentle bathymetric texture (-35..-80 m).
  const abyssMod = chainBias * 14.0 * (1 - smoothstep(-32, -8, islandBaseM));
  return islandBaseM + detailM + abyssMod + boundaryRiseM(ctx, uNorm);
}

function classifyArchipelagoMaterial(ctx: RingContext, heightM: number): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  if (heightM < 5.5) return ids.sand;
  const peak = archipelagoPeakScaleM(ctx);
  if (heightM > peak * 0.92) return ids.snow;
  if (heightM > peak * 0.48) return ids.rock;
  return ids.grass;
}

function archipelagoHeightAt(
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
  return evalArchipelagoHeight(
    ctx,
    sWrapM,
    safeU,
    uNorm,
    archipelagoPeakScaleM(ctx),
    makePeriodicOctaves(3, ctx.localPeriodS),
    resolveLocalOctaves(ctx, octaves),
  );
}

function archipelagoMaterialAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  heightM?: number,
): MaterialId {
  const h =
    heightM !== undefined && Number.isFinite(heightM)
      ? heightM
      : archipelagoHeightAt(ctx, ts0, s, u, TERRAIN_OCTAVES);
  return classifyArchipelagoMaterial(ctx, h);
}

function archipelagoSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const heightM = evalArchipelagoHeight(
    ctx,
    sWrapM,
    uM,
    safeU,
    archipelagoPeakScaleM(ctx),
    makePeriodicOctaves(3, ctx.localPeriodS),
    resolveLocalOctaves(ctx, 3),
  );
  const material = classifyArchipelagoMaterial(ctx, heightM);
  const water = heightM <= SEA_LEVEL_M;
  if (water) {
    const shallow = smoothstep(-28, -2, heightM);
    const albedo: readonly [number, number, number] = [
      DEEP_COBALT_ALBEDO[0] + (SHALLOW_TURQUOISE_ALBEDO[0] - DEEP_COBALT_ALBEDO[0]) * shallow,
      DEEP_COBALT_ALBEDO[1] + (SHALLOW_TURQUOISE_ALBEDO[1] - DEEP_COBALT_ALBEDO[1]) * shallow,
      DEEP_COBALT_ALBEDO[2] + (SHALLOW_TURQUOISE_ALBEDO[2] - DEEP_COBALT_ALBEDO[2]) * shallow,
    ];
    return { heightM, albedo, water: true, material };
  }
  let albedo: readonly [number, number, number] = EMERALD_ISLET_ALBEDO;
  if (material === ctx.materialIds.sand) albedo = SAND_SPIT_ALBEDO;
  else if (material === ctx.materialIds.rock) albedo = VOLCANIC_BASALT_ALBEDO;
  else if (material === ctx.materialIds.snow) albedo = [0.88, 0.9, 0.94];
  return { heightM, albedo, water: false, material };
}

const colSWrap = new Float64Array(TILE_HEIGHT_SAMPLES);

function archipelagoGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(`archipelago-v1: tile coordinates (${ts}, ${tu}) must be safe integers`);
  }
  const step = 1 << level;
  const octaves = octavesForLevel(level);
  const tilesAround0 = ctx.tilesAround0;
  const wrappedTs = tilesAround0 % step === 0 ? floorMod(ts, tilesAround0 / step) : ts;
  const peakScaleM = archipelagoPeakScaleM(ctx);
  const safeLocalOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  const wasmTile = evalArchipelagoTileWasm(
    ctx,
    step,
    wrappedTs,
    tu,
    safeLocalOct,
    peakScaleM,
    boundaryRiseM,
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
  const chainOct = makePeriodicOctaves(3, ctx.localPeriodS);
  const localOct = resolveLocalOctaves(ctx, octaves);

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
      const h = evalArchipelagoHeight(
        ctx,
        colSWrap[col] as number,
        uM,
        uNorm,
        peakScaleM,
        chainOct,
        localOct,
      );
      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyArchipelagoMaterial(ctx, h);
      }
    }
  }

  return { key, ringKey: ctx.ringKey, heights, material, minH, maxH };
}

function archipelagoGenerateOverview(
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
      const sample = archipelagoSampleCoarse(ctx, sNorm, uNorm);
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

function archipelagoGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const peakScaleM = archipelagoPeakScaleM(ctx);
  const chainOct = makePeriodicOctaves(3, ctx.localPeriodS);
  const evalAtAbs = (sAbsM: number, uM: number): number => {
    const safeU = clamp(uM, -halfW, halfW);
    return evalArchipelagoHeight(
      ctx,
      floorMod(sAbsM, C),
      safeU,
      clamp(safeU * ctx.invHalfWidthM, -1, 1),
      peakScaleM,
      chainOct,
      ctx.localOctaves,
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

export const archipelagoV1Generator: WorldGenerator = Object.freeze({
  id: 'archipelago-v1',
  label: 'Volcanic Archipelago & Turquoise Atolls',
  summary:
    'Deep-cobalt global ocean punctuated by ring-seeded crescent coral atolls, shallow turquoise lagoons, and volcanic caldera spires.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: archipelagoHeightAt,
  materialAt: archipelagoMaterialAt,
  sampleCoarse: archipelagoSampleCoarse,
  generateTile: archipelagoGenerateTile,
  generateOverview: archipelagoGenerateOverview,
  groundFor: archipelagoGroundFor,
});
