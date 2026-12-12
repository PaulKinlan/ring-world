// Deterministic nocturnal bioluminescent shoreline & shallow-reef phosphorescence placement
// (`?flags=sea-phosphor`, order 309 = PASS_ORDER.atmosphere + 9).
// Wrap-safe 48 m coastal shelf grid (`~480 m` radius) with warm-frame `0`-probe cache, zero
// per-frame heap allocations, local shoreline-tangent alignment, steep-free coastal shelf check
// (`-14 m <= h <= +2.5 m`), strict O'Neill Option B glass window-strip exclusion (`bands >= 2`,
// even, odd, and defaulted `oneill-banded-v1`), and strict `0`-draw skips in bright daylight
// (`sunElev >= 0.08 rad`), airless, wrecked, high-altitude (`> 1400 m`), or non-shoreline terrain.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { BoundedCellCache } from '../frame/cell-cache.ts';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

/** Feature flag gating nocturnal bioluminescent shoreline & shallow-reef phosphorescence. */
export const SEA_PHOSPHOR_FLAG = 'sea-phosphor';

/** Pass order (309): right after meadow-fireflies (308), right before clouds (310). */
export const SEA_PHOSPHOR_PASS_ORDER = PASS_ORDER.atmosphere + 9;

/** Maximum concurrent instanced bioluminescent ribbons/blooms in 1 single draw call. */
export const SEA_PHOSPHOR_MAX_INSTANCES = 160;

/** Quality-tier instance caps (`low` / `medium` / `high`). */
export const SEA_PHOSPHOR_CAPS = {
  low: 72,
  medium: 120,
  high: SEA_PHOSPHOR_MAX_INSTANCES,
} as const;

/** Packed f32 elements per instance (3 × vec4<f32> = 48 B). */
export const SEA_PHOSPHOR_INSTANCE_FLOATS = 12;

/** Packed byte stride per instance. */
export const SEA_PHOSPHOR_INSTANCE_BYTES = SEA_PHOSPHOR_INSTANCE_FLOATS * 4;

/** Wrap-safe coastal shelf probe cell size (metres). */
export const SEA_PHOSPHOR_CELL_M = 48;

/** Half-width of local cell window around camera (`±10` cells = `~480 m` radius). */
export const SEA_PHOSPHOR_CELL_RADIUS = 10;

/** Maximum horizontal radius from camera for visible shoreline phosphorescence (metres). */
export const SEA_PHOSPHOR_MAX_RADIUS_M = 480;

/** Shallow coastal shoreline & reef shelf signed elevation band (metres relative to sea level). */
export const SEA_PHOSPHOR_MIN_BED_M = -14.0;
export const SEA_PHOSPHOR_MAX_BED_M = 2.5;

/** Maximum local bed/shore slope magnitude (rise/run) accepted for steep-free coastal shelf. */
export const SEA_PHOSPHOR_MAX_SLOPE = 0.65;

/** Maximum solar elevation (radians) above which bright daylight fast-skips with 0 draws. */
export const SEA_PHOSPHOR_MAX_SUN_ELEV_RAD = 0.08;

/** Camera altitude ceiling (metres) above which pass fast-skips with 0 draws. */
export const SEA_PHOSPHOR_MAX_ALT_M = 1400;

/** Minimum atmosphere density below which pass fast-skips with 0 draws (airless worlds). */
export const SEA_PHOSPHOR_MIN_AIR_DENSITY = 0.02;

/** Fixed simulation timestamp (s) used when `prefers-reduced-motion` is active. */
export const SEA_PHOSPHOR_FROZEN_TIME_S = 24.6;

/** WCAG-calm hue-preserving HDR ceiling (`<= 0.42`) for nocturnal shoreline bioluminescence. */
export const SEA_PHOSPHOR_HDR_CAP = 0.42;

/** Extra mullion margin on O'Neill Option B window strips (fraction of circumferential period). */
const ONEILL_WINDOW_MARGIN_FRAC = 0.015;

/** Default land/window band-pair count on capped `oneill-banded-v1` rings when `bands` is omitted. */
const DEFAULT_ONEILL_BAND_PAIRS = 3;

export type SeaPhosphorSkipReason =
  | 'none'
  | 'inactive'
  | 'airless'
  | 'wrecked'
  | 'daylight'
  | 'high-altitude'
  | 'no-shoreline';

export interface SeaPhosphorPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastCacheHit: boolean;
  lastNightGain: number;
  lastSkippedReason: SeaPhosphorSkipReason;
  lastBindGroupRebuilds: number;
  lastUsedF16: boolean;
  lastUploadedBytes: number;
}

/** Injectable signed bathymetry/elevation sampler `(ring, absS, u) -> signedHeightM`. */
export type SeaPhosphorHeightSampler = (ring: RingSpec, absS: number, u: number) => number;

/** Default signed bathymetry sampler delegating to `@arcward/render`'s `syntheticHeightRaw`. */
export function defaultSeaPhosphorHeightSampler(ring: RingSpec, absS: number, u: number): number {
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

function normaliseGenerator(generator: string | undefined): string {
  return typeof generator === 'string' ? generator.trim().toLowerCase() : '';
}

/**
 * Resolves the effective O'Neill Option B land/window band-pair count for shoreline placement:
 * - Open rings (`ends !== 'caps'`) -> `0`
 * - Explicit finite `bands <= 1` (Option A solid cylinder) -> `0`
 * - Explicit finite `bands >= 2` -> `windowBandPairCount(ring)` (even `6 -> 3`, odd `3 -> 3`)
 * - Omitted or non-finite `bands` on `ends === 'caps'` + `oneill-banded-v1` -> `3` (`3L+3W`)
 */
export function seaPhosphorOneillBandPairCount(ring: RingSpec): number {
  if (ring.ends !== 'caps') return 0;
  const explicit = windowBandPairCount(ring);
  if (explicit > 0) return explicit;
  const rawBands = ring.bands;
  if (typeof rawBands === 'number' && Number.isFinite(rawBands)) {
    return 0;
  }
  return normaliseGenerator(ring.generator) === 'oneill-banded-v1' ? DEFAULT_ONEILL_BAND_PAIRS : 0;
}

/**
 * Returns true if circumferential position `absSM` lies inside (or within the mullion margin of)
 * a transparent O'Neill Option B glass window strip (`ends === 'caps' && bands >= 2`, or defaulted
 * capped `oneill-banded-v1`).
 */
export function isSeaPhosphorInOneillWindow(ring: RingSpec, absSM: number): boolean {
  const pairCount = seaPhosphorOneillBandPairCount(ring);
  if (pairCount <= 0) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(absSM)) return false;
  const effectiveRing = windowBandPairCount(ring) > 0 ? ring : { ...ring, bands: pairCount * 2 };
  const sNorm = floorMod(absSM, C) / C;
  const margin = ONEILL_WINDOW_MARGIN_FRAC / pairCount;
  return (
    isOneillWindowStrip(effectiveRing, sNorm) ||
    isOneillWindowStrip(effectiveRing, floorMod(sNorm - margin, 1)) ||
    isOneillWindowStrip(effectiveRing, floorMod(sNorm + margin, 1))
  );
}

/**
 * Multi-tile-safe helper checking whether a `RingPos` position `(ts0, s)` lies inside an O'Neill
 * Option B glass window strip.
 */
export function isSeaPhosphorPosInOneillWindow(
  ring: RingSpec,
  pos: Pick<RingPos, 'ts0' | 's'>,
): boolean {
  const safeTs0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const safeS = Number.isFinite(pos.s) ? pos.s : 0;
  return isSeaPhosphorInOneillWindow(ring, safeTs0 * TILE_BASE_M + safeS);
}

/**
 * Computes nocturnal bioluminescence intensity in `[0, 1]` from solar elevation (radians) and
 * sun visibility `[0, 1]`. Strictly `0` in bright daylight (`sunElevRad >= 0.08 && sunVisible > 0.05`),
 * ramping smoothly through dusk (`0.08 -> -0.06 rad`) to full luminous glow under twilight,
 * night, eclipse, and archlight.
 */
export function computePhosphorNightGain(sunElevRad: number, sunVisible: number): number {
  if (!Number.isFinite(sunElevRad) || !Number.isFinite(sunVisible)) return 0;
  const vis = clamp01(sunVisible);
  if (vis <= 0.05) {
    // Eclipsed / ring-shadowed night sky: full bioluminescent visibility.
    return 1.0;
  }
  if (sunElevRad >= SEA_PHOSPHOR_MAX_SUN_ELEV_RAD) {
    return 0;
  }
  // Smooth ramp as sun drops from +0.08 rad (golden dusk) through horizon to -0.06 rad (night).
  const twilightRamp = 1.0 - smoothstep(-0.06, SEA_PHOSPHOR_MAX_SUN_ELEV_RAD, sunElevRad);
  const eclipseLift = (1.0 - vis) * 0.45;
  return clamp01(twilightRamp + eclipseLift * (1.0 - twilightRamp));
}

/**
 * Fast-skip gate evaluated before any GPU buffer writes or render-pass setup.
 */
export function seaPhosphorSkipReason(
  ring: RingSpec,
  camH: number,
  sunElevRad: number,
  sunVisible: number,
  enabled: boolean,
): SeaPhosphorSkipReason {
  if (!enabled) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const airDensity = ring.atmosphere?.density;
  if (!Number.isFinite(airDensity) || (airDensity ?? 0) <= SEA_PHOSPHOR_MIN_AIR_DENSITY) {
    return 'airless';
  }
  if (!Number.isFinite(camH) || camH > SEA_PHOSPHOR_MAX_ALT_M) return 'high-altitude';
  const oceanFrac = ring.oceanFraction;
  if (!Number.isFinite(oceanFrac) || oceanFrac <= 0.005) return 'no-shoreline';
  if (computePhosphorNightGain(sunElevRad, sunVisible) <= 0.001) return 'daylight';
  return 'none';
}

interface CachedPhosphorAnchor {
  absS: number;
  u: number;
  /** Surface elevation just above sea level (metres) to avoid z-fighting with water. */
  h: number;
  /** Length along local shoreline tangent (metres). */
  lengthM: number;
  /** Width perpendicular to shoreline (metres). */
  widthM: number;
  /** Shoreline tangent direction `(cosTheta, sinTheta)` in local `(s, u)` plane. */
  tangS: number;
  tangU: number;
  /** Deterministic phase `[0, 1)`. */
  phase: number;
  /** `0` = shoreline surf-line ribbon (`h in [-4.5, +2.5]`), `1` = shallow-reef tidal bloom (`h in [-14, -3]`). */
  kind: number;
  /** Color/intensity tint `[0, 1]` (cyan-electric blue -> aquamarine-teal). */
  hueTint: number;
  /** Shelf depth weight `(0, 1]` peaking cleanly along the breaking shoreline & shallow reef. */
  shelfWeight: number;
}

export interface PackSeaPhosphorResult {
  visibleCount: number;
  cacheHit: boolean;
}

export interface SeaPhosphorScratch {
  readonly packed: Float32Array;
  readonly anchors: CachedPhosphorAnchor[];
  readonly cellMap: BoundedCellCache<readonly CachedPhosphorAnchor[]>;
  readonly result: PackSeaPhosphorResult;
  anchorCount: number;
  cacheValid: boolean;
  cacheRingSeed: bigint;
  cacheCircumferenceM: number;
  cacheHalfWidthM: number;
  cacheEnds: string;
  cacheBands: number;
  cacheCellS: number;
  cacheCellU: number;
  cacheSampler: SeaPhosphorHeightSampler | null;
  cacheMaxInstances: number;
}

export function createSeaPhosphorScratch(): SeaPhosphorScratch {
  const anchors: CachedPhosphorAnchor[] = [];
  for (let i = 0; i < SEA_PHOSPHOR_MAX_INSTANCES; i++) {
    anchors.push({
      absS: 0,
      u: 0,
      h: 0.1,
      lengthM: 28,
      widthM: 12,
      tangS: 1,
      tangU: 0,
      phase: 0,
      kind: 0,
      hueTint: 0.5,
      shelfWeight: 1,
    });
  }
  return {
    packed: new Float32Array(SEA_PHOSPHOR_MAX_INSTANCES * SEA_PHOSPHOR_INSTANCE_FLOATS),
    anchors,
    cellMap: new BoundedCellCache<readonly CachedPhosphorAnchor[]>(),
    result: { visibleCount: 0, cacheHit: false },
    anchorCount: 0,
    cacheValid: false,
    cacheRingSeed: 0n,
    cacheCircumferenceM: 0,
    cacheHalfWidthM: 0,
    cacheEnds: '',
    cacheBands: 0,
    cacheCellS: 0,
    cacheCellU: 0,
    cacheSampler: null,
    cacheMaxInstances: 0,
  };
}

function rebuildPhosphorCache(
  ring: RingSpec,
  camCellS: number,
  camCellU: number,
  totalCellsS: number,
  halfWidthM: number,
  maxInstances: number,
  heightSampler: SeaPhosphorHeightSampler,
  scratch: SeaPhosphorScratch,
): void {
  const C = ring.circumferenceM;
  const seedKey = BigInt.asUintN(64, ring.seed) ^ 0x5ea9_05f0_b101_0077n;
  const maxU = Math.max(0, halfWidthM - SEA_PHOSPHOR_CELL_M * 0.75);
  const probeStepM = 12.0;
  const ends = ring.ends ?? '';
  const bands = seaPhosphorOneillBandPairCount(ring);

  scratch.cellMap.ensureScope(
    ring,
    ring.seed,
    C,
    halfWidthM,
    ends,
    bands,
    '',
    heightSampler,
    SEA_PHOSPHOR_CELL_M,
    0,
    0,
    camCellS,
    camCellU,
    totalCellsS,
  );

  const evaluateCell = (
    cellS: number,
    cellU: number,
    centerS: number,
    centerU: number,
  ): readonly CachedPhosphorAnchor[] | null => {
    if (isSeaPhosphorInOneillWindow(ring, centerS)) return null;

    const baseHash = mix64(
      seedKey ^
        (BigInt(cellS) * 0x9e3779b185ebca87n) ^
        (BigInt.asUintN(64, BigInt(cellU)) * 0xc2b2ae3d27d4eb4fn),
    );

    const hCenter = heightSampler(ring, centerS, centerU);
    if (
      !Number.isFinite(hCenter) ||
      hCenter < SEA_PHOSPHOR_MIN_BED_M ||
      hCenter > SEA_PHOSPHOR_MAX_BED_M
    ) {
      return null;
    }

    // Compute local bathymetric gradient to reject steep cliffs and orient ribbons parallel to shore.
    const hSp = heightSampler(ring, floorMod(centerS + probeStepM, C), centerU);
    const hSm = heightSampler(ring, floorMod(centerS - probeStepM, C), centerU);
    const hUp = heightSampler(ring, centerS, centerU + probeStepM);
    const hUm = heightSampler(ring, centerS, centerU - probeStepM);
    if (
      !Number.isFinite(hSp) ||
      !Number.isFinite(hSm) ||
      !Number.isFinite(hUp) ||
      !Number.isFinite(hUm)
    ) {
      return null;
    }
    const gradS = (hSp - hSm) / (2 * probeStepM);
    const gradU = (hUp - hUm) / (2 * probeStepM);
    const slope = Math.hypot(gradS, gradU);
    if (slope > SEA_PHOSPHOR_MAX_SLOPE) return null;

    // Tangent runs perpendicular to shore gradient; fall back to deterministic angle on flat shoals.
    let tangS: number;
    let tangU: number;
    if (slope > 0.012) {
      tangS = -gradU / slope;
      tangU = gradS / slope;
    } else {
      const fallbackAngle = u01(mix64(baseHash ^ 0x1111n)) * Math.PI * 2;
      tangS = Math.cos(fallbackAngle);
      tangU = Math.sin(fallbackAngle);
    }

    // Shallow shoreline surf-line (`h >= -4.2 m`) spawns 1–2 overlapping wave ribbons;
    // deeper shallow reef shelf (`-14 m..-4.2 m`) spawns 1 broad tidal bloom.
    const isSurfZone = hCenter >= -4.2;
    const slotCount = isSurfZone ? 2 : 1;
    let cellAnchors: CachedPhosphorAnchor[] | null = null;

    for (let slot = 0; slot < slotCount; slot++) {
      const sh = mix64(baseHash ^ (BigInt(slot + 1) * 0x2545f4914f6cdd1dn));
      const sh2 = mix64(sh ^ 0x94d049bb133111ebn);
      const sh3 = mix64(sh2 ^ 0xbf58476d1ce4e5b9n);

      // Deterministic sparsity so coastline ribbons form natural organic arcs, not uniform grids.
      if (slot === 1 && u01(sh) > 0.62) continue;

      const jitterS = (u01(sh) - 0.5) * SEA_PHOSPHOR_CELL_M * 0.72;
      const jitterU = (u01(sh2) - 0.5) * SEA_PHOSPHOR_CELL_M * 0.72;
      const absS = floorMod(centerS + jitterS, C);
      const u = centerU + jitterU;
      if (Math.abs(u) > maxU) continue;
      if (isSeaPhosphorInOneillWindow(ring, absS)) continue;

      const hPatch = slot === 0 ? hCenter : heightSampler(ring, absS, u);
      if (
        !Number.isFinite(hPatch) ||
        hPatch < SEA_PHOSPHOR_MIN_BED_M ||
        hPatch > SEA_PHOSPHOR_MAX_BED_M
      ) {
        continue;
      }

      const kind = hPatch >= -3.8 ? 0 : 1;
      // Peak weight right along breaking surf (-2.5..+0.8 m) with softer falloff across shallow shelf.
      const shallowPeak = 1.0 - smoothstep(0.5, SEA_PHOSPHOR_MAX_BED_M, hPatch) * 0.45;
      const deepFade = smoothstep(SEA_PHOSPHOR_MIN_BED_M, -4.0, hPatch);
      const shoreFade = 1.0 - smoothstep(0.8, SEA_PHOSPHOR_MAX_BED_M, hPatch);
      const shelfWeight = clamp01(Math.max(0.28, shallowPeak * deepFade * shoreFade));

      const rLen = u01(sh3);
      const rWid = u01(mix64(sh3 ^ 0x7777n));
      const lengthM = kind === 0 ? 22 + rLen * 24 : 20 + rLen * 18;
      const widthM = kind === 0 ? 7.5 + rWid * 6.5 : 14 + rWid * 12;

      // Keep surface lift slightly above sea level (and above positive wet-sand splash up to +2.5 m).
      const waterHoverH = Math.max(0.12, hPatch + 0.14);

      const entry: CachedPhosphorAnchor = {
        absS,
        u,
        h: waterHoverH,
        lengthM,
        widthM,
        tangS,
        tangU,
        phase: u01(mix64(sh2 ^ 0x3333n)),
        kind,
        hueTint: u01(mix64(sh ^ 0x5555n)),
        shelfWeight,
      };
      if (cellAnchors === null) cellAnchors = [entry];
      else cellAnchors.push(entry);
    }
    return cellAnchors;
  };

  let count = 0;

  // Deterministic outward spiral / Manhattan rings so nearest shoreline cells always fill first.
  for (let ringDist = 0; ringDist <= SEA_PHOSPHOR_CELL_RADIUS && count < maxInstances; ringDist++) {
    for (let duCell = -ringDist; duCell <= ringDist && count < maxInstances; duCell++) {
      for (let dsCell = -ringDist; dsCell <= ringDist && count < maxInstances; dsCell++) {
        if (Math.max(Math.abs(dsCell), Math.abs(duCell)) !== ringDist) continue;

        const cellS = floorMod(camCellS + dsCell, totalCellsS);
        const cellU = camCellU + duCell;

        const centerU = (cellU + 0.5) * SEA_PHOSPHOR_CELL_M;
        if (Math.abs(centerU) > maxU) continue;

        const key = scratch.cellMap.keyFor(cellS, cellU, totalCellsS);
        let cellAnchors = key !== null ? scratch.cellMap.get(key) : undefined;
        if (cellAnchors === undefined) {
          const centerS = floorMod((cellS + 0.5) * SEA_PHOSPHOR_CELL_M, C);
          cellAnchors = evaluateCell(cellS, cellU, centerS, centerU);
          if (key !== null) scratch.cellMap.set(key, cellAnchors);
        }
        if (cellAnchors === null) continue;

        for (let k = 0; k < cellAnchors.length && count < maxInstances; k++) {
          const src = cellAnchors[k];
          const dst = scratch.anchors[count];
          if (!src || !dst) break;
          dst.absS = src.absS;
          dst.u = src.u;
          dst.h = src.h;
          dst.lengthM = src.lengthM;
          dst.widthM = src.widthM;
          dst.tangS = src.tangS;
          dst.tangU = src.tangU;
          dst.phase = src.phase;
          dst.kind = src.kind;
          dst.hueTint = src.hueTint;
          dst.shelfWeight = src.shelfWeight;
          count++;
        }
      }
    }
  }

  scratch.anchorCount = count;
  scratch.cacheValid = true;
  scratch.cacheRingSeed = ring.seed;
  scratch.cacheCircumferenceM = C;
  scratch.cacheHalfWidthM = halfWidthM;
  scratch.cacheEnds = ring.ends ?? '';
  scratch.cacheBands = seaPhosphorOneillBandPairCount(ring);
  scratch.cacheCellS = camCellS;
  scratch.cacheCellU = camCellU;
  scratch.cacheSampler = heightSampler;
  scratch.cacheMaxInstances = maxInstances;
}

/**
 * Packs visible nocturnal bioluminescent shoreline & shallow-reef instances into `scratch.packed`
 * with zero per-frame heap allocations (`0` height probes on warm frames).
 *
 * Instance layout (3 × vec4<f32> = 48 B):
 * - `v0 = [dsM, duM, hM, lengthM]`
 * - `v1 = [tangS, tangU, widthM, phase]`
 * - `v2 = [kind, hueTint, shelfWeight, distFade]`
 */
export function packSeaPhosphorInto(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camH: number,
  maxInstances: number,
  heightSampler: SeaPhosphorHeightSampler,
  scratch: SeaPhosphorScratch,
): PackSeaPhosphorResult {
  const C = ring.circumferenceM;
  const widthM = ring.widthM;
  if (
    !Number.isFinite(C) ||
    C <= 0 ||
    !Number.isFinite(widthM) ||
    widthM <= 0 ||
    !Number.isFinite(camAbsS) ||
    !Number.isFinite(camU)
  ) {
    scratch.result.visibleCount = 0;
    scratch.result.cacheHit = false;
    return scratch.result;
  }

  const totalCellsS = Math.max(1, Math.floor(C / SEA_PHOSPHOR_CELL_M));
  const wrappedCamS = floorMod(camAbsS, C);
  const camCellS = floorMod(Math.floor(wrappedCamS / SEA_PHOSPHOR_CELL_M), totalCellsS);
  const camCellU = Math.floor(camU / SEA_PHOSPHOR_CELL_M);
  const cappedMax = Math.max(
    0,
    Math.min(
      SEA_PHOSPHOR_MAX_INSTANCES,
      Math.floor(Number.isFinite(maxInstances) ? maxInstances : 0),
    ),
  );
  const halfWidthM = widthM * 0.5;
  const ends = ring.ends ?? '';
  const bands = seaPhosphorOneillBandPairCount(ring);
  const safeCamH = Number.isFinite(camH) ? camH : 0;

  const cacheHit =
    scratch.cacheValid &&
    scratch.cacheRingSeed === ring.seed &&
    scratch.cacheCircumferenceM === C &&
    scratch.cacheHalfWidthM === halfWidthM &&
    scratch.cacheEnds === ends &&
    scratch.cacheBands === bands &&
    scratch.cacheCellS === camCellS &&
    scratch.cacheCellU === camCellU &&
    scratch.cacheSampler === heightSampler &&
    scratch.cacheMaxInstances === cappedMax;

  if (!cacheHit) {
    rebuildPhosphorCache(
      ring,
      camCellS,
      camCellU,
      totalCellsS,
      halfWidthM,
      cappedMax,
      heightSampler,
      scratch,
    );
  }

  const out = scratch.packed;
  const maxR2 = SEA_PHOSPHOR_MAX_RADIUS_M * SEA_PHOSPHOR_MAX_RADIUS_M;
  // Subtle altitude-aware lift prevents reversed-Z depth quantization flicker when viewed from high altitude.
  const altLift = Math.min(0.45, Math.max(0, safeCamH - 30) * 0.0005);

  let visible = 0;
  for (let i = 0; i < scratch.anchorCount && visible < cappedMax; i++) {
    const a = scratch.anchors[i];
    if (!a) break;

    const ds = wrapDeltaS(wrappedCamS, a.absS, C);
    const du = a.u - camU;
    const d2 = ds * ds + du * du;
    if (d2 > maxR2) continue;

    const dist = Math.sqrt(d2);
    const distFade =
      1.0 - smoothstep(SEA_PHOSPHOR_MAX_RADIUS_M * 0.62, SEA_PHOSPHOR_MAX_RADIUS_M, dist);
    if (distFade <= 0.005) continue;

    const base = visible * SEA_PHOSPHOR_INSTANCE_FLOATS;
    out[base + 0] = ds;
    out[base + 1] = du;
    out[base + 2] = a.h + altLift;
    out[base + 3] = a.lengthM;

    out[base + 4] = a.tangS;
    out[base + 5] = a.tangU;
    out[base + 6] = a.widthM;
    out[base + 7] = a.phase;

    out[base + 8] = a.kind;
    out[base + 9] = a.hueTint;
    out[base + 10] = a.shelfWeight;
    out[base + 11] = distFade;

    visible++;
  }

  scratch.result.visibleCount = visible;
  scratch.result.cacheHit = cacheHit;
  return scratch.result;
}
