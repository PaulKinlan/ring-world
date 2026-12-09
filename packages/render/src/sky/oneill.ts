// Parametric O'Neill cylinder end-cap geometry mirror, reference presets (Island Three, Rama),
// and shared analytic end-cap WGSL shading for SkyPass & HifiSkyPass (#2219 Option A).
//
// Temporary local mirror of `@arcward/core`'s additive `ends?: 'rim' | 'caps'`, `bands?: number`,
// `generator?: string`, and `CYLINDER_CIRC_QUANTUM_M = 4096` (PR #2381); swap to `@arcward/core`
// imports once PR #2381 lands on `main`.
import { CIRC_QUANTUM_M, floorMod, type RingSpec } from '@arcward/core';
import type { SkyCameraSetup } from './geometry.ts';

/** End treatment for a parametric rotating cylinder (`'rim'` = open ring, `'caps'` = closed O'Neill cylinder). */
export type RingEnds = 'rim' | 'caps';

/** Default end treatment preserving all existing open rings unchanged. */
export const DEFAULT_RING_ENDS: RingEnds = 'rim';

/** Power-of-2 tile-aligned circumference quantum (m, `tileEdgeM(6) = LOCAL_CELL0_M`) for compact capped cylinders. */
export const CYLINDER_CIRC_QUANTUM_M = 4_096;

/** Feature flag enabling the O'Neill cylinder Option A renderer & switcher (`?flags=oneill-cylinder`). */
export const ONEILL_CYLINDER_FLAG = 'oneill-cylinder';

/** Negative sentinel packed into `sky.shell.x` (`wallOverR`) to signal closed end-cap discs. */
export const SKY_ENDCAP_SENTINEL = -1;

const TWO_PI = 2 * Math.PI;
const INV_TWO_PI = 1 / TWO_PI;
const EARTH_G_MPS2 = 9.80665;

/** Structural view of `RingSpec` carrying the optional `#2219` parametric cylinder fields. */
export type ParametricRingSpec = RingSpec & {
  readonly ends?: RingEnds;
  readonly bands?: number;
  readonly generator?: string;
};

/** Returns `'caps'` when `ring` declares closed cylinder end caps, else `'rim'`. */
export function ringEndsOf(
  ring: RingSpec | { readonly ends?: unknown } | null | undefined,
): RingEnds {
  const ends = ring && 'ends' in ring ? ring.ends : undefined;
  return ends === 'caps' ? 'caps' : DEFAULT_RING_ENDS;
}

/** True when `ring` uses closed O'Neill cylinder end caps (`ends === 'caps'`). */
export function isCappedCylinder(
  ring: RingSpec | { readonly ends?: unknown } | null | undefined,
): boolean {
  return ringEndsOf(ring) === 'caps';
}

export type OneillCylinderPresetId = 'island-three' | 'rama';

export interface OneillCylinderPreset {
  readonly id: OneillCylinderPresetId;
  readonly label: string;
  readonly summary: string;
  readonly radiusM: number;
  readonly widthM: number;
  readonly circumferenceM: number;
  readonly gravityG: number;
  readonly ends: 'caps';
  readonly bands: 1;
  readonly generator: 'oneill-habitat-v1';
}

function quantiseCylinderCircumferenceM(radiusM: number): number {
  const raw = TWO_PI * radiusM;
  return Math.max(
    CYLINDER_CIRC_QUANTUM_M,
    Math.round(raw / CYLINDER_CIRC_QUANTUM_M) * CYLINDER_CIRC_QUANTUM_M,
  );
}

/** Reference closed O'Neill cylinder presets cited in `docs/design/36-oneill-cylinders.md`. */
export const ONEILL_CYLINDER_PRESETS: Readonly<
  Record<OneillCylinderPresetId, OneillCylinderPreset>
> = {
  'island-three': {
    id: 'island-three',
    label: 'Island Three',
    summary: 'O’Neill (1976): 6.4 km diameter × 32 km long, 1 g spin, closed end caps',
    radiusM: 3_200,
    widthM: 32_000,
    circumferenceM: quantiseCylinderCircumferenceM(3_200), // 20,480 m = 5 × 4,096 m
    gravityG: 1,
    ends: 'caps',
    bands: 1,
    generator: 'oneill-habitat-v1',
  },
  rama: {
    id: 'rama',
    label: 'Rama',
    summary: 'Clarke (1973): 16 km diameter × 50 km long, 1 g spin, closed end caps',
    radiusM: 8_000,
    widthM: 50_000,
    circumferenceM: quantiseCylinderCircumferenceM(8_000), // 49,152 m = 12 × 4,096 m
    gravityG: 1,
    ends: 'caps',
    bands: 1,
    generator: 'oneill-habitat-v1',
  },
};

export interface BuildOneillCylinderOptions {
  /**
   * When true, keeps `circumferenceM` at `CIRC_QUANTUM_M` (`262,144 m`) so existing terrain
   * level-12 `tilesAround` stays valid in live `apps/web` before PR 2 lands. Defaults to `false`
   * (exact `CYLINDER_CIRC_QUANTUM_M`-quantised circumference for sky/render tests & PR 2).
   */
  readonly terrainSafeCircumference?: boolean;
}

/**
 * Derives a physically consistent `ParametricRingSpec` for an O'Neill cylinder preset (`ends: 'caps'`)
 * from an existing base `RingSpec` (preserving seed, star, atmosphere, and light profile).
 */
export function buildOneillCylinderRingSpec(
  base: RingSpec,
  presetId: OneillCylinderPresetId,
  opts: BuildOneillCylinderOptions = {},
): ParametricRingSpec {
  const preset = ONEILL_CYLINDER_PRESETS[presetId];
  const gMps2 = Math.max(0.1, preset.gravityG) * EARTH_G_MPS2;
  const spinMps = Math.sqrt(gMps2 * preset.radiusM);
  const circumferenceM = opts.terrainSafeCircumference ? CIRC_QUANTUM_M : preset.circumferenceM;
  const rotationS = (TWO_PI * preset.radiusM) / Math.max(spinMps, 1e-3);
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
    bands: preset.bands,
    generator: preset.generator,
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

/**
 * Shared WGSL end-cap shading for closed O'Neill cylinders (`ends === 'caps'`), composed into both
 * `SKY_SHADER_WGSL` and `HIFI_SKY_SHADER_WGSL`. Uses wrap-continuous `(cos(phi), sin(phi))` panel
 * noise and footprint-filtered structural rings/spokes so 32–50 km caps never alias or show seams.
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
  let x0 = bitcast<u32>(i.x);
  let x1 = bitcast<u32>(i.x + 1);
  let y0 = bitcast<u32>(i.y);
  let y1 = bitcast<u32>(i.y + 1);
  let s = 2.3283064365386963e-10;
  let a = f32(oneillHash2u(vec2<u32>(x0, y0))) * s;
  let b = f32(oneillHash2u(vec2<u32>(x1, y0))) * s;
  let c = f32(oneillHash2u(vec2<u32>(x0, y1))) * s;
  let d = f32(oneillHash2u(vec2<u32>(x1, y1))) * s;
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn oneillRingLine(rq: f32, targetR: f32, halfWidth: f32, aa: f32) -> f32 {
  let dist = abs(rq - targetR);
  return 1.0 - smoothstep(halfWidth, halfWidth + aa, dist);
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
  let rq = clamp(rqIn, 0.0, 1.0);
  let cp = cos(phi);
  let sp = sin(phi);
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
  let primarySpokeDist = abs(sin(3.0 * phi)) * max(rq, 0.08) * (1.0 / 3.0);
  let primarySpokes =
    (1.0 - smoothstep(0.007, 0.007 + aa, primarySpokeDist)) * smoothstep(0.10, 0.16, rq);
  let secondarySpokeDist = abs(sin(9.0 * phi)) * max(rq, 0.16) * (1.0 / 9.0);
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
  let axialBounce = exp(-rq * 2.4) * (0.14 + 0.38 * skyLight);
  let diffuse = starCol * (sunVisible * capNdotL * 0.85 + skyLight * 0.22 + axialBounce);
  let ambient = tintRGB * vec3<f32>(0.025, 0.036, 0.058) * (0.25 + 0.75 * skyLight) +
    vec3<f32>(0.005, 0.007, 0.011);

  let hubDisc = 1.0 - smoothstep(0.06, 0.09 + aa, rq);
  let hubGlow = oneillRingLine(rq, 0.115, 0.024, aa);
  let hubDay = 0.08 + 0.92 * clamp(skyLight, 0.0, 1.0);
  let hubCol = mix(starCol, vec3<f32>(0.96, 0.98, 1.0), 0.35) * (hubGlow * 1.45 * hubDay);

  return albedo * (diffuse + ambient) * (1.0 - hubDisc * 0.35) + hubCol;
}
`;
