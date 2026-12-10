// Deterministic ring-seeded high-altitude soaring thermal bird flocks (`?flags=sky-flocks`,
// order 238). Pairs with Suit->Glider and diegetic thermal updrafts by scattering circling flocks
// of articulated soaring birds (40..700 m AGL, visible to 2.0 km) above sunlit cliffs, coastal
// bays, and O'Neill cylinder valleys. Wrap-safe across s = 0 / C, zero per-frame allocations,
// O'Neill radius & Option B window-strip safe, and strict 0-draw fast-skip at night / vacuum.
import {
  absS,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { deltaAlong } from '../frame/view.ts';
import { windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';

export const SKY_FLOCKS_FLAG = 'sky-flocks';
/** Runs after hero-landmarks (234), before groundcover (240) & sceneCopy (270). */
export const SKY_FLOCKS_PASS_ORDER = PASS_ORDER.trees + 18; // 238
/** Hue-preserving linear HDR radiance cap for sunlit soaring plumage. */
export const SKY_FLOCKS_HDR_CAP = 2.2;

export const SKY_FLOCK_CELL_M = 640;
export const SKY_FLOCK_DEFAULT_DRAW_DIST_M = 2_000;
export const SKY_FLOCK_FADE_START_FRAC = 0.8; // 1.6 km fade start at 2.0 km max range
export const SKY_FLOCK_MAX_BIRDS = 384;
export const SKY_FLOCK_NIGHT_SKIP_SUN_VIS = 0.15;

/** 12 floats = 48 bytes per packed soaring bird instance (3 x vec4<f32>). */
export const SKY_BIRD_INSTANCE_FLOATS = 12;
export const SKY_BIRD_INSTANCE_BYTES = SKY_BIRD_INSTANCE_FLOATS * 4;

/** 8 floats = 32 bytes per articulated bird vertex (pos+wingMask, normal+accentMask). */
export const SKY_BIRD_VERTEX_FLOATS = 8;
export const SKY_BIRD_VERTEX_BYTES = SKY_BIRD_VERTEX_FLOATS * 4;

export type SkyFlockGroundSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export interface SkyFlocksPackScratch {
  readonly instances: Float32Array;
}

export interface SkyFlocksPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastSkippedReason: 'none' | 'disabled' | 'night' | 'uninhabitable' | 'empty';
  lastBindGroupRebuilds: number;
}

export function createSkyFlocksPackScratch(
  maxBirds: number = SKY_FLOCK_MAX_BIRDS,
): SkyFlocksPackScratch {
  return {
    instances: new Float32Array(Math.max(1, maxBirds) * SKY_BIRD_INSTANCE_FLOATS),
  };
}

export function hashU32(xIn: number): number {
  let x = xIn >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

export function ringSeedToU32(seed: bigint | number): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    return hashU32(lo ^ Math.imul(hi, 0x9e3779b1));
  }
  const n = Number.isFinite(seed) ? Math.trunc(seed) : 0;
  return hashU32(n >>> 0);
}

export function hashFlockCell(seedU32: number, cellS: number, cellU: number, salt: number): number {
  const hs = Math.imul(cellS | 0, 0x9e3779b1) >>> 0;
  const hu = Math.imul(cellU | 0, 0x85ebca77) >>> 0;
  const hSalt = Math.imul(salt >>> 0, 0xc2b2ae3d) >>> 0;
  return hashU32((seedU32 ^ hs ^ hu ^ hSalt) >>> 0);
}

export function hashToUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Pure fast-skip gate: returns skip reason when high-altitude thermal bird flocks should issue
 * `0` draw calls (night/eclipse `sunVis <= 0.15`, airless worlds `density <= 0.05`, or wrecked).
 */
export function skyFlocksSkipReason(
  ring: RingSpec | null | undefined,
  sunVis: number,
): 'none' | 'night' | 'uninhabitable' {
  if (!ring || !Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) {
    return 'uninhabitable';
  }
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= 0.05) {
    return 'uninhabitable';
  }
  if (ring.condition === 'wrecked') {
    return 'uninhabitable';
  }
  if (!Number.isFinite(sunVis) || sunVis <= SKY_FLOCK_NIGHT_SKIP_SUN_VIS) {
    return 'night';
  }
  return 'none';
}

/**
 * Normalizes O'Neill Option B land+window pair count for soaring flocks:
 * - Open rings (`ends !== 'caps'`) and Option A (`bands <= 1`) -> `0`
 * - Explicit Option B (`bands >= 2`, even `6` -> `3`, odd `3` -> `3`) -> `windowBandPairCount(ring)`
 * - Defaulted Option B (`ends === 'caps'`, `generator === 'oneill-banded-v1'`, omitted/non-finite `bands`) -> `3` (`3L+3W`).
 */
export function skyFlocksOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (ring?.ends !== 'caps') return 0;
  const explicitPairs = windowBandPairCount(ring);
  if (explicitPairs > 0) return explicitPairs;
  if (
    ring.generator === 'oneill-banded-v1' &&
    (ring.bands === undefined || !Number.isFinite(ring.bands))
  ) {
    return 3;
  }
  return 0;
}

function isSNormInOptionBWindow(pairs: number, sNorm: number): boolean {
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const f = floorMod(sNorm, 1);
  return floorMod(f * pairs, 1) >= 0.5;
}

/**
 * True when `worldS` falls inside an O'Neill Option B glass window strip (or within `marginM`
 * of a window/land seam), including defaulted `oneill-banded-v1` rings with omitted `bands`.
 */
export function isSkyFlockInOneillWindow(
  ring: RingSpec | null | undefined,
  worldS: number,
  marginM = 0,
): boolean {
  const C = ring?.circumferenceM ?? 0;
  if (!ring || !Number.isFinite(C) || C <= 0 || !Number.isFinite(worldS)) return true;
  const pairs = skyFlocksOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const sNorm = floorMod(worldS, C) / C;
  if (isSNormInOptionBWindow(pairs, sNorm)) return true;
  if (Number.isFinite(marginM) && marginM > 0) {
    const dNorm = marginM / C;
    if (
      isSNormInOptionBWindow(pairs, sNorm + dNorm) ||
      isSNormInOptionBWindow(pairs, sNorm - dNorm)
    ) {
      return true;
    }
  }
  return false;
}

/** Multi-tile `RingPos` helper resolving `absS(pos)` across `ts0 * TILE_BASE_M + s`. */
export function isSkyFlockPosInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: RingPos,
  marginM = 0,
): boolean {
  return isSkyFlockInOneillWindow(ring, absS(pos), marginM);
}

// Crisp naturalistic sunlit plumage palettes (linear RGB: seabird ivory, cliff-hawk slate, ochre kite).
const PLUMAGE_PALETTES: readonly (readonly [number, number, number])[] = [
  [0.54, 0.52, 0.48], // oceanic albatross ivory-grey
  [0.24, 0.21, 0.19], // cliff-hawk dark slate-umber
  [0.44, 0.31, 0.2], // golden-ridge chestnut kite
  [0.32, 0.36, 0.42], // alpine thermal blue-grey swift
];

/**
 * Deterministically evaluates & packs up to `SKY_FLOCK_MAX_BIRDS` circling thermal birds
 * within `drawDistanceM` (default 2.0 km) around `cam`. Zero heap allocations per call.
 * Pass `orbitTimeS = 0` when `reducedMotion` is enabled to freeze flock positions cleanly.
 */
export function packSkyFlocksInto(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  orbitTimeS: number,
  scratch: SkyFlocksPackScratch,
  groundSampler: SkyFlockGroundSampler = syntheticHeightAt,
): number {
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
    ? Math.max(250, Math.min(4_000, drawDistanceM))
    : SKY_FLOCK_DEFAULT_DRAW_DIST_M;
  const fadeStart = maxDist * SKY_FLOCK_FADE_START_FRAC;
  const maxDistSq = maxDist * maxDist;

  const cellsAround = Math.max(1, Math.round(C / SKY_FLOCK_CELL_M));
  const actualCellS = C / cellsAround;
  const seedU32 = ringSeedToU32(ring.seed);
  const isCylinder = ring.ends === 'caps';
  const maxFlockAltM = isCylinder ? Math.min(700, Math.max(90, ring.radiusM * 0.42)) : 700;
  const halfSafeW = W * 0.44;
  const safeTime = Number.isFinite(orbitTimeS) ? orbitTimeS : 0;

  const camAbsS = floorMod(cam.ts0 * TILE_BASE_M + cam.s, C);
  const camCellS = Math.floor(camAbsS / actualCellS);
  const camCellU = Math.floor(cam.u / SKY_FLOCK_CELL_M);
  const radiusS = Math.min(Math.floor(cellsAround / 2), Math.ceil(maxDist / actualCellS) + 1);
  const radiusU = Math.ceil(maxDist / SKY_FLOCK_CELL_M) + 1;

  const safeYaw = Number.isFinite(camYaw) ? camYaw : 0;
  const fwdS = Math.cos(safeYaw);
  const fwdU = Math.sin(safeYaw);
  const safeFov = Number.isFinite(fovRad) && fovRad > 0.1 && fovRad < Math.PI ? fovRad : 1.2;
  const coneCos = Math.cos(Math.min(Math.PI * 0.85, safeFov * 0.85 + 0.38));

  const out = scratch.instances;
  const maxBirds = Math.floor(out.length / SKY_BIRD_INSTANCE_FLOATS);
  let count = 0;

  for (let duCell = -radiusU; duCell <= radiusU && count < maxBirds; duCell++) {
    const cu = camCellU + duCell;
    const cellCenterU = (cu + 0.5) * SKY_FLOCK_CELL_M;
    if (Math.abs(cellCenterU) > halfSafeW + SKY_FLOCK_CELL_M * 0.5) continue;

    for (let dsCell = -radiusS; dsCell <= radiusS && count < maxBirds; dsCell++) {
      if (cellsAround <= radiusS * 2 && dsCell === radiusS && cellsAround % 2 === 0) continue;
      const cs = floorMod(camCellS + dsCell, cellsAround);

      // ~34% of 640 m cells host a sunlit thermalling flock.
      const spawnU = hashToUnit(hashFlockCell(seedU32, cs, cu, 17));
      if (spawnU >= 0.34) continue;

      const jx = hashToUnit(hashFlockCell(seedU32, cs, cu, 31));
      const jy = hashToUnit(hashFlockCell(seedU32, cs, cu, 47));
      const centerS = floorMod((cs + 0.15 + jx * 0.7) * actualCellS, C);
      const centerU = (cu + 0.15 + jy * 0.7) * SKY_FLOCK_CELL_M;
      if (Math.abs(centerU) > halfSafeW) continue;

      // Skip O'Neill Option B glass window strips (including defaulted `oneill-banded-v1` & seam margin)
      // so birds thermal over warm sunlit land strips.
      if (isSkyFlockInOneillWindow(ring, centerS, 48)) continue;

      const cTs0 = Math.floor(centerS / TILE_BASE_M);
      const cS = centerS - cTs0 * TILE_BASE_M;
      const cDs = deltaAlong(cam.ts0, cam.s, cTs0, cS, C);
      const cDu = centerU - cam.u;
      const cHorizSq = cDs * cDs + cDu * cDu;
      if (cHorizSq > (maxDist + 160) * (maxDist + 160)) continue;

      if (cHorizSq > 25_600) {
        const cHoriz = Math.sqrt(cHorizSq);
        if ((cDs * fwdS + cDu * fwdU) / cHoriz < coneCos) continue;
      }

      const rawGroundH = groundSampler(ring, cTs0, cS, centerU);
      const baseGroundH = Number.isFinite(rawGroundH) ? Math.max(0, rawGroundH) : 0;

      // Thermal flock altitude: 40..700 m AGL (capped safely inside O'Neill cylinder radii).
      const altU = hashToUnit(hashFlockCell(seedU32, cs, cu, 67));
      const aglM = 45 + altU * altU * Math.max(40, maxFlockAltM - 45);
      const flockH = Math.min(maxFlockAltM, baseGroundH + aglM);

      const flockRadiusM = 52 + hashToUnit(hashFlockCell(seedU32, cs, cu, 83)) * 88;
      const orbitDir = (hashFlockCell(seedU32, cs, cu, 97) & 1) === 0 ? 1 : -1;
      const omega = (0.14 + hashToUnit(hashFlockCell(seedU32, cs, cu, 109)) * 0.13) * orbitDir;
      const flockPhase = hashToUnit(hashFlockCell(seedU32, cs, cu, 127)) * Math.PI * 2;
      const palHash = hashFlockCell(seedU32, cs, cu, 149);
      const pal = PLUMAGE_PALETTES[palHash % PLUMAGE_PALETTES.length] as readonly [
        number,
        number,
        number,
      ];
      const birdCount = 8 + (hashFlockCell(seedU32, cs, cu, 163) % 9); // 8..16 birds per thermal

      for (let b = 0; b < birdCount && count < maxBirds; b++) {
        const hb1 = hashFlockCell(seedU32, cs, cu, 211 + b * 19);
        const hb2 = hashFlockCell(seedU32, cs, cu, 223 + b * 19);
        const hb3 = hashFlockCell(seedU32, cs, cu, 229 + b * 19);
        const u1 = hashToUnit(hb1);
        const u2 = hashToUnit(hb2);
        const u3 = hashToUnit(hb3);

        // Spread birds loosely around the rising helical thermal column.
        const theta = flockPhase + u1 * Math.PI * 2 + safeTime * omega;
        const r = flockRadiusM * (0.55 + 0.6 * u2);
        const cosOffset = Math.cos(theta) * r;
        const birdS = floorMod(centerS + cosOffset, C);
        if (isSkyFlockInOneillWindow(ring, birdS, 12)) continue;
        const birdDs = cDs + cosOffset;
        const birdDu = cDu + Math.sin(theta) * r;
        const climbWave = Math.sin(theta * 0.5 + u3 * 6.2831853) * 14.0;
        const birdH = Math.min(
          maxFlockAltM,
          Math.max(baseGroundH + 22, flockH + (u3 - 0.5) * 48 + climbWave),
        );

        const dh = birdH - cam.h;
        const dist3dSq = birdDs * birdDs + birdDu * birdDu + dh * dh;
        if (dist3dSq > maxDistSq) continue;

        const dist3d = Math.sqrt(dist3dSq);
        const distFade = 1.0 - smoothstep(fadeStart, maxDist, dist3d);
        if (distFade <= 0.015) continue;

        // Tangent heading along circular orbit + inward bank roll angle for natural thermal soaring.
        const yaw = theta + (orbitDir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5);
        const bankRoll = orbitDir * (0.24 + 0.22 * (1.0 - u2));
        const wingspanM = 1.65 + u3 * 1.55; // 1.65..3.20 m readable high-altitude glider span
        const wingPhase = hashToUnit(hashU32(hb3 ^ 0x517cc1b7));
        const tone = 0.88 + 0.24 * u1;

        const o = count * SKY_BIRD_INSTANCE_FLOATS;
        // posSpan: ds, du, absH, wingspanM
        out[o] = birdDs;
        out[o + 1] = birdDu;
        out[o + 2] = birdH;
        out[o + 3] = wingspanM;
        // orientFade: yawRad, bankRollRad, distFade, wingPhase
        out[o + 4] = yaw;
        out[o + 5] = bankRoll;
        out[o + 6] = distFade;
        out[o + 7] = wingPhase;
        // plumage: linear RGB + flapRateHz
        out[o + 8] = pal[0] * tone;
        out[o + 9] = pal[1] * tone;
        out[o + 10] = pal[2] * tone;
        out[o + 11] = 2.6 + (1.0 - u3) * 1.4; // smaller swifts flap slightly faster than albatrosses
        count++;
      }
    }
  }

  return count;
}
