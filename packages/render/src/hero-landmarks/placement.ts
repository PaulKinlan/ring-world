// Deterministic ring-seeded placement & zero-allocation instance packing for HeroLandmarksPass
// (`?flags=hero-landmarks`, order 234). Places sparse monumental Builder monoliths, transit portal
// arches, and trailhead beacon spires on dry land ridges & coastal overlooks within 4.5 km around
// the camera, wrap-safe across s = 0 / C on both open Ringworlds and O'Neill Cylinders.
import { PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import {
  getHeroLandmarksWasmRuntime,
  HERO_LANDMARKS_WASM_MAX_CANDIDATES,
  HERO_LANDMARKS_WASM_MAX_VISIBLE,
} from './wasm/index.ts';

export const HERO_LANDMARKS_FLAG = 'hero-landmarks';
export const HERO_LANDMARKS_PASS_ORDER = PASS_ORDER.trees + 14; // 234: after models (230), before groundcover (240)

export const HERO_LANDMARK_ARCHETYPE_COUNT = 3;
export const HERO_LANDMARK_CELL_M = 768;
export const HERO_LANDMARK_DEFAULT_DRAW_DIST_M = 4_500;
export const HERO_LANDMARK_FADE_FRAC = 0.7778; // 3.5 km fade start at 4.5 km max range
export const HERO_LANDMARK_MAX_VISIBLE = 64;

/** 16 floats = 64 bytes per packed landmark instance (4 x vec4<f32>). */
export const HERO_LANDMARK_INSTANCE_FLOATS = 16;
export const HERO_LANDMARK_INSTANCE_BYTES = HERO_LANDMARK_INSTANCE_FLOATS * 4;

/** 8 floats = 32 bytes per static landmark vertex (pos+matZone, normal+beaconEmit). */
export const HERO_LANDMARK_VERTEX_FLOATS = 8;
export const HERO_LANDMARK_VERTEX_BYTES = HERO_LANDMARK_VERTEX_FLOATS * 4;

export type HeroLandmarkArchetype = 0 | 1 | 2; // 0 = monolith, 1 = portal, 2 = spire

export type GroundHeightSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export interface HeroLandmarkMeshRange {
  readonly archetype: HeroLandmarkArchetype;
  readonly firstIndex: number;
  readonly indexCount: number;
}

export interface HeroLandmarkDrawBucket {
  firstInstance: number;
  instanceCount: number;
}

export interface HeroLandmarkPackScratch {
  readonly instances: Float32Array;
  readonly bucketCounts: Uint32Array;
  readonly bucketOffsets: Uint32Array;
  readonly tempInstances: Float32Array;
  readonly tempArchetypes: Uint8Array;
  readonly buckets: readonly [
    HeroLandmarkDrawBucket,
    HeroLandmarkDrawBucket,
    HeroLandmarkDrawBucket,
  ];
}

export interface HeroLandmarksPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastBindGroupRebuilds: number;
}

export function createHeroLandmarkPackScratch(
  maxVisible: number = HERO_LANDMARK_MAX_VISIBLE,
): HeroLandmarkPackScratch {
  return {
    instances: new Float32Array(maxVisible * HERO_LANDMARK_INSTANCE_FLOATS),
    bucketCounts: new Uint32Array(HERO_LANDMARK_ARCHETYPE_COUNT),
    bucketOffsets: new Uint32Array(HERO_LANDMARK_ARCHETYPE_COUNT),
    tempInstances: new Float32Array(maxVisible * HERO_LANDMARK_INSTANCE_FLOATS),
    tempArchetypes: new Uint8Array(maxVisible),
    buckets: [
      { firstInstance: 0, instanceCount: 0 },
      { firstInstance: 0, instanceCount: 0 },
      { firstInstance: 0, instanceCount: 0 },
    ],
  };
}

/** Mixes a 64-bit ring seed deterministically into a non-zero u32. */
export function ringSeedToU32(seed: bigint | number): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    return hashU32(lo ^ Math.imul(hi, 0x9e3779b1));
  }
  const n = Number.isFinite(seed) ? Math.trunc(seed) : 0;
  return hashU32(n >>> 0);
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

export function hashLandmarkCell(
  seedU32: number,
  cellS: number,
  cellU: number,
  salt: number,
): number {
  const hs = Math.imul(cellS | 0, 0x9e3779b1) >>> 0;
  const hu = Math.imul(cellU | 0, 0x85ebca77) >>> 0;
  const hSalt = Math.imul(salt >>> 0, 0xc2b2ae3d) >>> 0;
  return hashU32((seedU32 ^ hs ^ hu ^ hSalt) >>> 0);
}

export function hashToUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

/** Smooth cubic Hermite step matching WGSL smoothstep(edge0 < edge1). */
function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function roundPos(x: number): number {
  const f = Math.floor(x);
  return x - f >= 0.5 ? f + 1 : f;
}

function detRem(a: number, n: number): number {
  return a - Math.trunc(a / n) * n;
}

function detFloorMod(a: number, n: number): number {
  if (a >= 0 && a < n) return a;
  let r = detRem(a, n);
  if (r === 0) return 0;
  if (r < 0) {
    r += n;
    return r >= n ? 0 : r;
  }
  return r >= n ? 0 : r;
}

function detDeltaAlong(ats0: number, as: number, bts0: number, bs: number, C: number): number {
  const tiles = C / TILE_BASE_M;
  const halfTiles = tiles * 0.5;
  let dt = detRem(bts0 - ats0, tiles);
  if (dt > halfTiles) dt -= tiles;
  else if (dt < -halfTiles) dt += tiles;
  let d = detRem(dt * TILE_BASE_M + (bs - as), C);
  const halfC = C * 0.5;
  if (d > halfC) d -= C;
  else if (d <= -halfC) d += C;
  return d;
}

// Culture-derived weathered stone palettes (linear RGB, low-to-mid albedo for PBR realism).
const STONE_PALETTES: readonly (readonly [number, number, number])[] = [
  [0.24, 0.22, 0.2], // warm builder limestone
  [0.16, 0.17, 0.19], // dark slate basalt
  [0.28, 0.21, 0.16], // ochre desert sandstone
  [0.21, 0.23, 0.21], // mossy highland granite
];

// Restrained dusk/night waypoint beacon palettes (linear RGB: warm amber-gold & cyan-jade).
const BEACON_PALETTES: readonly (readonly [number, number, number])[] = [
  [1.0, 0.72, 0.26], // warm builder gold
  [0.28, 0.88, 0.94], // portal aperture cyan
  [0.96, 0.56, 0.22], // trailhead ember amber
];

function resetScratchBuckets(scratch: HeroLandmarkPackScratch): void {
  scratch.bucketCounts.fill(0);
  scratch.buckets[0].firstInstance = 0;
  scratch.buckets[0].instanceCount = 0;
  scratch.buckets[1].firstInstance = 0;
  scratch.buckets[1].instanceCount = 0;
  scratch.buckets[2].firstInstance = 0;
  scratch.buckets[2].instanceCount = 0;
}

/**
 * Pure TypeScript reference implementation of `packHeroLandmarksInto`.
 * Uses identical range reduction (`detRem`/`detFloorMod`/`detDeltaAlong`) to match the
 * `hero-landmarks-kernel.wasm` binary bit-for-bit across fallback environments.
 */
export function packHeroLandmarksIntoTs(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  scratch: HeroLandmarkPackScratch,
  groundSampler: GroundHeightSampler = syntheticHeightAt,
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
    resetScratchBuckets(scratch);
    return 0;
  }

  const maxDist = Number.isFinite(drawDistanceM)
    ? Math.max(200, Math.min(8_000, drawDistanceM))
    : HERO_LANDMARK_DEFAULT_DRAW_DIST_M;
  const fadeStart = maxDist * HERO_LANDMARK_FADE_FRAC;
  const maxDistSq = maxDist * maxDist;

  // Wrap-safe integer cell grid around the full circumference C.
  const cellsAround = Math.max(1, roundPos(C / HERO_LANDMARK_CELL_M));
  const actualCellS = C / cellsAround;
  const seedU32 = ringSeedToU32(ring.seed);
  const isCylinder = ring.ends === 'caps';
  const maxAllowedH = isCylinder ? Math.max(40, ring.radiusM * 0.42) : Number.POSITIVE_INFINITY;
  const halfSafeW = W * 0.44;

  const camAbsS = detFloorMod(cam.ts0 * TILE_BASE_M + cam.s, C);
  const camCellS = Math.floor(camAbsS / actualCellS);
  const camCellU = Math.floor(cam.u / HERO_LANDMARK_CELL_M);
  const radiusS = Math.min(Math.floor(cellsAround / 2), Math.ceil(maxDist / actualCellS) + 1);
  const radiusU = Math.ceil(maxDist / HERO_LANDMARK_CELL_M) + 1;

  const safeYaw = Number.isFinite(camYaw) ? camYaw : 0;
  const fwdS = Math.cos(safeYaw);
  const fwdU = Math.sin(safeYaw);
  const safeFov = Number.isFinite(fovRad) && fovRad > 0.1 && fovRad < Math.PI ? fovRad : 1.2;
  // Generous horizontal view cone (accounts for 16:9+ aspect & monument height/width).
  const coneCos = Math.cos(Math.min(Math.PI * 0.85, safeFov * 0.85 + 0.35));

  scratch.bucketCounts.fill(0);
  const maxVisible = Math.floor(scratch.tempInstances.length / HERO_LANDMARK_INSTANCE_FLOATS);
  let totalCount = 0;

  for (let duCell = -radiusU; duCell <= radiusU && totalCount < maxVisible; duCell++) {
    const cu = camCellU + duCell;
    const cellCenterU = (cu + 0.5) * HERO_LANDMARK_CELL_M;
    if (Math.abs(cellCenterU) > halfSafeW + HERO_LANDMARK_CELL_M * 0.5) continue;

    for (let dsCell = -radiusS; dsCell <= radiusS && totalCount < maxVisible; dsCell++) {
      // Prevent double-visiting wrapped cells on small cylinders where 2*radiusS >= cellsAround.
      if (cellsAround <= radiusS * 2 && dsCell === radiusS && detRem(cellsAround, 2) === 0)
        continue;
      const cs = detFloorMod(camCellS + dsCell, cellsAround) | 0;

      // Sparse deterministic spawn probability (~24% candidate cells before ridge/water filter).
      const spawnU = hashToUnit(hashLandmarkCell(seedU32, cs, cu, 11));
      if (spawnU >= 0.24) continue;

      const jx = hashToUnit(hashLandmarkCell(seedU32, cs, cu, 23));
      const jy = hashToUnit(hashLandmarkCell(seedU32, cs, cu, 37));
      const worldS = detFloorMod((cs + 0.12 + jx * 0.76) * actualCellS, C);
      const worldU = (cu + 0.12 + jy * 0.76) * HERO_LANDMARK_CELL_M;
      if (Math.abs(worldU) > halfSafeW) continue;

      const lTs0 = Math.floor(worldS / TILE_BASE_M);
      const lS = worldS - lTs0 * TILE_BASE_M;
      const ds = detDeltaAlong(cam.ts0, cam.s, lTs0, lS, C);
      const du = worldU - cam.u;
      const horizSq = ds * ds + du * du;
      if (horizSq > maxDistSq) continue;

      // Coarse horizontal frustum cull (keeps landmarks within 80 m always visible for close orbits).
      if (horizSq > 6_400) {
        const horizDist = Math.sqrt(horizSq);
        const dotFwd = (ds * fwdS + du * fwdU) / horizDist;
        if (dotFwd < coneCos) continue;
      }

      // Sample ground elevation + local 4-neighbor relief to favor dry ridges & coastal overlooks.
      const groundH = groundSampler(ring, lTs0, lS, worldU);
      if (!Number.isFinite(groundH) || groundH <= 1.8 || groundH > maxAllowedH) continue;

      const dh = groundH - cam.h;
      const dist3dSq = horizSq + dh * dh;
      if (dist3dSq > maxDistSq) continue;

      const hN = groundSampler(ring, lTs0, lS + 32, worldU);
      const hS = groundSampler(ring, lTs0, lS - 32, worldU);
      const hE = groundSampler(ring, lTs0, lS, worldU + 32);
      const hW = groundSampler(ring, lTs0, lS, worldU - 32);
      const avgNeighbor = 0.25 * (hN + hS + hE + hW);
      const maxSlope = Math.max(Math.abs(hN - hS) * (1 / 64), Math.abs(hE - hW) * (1 / 64));
      // Skip sheer cliff faces (> 34 deg) so monument plinths sit firmly grounded.
      if (maxSlope > 0.68) continue;
      // Favor elevated ridges / convex hills or scenic coastal overlooks (< 30 m above water).
      const isRidgeOrOverlook = groundH >= avgNeighbor - 2.5 || groundH <= 30.0;
      if (!isRidgeOrOverlook) continue;

      const dist3d = Math.sqrt(dist3dSq);
      const distFade = 1.0 - smoothstep(fadeStart, maxDist, dist3d);
      if (distFade <= 0.02) continue;

      const archHash = hashLandmarkCell(seedU32, cs, cu, 53);
      const archetype = (archHash % HERO_LANDMARK_ARCHETYPE_COUNT) as HeroLandmarkArchetype;
      const yaw = hashToUnit(hashLandmarkCell(seedU32, cs, cu, 67)) * Math.PI * 2;
      const scaleU = hashToUnit(hashLandmarkCell(seedU32, cs, cu, 83));
      const heightU = hashToUnit(hashLandmarkCell(seedU32, cs, cu, 97));
      const seedPhase = hashToUnit(hashLandmarkCell(seedU32, cs, cu, 113));
      const colorHash = hashLandmarkCell(seedU32, cs, cu, 131);

      // Monumental scale (slightly moderated inside small O'Neill cylinders for authentic proportion).
      const cylScale = isCylinder ? 0.72 : 1.0;
      const scaleM = (0.85 + scaleU * 0.55) * cylScale;
      const heightScale = (0.88 + heightU * 0.44) * cylScale;

      const stoneRgb = STONE_PALETTES[colorHash % STONE_PALETTES.length] as readonly [
        number,
        number,
        number,
      ];
      const beaconRgb = BEACON_PALETTES[archetype] as readonly [number, number, number];
      const toneShift = 0.9 + 0.2 * hashToUnit(hashU32(colorHash ^ 0x517cc1b7));

      const o = totalCount * HERO_LANDMARK_INSTANCE_FLOATS;
      const tmp = scratch.tempInstances;
      // posScale: ds, du, groundH, scaleM
      tmp[o] = ds;
      tmp[o + 1] = du;
      tmp[o + 2] = groundH;
      tmp[o + 3] = scaleM;
      // orientStyle: yaw, distFade, archetype, seedPhase
      tmp[o + 4] = yaw;
      tmp[o + 5] = distFade;
      tmp[o + 6] = archetype;
      tmp[o + 7] = seedPhase;
      // stoneCol: linear RGB + roughness
      tmp[o + 8] = stoneRgb[0] * toneShift;
      tmp[o + 9] = stoneRgb[1] * toneShift;
      tmp[o + 10] = stoneRgb[2] * toneShift;
      tmp[o + 11] = 0.78;
      // beaconCol: linear RGB + heightScale
      tmp[o + 12] = beaconRgb[0];
      tmp[o + 13] = beaconRgb[1];
      tmp[o + 14] = beaconRgb[2];
      tmp[o + 15] = heightScale;

      scratch.tempArchetypes[totalCount] = archetype;
      scratch.bucketCounts[archetype] = (scratch.bucketCounts[archetype] ?? 0) + 1;
      totalCount++;
    }
  }

  // Prefix-sum bucket offsets & scatter into contiguous per-archetype ranges.
  let running = 0;
  for (let a = 0; a < HERO_LANDMARK_ARCHETYPE_COUNT; a++) {
    const count = scratch.bucketCounts[a] ?? 0;
    scratch.bucketOffsets[a] = running;
    const bucket = scratch.buckets[a] as HeroLandmarkDrawBucket;
    bucket.firstInstance = running;
    bucket.instanceCount = count;
    running += count;
  }

  const dst = scratch.instances;
  const tmp = scratch.tempInstances;
  for (let i = 0; i < totalCount; i++) {
    const a = scratch.tempArchetypes[i] ?? 0;
    const slot = scratch.bucketOffsets[a] ?? 0;
    scratch.bucketOffsets[a] = slot + 1;
    const srcOff = i * HERO_LANDMARK_INSTANCE_FLOATS;
    const dstOff = slot * HERO_LANDMARK_INSTANCE_FLOATS;
    for (let k = 0; k < HERO_LANDMARK_INSTANCE_FLOATS; k++) {
      dst[dstOff + k] = tmp[srcOff + k] ?? 0;
    }
  }

  return totalCount;
}

/**
 * Deterministically evaluates and packs up to `HERO_LANDMARK_MAX_VISIBLE` monumental landmarks
 * within `drawDistanceM` (default 4.5 km) around `cam`, bucketed by archetype (`0..2`) for
 * at most 3 instanced draw calls. Runs the `<= 4 KiB` zero-import WAT/WASM placement kernel when
 * available and falls back cleanly to `packHeroLandmarksIntoTs` otherwise.
 */
export function packHeroLandmarksInto(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  scratch: HeroLandmarkPackScratch,
  groundSampler: GroundHeightSampler = syntheticHeightAt,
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
    resetScratchBuckets(scratch);
    return 0;
  }

  const maxVisible = Math.min(
    Math.floor(scratch.instances.length / HERO_LANDMARK_INSTANCE_FLOATS),
    Math.floor(scratch.tempInstances.length / HERO_LANDMARK_INSTANCE_FLOATS),
  );
  if (maxVisible <= 0) {
    resetScratchBuckets(scratch);
    return 0;
  }

  const rt = getHeroLandmarksWasmRuntime();
  if (rt === null || maxVisible > HERO_LANDMARKS_WASM_MAX_VISIBLE) {
    return packHeroLandmarksIntoTs(
      ring,
      cam,
      camYaw,
      fovRad,
      drawDistanceM,
      scratch,
      groundSampler,
    );
  }

  const maxDist = Number.isFinite(drawDistanceM)
    ? Math.max(200, Math.min(8_000, drawDistanceM))
    : HERO_LANDMARK_DEFAULT_DRAW_DIST_M;
  const fadeStart = maxDist * HERO_LANDMARK_FADE_FRAC;
  const maxDistSq = maxDist * maxDist;
  const seedU32 = ringSeedToU32(ring.seed);
  const isCylinder = ring.ends === 'caps';
  const maxAllowedH = isCylinder ? Math.max(40, ring.radiusM * 0.42) : Number.POSITIVE_INFINITY;
  const cylScale = isCylinder ? 0.72 : 1.0;

  const camAbsS = detFloorMod(cam.ts0 * TILE_BASE_M + cam.s, C);
  const safeYaw = Number.isFinite(camYaw) ? camYaw : 0;
  const fwdS = Math.cos(safeYaw);
  const fwdU = Math.sin(safeYaw);
  const safeFov = Number.isFinite(fovRad) && fovRad > 0.1 && fovRad < Math.PI ? fovRad : 1.2;
  const coneCos = Math.cos(Math.min(Math.PI * 0.85, safeFov * 0.85 + 0.35));

  const candCount = rt.exports.collectHeroCandidates(
    C,
    W,
    cam.ts0,
    cam.s,
    cam.u,
    camAbsS,
    maxDist,
    fwdS,
    fwdU,
    coneCos,
    seedU32,
    HERO_LANDMARKS_WASM_MAX_CANDIDATES,
  );
  if (candCount < 0) {
    return packHeroLandmarksIntoTs(
      ring,
      cam,
      camYaw,
      fovRad,
      drawDistanceM,
      scratch,
      groundSampler,
    );
  }
  if (candCount === 0) {
    resetScratchBuckets(scratch);
    return 0;
  }

  const candF64 = rt.candF64;
  const heightsF64 = rt.heightsF64;
  for (let i = 0; i < candCount; i++) {
    const cOff = i * 7;
    const hOff = i * 5;
    const lTs0 = candF64[cOff + 2] ?? 0;
    const lS = candF64[cOff + 3] ?? 0;
    const worldU = candF64[cOff + 4] ?? 0;
    const horizSq = candF64[cOff + 5] ?? 0;

    const groundH = groundSampler(ring, lTs0, lS, worldU);
    if (!Number.isFinite(groundH) || groundH <= 1.8 || groundH > maxAllowedH) {
      heightsF64[hOff] = Number.NaN;
      continue;
    }
    const dh = groundH - cam.h;
    if (horizSq + dh * dh > maxDistSq) {
      heightsF64[hOff] = Number.NaN;
      continue;
    }

    heightsF64[hOff] = groundH;
    heightsF64[hOff + 1] = groundSampler(ring, lTs0, lS + 32, worldU);
    heightsF64[hOff + 2] = groundSampler(ring, lTs0, lS - 32, worldU);
    heightsF64[hOff + 3] = groundSampler(ring, lTs0, lS, worldU + 32);
    heightsF64[hOff + 4] = groundSampler(ring, lTs0, lS, worldU - 32);
  }

  const totalCount = rt.exports.packHeroCandidates(
    candCount,
    maxVisible,
    cam.h,
    maxDist,
    fadeStart,
    cylScale,
    seedU32,
  );

  const hdr = rt.bucketsI32;
  scratch.bucketCounts[0] = hdr[0] ?? 0;
  scratch.bucketCounts[1] = hdr[1] ?? 0;
  scratch.bucketCounts[2] = hdr[2] ?? 0;
  scratch.buckets[0].firstInstance = hdr[3] ?? 0;
  scratch.buckets[0].instanceCount = hdr[0] ?? 0;
  scratch.buckets[1].firstInstance = hdr[4] ?? 0;
  scratch.buckets[1].instanceCount = hdr[1] ?? 0;
  scratch.buckets[2].firstInstance = hdr[5] ?? 0;
  scratch.buckets[2].instanceCount = hdr[2] ?? 0;

  const dst = scratch.instances;
  const src = rt.outF32;
  const floatCount = totalCount * HERO_LANDMARK_INSTANCE_FLOATS;
  for (let i = 0; i < floatCount; i++) {
    dst[i] = src[i] ?? 0;
  }

  return totalCount;
}
