// Parametric O'Neill cylinder end-cap geometry, reference presets (32 km Continuous/Banded, 50 km Deep, 500 km Topopolis),
// and shared analytic end-cap WGSL shading for SkyPass & HifiSkyPass (#2219 Option A, #4855).
import {
  CIRC_QUANTUM_M,
  CYLINDER_CIRC_QUANTUM_M,
  type CylinderLightSource,
  DEFAULT_RING_ENDS,
  floorMod,
  type RingEnds,
  type RingSpec,
} from '@arcward/core';
import { type CylinderDayClock, cylinderDayClock, cylinderSourcesFor } from '@arcward/ringspec';
import type { SkyCameraSetup } from './geometry.ts';

export { type CylinderDayClock, cylinderDayClock };

/** Feature flag enabling the O'Neill cylinder Option A renderer & switcher (`?flags=oneill-cylinder`). */
export const ONEILL_CYLINDER_FLAG = 'oneill-cylinder';

/** Negative sentinel packed into `sky.shell.x` (`wallOverR`) to signal closed end-cap discs (`-(1 + bandPairs)`). */
export const SKY_ENDCAP_SENTINEL = -1;

const TWO_PI = 2 * Math.PI;
const INV_TWO_PI = 1 / TWO_PI;
const EARTH_G_MPS2 = 9.80665;
const MAX_WINDOW_BAND_PAIRS = 12;
const DEFAULT_BANDED_PAIR_COUNT = 3;

function isBandedOneillGenerator(gen: unknown): boolean {
  return typeof gen === 'string' && gen.trim().toLowerCase() === 'oneill-banded-v1';
}

/** Returns `'caps'` when `ring` declares closed cylinder end caps, else `'rim'`. */
export function ringEndsOf(
  ring: Pick<RingSpec, 'ends'> | { readonly ends?: unknown } | null | undefined,
): RingEnds {
  return ring?.ends === 'caps' ? 'caps' : DEFAULT_RING_ENDS;
}

/** True when `ring` uses closed O'Neill cylinder end caps (`ends === 'caps'`). */
export function isCappedCylinder(
  ring: Pick<RingSpec, 'ends'> | { readonly ends?: unknown } | null | undefined,
): boolean {
  return ringEndsOf(ring) === 'caps';
}

/**
 * Returns the number of alternating `(land + window)` strip pairs around a closed cylinder (`0` for
 * open rings or Option A continuous land `bands <= 1`).
 * Matches `packages/core/src/ring-spec.ts:126` (`bands = 6` -> 3 land + 3 window strips, 60° each)
 * while also accepting odd pair counts (`>= 3`) cleanly.
 */
export function windowBandPairCount(
  ring:
    | Pick<RingSpec, 'ends' | 'bands'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (!isCappedCylinder(ring)) return 0;
  const raw = ring && 'bands' in ring ? ring.bands : undefined;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    const gen = ring && 'generator' in ring ? ring.generator : undefined;
    return isBandedOneillGenerator(gen) ? DEFAULT_BANDED_PAIR_COUNT : 0;
  }
  const n = Math.floor(raw);
  if (n < 2) return 0;
  const pairs = n % 2 === 0 ? n / 2 : n;
  return Math.min(MAX_WINDOW_BAND_PAIRS, Math.max(1, pairs));
}

/** Encodes `sky.shell.x` (`wallOverR`) for closed cylinders: `-1` for Option A, `-(1 + pairs)` for Option B. */
export function encodeOneillWallSentinel(
  ring:
    | Pick<RingSpec, 'ends' | 'bands'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  return -(1 + windowBandPairCount(ring));
}

/**
 * Pure float64 Option B strip-phase predicate matching `oneill-banded-v1` & WGSL bit-for-bit:
 * `p = (fract(sNorm) * pairs) % 1` -> `p < 0.5` Land (`false`), `p >= 0.5` Window (`true`).
 */
export function isOneillWindowStrip(
  ring:
    | Pick<RingSpec, 'ends' | 'bands'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
  sNorm: number,
): boolean {
  const pairs = windowBandPairCount(ring);
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const f = floorMod(sNorm, 1);
  const p = floorMod(f * pairs, 1);
  return p >= 0.5;
}

export type OneillCylinderPresetId =
  | 'closed-cylinder'
  | 'banded-cylinder'
  | 'deep-cylinder'
  | 'topopolis';

export type OneillCylinderPresetAliasId =
  | OneillCylinderPresetId
  | 'island-three'
  | 'island-three-banded'
  | 'rama';

export interface OneillCylinderPreset {
  readonly id: OneillCylinderPresetId;
  readonly label: string;
  readonly summary: string;
  readonly radiusM: number;
  readonly widthM: number;
  readonly circumferenceM: number;
  readonly gravityG: number;
  readonly ends: 'caps';
  readonly bands: 1 | 6;
  readonly generator: 'oneill-habitat-v1' | 'oneill-banded-v1' | 'topopolis-v1';
  /**
   * Physical light sources for this preset at the given day clock and strip count (decision
   * 2026-12-11-cylinder-light-scenario-sources): sun through windows where there are window
   * strips, otherwise one axial lamp sized to this preset's radius.
   */
  readonly lightSources: (clock: CylinderDayClock, bands: number) => readonly CylinderLightSource[];
}

function quantiseCylinderCircumferenceM(radiusM: number): number {
  const raw = TWO_PI * radiusM;
  return Math.max(
    CYLINDER_CIRC_QUANTUM_M,
    Math.round(raw / CYLINDER_CIRC_QUANTUM_M) * CYLINDER_CIRC_QUANTUM_M,
  );
}

const CLOSED_CYLINDER_RADIUS_M = 3_200;
const DEEP_CYLINDER_RADIUS_M = 8_000;
const TOPOPOLIS_RADIUS_M = 88_658;

const CLOSED_CYLINDER_PRESET: OneillCylinderPreset = {
  id: 'closed-cylinder',
  label: 'Closed Cylinder',
  summary: '6.4 km diameter × 32 km long, 1 g spin, continuous land & closed end caps',
  radiusM: CLOSED_CYLINDER_RADIUS_M,
  widthM: 32_000,
  circumferenceM: quantiseCylinderCircumferenceM(CLOSED_CYLINDER_RADIUS_M), // 20,480 m = 5 × 4,096 m
  gravityG: 1,
  ends: 'caps',
  bands: 1,
  generator: 'oneill-habitat-v1',
  lightSources: (clock, bands) => cylinderSourcesFor(CLOSED_CYLINDER_RADIUS_M, clock, bands),
};

const BANDED_CYLINDER_PRESET: OneillCylinderPreset = {
  id: 'banded-cylinder',
  label: 'Banded Cylinder',
  summary: '6.4 km diameter × 32 km long, 3 land + 3 window strips with 45° external solar mirrors',
  radiusM: CLOSED_CYLINDER_RADIUS_M,
  widthM: 32_000,
  circumferenceM: quantiseCylinderCircumferenceM(CLOSED_CYLINDER_RADIUS_M), // 20,480 m = 5 × 4,096 m
  gravityG: 1,
  ends: 'caps',
  bands: 6,
  generator: 'oneill-banded-v1',
  lightSources: (clock, bands) => cylinderSourcesFor(CLOSED_CYLINDER_RADIUS_M, clock, bands),
};

const DEEP_CYLINDER_PRESET: OneillCylinderPreset = {
  id: 'deep-cylinder',
  label: 'Deep Cylinder',
  summary: '16 km diameter × 50 km long, 1 g spin, deep enclosed habitat with end caps',
  radiusM: DEEP_CYLINDER_RADIUS_M,
  widthM: 50_000,
  circumferenceM: quantiseCylinderCircumferenceM(DEEP_CYLINDER_RADIUS_M), // 49,152 m = 12 × 4,096 m
  gravityG: 1,
  ends: 'caps',
  bands: 1,
  generator: 'oneill-habitat-v1',
  // The three axial light strips act as one line source of their combined power.
  lightSources: (clock, bands) => cylinderSourcesFor(DEEP_CYLINDER_RADIUS_M, clock, bands),
};

const TOPOPOLIS_PRESET: OneillCylinderPreset = {
  id: 'topopolis',
  label: 'Topopolis',
  summary:
    '177 km diameter, a 500 km section, 0.86 g, four meandering rivers and mountain end barriers',
  radiusM: TOPOPOLIS_RADIUS_M,
  widthM: 500_000,
  circumferenceM: quantiseCylinderCircumferenceM(TOPOPOLIS_RADIUS_M), // 557,056 m = 136 × 4,096 m
  gravityG: 0.86,
  ends: 'caps',
  bands: 1,
  generator: 'topopolis-v1',
  // The central light rod is one line source.
  lightSources: (clock, bands) => cylinderSourcesFor(TOPOPOLIS_RADIUS_M, clock, bands),
};

/**
 * Reference closed O'Neill cylinder presets (`docs/design/36-oneill-cylinders.md`, #4855).
 * Legacy keys stay defined as non-enumerable own aliases so old links keep working without
 * duplicating enumerated presets.
 */
const rawOneillPresets: Record<string, OneillCylinderPreset> = {
  'closed-cylinder': CLOSED_CYLINDER_PRESET,
  'banded-cylinder': BANDED_CYLINDER_PRESET,
  'deep-cylinder': DEEP_CYLINDER_PRESET,
  topopolis: TOPOPOLIS_PRESET,
};

Object.defineProperties(rawOneillPresets, {
  'island-three': { value: CLOSED_CYLINDER_PRESET },
  'island-three-banded': { value: BANDED_CYLINDER_PRESET },
  rama: { value: DEEP_CYLINDER_PRESET },
});

export const ONEILL_CYLINDER_PRESETS: Readonly<
  Record<OneillCylinderPresetAliasId, OneillCylinderPreset>
> = Object.freeze(rawOneillPresets as Record<OneillCylinderPresetAliasId, OneillCylinderPreset>);

export interface BuildOneillCylinderOptions {
  /**
   * When true, keeps `circumferenceM` at `CIRC_QUANTUM_M` (`262,144 m`) so existing terrain
   * level-12 `tilesAround` stays valid in live `apps/web` before PR 2 lands. Defaults to `false`
   * (exact `CYLINDER_CIRC_QUANTUM_M`-quantised circumference for sky/render tests & PR 2).
   */
  readonly terrainSafeCircumference?: boolean;
  /** Optional override for circumferential strip count (`1` = continuous land, `6` = 3 land + 3 window strips). */
  readonly bands?: number;
}

/**
 * Derives a physically consistent `RingSpec` for an O'Neill cylinder preset (`ends: 'caps'`)
 * from an existing base `RingSpec` (preserving seed, star, atmosphere, and light profile).
 */
export function buildOneillCylinderRingSpec(
  base: RingSpec,
  presetId: OneillCylinderPresetAliasId,
  opts: BuildOneillCylinderOptions = {},
): RingSpec {
  const preset = ONEILL_CYLINDER_PRESETS[presetId];
  const gMps2 = Math.max(0.1, preset.gravityG) * EARTH_G_MPS2;
  const spinMps = Math.sqrt(gMps2 * preset.radiusM);
  const circumferenceM = opts.terrainSafeCircumference ? CIRC_QUANTUM_M : preset.circumferenceM;
  const rotationS = (TWO_PI * preset.radiusM) / Math.max(spinMps, 1e-3);
  const bands =
    typeof opts.bands === 'number' && Number.isFinite(opts.bands) && opts.bands >= 1
      ? Math.floor(opts.bands)
      : preset.bands;
  const generator =
    bands >= 2 && preset.generator === 'oneill-habitat-v1' ? 'oneill-banded-v1' : preset.generator;
  const lightSources = preset.lightSources(cylinderDayClock(base), bands);
  return {
    ...base,
    radiusM: preset.radiusM,
    circumferenceM,
    widthM: preset.widthM,
    rimWallHeightM: 0,
    gravityG: preset.gravityG,
    spinMps,
    rotationS,
    ends: preset.ends,
    bands,
    generator,
    lightSources,
  };
}

export interface EndCapHit {
  /** -1 for the -W/2 end cap, +1 for the +W/2 end cap. */
  readonly sideSign: -1 | 1;
  /** True when hitting the exterior bulkhead face from outside the cylinder (`|u0Norm| > 1`). */
  readonly outer: boolean;
  /** Signed azimuth around the spin axis in (-pi, pi]. */
  readonly phiRad: number;
  /** Normalised position round the cylinder in [0, 1). */
  readonly sNorm: number;
  /** Radial distance from the spin axis in units of R (`0` = central hub, `1` = outer rim). */
  readonly rNorm: number;
  /** Dimensionless distance along the ray in units of R. */
  readonly tRadius: number;
  /** Physical distance from camera to end-cap hit point, metres. */
  readonly distanceM: number;
}

/**
 * Pure float64 mirror of `sky.wgsl` / `hifi-sky.wgsl` analytic end-cap disc intersection
 * (`u = ±W/2`, `r <= R`) for closed O'Neill cylinders (`setup.ends === 'caps'`).
 * Returns `null` for open rings (`ends === 'rim'`) or rays missing both closed discs.
 */
export function intersectEndCaps(
  setup: SkyCameraSetup,
  dx: number,
  dy: number,
  dz: number,
): EndCapHit | null {
  if (
    setup.ends !== 'caps' ||
    !Number.isFinite(dx) ||
    !Number.isFinite(dy) ||
    !Number.isFinite(dz) ||
    !Number.isFinite(setup.rc) ||
    !Number.isFinite(setup.cCyl) ||
    !Number.isFinite(setup.u0Norm) ||
    !Number.isFinite(setup.halfWOverR) ||
    !Number.isFinite(setup.camSNorm) ||
    !Number.isFinite(setup.radiusM) ||
    !(setup.radiusM > 0) ||
    !(setup.halfWOverR > 0) ||
    Math.abs(dy) <= 1e-12
  ) {
    return null;
  }
  const a = dx * dx + dz * dz;
  const b = setup.rc * dz;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  const insideLength = Math.abs(setup.u0Norm) <= 1;
  const sides: readonly (-1 | 1)[] = insideLength ? [dy > 0 ? 1 : -1] : [-1, 1];
  let best: EndCapHit | null = null;

  for (const sideSign of sides) {
    const t = ((sideSign - setup.u0Norm) * setup.halfWOverR) / dy;
    if (!Number.isFinite(t) || t <= 0) continue;
    if (best && t >= best.tRadius) continue;
    // Exact cancellation-free 1 - rq^2 = cCyl + t*(2b - a*t).
    const oneMinusRq2 = setup.cCyl + t * (2 * b - a * t);
    if (!Number.isFinite(oneMinusRq2) || oneMinusRq2 < 0) continue;
    const qx = t * dx;
    const qz = t * dz - setup.rc;
    const rq = Math.hypot(qx, qz);
    if (!Number.isFinite(rq) || rq > 1 + 1e-9) continue;
    const rNorm = Math.min(1, Math.max(0, rq));
    const phiRad = Math.atan2(qx, -qz);
    const sNorm = floorMod(setup.camSNorm + phiRad * INV_TWO_PI, 1);
    const distanceM = t * setup.radiusM;
    if (!Number.isFinite(phiRad) || !Number.isFinite(sNorm) || !Number.isFinite(distanceM)) {
      continue;
    }
    best = {
      sideSign,
      outer: !insideLength,
      phiRad,
      sNorm,
      rNorm,
      tRadius: t,
      distanceM,
    };
  }
  return best;
}

export interface ExternalSolarMirrorHit {
  /** Dimensionless ray distance along `dir` in units of cylinder radius `R`. */
  readonly tRadius: number;
  /** Normalized position along the mirror panel length `[0, 1]` (`0` = hinge at `+W/2`, `1` = outer tip). */
  readonly uPanel: number;
  /** Normalized position across the mirror panel width `[-1, 1]`. */
  readonly vPanel: number;
}

/**
 * Pure float64 mirror of WGSL analytic 45° external solar mirror panel intersection
 * for Option B banded O'Neill cylinders (`bands >= 2`).
 * Hinged along the `+W/2` rim of the hit window strip at 45° outward, reflecting axial sunlight
 * radially inward through the window strip onto the opposite land strip.
 */
export function intersectExternalSolarMirror(
  setup: SkyCameraSetup,
  dx: number,
  dy: number,
  dz: number,
  tRing: number,
  sNorm: number,
  bandPairs: number,
): ExternalSolarMirrorHit | null {
  if (
    setup.ends !== 'caps' ||
    !Number.isFinite(bandPairs) ||
    bandPairs < 1 ||
    !Number.isFinite(tRing) ||
    tRing <= 0 ||
    !Number.isFinite(dx) ||
    !Number.isFinite(dy) ||
    !Number.isFinite(dz) ||
    !Number.isFinite(sNorm)
  ) {
    return null;
  }
  const f = floorMod(sNorm, 1);
  const pairs = Math.floor(bandPairs);
  const stripIdx = Math.floor(f * pairs);
  const sCenter = (stripIdx + 0.75) / pairs;
  const phiCenter = (sCenter - setup.camSNorm) * TWO_PI;
  const winOutX = Math.sin(phiCenter);
  const winOutZ = -Math.cos(phiCenter);
  const winTangX = Math.cos(phiCenter);
  const winTangZ = Math.sin(phiCenter);

  const invSqrt2 = Math.SQRT1_2;
  const nX = -winOutX * invSqrt2;
  const nY = -invSqrt2;
  const nZ = -winOutZ * invSqrt2;
  const denom = dx * nX + dy * nY + dz * nZ;
  if (!Number.isFinite(denom) || denom >= -1e-6) return null;

  const hX = winOutX;
  const hY = setup.halfWOverR;
  const hZ = winOutZ;
  const num = (hX - 0) * nX + (hY - setup.u0OverR) * nY + (hZ - -setup.rc) * nZ;
  const tMirror = num / denom;
  if (!Number.isFinite(tMirror) || tMirror <= tRing) return null;

  const dX = tMirror * dx - hX;
  const dY = setup.u0OverR + tMirror * dy - hY;
  const dZ = -setup.rc + tMirror * dz - hZ;

  const tAlongX = winOutX * invSqrt2;
  const tAlongY = -invSqrt2;
  const tAlongZ = winOutZ * invSqrt2;
  const mirrorLen = Math.max(2 * setup.halfWOverR, 1e-4);
  const along = dX * tAlongX + dY * tAlongY + dZ * tAlongZ;
  const uPanel = along / mirrorLen;
  if (uPanel < 0 || uPanel > 1) return null;

  const halfWidth = Math.max(Math.tan(Math.PI / (2 * pairs)), 0.12) * (1 + 0.55 * uPanel);
  const across = dX * winTangX + dZ * winTangZ;
  const vPanel = across / halfWidth;
  if (Math.abs(vPanel) > 1) return null;

  return { tRadius: tMirror, uPanel, vPanel };
}

/**
 * Shared WGSL end-cap & Option B window-band + 45° solar mirror shading for closed O'Neill
 * cylinders (`ends === 'caps'`), composed into both `SKY_SHADER_WGSL` and `HIFI_SKY_SHADER_WGSL`.
 */
export const SKY_ENDCAP_WGSL = /* wgsl */ `
fn oneillHash2u(p: vec2<u32>) -> u32 {
  var h = p.x * 374761393u + p.y * 668265263u + 1442695041u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  return h ^ (h >> 16u);
}

fn oneillNoise2(p: vec2<f32>) -> f32 {
  let pf = floor(p);
  let i = vec2<i32>(pf);
  let f = p - pf;
  let u = f * f * (3.0 - 2.0 * f);
  let hx0 = bitcast<u32>(i.x) * 374761393u;
  let hx1 = bitcast<u32>(i.x + 1) * 374761393u;
  let hy0 = bitcast<u32>(i.y) * 668265263u + 1442695041u;
  let hy1 = bitcast<u32>(i.y + 1) * 668265263u + 1442695041u;
  var h = vec4<u32>(hx0 + hy0, hx1 + hy0, hx0 + hy1, hx1 + hy1);
  h = (h ^ (h >> vec4<u32>(13u))) * 1274126177u;
  h = h ^ (h >> vec4<u32>(16u));
  let vals = vec4<f32>(h) * 2.3283064365386963e-10;
  let rowMix = mix(vals.xz, vals.yw, vec2<f32>(u.x));
  return mix(rowMix.x, rowMix.y, u.y);
}

fn oneillRingLine(rq: f32, targetR: f32, halfWidth: f32, aa: f32) -> f32 {
  let dist = abs(rq - targetR);
  return 1.0 - smoothstep(halfWidth, halfWidth + aa, dist);
}

// Unit-trig variant avoids redundant cos/sin(phi) and replaces sin(3*phi)/sin(9*phi) with Chebyshev polynomials.
fn shadeOneillEndCapTrig(
  rqIn: f32,
  cp: f32,
  sp: f32,
  capSideSign: f32,
  capOuter: bool,
  tCap: f32,
  pixAng: f32,
  sunVisible: f32,
  skyLight: f32,
  sunDirLocal: vec3<f32>,
  localSunDir: vec3<f32>,
  starCol: vec3<f32>,
  tintRGB: vec3<f32>,
) -> vec3<f32> {
  let rq = clamp(rqIn, 0.0, 1.0);
  let aa = clamp(tCap * pixAng * 1.35, 0.0025, 0.055);
  let panel = oneillNoise2(vec2<f32>(cp * rq * 12.0 + 3.1, sp * rq * 12.0 - 1.7));
  let fine = oneillNoise2(vec2<f32>(cp * rq * 30.0 - 5.4, sp * rq * 30.0 + 2.9));

  // Concentric geodesic pressure rings and 6 primary / 18 secondary radial tension spokes.
  let rings = max(
    max(oneillRingLine(rq, 0.20, 0.010, aa), oneillRingLine(rq, 0.40, 0.009, aa)),
    max(
      max(oneillRingLine(rq, 0.60, 0.009, aa), oneillRingLine(rq, 0.80, 0.010, aa)),
      oneillRingLine(rq, 0.93, 0.014, aa),
    ),
  );
  let sin3 = sp * (3.0 - 4.0 * sp * sp);
  let primarySpokeDist = abs(sin3) * max(rq, 0.08) * (1.0 / 3.0);
  let primarySpokes =
    (1.0 - smoothstep(0.007, 0.007 + aa, primarySpokeDist)) * smoothstep(0.10, 0.16, rq);
  let sin9 = sin3 * (3.0 - 4.0 * sin3 * sin3);
  let secondarySpokeDist = abs(sin9) * max(rq, 0.16) * (1.0 / 9.0);
  let secondarySpokes =
    (1.0 - smoothstep(0.0035, 0.0035 + aa, secondarySpokeDist)) *
    smoothstep(0.22, 0.30, rq) *
    (1.0 - smoothstep(0.91, 0.95, rq)) *
    0.55;
  let truss = clamp(max(rings, max(primarySpokes, secondarySpokes)), 0.0, 1.0);

  if (capOuter) {
    let outerN = vec3<f32>(0.0, capSideSign, 0.0);
    let ndl = max(dot(outerN, localSunDir), 0.0);
    let hullBase = mix(vec3<f32>(0.08, 0.09, 0.11), vec3<f32>(0.15, 0.165, 0.19), panel * 0.65 + fine * 0.35);
    let hullCol = mix(hullBase, vec3<f32>(0.22, 0.24, 0.27), truss * 0.55);
    let hubCore = 1.0 - smoothstep(0.08, 0.12 + aa, rq);
    let hubRing = oneillRingLine(rq, 0.11, 0.008, aa);
    let lit = hullCol * (starCol * (0.04 + 0.62 * ndl) + vec3<f32>(0.008, 0.010, 0.015));
    return lit * (1.0 - hubCore * 0.45) + starCol * (hubRing * 0.18 + hubCore * 0.05);
  }

  // Interior O'Neill end-cap bulkhead: terraced foothill rim collar, sunlit structural dome panels,
  // radial truss ribs, and central zero-g axial hub & skylight ring.
  let rimCollar = smoothstep(0.86, 0.99, rq);
  let rockCol = mix(vec3<f32>(0.16, 0.15, 0.14), vec3<f32>(0.28, 0.25, 0.22), panel * 0.6 + fine * 0.4);
  let domeBase = mix(
    vec3<f32>(0.22, 0.24, 0.27),
    vec3<f32>(0.36, 0.38, 0.41),
    panel * 0.65 + fine * 0.35,
  );
  let ribCol = vec3<f32>(0.14, 0.155, 0.18);
  var albedo = mix(domeBase, ribCol, truss * 0.62);
  albedo = mix(albedo, rockCol, rimCollar * 0.85);

  let capNdotL = clamp(
    0.38 + 0.52 * (-capSideSign * sunDirLocal.y + 0.35 * max(sunDirLocal.z, 0.0)),
    0.16,
    1.0,
  );
  let axialBounce = exp2(-rq * 3.462468097) * (0.14 + 0.38 * skyLight);
  let diffuse = starCol * (sunVisible * capNdotL * 0.85 + skyLight * 0.22 + axialBounce);
  let ambient = tintRGB * vec3<f32>(0.025, 0.036, 0.058) * (0.25 + 0.75 * skyLight) +
    vec3<f32>(0.005, 0.007, 0.011);

  let hubDisc = 1.0 - smoothstep(0.06, 0.09 + aa, rq);
  let hubGlow = oneillRingLine(rq, 0.115, 0.024, aa);
  let hubDay = 0.08 + 0.92 * clamp(skyLight, 0.0, 1.0);
  let hubCol = mix(starCol, vec3<f32>(0.96, 0.98, 1.0), 0.35) * (hubGlow * 1.45 * hubDay);

  return albedo * (diffuse + ambient) * (1.0 - hubDisc * 0.35) + hubCol;
}

fn shadeOneillEndCap(
  rqIn: f32,
  phi: f32,
  capSideSign: f32,
  capOuter: bool,
  tCap: f32,
  pixAng: f32,
  sunVisible: f32,
  skyLight: f32,
  sunDirLocal: vec3<f32>,
  localSunDir: vec3<f32>,
  starCol: vec3<f32>,
  tintRGB: vec3<f32>,
) -> vec3<f32> {
  return shadeOneillEndCapTrig(
    rqIn,
    cos(phi),
    sin(phi),
    capSideSign,
    capOuter,
    tCap,
    pixAng,
    sunVisible,
    skyLight,
    sunDirLocal,
    localSunDir,
    starCol,
    tintRGB,
  );
}

struct OneillWindowEval {
  cov: f32,
  col: vec3<f32>,
  isWindow: bool,
};

// Option B alternating land/window strips (bands >= 2, e.g. bands = 6 -> bandPairs = 3)
// with beveled structural border mullions, armored glass Fresnel tint, and analytic external
// 45-degree solar mirrors hinged at +W/2 reflecting sunlight onto the opposite land strips.
// sourcesLit: the cylinder is lit by its own window source (?flags=cylinder-light-sources), and
// mirror is that source's state (windowMirrorStateWgsl: x = beam tilt in radians, y = open in
// [0, 1]). Then the mirror panel covers the window in proportion to open, so the glazing and the
// stars beyond it show once the mirrors are shut, and its lit face is the admitted fraction
// open * cos(tilt), 0 at the source's night; the frame steel loses its starlit floor. Otherwise
// all three follow skyLight, the ring scheme's light at the camera, exactly as before (each choice
// is a select whose false arm is the previous expression, so that path is unchanged).
fn evalOneillWindowBand(
  dir: vec3<f32>,
  rc: f32,
  u0OverR: f32,
  halfWOverR: f32,
  camSNorm: f32,
  tRing: f32,
  ringUNorm: f32,
  sNorm: f32,
  bandPairs: f32,
  pixAng: f32,
  skyLight: f32,
  starCol: vec3<f32>,
  tintRGB: vec3<f32>,
  landCol: vec3<f32>,
  sourcesLit: bool,
  mirror: vec2<f32>,
) -> OneillWindowEval {
  let f = fract(sNorm);
  let scaled = f * bandPairs;
  let phase = fract(scaled);
  let dp = clamp(tRing * pixAng * bandPairs * 0.16, 0.002, 0.08);
  let du = clamp(tRing * pixAng / max(halfWOverR, 1e-3), 0.002, 0.08);

  // Structural steel border retaining walls at the 0.0 and 0.5 land/window transitions.
  let dEdge0 = min(phase, 1.0 - phase);
  let dEdgeMid = abs(phase - 0.5);
  let borderDist = min(dEdge0, dEdgeMid);
  let borderRib = 1.0 - smoothstep(0.015, 0.015 + dp, borderDist);
  // Under the sources, skyLight is the light the mirrors admit (night floor to 1), so the steel has
  // no starlit floor of its own and darkens with the interior at the sources' night.
  let ribLight = select(0.38 + 0.62 * skyLight, skyLight, sourcesLit);
  let ribCol = vec3<f32>(0.34, 0.38, 0.44) * (starCol * ribLight + vec3<f32>(0.04, 0.05, 0.065));

  if (phase < 0.5) {
    // Land strip: subtle warm reflected bounce from the opposite 45-degree solar mirror + border collar.
    let oppositeBounce = landCol * (1.0 + 0.12 * skyLight) + starCol * (0.012 * skyLight);
    let col = mix(oppositeBounce, ribCol, borderRib);
    return OneillWindowEval(1.0, col, false);
  }

  // Window strip (phase >= 0.5): longitudinal glazing mullions & cross-frames opening to deep space
  // and the external 45-degree solar mirror panel.
  let winU = clamp((phase - 0.5) * 2.0, 0.0, 1.0);
  let subS = abs(fract(winU * 6.0) - 0.5);
  let subU = abs(fract((ringUNorm * 0.5 + 0.5) * 14.0) - 0.5);
  let mullionS = (1.0 - smoothstep(0.025, 0.025 + dp * 4.0, subS)) * 0.72;
  let mullionU = (1.0 - smoothstep(0.022, 0.022 + du * 7.0, subU)) * 0.58;
  let frameCov = clamp(max(borderRib, max(mullionS, mullionU)), 0.0, 1.0);

  // Analytic external 45-degree solar mirror hinged at +halfWOverR along this window's centerline.
  let stripIdx = floor(scaled);
  let sCenter = (stripIdx + 0.75) / bandPairs;
  let phiCenter = (sCenter - camSNorm) * 6.2831853;
  let winOutX = sin(phiCenter);
  let winOutZ = -cos(phiCenter);
  let winTangX = cos(phiCenter);
  let winTangZ = sin(phiCenter);

  let invSqrt2: f32 = 0.70710678;
  let mN = vec3<f32>(-winOutX * invSqrt2, -invSqrt2, -winOutZ * invSqrt2);
  let denom = dot(dir, mN);
  var mirrorCov: f32 = 0.0;
  var mirrorCol = vec3<f32>(0.0);
  if (denom < -1e-5) {
    let hPt = vec3<f32>(winOutX, halfWOverR, winOutZ);
    let camPt = vec3<f32>(0.0, u0OverR, -rc);
    let tMirror = dot(hPt - camPt, mN) / denom;
    if (tMirror > tRing) {
      let dPt = camPt + dir * tMirror - hPt;
      let tAlong = vec3<f32>(winOutX * invSqrt2, -invSqrt2, winOutZ * invSqrt2);
      let mirrorLen = max(2.0 * halfWOverR, 1e-4);
      let uPanel = dot(dPt, tAlong) / mirrorLen;
      let halfW = max(tan(3.14159265 / (2.0 * bandPairs)), 0.12) * (1.0 + 0.55 * max(uPanel, 0.0));
      let vPanel = dot(dPt, vec3<f32>(winTangX, 0.0, winTangZ)) / halfW;
      let mAA = clamp(tMirror * pixAng * 0.65, 0.004, 0.06);
      let inU = smoothstep(0.0, mAA, uPanel) * (1.0 - smoothstep(1.0 - mAA, 1.0, uPanel));
      let inV = 1.0 - smoothstep(1.0 - mAA, 1.0 + mAA, abs(vPanel));
      let panelCov = clamp(inU * inV, 0.0, 1.0);
      mirrorCov = select(panelCov, panelCov * mirror.y, sourcesLit);
      if (mirrorCov > 0.001) {
        let seamU = 1.0 - smoothstep(0.012, 0.012 + mAA * 2.0, abs(fract(uPanel * 10.0) - 0.5));
        let seamV = 1.0 - smoothstep(0.015, 0.015 + mAA * 2.0, abs(fract((vPanel * 0.5 + 0.5) * 4.0) - 0.5));
        let panelGrid = max(seamU, seamV) * 0.42;
        let mirrorSpec = clamp(0.50 + 0.50 * (-denom), 0.35, 1.0);
        let dayBoost = select(0.28 + 0.72 * clamp(skyLight, 0.0, 1.0), mirror.y * cos(mirror.x), sourcesLit);
        let metalTint = mix(vec3<f32>(0.94, 0.96, 1.0), starCol, 0.52);
        mirrorCol = metalTint * (2.15 * mirrorSpec * dayBoost * (1.0 - panelGrid)) +
          vec3<f32>(0.12, 0.15, 0.20) * panelGrid;
      }
    }
  }

  // Subtle armored-glass interior Fresnel tint across open deep-space glazing panes.
  let glassTint = mix(vec3<f32>(0.08, 0.14, 0.22), tintRGB * 0.28, 0.5) * (0.35 + 0.65 * skyLight);
  let glassCov: f32 = 0.09;
  var col = mix(glassTint, mirrorCol, mirrorCov);
  var cov = max(glassCov, mirrorCov);
  col = mix(col, ribCol, frameCov);
  cov = max(cov, frameCov);
  return OneillWindowEval(clamp(cov, 0.0, 1.0), col, true);
}

// Fast land-strip evaluation for HifiSkyPass: only the structural retaining collar and opposite
// mirror bounce apply when phase < 0.5 (avoids mirror raytrace and mullion setup on land pixels).
fn evalOneillLandBand(
  tRing: f32,
  phase: f32,
  bandPairs: f32,
  pixAng: f32,
  skyLight: f32,
  starCol: vec3<f32>,
  landCol: vec3<f32>,
  sourcesLit: bool,
) -> vec3<f32> {
  let dp = clamp(tRing * pixAng * bandPairs * 0.16, 0.002, 0.08);
  let borderDist = min(phase, 0.5 - phase);
  let borderRib = 1.0 - smoothstep(0.015, 0.015 + dp, borderDist);
  let ribLight = select(0.38 + 0.62 * skyLight, skyLight, sourcesLit);
  let ribCol = vec3<f32>(0.34, 0.38, 0.44) * (starCol * ribLight + vec3<f32>(0.04, 0.05, 0.065));
  let oppositeBounce = landCol * (1.0 + 0.12 * skyLight) + starCol * (0.012 * skyLight);
  return mix(oppositeBounce, ribCol, borderRib);
}

// Fast window-strip evaluation for HifiSkyPass (phase >= 0.5): uses frame-precomputed mirror
// state when sourcesLit is a specialized constant and skips mirror intersection when closed.
fn evalOneillWindowStrip(
  dir: vec3<f32>,
  rc: f32,
  u0OverR: f32,
  halfWOverR: f32,
  camSNorm: f32,
  tRing: f32,
  ringUNorm: f32,
  scaled: f32,
  phase: f32,
  bandPairs: f32,
  pixAng: f32,
  skyLight: f32,
  starCol: vec3<f32>,
  tintRGB: vec3<f32>,
  sourcesLit: bool,
  mirrorOpen: f32,
  mirrorCosTilt: f32,
  mirrorHalfW: f32,
) -> OneillWindowEval {
  let dp = clamp(tRing * pixAng * bandPairs * 0.16, 0.002, 0.08);
  let du = clamp(tRing * pixAng / max(halfWOverR, 1e-3), 0.002, 0.08);

  let borderDist = min(1.0 - phase, phase - 0.5);
  let borderRib = 1.0 - smoothstep(0.015, 0.015 + dp, borderDist);
  let ribLight = select(0.38 + 0.62 * skyLight, skyLight, sourcesLit);
  let ribCol = vec3<f32>(0.34, 0.38, 0.44) * (starCol * ribLight + vec3<f32>(0.04, 0.05, 0.065));

  let winU = clamp((phase - 0.5) * 2.0, 0.0, 1.0);
  let subS = abs(fract(winU * 6.0) - 0.5);
  let subU = abs(fract((ringUNorm * 0.5 + 0.5) * 14.0) - 0.5);
  let mullionS = (1.0 - smoothstep(0.025, 0.025 + dp * 4.0, subS)) * 0.72;
  let mullionU = (1.0 - smoothstep(0.022, 0.022 + du * 7.0, subU)) * 0.58;
  let frameCov = clamp(max(borderRib, max(mullionS, mullionU)), 0.0, 1.0);

  var mirrorCov: f32 = 0.0;
  var mirrorCol = vec3<f32>(0.0);
  if (!sourcesLit || mirrorOpen > 0.001) {
    let stripIdx = floor(scaled);
    let sCenter = (stripIdx + 0.75) / bandPairs;
    let phiCenter = (sCenter - camSNorm) * 6.2831853;
    let winOutX = sin(phiCenter);
    let winOutZ = -cos(phiCenter);
    let winTangX = cos(phiCenter);
    let winTangZ = sin(phiCenter);

    let invSqrt2: f32 = 0.70710678;
    let mN = vec3<f32>(-winOutX * invSqrt2, -invSqrt2, -winOutZ * invSqrt2);
    let denom = dot(dir, mN);
    if (denom < -1e-5) {
      let hPt = vec3<f32>(winOutX, halfWOverR, winOutZ);
      let camPt = vec3<f32>(0.0, u0OverR, -rc);
      let tMirror = dot(hPt - camPt, mN) / denom;
      if (tMirror > tRing) {
        let dPt = camPt + dir * tMirror - hPt;
        let tAlong = vec3<f32>(winOutX * invSqrt2, -invSqrt2, winOutZ * invSqrt2);
        let mirrorLen = max(2.0 * halfWOverR, 1e-4);
        let uPanel = dot(dPt, tAlong) / mirrorLen;
        let halfWBase = select(max(tan(3.14159265 / (2.0 * bandPairs)), 0.12), mirrorHalfW, sourcesLit);
        let halfW = halfWBase * (1.0 + 0.55 * max(uPanel, 0.0));
        let vPanel = dot(dPt, vec3<f32>(winTangX, 0.0, winTangZ)) / halfW;
        let mAA = clamp(tMirror * pixAng * 0.65, 0.004, 0.06);
        let inU = smoothstep(0.0, mAA, uPanel) * (1.0 - smoothstep(1.0 - mAA, 1.0, uPanel));
        let inV = 1.0 - smoothstep(1.0 - mAA, 1.0 + mAA, abs(vPanel));
        let panelCov = clamp(inU * inV, 0.0, 1.0);
        mirrorCov = select(panelCov, panelCov * mirrorOpen, sourcesLit);
        if (mirrorCov > 0.001) {
          let seamU = 1.0 - smoothstep(0.012, 0.012 + mAA * 2.0, abs(fract(uPanel * 10.0) - 0.5));
          let seamV = 1.0 - smoothstep(0.015, 0.015 + mAA * 2.0, abs(fract((vPanel * 0.5 + 0.5) * 4.0) - 0.5));
          let panelGrid = max(seamU, seamV) * 0.42;
          let mirrorSpec = clamp(0.50 + 0.50 * (-denom), 0.35, 1.0);
          let dayBoost = select(0.28 + 0.72 * clamp(skyLight, 0.0, 1.0), mirrorOpen * mirrorCosTilt, sourcesLit);
          let metalTint = mix(vec3<f32>(0.94, 0.96, 1.0), starCol, 0.52);
          mirrorCol = metalTint * (2.15 * mirrorSpec * dayBoost * (1.0 - panelGrid)) +
            vec3<f32>(0.12, 0.15, 0.20) * panelGrid;
        }
      }
    }
  }

  let glassTint = mix(vec3<f32>(0.08, 0.14, 0.22), tintRGB * 0.28, 0.5) * (0.35 + 0.65 * skyLight);
  let glassCov: f32 = 0.09;
  var col = mix(glassTint, mirrorCol, mirrorCov);
  var cov = max(glassCov, mirrorCov);
  col = mix(col, ribCol, frameCov);
  cov = max(cov, frameCov);
  return OneillWindowEval(clamp(cov, 0.0, 1.0), col, true);
}
`;
