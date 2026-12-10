// Deterministic translucent shallow-lagoon moon-jellyfish bloom placement
// (`?flags=reef-jellyfish`, order 397 = PASS_ORDER.clouds + 87).
// Gently pulsing opalescent moon-jellyfish bells & trailing translucent filaments drifting
// `0.3-3.2 m` beneath clear turquoise shallows, coral atolls, archipelago coves & fjords
// (`-14.0 m <= h <= -1.2 m`), shimmering pale lavender-ivory by day and soft cyan-violet
// bioluminescent at dusk/night. Concentric outward wrap-safe `32 m` shallow-lagoon grid
// (`~215 m` radius, `low: 48` / `high: 96` cap) with warm-frame `0`-probe cell & AGL caches,
// zero per-frame heap allocations, strict O'Neill Option B glass window-strip exclusion
// (`windowBandPairCount` + `isOneillWindowStrip`, normalizing even `6` & odd `3` bands,
// `1.5%` margin checked at cell center, jellyfish anchor & `±driftSpanM` BEFORE bathymetry
// probing so recessed `-8 m` glass strips never spawn jellyfish), and strict `0`-draw /
// `0`-`writeBuffer` skips on inactive, arid-biome (`desert-dunes-v1`, `salt-flats-v1`,
// `mesa-buttes-v1`, `volcanic-caldera-v1`), wrecked, high-altitude (`AGL > 140 m`),
// no-shallows, or zero-viewport.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  beginReefJellyfishColdScanWasm,
  markReefJellyfishScratchUpdated,
  packReefJellyfishWasm,
} from './wasm/runtime.ts';

/** Feature flag gating translucent shallow-lagoon moon-jellyfish blooms. */
export const REEF_JELLYFISH_FLAG = 'reef-jellyfish';

/** Pass order (397): strictly after gorge-spraybows (396), well before post (400). */
export const REEF_JELLYFISH_PASS_ORDER = PASS_ORDER.clouds + 87;

/** Maximum concurrent instanced moon-jellyfish drawn in 1 single instanced draw call. */
export const REEF_JELLYFISH_MAX_INSTANCES = 96;

/** Quality-tier instance caps (`low` / `high`). */
export const REEF_JELLYFISH_CAPS = {
  low: 48,
  high: REEF_JELLYFISH_MAX_INSTANCES,
} as const;

/** Packed f32 elements per instance (3 × vec4<f32> = 48 B). */
export const REEF_JELLYFISH_INSTANCE_FLOATS = 12;

/** Packed byte stride per instance. */
export const REEF_JELLYFISH_INSTANCE_BYTES = REEF_JELLYFISH_INSTANCE_FLOATS * 4;

/** Wrap-safe shallow-lagoon probe cell size (metres). */
export const REEF_JELLYFISH_CELL_M = 32;

/** Half-width of local cell window around camera (`±7` cells = `~224 m` radius). */
export const REEF_JELLYFISH_CELL_RADIUS = 7;

/** Maximum horizontal radius from camera for visible jellyfish blooms (metres). */
export const REEF_JELLYFISH_MAX_RADIUS_M = 215;

/** Shallow-lagoon seafloor depth band (metres relative to sea level). */
export const REEF_JELLYFISH_MIN_SEAFLOOR_H_M = -14.0;
export const REEF_JELLYFISH_MAX_SEAFLOOR_H_M = -1.2;

/** Maximum camera height above ground/sea level (AGL, metres) before fast-skip with 0 draws. */
export const REEF_JELLYFISH_MAX_AGL_M = 140;

/** WCAG 2.3.1 calm bell pulsation frequency bounds (Hz). */
export const REEF_JELLYFISH_MIN_PULSE_HZ = 0.18;
export const REEF_JELLYFISH_MAX_PULSE_HZ = 0.32;

/** Fixed simulation timestamp (s) used when `prefers-reduced-motion` is active. */
export const REEF_JELLYFISH_FROZEN_TIME_S = 16.4;

/** Extra mullion margin on O'Neill Option B window strips (fraction of circumferential period). */
const ONEILL_WINDOW_MARGIN_FRAC = 0.015;

/** Arid & volcanic generators strictly excluded with 0 draws. */
const ARID_BIOME_GENERATORS = new Set<string>([
  'desert-dunes-v1',
  'salt-flats-v1',
  'mesa-buttes-v1',
  'volcanic-caldera-v1',
]);

/** Lagoon, atoll & coastal-cove generators celebrated with fuller jellyfish blooms. */
const LAGOON_RICH_GENERATORS = new Set<string>([
  'coral-atoll-v1',
  'alpine-fjord-v1',
  'glacial-lagoons-v1',
  'braided-delta-v1',
  'ring-v1',
  'oneill-banded-v1',
]);

export type ReefJellyfishSkipReason =
  | 'none'
  | 'inactive'
  | 'arid-biome'
  | 'wrecked'
  | 'high-altitude'
  | 'no-shallows'
  | 'zero-viewport';

export interface ReefJellyfishPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastCacheHit: boolean;
  lastSkippedReason: ReefJellyfishSkipReason;
  lastBindGroupRebuilds: number;
}

/** Injectable signed bathymetry/terrain height sampler `(ring, absS, u) -> signedHeightM`. */
export type ReefJellyfishHeightSampler = (ring: RingSpec, absS: number, u: number) => number;

/** Default bathymetry/terrain sampler delegating to `@arcward/render`'s `syntheticHeightRaw`. */
export function defaultReefJellyfishHeightSampler(ring: RingSpec, absS: number, u: number): number {
  const ts0 = Math.floor(absS / TILE_BASE_M);
  const sOff = absS - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOff, u, 0);
}

const MASK64 = (1n << 64n) - 1n;

function mix64(x: bigint): bigint {
  let z = (x + 0x9e3779b97f4a7c15n) & MASK64;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}

function u01(h: bigint): number {
  return Number((h >> 11n) & 0x1fffffffffffffn) / 9007199254740992;
}

function wrapDeltaS(fromS: number, toS: number, circumferenceM: number): number {
  let d = floorMod(toS - fromS, circumferenceM);
  if (d > 0.5 * circumferenceM) d -= circumferenceM;
  return d;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Returns true if circumferential position `absSM` lies inside (or within the mullion margin of)
 * a transparent O'Neill Option B glass window strip (`ends === 'caps' && bands >= 2`).
 * Handles both even (`bands: 6`) and odd (`bands: 3`) band counts cleanly via `windowBandPairCount`.
 */
export function isReefJellyfishInOneillWindow(ring: RingSpec, absSM: number): boolean {
  const pairs = windowBandPairCount(ring);
  if (pairs <= 0) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const sNorm = floorMod(absSM, C) / C;
  const margin = ONEILL_WINDOW_MARGIN_FRAC / pairs;
  return (
    isOneillWindowStrip(ring, sNorm) ||
    isOneillWindowStrip(ring, floorMod(sNorm - margin, 1)) ||
    isOneillWindowStrip(ring, floorMod(sNorm + margin, 1))
  );
}

/**
 * Evaluates static world-level skip reason before any bathymetry sampling or GPU buffer work.
 * Note: moon-jellyfish remain active day AND night (shimmering pale lavender-ivory by day and
 * cyan-violet bioluminescent at dusk/night).
 */
export function reefJellyfishStaticSkipReason(
  ring: RingSpec,
  enabled: boolean,
): ReefJellyfishSkipReason {
  if (!enabled) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const generatorId = ring.generator ?? '';
  if (ARID_BIOME_GENERATORS.has(generatorId)) return 'arid-biome';
  if (ring.oceanFraction <= 0.005) return 'no-shallows';
  return 'none';
}

export interface ReefJellyfishRecord {
  /** Absolute circumferential coordinate (m). */
  absS: number;
  /** Cross-ring coordinate (m). */
  u: number;
  /** Subsurface drift elevation (m, negative: strictly -3.05..-0.45 m below sea level). */
  subHM: number;
  /** Gentle horizontal current drift span (m, 2.0..5.0 m). */
  driftSpanM: number;
  /** Bell & filament visual size (m, 0.75..1.45 m). */
  bellSizeM: number;
  /** Normalized pulsation phase [0, 1). */
  phase: number;
  /** Calm WCAG 2.3.1 bell pulsation frequency (Hz, 0.18..0.32). */
  pulseFreqHz: number;
  /** Current drift azimuth angle (rad). */
  driftAngleRad: number;
  /** Opalescent tint variant [0, 1) (lavender-ivory vs cyan-violet hue bias). */
  variant: number;
}

const MAX_CACHED_JELLYFISH = REEF_JELLYFISH_MAX_INSTANCES * 2;

export interface ReefJellyfishScratch {
  /** Preallocated packed instance buffer (`MAX_INSTANCES * 12` floats). */
  readonly packed: Float32Array;
  /** Preallocated cached jellyfish records for warm-frame 0-probe packing. */
  readonly records: ReefJellyfishRecord[];
  /** Number of valid cached jellyfish records. */
  recordCount: number;
  /** Last ring/world fingerprint for cache invalidation. */
  cacheKey: string;
  /** Last cached camera cell indices. */
  cacheCellS: number;
  cacheCellU: number;
  /** Last cached camera surface height (m) for warm-frame 0-probe AGL checks. */
  cacheCamGroundKey: string;
  cacheCamGroundS: number;
  cacheCamGroundU: number;
  cacheCamGroundH: number;
  cacheCamGroundValid: boolean;
  /** Whether the local shallow-lagoon cell window cache is valid. */
  cacheValid: boolean;
  /** Preallocated index arrays for zero-alloc distance selection. */
  readonly sortIdx: Int32Array;
  readonly sortDistSq: Float32Array;
}

export function createReefJellyfishScratch(): ReefJellyfishScratch {
  const records: ReefJellyfishRecord[] = new Array(MAX_CACHED_JELLYFISH);
  for (let i = 0; i < MAX_CACHED_JELLYFISH; i++) {
    records[i] = {
      absS: 0,
      u: 0,
      subHM: -1.4,
      driftSpanM: 3.0,
      bellSizeM: 1.05,
      phase: 0,
      pulseFreqHz: 0.24,
      driftAngleRad: 0,
      variant: 0,
    };
  }
  return {
    packed: new Float32Array(REEF_JELLYFISH_MAX_INSTANCES * REEF_JELLYFISH_INSTANCE_FLOATS),
    records,
    recordCount: 0,
    cacheKey: '',
    cacheCellS: Number.NaN,
    cacheCellU: Number.NaN,
    cacheCamGroundKey: '',
    cacheCamGroundS: Number.NaN,
    cacheCamGroundU: Number.NaN,
    cacheCamGroundH: 0,
    cacheCamGroundValid: false,
    cacheValid: false,
    sortIdx: new Int32Array(MAX_CACHED_JELLYFISH),
    sortDistSq: new Float32Array(MAX_CACHED_JELLYFISH),
  };
}

export interface PackReefJellyfishResult {
  visibleCount: number;
  cacheHit: boolean;
  skipReason: ReefJellyfishSkipReason;
}

function ringCacheKey(ring: RingSpec): string {
  return [
    ring.seed.toString(),
    ring.circumferenceM,
    ring.widthM,
    ring.ends ?? '',
    ring.bands ?? 0,
    ring.generator ?? '',
    ring.condition ?? '',
  ].join('|');
}

/**
 * Resolves camera AGL (metres above local sea/ground level) with a warm-frame `0`-probe cache
 * (re-probing only when camera moves `> 6 m` horizontally or ring changes).
 */
export function resolveReefJellyfishAglM(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camHM: number,
  scratch: ReefJellyfishScratch,
  heightSampler: ReefJellyfishHeightSampler = defaultReefJellyfishHeightSampler,
): number {
  const key = ringCacheKey(ring);
  const circumferenceM = ring.circumferenceM;
  let needsGroundProbe = !scratch.cacheCamGroundValid || scratch.cacheCamGroundKey !== key;
  if (!needsGroundProbe && Number.isFinite(circumferenceM) && circumferenceM > 0) {
    const ds = wrapDeltaS(scratch.cacheCamGroundS, camAbsS, circumferenceM);
    const du = camU - scratch.cacheCamGroundU;
    if (ds * ds + du * du > 36) {
      needsGroundProbe = true;
    }
  }
  if (needsGroundProbe) {
    const rawH = heightSampler(ring, camAbsS, camU);
    scratch.cacheCamGroundKey = key;
    scratch.cacheCamGroundH = Number.isFinite(rawH) ? Math.max(0, rawH) : 0;
    scratch.cacheCamGroundS = camAbsS;
    scratch.cacheCamGroundU = camU;
    scratch.cacheCamGroundValid = true;
  }
  return camHM - scratch.cacheCamGroundH;
}

/**
 * Probes shallow clear turquoise lagoons & reef coves (`-14.0 m <= h <= -1.2 m`) in the concentric
 * outward wrap-safe `32 m` local cell window, caches moon-jellyfish bloom records, and packs up
 * to `cap` visible instances into `scratch.packed` with zero per-frame allocations.
 */
export function packReefJellyfishInto(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camHM: number,
  quality: 'low' | 'high',
  enabled: boolean,
  scratch: ReefJellyfishScratch,
  heightSampler: ReefJellyfishHeightSampler = defaultReefJellyfishHeightSampler,
): PackReefJellyfishResult {
  const staticSkip = reefJellyfishStaticSkipReason(ring, enabled);
  if (staticSkip !== 'none') {
    return { visibleCount: 0, cacheHit: false, skipReason: staticSkip };
  }

  const aglM = resolveReefJellyfishAglM(ring, camAbsS, camU, camHM, scratch, heightSampler);
  if (!Number.isFinite(aglM) || aglM > REEF_JELLYFISH_MAX_AGL_M) {
    return { visibleCount: 0, cacheHit: true, skipReason: 'high-altitude' };
  }

  const circumferenceM = ring.circumferenceM;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return { visibleCount: 0, cacheHit: false, skipReason: 'no-shallows' };
  }

  const cellsAround = Math.max(1, Math.round(circumferenceM / REEF_JELLYFISH_CELL_M));
  const actualCellS = circumferenceM / cellsAround;
  const wrappedCamS = floorMod(camAbsS, circumferenceM);
  const camCellS = Math.floor(wrappedCamS / actualCellS);
  const camCellU = Math.floor(camU / REEF_JELLYFISH_CELL_M);
  const key = ringCacheKey(ring);

  const cacheHit =
    scratch.cacheValid &&
    scratch.cacheKey === key &&
    scratch.cacheCellS === camCellS &&
    scratch.cacheCellU === camCellU;

  if (!cacheHit) {
    scratch.cacheKey = key;
    scratch.cacheCellS = camCellS;
    scratch.cacheCellU = camCellU;
    scratch.cacheValid = true;
    scratch.recordCount = 0;

    const halfWidthM = ring.widthM * 0.5;
    const uLimit = Math.max(0, halfWidthM - 40);
    const probeStep = 8.0;
    const genId = ring.generator ?? 'ring-v1';
    const isLagoonRich = LAGOON_RICH_GENERATORS.has(genId) || genId === '';
    const spawnThreshold = isLagoonRich ? 0.68 : 0.52;
    const maxPerBloom = isLagoonRich ? 4 : 3;
    const windowPairs = windowBandPairCount(ring);

    const wasmScan = beginReefJellyfishColdScanWasm(
      scratch,
      camCellS,
      camCellU,
      cellsAround,
      actualCellS,
      circumferenceM,
      uLimit,
      spawnThreshold,
      maxPerBloom,
      windowPairs,
      ring.seed,
    );
    if (wasmScan) {
      let accCount = 0;
      let projectedRecords = 0;
      for (let k = 0; k < wasmScan.candCount && projectedRecords < MAX_CACHED_JELLYFISH; k++) {
        const bloomS = wasmScan.candBloomS[k] as number;
        const bloomU = wasmScan.candBloomU[k] as number;
        const hC = heightSampler(ring, bloomS, bloomU);
        if (
          !Number.isFinite(hC) ||
          hC < REEF_JELLYFISH_MIN_SEAFLOOR_H_M ||
          hC > REEF_JELLYFISH_MAX_SEAFLOOR_H_M
        ) {
          continue;
        }
        const hSP = heightSampler(ring, floorMod(bloomS + probeStep, circumferenceM), bloomU);
        const hSM = heightSampler(ring, floorMod(bloomS - probeStep, circumferenceM), bloomU);
        const hUP = heightSampler(ring, bloomS, bloomU + probeStep);
        const hUM = heightSampler(ring, bloomS, bloomU - probeStep);
        let waterNeighbors = 0;
        if (Number.isFinite(hSP) && hSP <= -0.8) waterNeighbors++;
        if (Number.isFinite(hSM) && hSM <= -0.8) waterNeighbors++;
        if (Number.isFinite(hUP) && hUP <= -0.8) waterNeighbors++;
        if (Number.isFinite(hUM) && hUM <= -0.8) waterNeighbors++;
        if (waterNeighbors < 3) continue;

        wasmScan.accCandIndex[accCount] = k;
        wasmScan.accHC[accCount] = hC;
        accCount++;
        projectedRecords += wasmScan.candChildCount[k] as number;
      }
      wasmScan.commit(accCount);
    } else {
      const seedBig = (BigInt.asUintN(64, ring.seed) * 0x632be59bd9b4e019n) & MASK64;

      const r = REEF_JELLYFISH_CELL_RADIUS;
      for (
        let ringDist = 0;
        ringDist <= r && scratch.recordCount < MAX_CACHED_JELLYFISH;
        ringDist++
      ) {
        for (
          let dcu = -ringDist;
          dcu <= ringDist && scratch.recordCount < MAX_CACHED_JELLYFISH;
          dcu++
        ) {
          for (
            let dcs = -ringDist;
            dcs <= ringDist && scratch.recordCount < MAX_CACHED_JELLYFISH;
            dcs++
          ) {
            if (Math.max(Math.abs(dcs), Math.abs(dcu)) !== ringDist) continue;
            if (dcs * dcs + dcu * dcu > (r + 0.5) * (r + 0.5)) continue;

            const cu = camCellU + dcu;
            const cellCenterU = (cu + 0.5) * REEF_JELLYFISH_CELL_M;
            if (Math.abs(cellCenterU) > uLimit) continue;

            const cs = floorMod(camCellS + dcs, cellsAround);
            const cellCenterS = (cs + 0.5) * actualCellS;
            // Exclude O'Neill Option B glass window strips BEFORE probing recessed -8 m glass!
            if (isReefJellyfishInOneillWindow(ring, cellCenterS)) continue;

            const hCell = mix64(
              seedBig ^
                (BigInt(cs) * 0x9e3779b185ebca87n) ^
                (BigInt(cu + 0x400000) * 0xc2b2ae3d27d4eb4fn),
            );
            if (u01(hCell) > spawnThreshold) continue;

            const jS = (u01(mix64(hCell ^ 0x11n)) - 0.5) * actualCellS * 0.62;
            const jU = (u01(mix64(hCell ^ 0x22n)) - 0.5) * REEF_JELLYFISH_CELL_M * 0.62;
            const bloomS = floorMod(cellCenterS + jS, circumferenceM);
            const bloomU = cellCenterU + jU;
            if (Math.abs(bloomU) > uLimit) continue;
            if (isReefJellyfishInOneillWindow(ring, bloomS)) continue;

            const hC = heightSampler(ring, bloomS, bloomU);
            if (
              !Number.isFinite(hC) ||
              hC < REEF_JELLYFISH_MIN_SEAFLOOR_H_M ||
              hC > REEF_JELLYFISH_MAX_SEAFLOOR_H_M
            ) {
              continue;
            }

            // Verify surrounding shallow lagoon water so blooms stay inside clear coves/reefs.
            const hSP = heightSampler(ring, floorMod(bloomS + probeStep, circumferenceM), bloomU);
            const hSM = heightSampler(ring, floorMod(bloomS - probeStep, circumferenceM), bloomU);
            const hUP = heightSampler(ring, bloomS, bloomU + probeStep);
            const hUM = heightSampler(ring, bloomS, bloomU - probeStep);
            let waterNeighbors = 0;
            if (Number.isFinite(hSP) && hSP <= -0.8) waterNeighbors++;
            if (Number.isFinite(hSM) && hSM <= -0.8) waterNeighbors++;
            if (Number.isFinite(hUP) && hUP <= -0.8) waterNeighbors++;
            if (Number.isFinite(hUM) && hUM <= -0.8) waterNeighbors++;
            if (waterNeighbors < 3) continue;

            const bloomDriftAngle = u01(mix64(hCell ^ 0x33n)) * Math.PI * 2;
            const bloomCount = 2 + Math.floor(u01(mix64(hCell ^ 0x44n)) * (maxPerBloom - 1));
            const maxSafeDepth = Math.min(3.05, Math.max(0.45, Math.abs(hC) - 0.5));

            for (let b = 0; b < bloomCount && scratch.recordCount < MAX_CACHED_JELLYFISH; b++) {
              const hB = mix64(hCell ^ (BigInt(b + 1) * 0x94d049bb133111ebn));
              const offS = (u01(mix64(hB ^ 0x01n)) - 0.5) * 14.0;
              const offU = (u01(mix64(hB ^ 0x02n)) - 0.5) * 14.0;
              const jellyS = floorMod(bloomS + offS, circumferenceM);
              const jellyU = bloomU + offU;
              if (Math.abs(jellyU) > uLimit) continue;

              const driftSpan = 2.0 + u01(mix64(hB ^ 0x03n)) * 3.0; // 2..5 m gentle current drift
              // Strictly exclude Option B glass window strips at anchor AND ±driftSpanM.
              if (
                isReefJellyfishInOneillWindow(ring, jellyS) ||
                isReefJellyfishInOneillWindow(ring, floorMod(jellyS + driftSpan, circumferenceM)) ||
                isReefJellyfishInOneillWindow(ring, floorMod(jellyS - driftSpan, circumferenceM))
              ) {
                continue;
              }

              // Subsurface depth strictly 0.45..3.05 m below surface (+-0.14 m bob -> 0.3..3.2 m)
              const depthBelowSurface = 0.45 + u01(mix64(hB ^ 0x04n)) * (maxSafeDepth - 0.45);

              const rec = scratch.records[scratch.recordCount++];
              if (!rec) break;
              rec.absS = jellyS;
              rec.u = jellyU;
              rec.subHM = -depthBelowSurface;
              rec.driftSpanM = driftSpan;
              rec.bellSizeM = 0.78 + u01(mix64(hB ^ 0x05n)) * 0.68;
              rec.phase = u01(mix64(hB ^ 0x06n));
              rec.pulseFreqHz =
                REEF_JELLYFISH_MIN_PULSE_HZ +
                u01(mix64(hB ^ 0x07n)) *
                  (REEF_JELLYFISH_MAX_PULSE_HZ - REEF_JELLYFISH_MIN_PULSE_HZ);
              rec.driftAngleRad = bloomDriftAngle + (u01(mix64(hB ^ 0x08n)) - 0.5) * 0.55;
              rec.variant = u01(mix64(hB ^ 0x09n));
            }
          }
        }
      }
      markReefJellyfishScratchUpdated(scratch);
    }
  }

  if (scratch.recordCount === 0) {
    return { visibleCount: 0, cacheHit, skipReason: 'no-shallows' };
  }

  const maxR = REEF_JELLYFISH_MAX_RADIUS_M;
  const cap = REEF_JELLYFISH_CAPS[quality];
  const wasmVisible = packReefJellyfishWasm(scratch, camAbsS, camU, circumferenceM, maxR, cap);
  if (wasmVisible >= 0) {
    return {
      visibleCount: wasmVisible,
      cacheHit,
      skipReason: wasmVisible === 0 ? 'no-shallows' : 'none',
    };
  }

  const maxRSq = maxR * maxR;
  let candidateCount = 0;

  for (let i = 0; i < scratch.recordCount; i++) {
    const rec = scratch.records[i];
    if (!rec) continue;
    const ds = wrapDeltaS(camAbsS, rec.absS, circumferenceM);
    const du = rec.u - camU;
    const dSq = ds * ds + du * du;
    if (dSq > maxRSq) continue;
    scratch.sortIdx[candidateCount] = i;
    scratch.sortDistSq[candidateCount] = dSq;
    candidateCount++;
  }

  if (candidateCount === 0) {
    return { visibleCount: 0, cacheHit, skipReason: 'no-shallows' };
  }

  const visibleCount = Math.min(candidateCount, cap);

  if (candidateCount > cap) {
    for (let i = 0; i < visibleCount; i++) {
      let best = i;
      let bestD = scratch.sortDistSq[i] ?? Number.POSITIVE_INFINITY;
      for (let j = i + 1; j < candidateCount; j++) {
        const d = scratch.sortDistSq[j] ?? Number.POSITIVE_INFINITY;
        if (d < bestD) {
          bestD = d;
          best = j;
        }
      }
      if (best !== i) {
        const ti = scratch.sortIdx[i] ?? 0;
        scratch.sortIdx[i] = scratch.sortIdx[best] ?? 0;
        scratch.sortIdx[best] = ti;
        const td = scratch.sortDistSq[i] ?? 0;
        scratch.sortDistSq[i] = bestD;
        scratch.sortDistSq[best] = td;
      }
    }
  }

  const packed = scratch.packed;
  for (let i = 0; i < visibleCount; i++) {
    const idx = scratch.sortIdx[i] ?? 0;
    const rec = scratch.records[idx];
    if (!rec) continue;
    const ds = wrapDeltaS(camAbsS, rec.absS, circumferenceM);
    const du = rec.u - camU;
    const dist = Math.sqrt(scratch.sortDistSq[i] ?? ds * ds + du * du);
    const nearFade = smoothstep(2.0, 7.0, dist);
    const farFade = 1.0 - smoothstep(maxR * 0.65, maxR, dist);
    const distFade = nearFade * farFade;

    const base = i * REEF_JELLYFISH_INSTANCE_FLOATS;
    // vec4 posDrift: ds, du, subHM, driftSpanM
    packed[base] = ds;
    packed[base + 1] = du;
    packed[base + 2] = rec.subHM;
    packed[base + 3] = rec.driftSpanM;
    // vec4 bellPulse: bellSizeM, phase, pulseFreqHz, driftAngleRad
    packed[base + 4] = rec.bellSizeM;
    packed[base + 5] = rec.phase;
    packed[base + 6] = rec.pulseFreqHz;
    packed[base + 7] = rec.driftAngleRad;
    // vec4 style: variant, distFade, unused, unused
    packed[base + 8] = rec.variant;
    packed[base + 9] = distFade;
    packed[base + 10] = 0;
    packed[base + 11] = 0;
  }

  return { visibleCount, cacheHit, skipReason: 'none' };
}
