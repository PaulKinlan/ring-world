// Deterministic ring-seeded placement & zero-allocation instance packing for HeroLandmarksPass
// (`?flags=hero-landmarks`, order 234). Places sparse monumental Builder monoliths, transit portal
// arches, and trailhead beacon spires on dry land ridges & coastal overlooks within 4.5 km around
// the camera, wrap-safe across s = 0 / C on both open rings and O'Neill Cylinders.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { deltaAlong } from '../frame/view.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';

export const HERO_LANDMARKS_FLAG = 'hero-landmarks';
export const HERO_LANDMARKS_PASS_ORDER = PASS_ORDER.trees + 14; // 234: after models (230), before groundcover (240)

export const HERO_LANDMARK_ARCHETYPE_COUNT = 3;
export const HERO_LANDMARK_CELL_M = 768;
export const HERO_LANDMARK_DEFAULT_DRAW_DIST_M = 4_500;
export const HERO_LANDMARK_FADE_FRAC = 0.7778; // 3.5 km fade start at 4.5 km max range
/** Instances with `distFade < 0.995` route to the dithered fade sub-bucket; `>= 0.995` stay discard-free. */
export const HERO_LANDMARK_SOLID_FADE_THRESHOLD = 0.995;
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
) => number | null;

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
  readonly solidCounts: Uint32Array;
  readonly fadeCounts: Uint32Array;
  readonly solidOffsets: Uint32Array;
  readonly fadeOffsets: Uint32Array;
  readonly tempInstances: Float32Array;
  readonly tempArchetypes: Uint8Array;
  readonly tempIsFade: Uint8Array;
  readonly buckets: readonly [
    HeroLandmarkDrawBucket,
    HeroLandmarkDrawBucket,
    HeroLandmarkDrawBucket,
  ];
  readonly solidBuckets: readonly [
    HeroLandmarkDrawBucket,
    HeroLandmarkDrawBucket,
    HeroLandmarkDrawBucket,
  ];
  readonly fadeBuckets: readonly [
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
  lastPrepassDrawCalls: number;
}

export function createHeroLandmarkPackScratch(
  maxVisible: number = HERO_LANDMARK_MAX_VISIBLE,
): HeroLandmarkPackScratch {
  return {
    instances: new Float32Array(maxVisible * HERO_LANDMARK_INSTANCE_FLOATS),
    bucketCounts: new Uint32Array(HERO_LANDMARK_ARCHETYPE_COUNT),
    bucketOffsets: new Uint32Array(HERO_LANDMARK_ARCHETYPE_COUNT),
    solidCounts: new Uint32Array(HERO_LANDMARK_ARCHETYPE_COUNT),
    fadeCounts: new Uint32Array(HERO_LANDMARK_ARCHETYPE_COUNT),
    solidOffsets: new Uint32Array(HERO_LANDMARK_ARCHETYPE_COUNT),
    fadeOffsets: new Uint32Array(HERO_LANDMARK_ARCHETYPE_COUNT),
    tempInstances: new Float32Array(maxVisible * HERO_LANDMARK_INSTANCE_FLOATS),
    tempArchetypes: new Uint8Array(maxVisible),
    tempIsFade: new Uint8Array(maxVisible),
    buckets: [
      { firstInstance: 0, instanceCount: 0 },
      { firstInstance: 0, instanceCount: 0 },
      { firstInstance: 0, instanceCount: 0 },
    ],
    solidBuckets: [
      { firstInstance: 0, instanceCount: 0 },
      { firstInstance: 0, instanceCount: 0 },
      { firstInstance: 0, instanceCount: 0 },
    ],
    fadeBuckets: [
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

/**
 * Number of alternating Land/Window band pairs on an O'Neill Option B cylinder
 * (normalizes even `bands: 6` -> 3 pairs, odd `bands: 3` -> 3 pairs, and omitted `bands`
 * on `generator: 'oneill-banded-v1'` -> 3 pairs; Option A `bands: 1` and open rings -> 0).
 */
export function resolveOneillBandPairs(ring: RingSpec): number {
  if (ring.ends !== 'caps') return 0;
  if (ring.bands === undefined) {
    return ring.generator === 'oneill-banded-v1' ? 3 : 0;
  }
  const bands = ring.bands;
  if (!Number.isFinite(bands) || bands < 2) return 0;
  const rounded = Math.round(bands);
  return rounded % 2 === 0 ? rounded / 2 : rounded;
}

/**
 * True when `worldS` (or its `±marginM` monument plinth clearance) falls on an O'Neill Option B
 * recessed glass window strip or retaining-wall seam.
 */
export function isOneillWindowStrip(ring: RingSpec, worldS: number, marginM = 32): boolean {
  const bandPairs = resolveOneillBandPairs(ring);
  if (bandPairs <= 0) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(worldS)) return false;
  const phasePad = 0.015 + (Math.max(0, marginM) / C) * bandPairs;
  const sNorm = floorMod(worldS, C) / C;
  const phase = floorMod(sNorm * bandPairs, 1);
  return phase >= 0.5 - phasePad || phase < phasePad || phase > 1 - phasePad;
}

/**
 * Multi-tile wrap-safe `RingPos` helper (`ts0 * TILE_BASE_M + s`) checking whether a monument
 * position sits on an O'Neill Option B recessed glass window bay or retaining-wall seam.
 */
export function isHeroLandmarkPosInOneillWindow(
  ring: RingSpec,
  pos: Pick<RingPos, 'ts0' | 's'>,
  marginM = 32,
): boolean {
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  return isOneillWindowStrip(ring, pos.ts0 * TILE_BASE_M + pos.s, marginM);
}

/** Smooth cubic Hermite step matching WGSL smoothstep(edge0 < edge1). */
function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// Ring-coherent weathered Builder stone cultures (linear RGB, low-to-mid albedo for PBR realism).
const STONE_PALETTES: readonly (readonly [number, number, number])[] = [
  [0.24, 0.22, 0.2], // warm builder limestone
  [0.15, 0.16, 0.19], // dark slate basalt
  [0.29, 0.21, 0.15], // ochre desert sandstone
  [0.19, 0.23, 0.2], // mossy highland granite
  [0.27, 0.17, 0.15], // iron-oxide redstone
  [0.3, 0.29, 0.27], // pale travertine alabaster
];

// Restrained ring-wide dusk/night Builder beacon cultures (linear RGB).
const BEACON_PALETTES: readonly (readonly [number, number, number])[] = [
  [1.0, 0.72, 0.26], // warm builder gold
  [0.28, 0.88, 0.94], // portal aperture cyan
  [0.96, 0.5, 0.2], // trailhead ember copper
  [0.3, 0.92, 0.62], // verdigris jade
  [0.86, 0.44, 0.96], // twilight rose-violet
  [0.66, 0.84, 1.0], // pale starlight ice
];

// Subtle per-archetype beacon harmonic multipliers so monolith/portal/spire stay distinguishable
// while sharing the ring's Builder civilization colour signature (#6609).
const ARCHETYPE_BEACON_MUL: readonly (readonly [number, number, number])[] = [
  [1.0, 1.0, 1.0],
  [0.86, 1.04, 1.08],
  [1.08, 0.92, 0.82],
];

/** Deterministic ring-wide Builder architectural palette indices for `seed` (#6609). */
export function resolveRingBuilderPaletteIndices(seed: bigint | number | undefined): {
  readonly primaryStoneIdx: number;
  readonly secondaryStoneIdx: number;
  readonly beaconIdx: number;
} {
  const seedU32 = ringSeedToU32(seed ?? 0n);
  const stoneCount = STONE_PALETTES.length;
  const primaryStoneIdx = hashU32(seedU32 ^ 0x243f6a88) % stoneCount;
  const secondaryStoneIdx =
    (primaryStoneIdx + 1 + (hashU32(seedU32 ^ 0x85a308d3) % (stoneCount - 1))) % stoneCount;
  const beaconIdx = hashU32(seedU32 ^ 0x13198a2e) % BEACON_PALETTES.length;
  return { primaryStoneIdx, secondaryStoneIdx, beaconIdx };
}

/**
 * Deterministically evaluates and packs up to `HERO_LANDMARK_MAX_VISIBLE` monumental landmarks
 * within `drawDistanceM` (default 4.5 km) around `cam`, bucketed by archetype (`0..2`) for
 * at most 3 instanced draw calls. Allocates zero heap objects per frame.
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
    for (let a = 0; a < HERO_LANDMARK_ARCHETYPE_COUNT; a++) {
      (scratch.buckets[a] as HeroLandmarkDrawBucket).instanceCount = 0;
      (scratch.solidBuckets[a] as HeroLandmarkDrawBucket).instanceCount = 0;
      (scratch.fadeBuckets[a] as HeroLandmarkDrawBucket).instanceCount = 0;
    }
    return 0;
  }

  const maxDist = Number.isFinite(drawDistanceM)
    ? Math.max(200, Math.min(8_000, drawDistanceM))
    : HERO_LANDMARK_DEFAULT_DRAW_DIST_M;
  const fadeStart = maxDist * HERO_LANDMARK_FADE_FRAC;
  const maxDistSq = maxDist * maxDist;

  // Wrap-safe integer cell grid around the full circumference C.
  const cellsAround = Math.max(1, Math.round(C / HERO_LANDMARK_CELL_M));
  const actualCellS = C / cellsAround;
  const seedU32 = ringSeedToU32(ring.seed);
  const stoneCount = STONE_PALETTES.length;
  const ringPrimaryStoneIdx = hashU32(seedU32 ^ 0x243f6a88) % stoneCount;
  const ringSecondaryStoneIdx =
    (ringPrimaryStoneIdx + 1 + (hashU32(seedU32 ^ 0x85a308d3) % (stoneCount - 1))) % stoneCount;
  const ringBeaconRgb = BEACON_PALETTES[
    hashU32(seedU32 ^ 0x13198a2e) % BEACON_PALETTES.length
  ] as readonly [number, number, number];
  const isCylinder = ring.ends === 'caps';
  const maxAllowedH = isCylinder ? Math.max(40, ring.radiusM * 0.42) : Number.POSITIVE_INFINITY;
  const halfSafeW = W * 0.44;

  const camAbsS = floorMod(cam.ts0 * TILE_BASE_M + cam.s, C);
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
  scratch.solidCounts.fill(0);
  scratch.fadeCounts.fill(0);
  const maxVisible = Math.floor(scratch.tempInstances.length / HERO_LANDMARK_INSTANCE_FLOATS);
  let totalCount = 0;

  for (let duCell = -radiusU; duCell <= radiusU && totalCount < maxVisible; duCell++) {
    const cu = camCellU + duCell;
    const cellCenterU = (cu + 0.5) * HERO_LANDMARK_CELL_M;
    if (Math.abs(cellCenterU) > halfSafeW + HERO_LANDMARK_CELL_M * 0.5) continue;

    for (let dsCell = -radiusS; dsCell <= radiusS && totalCount < maxVisible; dsCell++) {
      // Prevent double-visiting wrapped cells on small cylinders where 2*radiusS >= cellsAround.
      if (cellsAround <= radiusS * 2 && dsCell === radiusS && cellsAround % 2 === 0) continue;
      const cs = floorMod(camCellS + dsCell, cellsAround);

      // Sparse deterministic spawn probability (~24% candidate cells before ridge/water filter).
      const spawnU = hashToUnit(hashLandmarkCell(seedU32, cs, cu, 11));
      if (spawnU >= 0.24) continue;

      const jx = hashToUnit(hashLandmarkCell(seedU32, cs, cu, 23));
      const jy = hashToUnit(hashLandmarkCell(seedU32, cs, cu, 37));
      const worldS = floorMod((cs + 0.12 + jx * 0.76) * actualCellS, C);
      const worldU = (cu + 0.12 + jy * 0.76) * HERO_LANDMARK_CELL_M;
      if (Math.abs(worldU) > halfSafeW) continue;
      if (isOneillWindowStrip(ring, worldS, 32)) continue;

      const lTs0 = Math.floor(worldS / TILE_BASE_M);
      const lS = worldS - lTs0 * TILE_BASE_M;
      const ds = deltaAlong(cam.ts0, cam.s, lTs0, lS, C);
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
      // Never fall back to syntheticHeightAt when a live TerrainPass sampler returns null/NaN
      // for an unloaded tile so monuments never float in mid-air (#3153).
      const groundH = groundSampler(ring, lTs0, lS, worldU);
      if (
        groundH === null ||
        !Number.isFinite(groundH) ||
        groundH <= 1.8 ||
        groundH > maxAllowedH
      ) {
        continue;
      }

      const dh = groundH - cam.h;
      const dist3dSq = horizSq + dh * dh;
      if (dist3dSq > maxDistSq) continue;

      const rawN = groundSampler(ring, lTs0, lS + 32, worldU);
      const rawS = groundSampler(ring, lTs0, lS - 32, worldU);
      const rawE = groundSampler(ring, lTs0, lS, worldU + 32);
      const rawW = groundSampler(ring, lTs0, lS, worldU - 32);
      const hN = rawN !== null && Number.isFinite(rawN) ? rawN : groundH;
      const hS = rawS !== null && Number.isFinite(rawS) ? rawS : groundH;
      const hE = rawE !== null && Number.isFinite(rawE) ? rawE : groundH;
      const hW = rawW !== null && Number.isFinite(rawW) ? rawW : groundH;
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

      // Coherent ring-wide Builder architecture: 75% primary stone culture + 25% weathered secondary.
      const stoneIdx = (colorHash & 3) === 0 ? ringSecondaryStoneIdx : ringPrimaryStoneIdx;
      const stoneRgb = STONE_PALETTES[stoneIdx] as readonly [number, number, number];
      const archBeaconMul = ARCHETYPE_BEACON_MUL[archetype] as readonly [number, number, number];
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
      tmp[o + 12] = Math.min(1.0, ringBeaconRgb[0] * archBeaconMul[0]);
      tmp[o + 13] = Math.min(1.0, ringBeaconRgb[1] * archBeaconMul[1]);
      tmp[o + 14] = Math.min(1.0, ringBeaconRgb[2] * archBeaconMul[2]);
      tmp[o + 15] = heightScale;

      const isFade = distFade < HERO_LANDMARK_SOLID_FADE_THRESHOLD ? 1 : 0;
      scratch.tempArchetypes[totalCount] = archetype;
      scratch.tempIsFade[totalCount] = isFade;
      scratch.bucketCounts[archetype] = (scratch.bucketCounts[archetype] ?? 0) + 1;
      if (isFade) {
        scratch.fadeCounts[archetype] = (scratch.fadeCounts[archetype] ?? 0) + 1;
      } else {
        scratch.solidCounts[archetype] = (scratch.solidCounts[archetype] ?? 0) + 1;
      }
      totalCount++;
    }
  }

  // Prefix-sum bucket offsets & scatter into contiguous per-archetype ranges partitioned into
  // [solid | fade] sub-ranges so prepass/fallback skip discard on solid landmarks while
  // prepass-equal lit draws merge [solid + fade] into at most 3 draw calls total (#5716).
  let running = 0;
  for (let a = 0; a < HERO_LANDMARK_ARCHETYPE_COUNT; a++) {
    const solidCount = scratch.solidCounts[a] ?? 0;
    const fadeCount = scratch.fadeCounts[a] ?? 0;
    const count = solidCount + fadeCount;
    scratch.bucketOffsets[a] = running;
    scratch.solidOffsets[a] = running;
    scratch.fadeOffsets[a] = running + solidCount;

    const bucket = scratch.buckets[a] as HeroLandmarkDrawBucket;
    bucket.firstInstance = running;
    bucket.instanceCount = count;

    const solidBucket = scratch.solidBuckets[a] as HeroLandmarkDrawBucket;
    solidBucket.firstInstance = running;
    solidBucket.instanceCount = solidCount;

    const fadeBucket = scratch.fadeBuckets[a] as HeroLandmarkDrawBucket;
    fadeBucket.firstInstance = running + solidCount;
    fadeBucket.instanceCount = fadeCount;

    running += count;
  }

  const dst = scratch.instances;
  const tmp = scratch.tempInstances;
  for (let i = 0; i < totalCount; i++) {
    const a = scratch.tempArchetypes[i] ?? 0;
    const isFade = scratch.tempIsFade[i] ?? 0;
    const offsets = isFade ? scratch.fadeOffsets : scratch.solidOffsets;
    const slot = offsets[a] ?? 0;
    offsets[a] = slot + 1;
    const srcOff = i * HERO_LANDMARK_INSTANCE_FLOATS;
    const dstOff = slot * HERO_LANDMARK_INSTANCE_FLOATS;
    for (let k = 0; k < HERO_LANDMARK_INSTANCE_FLOATS; k++) {
      dst[dstOff + k] = tmp[srcOff + k] ?? 0;
    }
  }

  return totalCount;
}
