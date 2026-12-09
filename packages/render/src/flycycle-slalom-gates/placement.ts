// Deterministic wrap-safe placement for Glowing Flycycle Aerial Slalom Gates & Canyon
// Wind-Shear Boost Rings (`?flags=flycycle-slalom-gates`, order 422 = PASS_ORDER.clouds + 112).
// Threads curved canyon & coastal cliff slalom courses using `syntheticHeightRaw`,
// enforces Option B O'Neill window-strip exclusion (`windowBandPairCount`), full 32-bit salted
// `mixHashU32` PRNG, modular `wrapSlalomTimeS` precision, and zero per-frame allocations.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { deltaAlong } from '../frame/view.ts';
import { isCappedCylinder, isOneillWindowStrip } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

/** Feature flag gating glowing flycycle aerial slalom gates & wind-shear boost rings. */
export const FLYCYCLE_SLALOM_GATES_FLAG = 'flycycle-slalom-gates';

/**
 * Pass order: `PASS_ORDER.clouds + 112 = 422` (cleanly inside open 410..799 window, strictly
 * before `PASS_ORDER.resolve` 800, zero slot collisions).
 */
export const FLYCYCLE_SLALOM_GATES_PASS_ORDER = PASS_ORDER.clouds + 112; // 422

/** Longitudinal slalom gate spacing (metres). */
export const FLYCYCLE_SLALOM_GATES_CELL_M = 640;
export const FLYCYCLE_SLALOM_GATES_DEFAULT_DRAW_DIST_M = 3_200;
export const FLYCYCLE_SLALOM_GATES_FADE_START_FRAC = 0.78;
export const FLYCYCLE_SLALOM_GATES_MAX_COUNT = 28;
/** 12 hoop ring segments (72) + 2 wing pylons (12) + 8 vortex chevrons (48) = 132 verts/gate. */
export const FLYCYCLE_SLALOM_GATES_HOOP_SEGS = 12;
export const FLYCYCLE_SLALOM_GATES_VORTEX_ARCS = 8;
export const FLYCYCLE_SLALOM_GATES_VERTS_PER_GATE =
  (FLYCYCLE_SLALOM_GATES_HOOP_SEGS + 2 + FLYCYCLE_SLALOM_GATES_VORTEX_ARCS) * 6;
export const FLYCYCLE_SLALOM_GATES_UNDERGROUND_MARGIN_M = 12;
export const FLYCYCLE_SLALOM_GATES_MIN_AIR_DENSITY = 0.02;
export const FLYCYCLE_SLALOM_GATES_TIME_WRAP_S = 4096;

/** 16 floats = 64 bytes per packed slalom gate instance (4 x vec4<f32>, 16B aligned). */
export const FLYCYCLE_SLALOM_GATES_INSTANCE_FLOATS = 16;
export const FLYCYCLE_SLALOM_GATES_INSTANCE_BYTES = FLYCYCLE_SLALOM_GATES_INSTANCE_FLOATS * 4;

export type FlycycleSlalomGroundSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export type FlycycleSlalomSkipReason =
  | 'ok'
  | 'inactive'
  | 'uninhabitable'
  | 'vacuum'
  | 'wrecked'
  | 'underground'
  | 'zero-viewport'
  | 'empty';

export interface FlycycleSlalomPackScratch {
  readonly instances: Float32Array;
}

export interface FlycycleSlalomPackResult {
  gateCount: number;
  alignedCount: number;
}

export function createFlycycleSlalomPackScratch(
  maxGates: number = FLYCYCLE_SLALOM_GATES_MAX_COUNT,
): FlycycleSlalomPackScratch {
  return {
    instances: new Float32Array(Math.max(1, maxGates) * FLYCYCLE_SLALOM_GATES_INSTANCE_FLOATS),
  };
}

/** Full 32-bit salted Murmur avalanche PRNG (`>>> 16` + primes, 0 shift collapse). */
export function mixHashU32(hIn: number, salt: number): number {
  let h = ((hIn >>> 0) ^ Math.imul(salt >>> 0, 0x9e3779b1)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

export function slalomSeedToU32(seed: bigint | number): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    return mixHashU32(lo, hi ^ 0x6c8e9cf5);
  }
  const n = Number.isFinite(seed) ? Math.trunc(seed) : 0;
  return mixHashU32(n >>> 0, 0x6c8e9cf5);
}

export function hashSlalomCell(
  seedU32: number,
  cellS: number,
  cellU: number,
  salt: number,
): number {
  const hs = Math.imul(cellS | 0, 0x9e3779b1) >>> 0;
  const hu = Math.imul(cellU | 0, 0x85ebca77) >>> 0;
  return mixHashU32((seedU32 ^ hs ^ hu) >>> 0, salt);
}

export function hashToUnit24(h: number): number {
  return (h >>> 8) * (1 / 16_777_216);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Modular time wrap `[0, 4096)` for sharp shader animation at `t = 43_200 s+`. */
export function wrapSlalomTimeS(timeS: number): number {
  if (!Number.isFinite(timeS)) return 0;
  return floorMod(timeS, FLYCYCLE_SLALOM_GATES_TIME_WRAP_S);
}

/** Pure fast-skip classifier: skips inactive, zero-viewport, invalid, wrecked, vacuum, or underground views. */
export function flycycleSlalomSkipReason(
  ring: RingSpec | null | undefined,
  enabled: boolean,
  camH: number,
  camGroundH: number,
  widthPx = 1,
  heightPx = 1,
): FlycycleSlalomSkipReason {
  if (!enabled) return 'inactive';
  if (widthPx <= 0 || heightPx <= 0) return 'zero-viewport';
  if (
    !ring ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0
  ) {
    return 'uninhabitable';
  }
  if (ring.condition === 'wrecked') return 'wrecked';
  const airDensity = ring.atmosphere?.density ?? 1;
  if (!Number.isFinite(airDensity) || airDensity <= FLYCYCLE_SLALOM_GATES_MIN_AIR_DENSITY) {
    return 'vacuum';
  }
  if (
    Number.isFinite(camH) &&
    Number.isFinite(camGroundH) &&
    camH < camGroundH - FLYCYCLE_SLALOM_GATES_UNDERGROUND_MARGIN_M
  ) {
    return 'underground';
  }
  return 'ok';
}

/** True when the slalom gate center or outer pylons overlap an Option B glass window strip. */
export function isSlalomGateInOneillWindow(
  ring: RingSpec,
  gateAbsS: number,
  radiusM: number,
): boolean {
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const margin = radiusM + 16;
  return (
    isOneillWindowStrip(ring, floorMod(gateAbsS, C) / C) ||
    isOneillWindowStrip(ring, floorMod(gateAbsS - margin, C) / C) ||
    isOneillWindowStrip(ring, floorMod(gateAbsS + margin, C) / C)
  );
}

interface SlalomPalette {
  readonly hoopRgb: readonly [number, number, number];
  readonly pylonRgb: readonly [number, number, number];
}

// Vibrant aerodynamic flycycle slalom gate & wind-shear boost palettes (linear RGB <= 1.48).
const SLALOM_PALETTES: readonly SlalomPalette[] = [
  // Electric Aqua Boost + Gold Pylons
  { hoopRgb: [0.22, 1.18, 1.45], pylonRgb: [1.45, 0.96, 0.28] },
  // Sunset Coral Slalom + Cyan Shear
  { hoopRgb: [1.44, 0.54, 0.34], pylonRgb: [0.32, 1.24, 1.42] },
  // Solar Lime Tailwind + Teal Pylons
  { hoopRgb: [0.68, 1.38, 0.32], pylonRgb: [0.24, 1.12, 1.34] },
  // Cobalt Aeroshield + Amber Core
  { hoopRgb: [0.46, 0.78, 1.46], pylonRgb: [1.42, 0.86, 0.28] },
];

/**
 * Deterministically packs up to `FLYCYCLE_SLALOM_GATES_MAX_COUNT` aerodynamic flycycle slalom
 * gates threading canyons & coastal cliffs with banked alternating chevron pylons and
 * wind-shear boost hoops. Zero per-frame heap allocations.
 */
export function packFlycycleSlalomGatesInto(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  scratch: FlycycleSlalomPackScratch,
  groundSampler: FlycycleSlalomGroundSampler = syntheticHeightRaw,
  outResult?: FlycycleSlalomPackResult,
): number {
  if (outResult) {
    outResult.gateCount = 0;
    outResult.alignedCount = 0;
  }

  const C = ring.circumferenceM;
  const W = ring.widthM;
  if (
    !Number.isFinite(C) ||
    C <= 0 ||
    !Number.isFinite(W) ||
    W <= 0 ||
    !Number.isFinite(cam.ts0) ||
    !Number.isFinite(cam.s) ||
    !Number.isFinite(cam.u) ||
    !Number.isFinite(cam.h)
  ) {
    return 0;
  }

  const maxDist = Number.isFinite(drawDistanceM)
    ? clamp(drawDistanceM, 400, 6_000)
    : FLYCYCLE_SLALOM_GATES_DEFAULT_DRAW_DIST_M;
  const fadeStart = maxDist * FLYCYCLE_SLALOM_GATES_FADE_START_FRAC;
  const maxDistSq = maxDist * maxDist;

  const cellsAround = Math.max(1, Math.round(C / FLYCYCLE_SLALOM_GATES_CELL_M));
  const actualCellS = C / cellsAround;
  const seedU32 = slalomSeedToU32(ring.seed);
  const capped = isCappedCylinder(ring);
  const maxCorridorAltM = capped ? Math.max(60, ring.radiusM * 0.32) : 440;
  const halfSafeW = W * 0.44;

  const camAbsS = floorMod(cam.ts0 * TILE_BASE_M + cam.s, C);
  const camCellS = Math.floor(camAbsS / actualCellS);
  const camCellU = Math.floor(cam.u / FLYCYCLE_SLALOM_GATES_CELL_M);
  const radiusS = Math.min(Math.floor(cellsAround / 2), Math.ceil(maxDist / actualCellS) + 1);
  const radiusU = Math.ceil(maxDist / FLYCYCLE_SLALOM_GATES_CELL_M) + 1;

  const safeYaw = Number.isFinite(camYaw) ? camYaw : 0;
  const fwdViewS = Math.cos(safeYaw);
  const fwdViewU = Math.sin(safeYaw);
  const safeFov = Number.isFinite(fovRad) && fovRad > 0.1 && fovRad < Math.PI ? fovRad : 1.2;
  const coneCos = Math.cos(Math.min(Math.PI * 0.88, safeFov * 0.88 + 0.5));

  const out = scratch.instances;
  const maxGates = Math.min(
    FLYCYCLE_SLALOM_GATES_MAX_COUNT,
    Math.floor(out.length / FLYCYCLE_SLALOM_GATES_INSTANCE_FLOATS),
  );
  let count = 0;
  let aligned = 0;

  for (let duCell = -radiusU; duCell <= radiusU && count < maxGates; duCell++) {
    const cu = camCellU + duCell;
    const cellCenterU = (cu + 0.5) * FLYCYCLE_SLALOM_GATES_CELL_M;
    if (Math.abs(cellCenterU) > halfSafeW + FLYCYCLE_SLALOM_GATES_CELL_M * 0.5) continue;

    for (let dsCell = -radiusS; dsCell <= radiusS && count < maxGates; dsCell++) {
      if (cellsAround <= radiusS * 2 && dsCell === radiusS && cellsAround % 2 === 0) continue;
      const cs = floorMod(camCellS + dsCell, cellsAround);

      // Thread sequential 1,440 m-lateral slalom track ribbons (~58% sector cadence).
      const spawnU = hashToUnit24(hashSlalomCell(seedU32, cs, cu, 29));
      if (spawnU >= 0.58) continue;

      const jx = hashToUnit24(hashSlalomCell(seedU32, cs, cu, 43));
      const slalomSign = (cs + cu) % 2 === 0 ? 1 : -1;
      const lateralWiggle =
        slalomSign * (0.14 + 0.22 * hashToUnit24(hashSlalomCell(seedU32, cs, cu, 61)));
      const gateAbsS = floorMod((cs + 0.18 + jx * 0.64) * actualCellS, C);
      const gateU = (cu + 0.5 + lateralWiggle) * FLYCYCLE_SLALOM_GATES_CELL_M;
      if (Math.abs(gateU) > halfSafeW) continue;

      const radiusM = capped
        ? clamp(ring.radiusM * 0.0042, 10, 16)
        : 13.5 + hashToUnit24(hashSlalomCell(seedU32, cs, cu, 79)) * 6.5;

      if (isSlalomGateInOneillWindow(ring, gateAbsS, radiusM)) {
        continue;
      }

      const gateTs0 = Math.floor(gateAbsS / TILE_BASE_M);
      const gateSOffset = gateAbsS - gateTs0 * TILE_BASE_M;
      const ds = deltaAlong(cam.ts0, cam.s, gateTs0, gateSOffset, C);
      const du = gateU - cam.u;
      const horizSq = ds * ds + du * du;
      if (horizSq > maxDistSq) continue;

      if (horizSq > 25_600) {
        const horiz = Math.sqrt(horizSq);
        if ((ds * fwdViewS + du * fwdViewU) / horiz < coneCos) continue;
      }

      const groundRaw = groundSampler(ring, gateTs0, gateSOffset, gateU);
      const baseTerrainH = Number.isFinite(groundRaw) ? Math.max(0, groundRaw) : 0;
      const aglTargetM =
        (capped ? clamp(ring.radiusM * 0.032, 24, 90) : 42) +
        hashToUnit24(hashSlalomCell(seedU32, cs, cu, 101)) * (capped ? 48 : 135);
      const gateH = Math.min(
        baseTerrainH + aglTargetM,
        Math.max(baseTerrainH + radiusM + 14, maxCorridorAltM),
      );

      const dh = gateH - cam.h;
      const distSq = horizSq + dh * dh;
      if (distSq > maxDistSq) continue;

      const dist = Math.sqrt(distSq);
      const distFade = 1 - smoothstep(fadeStart, maxDist, dist);
      if (distFade <= 0.015) continue;

      // Tangent heading points forward along course corridor with sinuous slalom turn bias.
      const baseCourseYaw = (cu & 1) === 0 ? 0 : Math.PI;
      const turnYaw =
        slalomSign * (0.12 + 0.28 * hashToUnit24(hashSlalomCell(seedU32, cs, cu, 117)));
      const headingYaw = baseCourseYaw + turnYaw;
      const bankRollRad =
        slalomSign * (0.22 + 0.26 * hashToUnit24(hashSlalomCell(seedU32, cs, cu, 139)));
      const gatePhase = hashToUnit24(hashSlalomCell(seedU32, cs, cu, 157));
      // Smooth WCAG-safe vortex spin rate (< 0.85 Hz).
      const vortexRateHz = 0.45 + hashToUnit24(hashSlalomCell(seedU32, cs, cu, 173)) * 0.35;

      const boostGain = 1 - smoothstep(45, 360, dist);
      if (boostGain > 0.05) aligned++;

      const palHash = hashSlalomCell(seedU32, cs, cu, 197);
      const palette = SLALOM_PALETTES[palHash % SLALOM_PALETTES.length] as SlalomPalette;
      const chevronPylonMix = hashToUnit24(hashSlalomCell(seedU32, cs, cu, 211));

      const o = count * FLYCYCLE_SLALOM_GATES_INSTANCE_FLOATS;
      out[o] = ds;
      out[o + 1] = du;
      out[o + 2] = gateH;
      out[o + 3] = radiusM;

      out[o + 4] = headingYaw;
      out[o + 5] = bankRollRad;
      out[o + 6] = distFade;
      out[o + 7] = gatePhase;

      out[o + 8] = palette.hoopRgb[0];
      out[o + 9] = palette.hoopRgb[1];
      out[o + 10] = palette.hoopRgb[2];
      out[o + 11] = boostGain;

      out[o + 12] = palette.pylonRgb[0];
      out[o + 13] = palette.pylonRgb[1];
      out[o + 14] = palette.pylonRgb[2];
      out[o + 15] = vortexRateHz + chevronPylonMix * 0.05;

      count++;
    }
  }

  if (outResult) {
    outResult.gateCount = count;
    outResult.alignedCount = aligned;
  }
  return count;
}

export function sampleSlalomCameraGroundH(
  ring: RingSpec,
  ts0: number,
  s: number,
  u: number,
  sampler: FlycycleSlalomGroundSampler = syntheticHeightRaw,
): number {
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return Number.NaN;
  const absS = floorMod(ts0 * TILE_BASE_M + s, C);
  const gTs0 = Math.floor(absS / TILE_BASE_M);
  const gS = absS - gTs0 * TILE_BASE_M;
  return sampler(ring, gTs0, gS, u);
}
