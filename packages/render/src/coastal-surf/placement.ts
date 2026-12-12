// Deterministic wrap-safe shoreline probe grid & zero-allocation instance packing for
// Procedural Shoreline Breaking Surf & Sunlit Sea-Spray Mist (`?flags=coastal-surf`, order 284).
// Works across any pluggable world generator via injectable `CoastalHeightSampler`, strictly
// excludes O'Neill Option B window strips (`bands >= 2`), and fast-skips dry inland, deep ocean,
// airless, wrecked, or high-altitude frames with 0 GPU work.
import {
  absS,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { BoundedCellCache } from '../frame/cell-cache.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

export const COASTAL_SURF_FLAG = 'coastal-surf';
export const COASTAL_SURF_PASS_ORDER = PASS_ORDER.water + 4; // 284: after water (280), before sea-traffic (286) & shore-glow (290)
export const COASTAL_SURF_HDR_CAP = 2.4;

export const COASTAL_SURF_CELL_M = 48;
export const COASTAL_SURF_GRID_RADIUS = 15; // 31x31 cells => +-720 m range
export const COASTAL_SURF_MAX_RANGE_M = COASTAL_SURF_CELL_M * COASTAL_SURF_GRID_RADIUS; // 720 m
export const COASTAL_SURF_MAX_ALT_M = 950;
export const COASTAL_SURF_MIN_AIR_DENSITY = 0.02;
export const COASTAL_SURF_MIN_OCEAN_FRAC = 0.01;
export const COASTAL_SURF_MAX_ANCHORS = 96;
export const COASTAL_SURF_MAX_INSTANCES = COASTAL_SURF_MAX_ANCHORS * 2; // 192 (surf band + spray plume per anchor)
export const COASTAL_SURF_UNIFORM_FLOATS = 12; // 48 bytes (3 x vec4f)
export const COASTAL_SURF_UNIFORM_BYTES = COASTAL_SURF_UNIFORM_FLOATS * 4;
export const COASTAL_SURF_INSTANCE_FLOATS = 12; // 48 bytes (3 x vec4f)
export const COASTAL_SURF_INSTANCE_BYTES = COASTAL_SURF_INSTANCE_FLOATS * 4;
export const COASTAL_SURF_STORAGE_FLOATS =
  COASTAL_SURF_MAX_INSTANCES * COASTAL_SURF_INSTANCE_FLOATS;
export const COASTAL_SURF_STORAGE_BYTES = COASTAL_SURF_STORAGE_FLOATS * 4;

export type CoastalHeightSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export type CoastalSurfSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport'
  | 'vacuum'
  | 'wrecked'
  | 'dry-world'
  | 'high-altitude'
  | 'no-coastline';

export interface CoastalSurfViewInput extends RingPos {
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface CoastalSurfDebugOverride {
  readonly sunVisible?: number;
  readonly skyLight?: number;
  readonly sunColor?: readonly [number, number, number];
}

interface CachedShoreAnchor {
  worldS: number;
  worldU: number;
  shoreDirS: number;
  shoreDirU: number;
  halfLenM: number;
  waveWidthM: number;
  sprayHeightM: number;
  slopeIntensity: number;
  phaseSeed: number;
}

export interface CoastalSurfScratch {
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
  readonly light: ReturnType<typeof createLightSample>;
  readonly anchors: CachedShoreAnchor[];
  readonly anchorDist2: Float64Array;
  readonly cellCache: BoundedCellCache<CachedShoreAnchor>;
  anchorCount: number;
  cachedRing: Readonly<RingSpec> | null;
  cachedRingSeed: bigint;
  cachedRingCirc: number;
  cachedRingBands: number;
  cachedSampler: CoastalHeightSampler | null;
  cachedCenterCellS: number;
  cachedCenterCellU: number;
  cacheValid: boolean;
}

export interface CoastalSurfPackResult {
  readonly skip: boolean;
  readonly reason: CoastalSurfSkipReason;
  readonly instanceCount: number;
  readonly anchorCount: number;
  readonly cacheHit: boolean;
}

export function createCoastalSurfScratch(): CoastalSurfScratch {
  const anchors: CachedShoreAnchor[] = [];
  for (let i = 0; i < COASTAL_SURF_MAX_ANCHORS; i++) {
    anchors.push({
      worldS: 0,
      worldU: 0,
      shoreDirS: 1,
      shoreDirU: 0,
      halfLenM: 32,
      waveWidthM: 18,
      sprayHeightM: 6,
      slopeIntensity: 0.8,
      phaseSeed: 0,
    });
  }
  return {
    uniforms: new Float32Array(COASTAL_SURF_UNIFORM_FLOATS),
    instances: new Float32Array(COASTAL_SURF_STORAGE_FLOATS),
    light: createLightSample(),
    anchors,
    anchorDist2: new Float64Array(COASTAL_SURF_MAX_ANCHORS),
    cellCache: new BoundedCellCache<CachedShoreAnchor>(),
    anchorCount: 0,
    cachedRing: null,
    cachedRingSeed: -1n,
    cachedRingCirc: 0,
    cachedRingBands: -1,
    cachedSampler: null,
    cachedCenterCellS: Number.NaN,
    cachedCenterCellU: Number.NaN,
    cacheValid: false,
  };
}

function wrapDeltaS(fromS: number, toS: number, circumferenceM: number): number {
  let d = toS - fromS;
  const half = circumferenceM * 0.5;
  if (d > half) d -= circumferenceM;
  else if (d < -half) d += circumferenceM;
  return d === 0 ? 0 : d;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  if (v <= lo) return lo;
  if (v >= hi) return hi;
  return v === 0 ? 0 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hashCell01(seed32: number, cs: number, cu: number): number {
  let h = (seed32 ^ Math.imul(cs | 0, 0x27d4eb2d) ^ Math.imul(cu | 0, 0x165667b1)) | 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) | 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function mixSeed32(seed: bigint | undefined): number {
  const s = typeof seed === 'bigint' ? seed : 0n;
  const mask = 0xffffffffn;
  const lo = Number(s & mask) | 0;
  const hi = Number((s >> 32n) & mask) | 0;
  let h = (lo ^ Math.imul(hi, 0x9e3779b1)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) | 0;
  return (h ^ (h >>> 13)) >>> 0;
}

function sampleWorldHeight(
  sampler: CoastalHeightSampler,
  ring: RingSpec,
  worldS: number,
  worldU: number,
): number {
  const C = ring.circumferenceM;
  const wrapped = floorMod(worldS, C);
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const localS = wrapped - ts0 * TILE_BASE_M;
  const h = sampler(ring, ts0, localS, worldU);
  return Number.isFinite(h) ? h : Number.NaN;
}

/**
 * Returns the O'Neill Option B `(land + window)` band pair count for `ring` (`0` for open rings
 * and Option A continuous land). Normalizes even (`bands: 6` -> 3), odd (`bands: 3` -> 3), and
 * omitted/defaulted `bands` on `ends: 'caps'` + `generator: 'oneill-banded-v1'` (-> 3 pairs).
 */
export function coastalSurfOneillBandPairCount(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const pairs = windowBandPairCount(ring);
  if (pairs > 0) return pairs;
  const rawBands = 'bands' in ring ? ring.bands : undefined;
  if (
    ring.generator === 'oneill-banded-v1' &&
    (rawBands === undefined || typeof rawBands !== 'number' || !Number.isFinite(rawBands))
  ) {
    return 3;
  }
  return 0;
}

/** True when `worldS` lies inside (or on the 1.5% glazing margin of) an O'Neill Option B window strip. */
export function isInOneillWindowExclusion(
  ring: Readonly<RingSpec>,
  worldS: number,
  circumferenceM: number,
): boolean {
  const pairs = coastalSurfOneillBandPairCount(ring);
  if (pairs <= 0 || !(circumferenceM > 0) || !Number.isFinite(worldS)) return false;
  const sNorm = floorMod(worldS, circumferenceM) / circumferenceM;
  const phase = floorMod(sNorm * pairs, 1);
  // phase >= 0.5 is Window Strip; +/- 1.5% margin guards glazing mullions cleanly.
  return phase >= 0.485 || phase <= 0.015;
}

/**
 * Multi-tile `absS(pos)` O'Neill Option B window-exclusion check for any `RingPos`,
 * consistent with `isInOneillWindowExclusion` across tile-seam wraps.
 */
export function isCoastalSurfPosInOneillWindow(
  ring: Readonly<RingSpec> | null | undefined,
  pos: RingPos | null | undefined,
): boolean {
  if (!ring || !pos) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const sAbs = absS(pos);
  if (!Number.isFinite(sAbs)) return false;
  return isInOneillWindowExclusion(ring, sAbs, C);
}

function rebuildShorelineCache(
  ring: RingSpec,
  camS: number,
  camU: number,
  centerCellS: number,
  centerCellU: number,
  sampler: CoastalHeightSampler,
  scratch: CoastalSurfScratch,
): void {
  const C = ring.circumferenceM;
  const cellCountS = Math.max(1, Math.round(C / COASTAL_SURF_CELL_M));
  const cellSizeS = C / cellCountS;
  const cellSizeU = COASTAL_SURF_CELL_M;
  const halfWidth = Number.isFinite(ring.widthM) ? Math.max(0, ring.widthM * 0.5 - 32) : 25_000;
  const maxRange2 = COASTAL_SURF_MAX_RANGE_M * COASTAL_SURF_MAX_RANGE_M;
  const seed32 = mixSeed32(ring.seed);
  const halfStepS = cellSizeS * 0.52;
  const halfStepU = cellSizeU * 0.52;
  const bands = coastalSurfOneillBandPairCount(ring);
  const hasOneillWindows = bands > 0;
  const cellCache = scratch.cellCache;
  const wrappedCenterS = floorMod(centerCellS, cellCountS);
  cellCache.ensureScope(
    ring,
    ring.seed,
    C,
    ring.widthM,
    ring.ends ?? '',
    bands,
    ring.generator ?? '',
    sampler,
    COASTAL_SURF_CELL_M,
    halfWidth,
    0,
    wrappedCenterS,
    centerCellU,
    cellCountS,
  );

  let count = 0;

  for (let dcs = -COASTAL_SURF_GRID_RADIUS; dcs <= COASTAL_SURF_GRID_RADIUS; dcs++) {
    const wrappedCs = floorMod(centerCellS + dcs, cellCountS);
    const cellCenterS = floorMod((wrappedCs + 0.5) * cellSizeS, C);
    if (hasOneillWindows && isInOneillWindowExclusion(ring, cellCenterS, C)) {
      continue;
    }

    for (let dcu = -COASTAL_SURF_GRID_RADIUS; dcu <= COASTAL_SURF_GRID_RADIUS; dcu++) {
      const cu = centerCellU + dcu;
      const cellCenterU = (cu + 0.5) * cellSizeU;
      if (halfWidth > 0 && Math.abs(cellCenterU) > halfWidth) continue;

      const coarseDs = wrapDeltaS(camS, cellCenterS, C);
      const coarseDu = cellCenterU - camU;
      if (coarseDs * coarseDs + coarseDu * coarseDu > maxRange2) continue;

      const cacheKey = cellCache.keyFor(wrappedCs, cu, cellCountS);
      let cellEntry = cacheKey !== null ? cellCache.get(cacheKey) : undefined;

      if (cellEntry === undefined) {
        cellEntry = null;
        // 5-point shoreline crossing probe (center + 4 cardinals) detects any h = 0 crossing cleanly.
        const hC = sampleWorldHeight(sampler, ring, cellCenterS, cellCenterU);
        // Fast-reject non-finite samples, deep ocean (< -28 m), or high inland (> +36 m) before sampling neighbors.
        if (Number.isFinite(hC) && hC >= -28 && hC <= 36) {
          const hPs = sampleWorldHeight(sampler, ring, cellCenterS + halfStepS, cellCenterU);
          const hMs = sampleWorldHeight(sampler, ring, cellCenterS - halfStepS, cellCenterU);
          const hPu = sampleWorldHeight(sampler, ring, cellCenterS, cellCenterU + halfStepU);
          const hMu = sampleWorldHeight(sampler, ring, cellCenterS, cellCenterU - halfStepU);
          if (
            Number.isFinite(hPs) &&
            Number.isFinite(hMs) &&
            Number.isFinite(hPu) &&
            Number.isFinite(hMu)
          ) {
            const minH = Math.min(hC, hPs, hMs, hPu, hMu);
            const maxH = Math.max(hC, hPs, hMs, hPu, hMu);
            if (minH < -0.05 && maxH > 0.05) {
              // Onshore beach gradient pointing from water (h < 0) toward dry land (h > 0).
              const gradS = (hPs - hMs) / (2 * halfStepS);
              const gradU = (hPu - hMu) / (2 * halfStepU);
              const gradLen = Math.hypot(gradS, gradU);
              if (Number.isFinite(gradLen) && gradLen > 1e-4) {
                const dirS = gradS / gradLen;
                const dirU = gradU / gradLen;

                // Sub-cell Newton step along onshore gradient to place ribbon directly on the h = 0 waterline.
                const shiftM = clamp(-hC / gradLen, -halfStepS * 0.9, halfStepS * 0.9);
                const anchorS = floorMod(cellCenterS + dirS * shiftM, C);
                const anchorU = cellCenterU + dirU * shiftM;
                if (!hasOneillWindows || !isInOneillWindowExclusion(ring, anchorS, C)) {
                  const slopeNorm = clamp(gradLen, 0.02, 0.9);
                  const phaseSeed = hashCell01(seed32, wrappedCs, cu);
                  // Gentle sandy beaches get broader rolling swash; steep fjord/rock shores get taller spray!
                  const steepness = smoothstep(0.06, 0.35, slopeNorm);
                  cellEntry = {
                    worldS: anchorS,
                    worldU: anchorU,
                    shoreDirS: dirS,
                    shoreDirU: dirU,
                    halfLenM: 30 + phaseSeed * 10, // overlaps smoothly across 48 m cells
                    waveWidthM: 25 - steepness * 11, // 25 m gentle beach -> 14 m steep shore
                    sprayHeightM: 4.2 + steepness * 6.5, // 4.2 m gentle -> 10.7 m crashing cliffs
                    slopeIntensity: 0.65 + steepness * 0.55,
                    phaseSeed,
                  };
                }
              }
            }
          }
        }
        if (cacheKey !== null) {
          cellCache.set(cacheKey, cellEntry);
        }
      }

      if (cellEntry === null) continue;

      const ds = wrapDeltaS(camS, cellEntry.worldS, C);
      const du = cellEntry.worldU - camU;
      const dist2 = ds * ds + du * du;
      if (!Number.isFinite(dist2) || dist2 > maxRange2) continue;

      // Insertion-sort nearest COASTAL_SURF_MAX_ANCHORS without heap allocation.
      let insertAt = count;
      if (count < COASTAL_SURF_MAX_ANCHORS) {
        count++;
      } else if (dist2 >= (scratch.anchorDist2[COASTAL_SURF_MAX_ANCHORS - 1] ?? Infinity)) {
        continue;
      } else {
        insertAt = COASTAL_SURF_MAX_ANCHORS - 1;
      }

      while (insertAt > 0 && dist2 < (scratch.anchorDist2[insertAt - 1] ?? 0)) {
        scratch.anchorDist2[insertAt] = scratch.anchorDist2[insertAt - 1] ?? 0;
        const dst = scratch.anchors[insertAt];
        const src = scratch.anchors[insertAt - 1];
        if (dst && src) {
          dst.worldS = src.worldS;
          dst.worldU = src.worldU;
          dst.shoreDirS = src.shoreDirS;
          dst.shoreDirU = src.shoreDirU;
          dst.halfLenM = src.halfLenM;
          dst.waveWidthM = src.waveWidthM;
          dst.sprayHeightM = src.sprayHeightM;
          dst.slopeIntensity = src.slopeIntensity;
          dst.phaseSeed = src.phaseSeed;
        }
        insertAt--;
      }

      const slot = scratch.anchors[insertAt];
      if (!slot) continue;

      scratch.anchorDist2[insertAt] = dist2;
      slot.worldS = cellEntry.worldS;
      slot.worldU = cellEntry.worldU;
      slot.shoreDirS = cellEntry.shoreDirS;
      slot.shoreDirU = cellEntry.shoreDirU;
      slot.halfLenM = cellEntry.halfLenM;
      slot.waveWidthM = cellEntry.waveWidthM;
      slot.sprayHeightM = cellEntry.sprayHeightM;
      slot.slopeIntensity = cellEntry.slopeIntensity;
      slot.phaseSeed = cellEntry.phaseSeed;
    }
  }

  scratch.anchorCount = count;
  scratch.cachedRing = ring;
  scratch.cachedRingSeed = typeof ring.seed === 'bigint' ? ring.seed : 0n;
  scratch.cachedRingCirc = C;
  scratch.cachedRingBands = coastalSurfOneillBandPairCount(ring);
  scratch.cachedSampler = sampler;
  scratch.cachedCenterCellS = centerCellS;
  scratch.cachedCenterCellU = centerCellU;
  scratch.cacheValid = true;
}

/**
 * Evaluates fast-skip conditions, updates the cached wrap-safe shoreline probe grid when the
 * camera crosses a `48 m` cell boundary, and packs breaking surf + sunlit sea-spray instances
 * into `scratch.uniforms` & `scratch.instances` with zero per-frame heap allocations.
 */
export function packCoastalSurfInto(
  ring: Readonly<RingSpec> | null | undefined,
  view: Readonly<CoastalSurfViewInput> | null | undefined,
  timeS: number,
  reducedMotion: boolean,
  sampler: CoastalHeightSampler | null | undefined,
  override: CoastalSurfDebugOverride | null,
  scratch: CoastalSurfScratch,
  resultOut: {
    skip: boolean;
    reason: CoastalSurfSkipReason;
    instanceCount: number;
    anchorCount: number;
    cacheHit: boolean;
  },
  cylinderSources: boolean,
): CoastalSurfPackResult {
  resultOut.skip = true;
  resultOut.reason = 'uninitialized';
  resultOut.instanceCount = 0;
  resultOut.anchorCount = 0;
  resultOut.cacheHit = false;

  if (!ring || !view || !scratch) return resultOut;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= COASTAL_SURF_CELL_M * 2) return resultOut;

  const airDensity = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (airDensity <= COASTAL_SURF_MIN_AIR_DENSITY) {
    resultOut.reason = 'vacuum';
    return resultOut;
  }

  if (ring.condition === 'wrecked') {
    resultOut.reason = 'wrecked';
    return resultOut;
  }

  const oceanFraction = Number.isFinite(ring.oceanFraction) ? ring.oceanFraction : 0;
  if (oceanFraction <= COASTAL_SURF_MIN_OCEAN_FRAC) {
    resultOut.reason = 'dry-world';
    return resultOut;
  }

  if (!Number.isFinite(view.h) || view.h > COASTAL_SURF_MAX_ALT_M) {
    resultOut.reason = 'high-altitude';
    return resultOut;
  }

  const camS = floorMod(absS(view), C);
  const camU = view.u;
  if (!Number.isFinite(camS) || !Number.isFinite(camU)) return resultOut;

  const cellCountS = Math.max(1, Math.round(C / COASTAL_SURF_CELL_M));
  const cellSizeS = C / cellCountS;
  const centerCellS = floorMod(Math.floor(camS / cellSizeS), cellCountS);
  const centerCellU = Math.floor(camU / COASTAL_SURF_CELL_M);
  const safeSampler = sampler ?? syntheticHeightRaw;
  const bandPairs = coastalSurfOneillBandPairCount(ring);
  const ringSeed = typeof ring.seed === 'bigint' ? ring.seed : 0n;

  const isHit =
    scratch.cacheValid &&
    scratch.cachedRing === ring &&
    scratch.cachedRingSeed === ringSeed &&
    scratch.cachedRingCirc === C &&
    scratch.cachedRingBands === bandPairs &&
    scratch.cachedSampler === safeSampler &&
    scratch.cachedCenterCellS === centerCellS &&
    scratch.cachedCenterCellU === centerCellU;

  if (!isHit) {
    rebuildShorelineCache(
      ring as RingSpec,
      camS,
      camU,
      centerCellS,
      centerCellU,
      safeSampler,
      scratch,
    );
  }
  resultOut.cacheHit = isHit;
  resultOut.anchorCount = scratch.anchorCount;

  if (scratch.anchorCount <= 0) {
    resultOut.reason = 'no-coastline';
    return resultOut;
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  frameLightAtInto(ring as RingSpec, camS, camU, safeTime, scratch.light, cylinderSources);
  const sunVis = clamp(override?.sunVisible ?? scratch.light.sunVisible, 0, 1);
  const skyLight = clamp(override?.skyLight ?? scratch.light.skyLight, 0, 1);
  const sunR = clamp(override?.sunColor?.[0] ?? ring.star?.colorRGB?.[0] ?? 1.0, 0.2, 1.5);
  const sunG = clamp(override?.sunColor?.[1] ?? ring.star?.colorRGB?.[1] ?? 0.96, 0.2, 1.5);
  const sunB = clamp(override?.sunColor?.[2] ?? ring.star?.colorRGB?.[2] ?? 0.9, 0.2, 1.5);

  // Altitude & distance attenuation: soft fade approaching 950 m ceiling.
  const altFade = 1 - smoothstep(550, COASTAL_SURF_MAX_ALT_M, Math.max(0, view.h));
  const outInst = scratch.instances;
  let instCount = 0;

  for (let i = 0; i < scratch.anchorCount; i++) {
    const a = scratch.anchors[i];
    if (!a) continue;
    const ds = wrapDeltaS(camS, a.worldS, C);
    const du = a.worldU - camU;
    const dh = -view.h; // waterline sits at h = 0
    const dist = Math.hypot(ds, du);
    if (!Number.isFinite(dist) || dist > COASTAL_SURF_MAX_RANGE_M) continue;

    const distFade = (1 - smoothstep(480, COASTAL_SURF_MAX_RANGE_M, dist)) * altFade;
    if (distFade <= 0.01) continue;

    // 1. Breaking whitewater surf band hugging sea level.
    const b0 = instCount * COASTAL_SURF_INSTANCE_FLOATS;
    outInst[b0] = ds;
    outInst[b0 + 1] = du;
    outInst[b0 + 2] = dh + 0.14;
    outInst[b0 + 3] = a.halfLenM;
    outInst[b0 + 4] = a.shoreDirS;
    outInst[b0 + 5] = a.shoreDirU;
    outInst[b0 + 6] = a.waveWidthM;
    outInst[b0 + 7] = a.phaseSeed;
    outInst[b0 + 8] = a.sprayHeightM;
    outInst[b0 + 9] = a.slopeIntensity;
    outInst[b0 + 10] = 0; // surfKind = 0 (breaking surf ribbon)
    outInst[b0 + 11] = distFade;
    instCount++;

    // 2. Onshore sunlit sea-spray mist plume rising from the breaking crest.
    const b1 = instCount * COASTAL_SURF_INSTANCE_FLOATS;
    outInst[b1] = ds;
    outInst[b1 + 1] = du;
    outInst[b1 + 2] = dh + 0.05;
    outInst[b1 + 3] = a.halfLenM * 0.92;
    outInst[b1 + 4] = a.shoreDirS;
    outInst[b1 + 5] = a.shoreDirU;
    outInst[b1 + 6] = a.waveWidthM * 0.7;
    outInst[b1 + 7] = a.phaseSeed;
    outInst[b1 + 8] = a.sprayHeightM;
    outInst[b1 + 9] = a.slopeIntensity;
    outInst[b1 + 10] = 1; // surfKind = 1 (sunlit sea-spray mist)
    outInst[b1 + 11] = distFade;
    instCount++;
  }

  if (instCount <= 0) {
    resultOut.reason = 'no-coastline';
    return resultOut;
  }

  const u = scratch.uniforms;
  // vec4[0]: info (instanceCount, frozen timeS under reducedMotion, reducedMotionFlag, airDensity)
  u[0] = instCount;
  u[1] = reducedMotion ? 0 : floorMod(safeTime, 3600);
  u[2] = reducedMotion ? 1 : 0;
  u[3] = clamp(airDensity, 0.05, 1.5);

  // vec4[1]: lighting (sunVisible, skyLight, sunDirZ, altFade)
  u[4] = sunVis;
  u[5] = skyLight;
  u[6] = clamp(scratch.light.sunDirLocal[2], -1, 1);
  u[7] = altFade;

  // vec4[2]: sunColorRGB + maxFoamLuma (0.95)
  u[8] = sunR;
  u[9] = sunG;
  u[10] = sunB;
  u[11] = 0.95;

  resultOut.skip = false;
  resultOut.reason = 'ok';
  resultOut.instanceCount = instCount;
  return resultOut;
}
