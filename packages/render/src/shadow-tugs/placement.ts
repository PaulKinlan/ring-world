// Deterministic wrap-safe placement & zero-allocation packing for Arcward Orbital
// Shade-Square Station-Keeping Attitude-Thruster Tugs & Solar-Sail Arrays
// (`?flags=shadow-tugs`, order 418 = PASS_ORDER.clouds + 108).
//
// Invariants:
// - Salted `mixHashU32` PRNG (full 24-bit per-attribute mixing, 0 pseudo-random calls).
// - Wrap-safe toroidal ring coordinates via `absS`, `floorMod`, and `wrapDeltaS` across `s = 0 / C`.
// - Warm-frame `0`-scan cell cache + pre-allocated `scratch.result` (`0` heap allocations/frame).
// - O'Neill cylinder ceiling guard (`<= 0.72 * R`) and Option B glass window-strip exclusion
//   for both even (`bands = 6`) and odd (`bands = 3`) strip layouts.
// - WCAG 2.3.1 slow attitude-thruster pulse (`<= 0.35 Hz`), calm HDR cap (`<= 0.42`), and exact
//   `0`-byte `reducedMotion` uniform/instance freeze.
import { absS, floorMod, PASS_ORDER, type RingPos, type RingSpec } from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';

/** Feature flag gating orbital shade-square station-keeping attitude tugs (`?flags=shadow-tugs`). */
export const SHADOW_TUGS_FLAG = 'shadow-tugs';

/** Unused pass order (`418`): after `flycycle-escort-lights` (`417`), well before `PASS_ORDER.resolve` (`800`). */
export const SHADOW_TUGS_PASS_ORDER = PASS_ORDER.clouds + 108;

/** Quality-tier maximum concurrent spacecraft tugs rendered in 1 draw call (`18` verts each). */
export const SHADOW_TUGS_MAX_COUNT = 64;
export const SHADOW_TUGS_LOW_MAX_COUNT = 24;

/** 3 × vec4<f32> per tug instance (`48` B). */
export const SHADOW_TUGS_INSTANCE_FLOATS = 12;
export const SHADOW_TUGS_INSTANCE_BYTES = SHADOW_TUGS_INSTANCE_FLOATS * 4;
export const SHADOW_TUGS_STORAGE_BYTES = SHADOW_TUGS_MAX_COUNT * SHADOW_TUGS_INSTANCE_BYTES;

/** 3 × vec4<f32> uniform block (`48` B). */
export const SHADOW_TUGS_UNIFORM_FLOATS = 12;
export const SHADOW_TUGS_UNIFORM_BYTES = SHADOW_TUGS_UNIFORM_FLOATS * 4;

/** WCAG 2.3.1 slow attitude-thruster pulse ceiling (Hz, well below 3 Hz threshold). */
export const SHADOW_TUGS_MAX_PULSE_HZ = 0.35;
export const SHADOW_TUGS_MIN_PULSE_HZ = 0.16;

/** WCAG-calm additive/emissive HDR luminance cap per channel. */
export const SHADOW_TUGS_HDR_CAP = 0.42;

/** Frozen simulation time (s) when `reducedMotion` is enabled. */
export const SHADOW_TUGS_REDUCED_MOTION_TIME_S = 14.0;

/** Strict orbital patrol ceiling fraction on closed O'Neill cylinders (`<= 0.72 * R`). */
export const SHADOW_TUGS_CYLINDER_CEILING_FRAC = 0.72;

/** Horizon grid spacing & scan window around camera (`±5` cells = `±14 km` patrol corridor). */
export const SHADOW_TUGS_CELL_M = 2800;
export const SHADOW_TUGS_GRID_RADIUS = 5;
export const SHADOW_TUGS_MIN_DIST_M = 450;
export const SHADOW_TUGS_MAX_DIST_M = 16_000;

const TWO_PI = Math.PI * 2;
const TIME_WRAP_S = 3600;
const ONEILL_MARGIN_FRAC = 0.015;

export type ShadowTugsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'wrecked'
  | 'zero-viewport'
  | 'out-of-range';

export interface ShadowTugsViewInput {
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
}

export interface ShadowTugAnchor {
  worldS: number;
  worldU: number;
  altM: number;
  scaleM: number;
  headingRad: number;
  rollBias: number;
  phaseRad: number;
  freqHz: number;
  sailCant: number;
  thrustBias: number;
  variant: number;
}

export interface ShadowTugsPackResult {
  skip: boolean;
  reason: ShadowTugsSkipReason;
  tugCount: number;
  cacheHit: boolean;
  scannedCells: number;
  ceilingAltM: number;
}

export interface ShadowTugsScratch {
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
  readonly anchors: ShadowTugAnchor[];
  readonly tugDist2: Float64Array;
  readonly result: ShadowTugsPackResult;
  cacheValid: boolean;
  cacheSeedLo: number;
  cacheCircM: number;
  cacheWidthM: number;
  cacheEnds: string;
  cacheBands: number;
  cacheCellS: number;
  cacheCellU: number;
  cacheMaxCount: number;
  anchorCount: number;
  cacheCeilingAltM: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

function hashU32(a: number, b: number, c: number): number {
  let h =
    (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ Math.imul(c | 0, 0xc2b2ae3d)) >>>
    0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function mixHashU32(h: number, salt: number): number {
  let x = Math.imul((h ^ salt) >>> 0, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

function hashUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

function ringSeedLow32(ring: RingSpec): number {
  const s = ring.seed;
  if (typeof s === 'bigint') return Number(s & 0xffffffffn) >>> 0;
  if (typeof s === 'number' && Number.isFinite(s)) return Math.trunc(s) >>> 0;
  return 0x3b9aca07;
}

function wrapDeltaS(targetS: number, originS: number, circM: number): number {
  let d = floorMod(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d;
}

/** Computes station-keeping altitude bounds `[minAltM, maxAltM]` safe for open & closed habitats. */
export function shadowTugsAltBoundsM(ring: RingSpec): {
  readonly minAltM: number;
  readonly maxAltM: number;
} {
  const R = Math.max(1000, ring.radiusM);
  if (isCappedCylinder(ring)) {
    const maxAltM = R * SHADOW_TUGS_CYLINDER_CEILING_FRAC;
    const minAltM = Math.max(260, R * 0.34);
    return { minAltM: Math.min(minAltM, maxAltM * 0.8), maxAltM };
  }
  const minAltM = clamp(R * 0.14, 480, 3800);
  const maxAltM = clamp(R * 0.44, Math.max(minAltM + 260, 1400), 8200);
  return { minAltM, maxAltM };
}

/**
 * Excludes O'Neill Option B glass window strips (`bands >= 2`, both even `6` and odd `3`
 * layouts), checking both tug center and horizontal solar-sail wingspan so tugs patrol over
 * opaque Land Strips and leave glass cavities clear.
 */
export function isShadowTugsInOneillWindow(ring: RingSpec, absSM: number, halfSpanM = 0): boolean {
  const pairs = windowBandPairCount(ring);
  if (pairs <= 0) return false;
  const circM = ring.circumferenceM;
  if (!Number.isFinite(circM) || circM <= 0) return false;

  const sNorm = floorMod(absSM, circM) / circM;
  const padNorm = clamp(Math.abs(halfSpanM) / circM, 0, 0.25) + ONEILL_MARGIN_FRAC / pairs;
  return (
    isOneillWindowStrip(ring, sNorm) ||
    isOneillWindowStrip(ring, floorMod(sNorm - padNorm, 1)) ||
    isOneillWindowStrip(ring, floorMod(sNorm + padNorm, 1))
  );
}

/** Allocates reusable zero-allocation packing buffers for `ShadowTugsPass`. */
export function createShadowTugsScratch(): ShadowTugsScratch {
  const anchors: ShadowTugAnchor[] = [];
  for (let i = 0; i < SHADOW_TUGS_MAX_COUNT; i++) {
    anchors.push({
      worldS: 0,
      worldU: 0,
      altM: 1200,
      scaleM: 42,
      headingRad: 0,
      rollBias: 0,
      phaseRad: 0,
      freqHz: 0.24,
      sailCant: 0.2,
      thrustBias: 0.75,
      variant: 0.5,
    });
  }
  return {
    uniforms: new Float32Array(SHADOW_TUGS_UNIFORM_FLOATS),
    instances: new Float32Array(SHADOW_TUGS_MAX_COUNT * SHADOW_TUGS_INSTANCE_FLOATS),
    anchors,
    tugDist2: new Float64Array(SHADOW_TUGS_MAX_COUNT),
    result: {
      skip: true,
      reason: 'uninitialized',
      tugCount: 0,
      cacheHit: false,
      scannedCells: 0,
      ceilingAltM: 0,
    },
    cacheValid: false,
    cacheSeedLo: 0,
    cacheCircM: 0,
    cacheWidthM: 0,
    cacheEnds: '',
    cacheBands: 0,
    cacheCellS: 0,
    cacheCellU: 0,
    cacheMaxCount: 0,
    anchorCount: 0,
    cacheCeilingAltM: 0,
  };
}

function populateShadowTugAnchors(
  scratch: ShadowTugsScratch,
  ring: RingSpec,
  camS: number,
  camU: number,
  maxCount: number,
  cellM: number,
  minDist2: number,
  maxDist2: number,
  camCellS: number,
  camCellU: number,
  cellsAround: number,
): number {
  const circM = ring.circumferenceM;
  const capped = isCappedCylinder(ring);
  const seedLo = ringSeedLow32(ring);
  const { minAltM, maxAltM } = shadowTugsAltBoundsM(ring);
  const altSpanM = Math.max(80, maxAltM - minAltM);
  const halfWidthLimit = Math.max(cellM * 0.5, ring.widthM * 0.5 - (capped ? cellM * 0.35 : 400));

  const ringBoost = ring.ringClass === 'great' ? 0.14 : 0.0;
  const spawnThreshold = clamp(0.46 - ringBoost, 0.24, 0.56);

  let count = 0;
  let scannedCells = 0;

  for (let shell = 0; shell <= SHADOW_TUGS_GRID_RADIUS; shell++) {
    for (let duIdx = -shell; duIdx <= shell; duIdx++) {
      for (let dsIdx = -shell; dsIdx <= shell; dsIdx++) {
        if (Math.max(Math.abs(dsIdx), Math.abs(duIdx)) !== shell) continue;
        scannedCells++;

        const gS = floorMod(camCellS + dsIdx, cellsAround);
        const gU = camCellU + duIdx;

        const h0 = hashU32(gS, gU, seedLo ^ 0x53484457);
        const prob = hashUnit(h0);
        if (prob < spawnThreshold) continue;

        const h1 = hashU32(gS + 19, gU ^ 0x2468ace1, seedLo ^ 0x7f4a7c15);
        const h2 = hashU32(gS ^ 0x55aa33cc, gU - 29, seedLo ^ 0x9e3779b1);

        const jitterS = (hashUnit(mixHashU32(h1, 101)) - 0.5) * 0.72 * cellM;
        const jitterU = (hashUnit(mixHashU32(h1, 211)) - 0.5) * 0.72 * cellM;

        const worldS = floorMod((gS + 0.5) * cellM + jitterS, circM);
        const worldU = (gU + 0.5) * cellM + jitterU;
        if (Math.abs(worldU) > halfWidthLimit) continue;

        const ds = wrapDeltaS(worldS, camS, circM);
        const du = worldU - camU;
        const dist2 = ds * ds + du * du;
        if (dist2 < minDist2 || dist2 > maxDist2) continue;

        const scaleU = hashUnit(mixHashU32(h2, 307));
        const scaleM = capped ? 18 + scaleU * 18 : 34 + scaleU * 34;

        // O'Neill Option B glass strip guard (center & sail span stay cleanly over Land Strips).
        if (isShadowTugsInOneillWindow(ring, worldS, scaleM * 2.4)) {
          continue;
        }

        const altU = hashUnit(mixHashU32(h2, 409));
        const altM = minAltM + altU * altSpanM;
        const headingRad = (hashUnit(mixHashU32(h0, 503)) - 0.5) * 0.42;
        const rollBias = (hashUnit(mixHashU32(h1, 607)) - 0.5) * 2.0;
        const phaseRad = hashUnit(mixHashU32(h0, 709)) * TWO_PI;
        const freqHz =
          SHADOW_TUGS_MIN_PULSE_HZ +
          hashUnit(mixHashU32(h2, 809)) * (0.33 - SHADOW_TUGS_MIN_PULSE_HZ);
        const sailCant = (hashUnit(mixHashU32(h1, 907)) - 0.5) * 0.7;
        const thrustBias = 0.55 + hashUnit(mixHashU32(h0, 1009)) * 0.45;
        const variant = hashUnit(mixHashU32(h2, 1103));

        let slot = count;
        if (count < maxCount) {
          count++;
        } else {
          let worstIdx = -1;
          let worstD2 = dist2;
          for (let i = 0; i < maxCount; i++) {
            const d2i = scratch.tugDist2[i] ?? 0;
            if (d2i > worstD2) {
              worstD2 = d2i;
              worstIdx = i;
            }
          }
          if (worstIdx < 0) continue;
          slot = worstIdx;
        }

        const anchor = scratch.anchors[slot];
        if (!anchor) continue;
        anchor.worldS = worldS;
        anchor.worldU = worldU;
        anchor.altM = altM;
        anchor.scaleM = scaleM;
        anchor.headingRad = headingRad;
        anchor.rollBias = rollBias;
        anchor.phaseRad = phaseRad;
        anchor.freqHz = freqHz;
        anchor.sailCant = sailCant;
        anchor.thrustBias = thrustBias;
        anchor.variant = variant;
        scratch.tugDist2[slot] = dist2;
      }
    }
  }

  scratch.anchorCount = count;
  scratch.cacheCeilingAltM = maxAltM;
  return scannedCells;
}

/**
 * Packs active Shadow-Square Station-Keeping Attitude Tugs into `scratch.uniforms` and
 * `scratch.instances` cleanly with zero heap allocations.
 */
export function packShadowTugsInto(
  scratch: ShadowTugsScratch,
  ring: RingSpec,
  view: ShadowTugsViewInput | Readonly<RingPos>,
  timeS: number,
  drawW: number,
  drawH: number,
  active: boolean,
  reducedMotion: boolean,
  quality: 'low' | 'high',
  out: ShadowTugsPackResult = scratch.result,
): ShadowTugsPackResult {
  if (!active) {
    out.skip = true;
    out.reason = 'inactive';
    out.tugCount = 0;
    out.cacheHit = false;
    out.scannedCells = 0;
    out.ceilingAltM = 0;
    return out;
  }

  if (ring.condition === 'wrecked') {
    out.skip = true;
    out.reason = 'wrecked';
    out.tugCount = 0;
    out.cacheHit = false;
    out.scannedCells = 0;
    out.ceilingAltM = 0;
    return out;
  }

  if (!Number.isFinite(drawW) || !Number.isFinite(drawH) || drawW < 1 || drawH < 1) {
    out.skip = true;
    out.reason = 'zero-viewport';
    out.tugCount = 0;
    out.cacheHit = false;
    out.scannedCells = 0;
    out.ceilingAltM = 0;
    return out;
  }

  const circM = ring.circumferenceM;
  if (!Number.isFinite(circM) || circM <= 0) {
    out.skip = true;
    out.reason = 'out-of-range';
    out.tugCount = 0;
    out.cacheHit = false;
    out.scannedCells = 0;
    out.ceilingAltM = 0;
    return out;
  }

  const capped = isCappedCylinder(ring);
  const rawCamS = absS({
    ts0: Number.isFinite(view.ts0) ? view.ts0 : 0,
    s: Number.isFinite(view.s) ? view.s : 0,
    u: Number.isFinite(view.u) ? view.u : 0,
    h: Number.isFinite(view.h) ? view.h : 0,
  });
  const camS = floorMod(rawCamS, circM);
  const camU = Number.isFinite(view.u) ? view.u : 0;

  const maxCount = quality === 'low' ? SHADOW_TUGS_LOW_MAX_COUNT : SHADOW_TUGS_MAX_COUNT;
  const cellM = capped ? clamp(circM / 20, 480, 1400) : SHADOW_TUGS_CELL_M;
  const cellsAround = Math.max(4, Math.floor(circM / cellM));
  const minDistM = capped ? Math.max(180, ring.radiusM * 0.08) : SHADOW_TUGS_MIN_DIST_M;
  const maxDistM = capped ? Math.min(8200, circM * 0.42) : SHADOW_TUGS_MAX_DIST_M;
  const minDist2 = minDistM * minDistM;
  const maxDist2 = maxDistM * maxDistM;

  const camCellS = floorMod(Math.floor(camS / cellM), cellsAround);
  const camCellU = Math.floor(camU / cellM);
  const seedLo = ringSeedLow32(ring);
  const ends = ring.ends ?? '';
  const bands = ring.bands ?? 0;

  const cacheHit =
    scratch.cacheValid &&
    scratch.cacheSeedLo === seedLo &&
    scratch.cacheCircM === circM &&
    scratch.cacheWidthM === ring.widthM &&
    scratch.cacheEnds === ends &&
    scratch.cacheBands === bands &&
    scratch.cacheCellS === camCellS &&
    scratch.cacheCellU === camCellU &&
    scratch.cacheMaxCount === maxCount;

  let scannedCells = 0;
  if (!cacheHit) {
    scannedCells = populateShadowTugAnchors(
      scratch,
      ring,
      camS,
      camU,
      maxCount,
      cellM,
      minDist2,
      maxDist2,
      camCellS,
      camCellU,
      cellsAround,
    );
    scratch.cacheValid = true;
    scratch.cacheSeedLo = seedLo;
    scratch.cacheCircM = circM;
    scratch.cacheWidthM = ring.widthM;
    scratch.cacheEnds = ends;
    scratch.cacheBands = bands;
    scratch.cacheCellS = camCellS;
    scratch.cacheCellU = camCellU;
    scratch.cacheMaxCount = maxCount;
  }

  if (scratch.anchorCount <= 0) {
    out.skip = true;
    out.reason = 'out-of-range';
    out.tugCount = 0;
    out.cacheHit = cacheHit;
    out.scannedCells = scannedCells;
    out.ceilingAltM = scratch.cacheCeilingAltM;
    return out;
  }

  const safeTimeS = Number.isFinite(timeS) ? floorMod(timeS, TIME_WRAP_S) : 0;
  const animT = reducedMotion ? SHADOW_TUGS_REDUCED_MOTION_TIME_S : safeTimeS;

  const sunR = clamp(ring.star?.colorRGB?.[0] ?? 1.0, 0.25, 2.0);
  const sunG = clamp(ring.star?.colorRGB?.[1] ?? 0.94, 0.25, 2.0);
  const sunB = clamp(ring.star?.colorRGB?.[2] ?? 0.84, 0.2, 2.0);

  // Uniform block (3 × vec4<f32>)
  scratch.uniforms[0] = animT;
  scratch.uniforms[1] = SHADOW_TUGS_HDR_CAP;
  scratch.uniforms[2] = SHADOW_TUGS_MAX_PULSE_HZ;
  scratch.uniforms[3] = scratch.cacheCeilingAltM;

  scratch.uniforms[4] = minDistM;
  scratch.uniforms[5] = maxDistM;
  scratch.uniforms[6] = reducedMotion ? 1.0 : 0.0;
  scratch.uniforms[7] = 1.0;

  scratch.uniforms[8] = sunR;
  scratch.uniforms[9] = sunG;
  scratch.uniforms[10] = sunB;
  scratch.uniforms[11] = 0;

  let packed = 0;
  for (let i = 0; i < scratch.anchorCount && packed < maxCount; i++) {
    const a = scratch.anchors[i];
    if (!a) break;
    const ds = wrapDeltaS(a.worldS, camS, circM);
    const du = a.worldU - camU;
    const dist = Math.hypot(ds, du);
    const nearFade = smoothstep(minDistM * 0.7, minDistM * 1.35, dist);
    const farFade = 1.0 - smoothstep(maxDistM * 0.72, maxDistM, dist);
    const distFade = nearFade * farFade;
    if (distFade <= 0.01) continue;

    const base = packed * SHADOW_TUGS_INSTANCE_FLOATS;
    scratch.instances[base + 0] = ds;
    scratch.instances[base + 1] = du;
    scratch.instances[base + 2] = a.altM;
    scratch.instances[base + 3] = a.scaleM;

    scratch.instances[base + 4] = a.headingRad;
    scratch.instances[base + 5] = a.rollBias;
    scratch.instances[base + 6] = a.phaseRad;
    scratch.instances[base + 7] = a.freqHz;

    scratch.instances[base + 8] = a.sailCant;
    scratch.instances[base + 9] = a.thrustBias;
    scratch.instances[base + 10] = a.variant;
    scratch.instances[base + 11] = distFade;

    packed++;
  }

  out.skip = packed <= 0;
  out.reason = packed <= 0 ? 'out-of-range' : 'ok';
  out.tugCount = packed;
  out.cacheHit = cacheHit;
  out.scannedCells = scannedCells;
  out.ceilingAltM = scratch.cacheCeilingAltM;
  return out;
}
