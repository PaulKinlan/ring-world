// Flat-slab / thin-shell Hillaire-style atmosphere LUT mathematics and CPU mirror
// (docs/tasks/render-atmosphere.md).
//
// Consumes `skyVerticalTau`, `evalNearAtmosphere`, `evalFarAtmosphere`, and `SKY_ATMOS_WGSL`
// from `../sky/atmosphere.ts` and `ringAirThicknessM` from `../sky/geometry.ts` so aerial
// perspective over terrain joins the analytic sky pass with < 1% discrepancy at every regime:
// inside the air slab, far-shell re-entry, above-atmosphere flight, and dawn/dusk/eclipse.
import { floorMod, type RingSpec } from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { evalFarAtmosphere, evalNearAtmosphere, skyVerticalTau } from '../sky/atmosphere.ts';
import {
  createCylinderSkyLight,
  cylinderSkyLightAt,
  hasCylinderLightSources,
} from '../sky/cylinder-sources.ts';
import { ringAirThicknessM, type SkyCameraSetup } from '../sky/geometry.ts';
import { tryBuildAtmosLutsWasm } from './wasm/index.ts';

/** Texel width of the precomputed transmittance and in-scatter LUTs (airmass axis). */
export const ATMOS_LUT_WIDTH = 256;
/** Texel height of the precomputed LUTs (solar phase cosine axis, [-1, 1]). */
export const ATMOS_LUT_HEIGHT = 64;

/**
 * Non-linear Hillaire-style airmass warp parameters:
 *   m(u) = M_HALF * u^2 / (1 - WARP_K * u^2)
 *   u(m) = sqrt(m / (M_HALF + WARP_K * m))
 * Maps u in [0, 1] monotonically to m in [0, 250] airmasses (0 .. 7,500 km at 30 km air shell),
 * covering all preset inside-slab grazing paths natively inside the LUT (~50% of texels within
 * the first ~20 km) while retaining < 1% accuracy out to thin-atmosphere horizons.
 */
export const ATMOS_LUT_M_HALF = 2.0;
export const ATMOS_LUT_WARP_K = 0.992;
export const ATMOS_LUT_MAX_M = ATMOS_LUT_M_HALF / (1 - ATMOS_LUT_WARP_K); // 250.0

const TWO_PI = Math.PI * 2;
const INV_TWO_PI = 1 / TWO_PI;

/** Maps normalized LUT coordinate `u in [0, 1]` to airmass `m in [0, ATMOS_LUT_MAX_M]`. */
export function lutUToAirmass(u: number): number {
  const uc = Number.isFinite(u) ? Math.min(1, Math.max(0, u)) : u > 0 ? 1 : 0;
  const u2 = uc * uc;
  return (ATMOS_LUT_M_HALF * u2) / Math.max(1 - ATMOS_LUT_WARP_K * u2, 1e-6);
}

/** Exact monotonic inverse of `lutUToAirmass`: maps airmass `m >= 0` to `u in [0, 1]`. */
export function airmassToLutU(airmass: number): number {
  const m = Number.isFinite(airmass)
    ? Math.min(ATMOS_LUT_MAX_M, Math.max(0, airmass))
    : airmass > 0
      ? ATMOS_LUT_MAX_M
      : 0;
  return Math.sqrt(m / (ATMOS_LUT_M_HALF + ATMOS_LUT_WARP_K * m));
}

/** Maps normalized LUT coordinate `v in [0, 1]` to solar phase cosine `sunCos in [-1, 1]`. */
export function lutVToSunCos(v: number): number {
  const vc = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : v > 0 ? 1 : 0;
  return Math.min(1, Math.max(-1, vc * 2 - 1));
}

/** Exact inverse of `lutVToSunCos`: maps `sunCos in [-1, 1]` to `v in [0, 1]`. */
export function sunCosToLutV(sunCos: number): number {
  if (!Number.isFinite(sunCos)) return sunCos > 0 ? 1 : sunCos < 0 ? 0 : 0.5;
  return Math.min(1, Math.max(0, sunCos * 0.5 + 0.5));
}

/** Converts a parameter `p in [0, 1]` to texel-center UV for a texture of size `size`. */
export function texelCenterUv(p: number, size: number): number {
  if (!Number.isFinite(size) || size <= 0) return 0.5;
  const pc = Number.isFinite(p) ? Math.min(1, Math.max(0, p)) : p > 0 ? 1 : 0;
  return (0.5 + pc * (size - 1)) / size;
}

export interface TerrainAirPath {
  /** Near air-slab optical path in airmasses (shaded with near-atmosphere LUT, matching sky.wgsl m1). */
  readonly m1: number;
  /** Far air-shell optical path in airmasses (above-atmosphere entry or far-shell re-entry, shaded with skyFarAtmosphere, matching sky.wgsl m2). */
  readonly m2: number;
}

/**
 * Computes separate near-slab (`m1`) and far-shell (`m2`) optical airmasses for a ray starting
 * at `setup` in unit local-frame direction `(dx, dy, dz)` and terminating on terrain at distance
 * `distM` metres. Matches `sky.wgsl`'s split `(m1, m2)` air path identically across all ring
 * scales, including above-atmosphere flight (`h >= H_air`) and small-ring far-shell re-entry.
 */
export function terrainAirPathAirmasses(
  ring: RingSpec,
  setup: SkyCameraSetup,
  dx: number,
  dy: number,
  dz: number,
  distM: number,
): TerrainAirPath {
  const airThicknessM = ringAirThicknessM(ring);
  const R = ring.radiusM;
  if (
    !Number.isFinite(airThicknessM) ||
    airThicknessM <= 0 ||
    !Number.isFinite(distM) ||
    distM <= 0 ||
    !Number.isFinite(setup.airOverR) ||
    setup.airOverR <= 0 ||
    !Number.isFinite(R) ||
    R <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0 ||
    !Number.isFinite(setup.eh) ||
    !Number.isFinite(setup.rc) ||
    !Number.isFinite(setup.cAir) ||
    !Number.isFinite(setup.u0Norm) ||
    !Number.isFinite(dx) ||
    !Number.isFinite(dy) ||
    !Number.isFinite(dz)
  ) {
    return { m1: 0, m2: 0 };
  }

  const dNorm = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(dNorm) || dNorm <= 1e-12) {
    return { m1: 0, m2: 0 };
  }
  const ndx = Math.abs(dNorm - 1) > 1e-9 ? dx / dNorm : dx;
  const ndy = Math.abs(dNorm - 1) > 1e-9 ? dy / dNorm : dy;
  const ndz = Math.abs(dNorm - 1) > 1e-9 ? dz / dNorm : dz;

  const h0 = setup.eh * R;
  const halfW = 0.5 * ring.widthM;
  const camU = setup.u0Norm * halfW;

  let dWallPlaneM = Number.POSITIVE_INFINITY;
  if (Math.abs(ndy) > 1e-9) {
    const wallDist = ndy > 0 ? halfW - camU : -(halfW + camU);
    const d = wallDist / ndy;
    if (d >= 0) dWallPlaneM = d;
  }

  const dClip = Math.min(distM, dWallPlaneM);
  const a = ndx * ndx + ndz * ndz;
  const b = setup.rc * ndz;
  const discAir = b * b - a * setup.cAir;
  const twoMinusSum = 2 - setup.airOverR - setup.eh;

  // Case 1: camera strictly inside the near air slab (including dry basins below h = 0) and between the rim walls.
  if (setup.eh > -0.1 && setup.eh < setup.airOverR && Math.abs(setup.u0Norm) <= 1) {
    if (b <= 0 || discAir <= 0 || a <= 1e-12) {
      return { m1: Math.max(0, dClip / airThicknessM), m2: 0 };
    }
    const sd = Math.sqrt(discAir);
    // Cancellation-free exit distance in metres: cAir * R = (H_air - h0) * (2 - airOverR - eh).
    const dExitM = ((airThicknessM - h0) * twoMinusSum) / Math.max(b + sd, 1e-12);
    const m1 = Math.max(0, Math.min(dExitM, dClip) / airThicknessM);
    // Small-ring far re-entry: preserved separately in m2 so skyFarAtmosphere shades it like SkyPass.
    const dReenterM = ((b + sd) / a) * R;
    const m2 = dClip > dReenterM ? (dClip - dReenterM) / airThicknessM : 0;
    return { m1, m2 };
  }

  // Case 2: camera in vacuum above the air slab (e.g. flying at 50 km) looking down into the ring air.
  // Matches sky.wgsl: m1 = 0, far air shell entry goes into m2 and uses skyFarAtmosphere.
  if (setup.eh >= setup.airOverR && a > 1e-12 && discAir >= 0) {
    const sd = Math.sqrt(discAir);
    if (setup.cAir <= 0 || b > 0) {
      const dEnterM =
        b <= 0
          ? ((h0 - airThicknessM) * twoMinusSum) / Math.max(sd - b, 1e-12)
          : ((b + sd) / a) * R;
      if (dClip > dEnterM) {
        return { m1: 0, m2: (dClip - dEnterM) / airThicknessM };
      }
    }
  }

  return { m1: 0, m2: 0 };
}

/**
 * Float32 precision mirror of `atmosphere.wgsl`'s cancellation-free `(m1, m2)` airmass calculation,
 * verifying great-ring precision at h = 2 m, h = 50 km, dry basins, and rim walls.
 */
export function terrainAirPathAirmassesF32(
  ring: RingSpec,
  setup: SkyCameraSetup,
  dx: number,
  dy: number,
  dz: number,
  distM: number,
): TerrainAirPath {
  const f = Math.fround;
  const rawAir = ringAirThicknessM(ring);
  if (
    !Number.isFinite(rawAir) ||
    rawAir <= 0 ||
    !Number.isFinite(distM) ||
    distM <= 0 ||
    !Number.isFinite(setup.airOverR) ||
    setup.airOverR <= 0 ||
    !Number.isFinite(ring.radiusM) ||
    ring.radiusM <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0 ||
    !Number.isFinite(setup.eh) ||
    !Number.isFinite(setup.rc) ||
    !Number.isFinite(setup.cAir) ||
    !Number.isFinite(setup.u0Norm) ||
    !Number.isFinite(dx) ||
    !Number.isFinite(dy) ||
    !Number.isFinite(dz)
  ) {
    return { m1: 0, m2: 0 };
  }
  const airThicknessM = f(rawAir);
  const dM = f(distM);
  const airOverR = f(setup.airOverR);
  if (airThicknessM <= 0 || dM <= 0 || airOverR <= 0) return { m1: 0, m2: 0 };

  const R = f(ring.radiusM);
  const eh = f(setup.eh);
  const rc = f(setup.rc);
  const cAir = f(setup.cAir);
  const u0Norm = f(setup.u0Norm);
  // Precomputed in float64 on CPU (matching AtmosUniforms):
  const airMinusH = f(ringAirThicknessM(ring) - setup.eh * ring.radiusM);
  const twoMinusSum = f(2 - setup.airOverR - setup.eh);
  const distToPosWall = f(0.5 * ring.widthM - setup.u0Norm * 0.5 * ring.widthM);
  const distToNegWall = f(0.5 * ring.widthM + setup.u0Norm * 0.5 * ring.widthM);

  const fx = f(dx);
  const fy = f(dy);
  const fz = f(dz);

  let dWallPlane = f(1e20);
  if (Math.abs(fy) > 1e-9) {
    const d = fy > 0 ? f(distToPosWall / fy) : f(distToNegWall / -fy);
    if (d >= 0) dWallPlane = d;
  }

  const dClip = Math.min(dM, dWallPlane);
  const a = f(f(fx * fx) + f(fz * fz));
  const b = f(rc * fz);
  const discAir = f(f(b * b) - f(a * cAir));

  if (eh > -0.1 && eh < airOverR && Math.abs(u0Norm) <= 1) {
    if (b <= 0 || discAir <= 0 || a <= 1e-12) {
      return { m1: Math.max(0, f(dClip / airThicknessM)), m2: 0 };
    }
    const sd = f(Math.sqrt(discAir));
    const dExit = f(f(airMinusH * twoMinusSum) / Math.max(f(b + sd), f(1e-12)));
    const m1 = Math.max(0, f(Math.min(dExit, dClip) / airThicknessM));
    const dReenter = f(f(f(b + sd) / a) * R);
    const m2 = dClip > dReenter ? f(f(dClip - dReenter) / airThicknessM) : 0;
    return { m1, m2 };
  }

  if (eh >= airOverR && a > 1e-12 && discAir >= 0) {
    const sd = f(Math.sqrt(discAir));
    if (cAir <= 0 || b > 0) {
      const dEnter =
        b <= 0
          ? f(f(f(-airMinusH) * twoMinusSum) / Math.max(f(sd - b), f(1e-12)))
          : f(f(f(b + sd) / a) * R);
      if (dClip > dEnter) {
        return { m1: 0, m2: f(f(dClip - dEnter) / airThicknessM) };
      }
    }
  }

  return { m1: 0, m2: 0 };
}

export interface AtmosLutTables {
  readonly width: number;
  readonly height: number;
  readonly verticalTau: number;
  readonly tintRGB: readonly [number, number, number];
  readonly starColor: readonly [number, number, number];
  /** RGBA floats: (T, T, T, 1). */
  readonly transmittance: Float32Array;
  /** RGBA floats: (dayLitR, dayLitG, dayLitB, 1 - T). */
  readonly dayScatter: Float32Array;
  /** RGBA floats: (warmDeltaR, warmDeltaG, warmDeltaB, T). */
  readonly warmDelta: Float32Array;
}

/**
 * Pure TypeScript reference of `lut.wgsl` exported for parity tests and environments without
 * synchronous WASM compilation (`workerd`).
 */
export function buildAtmosLutsCpuTs(
  ring: RingSpec,
  starColorOverride?: readonly [number, number, number],
): AtmosLutTables {
  const width = ATMOS_LUT_WIDTH;
  const height = ATMOS_LUT_HEIGHT;
  const verticalTau = skyVerticalTau(ring);
  const tintRGB = ring.atmosphere.tintRGB;
  const starColor = starColorOverride ?? ring.star.colorRGB;

  const transmittance = new Float32Array(width * height * 4);
  const dayScatter = new Float32Array(width * height * 4);
  const warmDelta = new Float32Array(width * height * 4);

  for (let y = 0; y < height; y++) {
    const v = height > 1 ? y / (height - 1) : 0.5;
    const sunCos = lutVToSunCos(v);
    for (let x = 0; x < width; x++) {
      const u = width > 1 ? x / (width - 1) : 0;
      const m = lutUToAirmass(u);
      const tau = m * verticalTau;

      const dayRes = evalNearAtmosphere(tau, tintRGB, starColor, 1, 0, sunCos);
      const warmRes = evalNearAtmosphere(tau, tintRGB, starColor, 1, 1, sunCos);
      const nightRes = evalNearAtmosphere(tau, tintRGB, starColor, 0, 0, sunCos);

      const T = dayRes.transmittance;
      const idx = (y * width + x) * 4;

      transmittance[idx] = T;
      transmittance[idx + 1] = T;
      transmittance[idx + 2] = T;
      transmittance[idx + 3] = 1;

      dayScatter[idx] = dayRes.inScatter[0] - nightRes.inScatter[0];
      dayScatter[idx + 1] = dayRes.inScatter[1] - nightRes.inScatter[1];
      dayScatter[idx + 2] = dayRes.inScatter[2] - nightRes.inScatter[2];
      dayScatter[idx + 3] = 1 - T;

      warmDelta[idx] = warmRes.inScatter[0] - dayRes.inScatter[0];
      warmDelta[idx + 1] = warmRes.inScatter[1] - dayRes.inScatter[1];
      warmDelta[idx + 2] = warmRes.inScatter[2] - dayRes.inScatter[2];
      warmDelta[idx + 3] = T;
    }
  }

  return { width, height, verticalTau, tintRGB, starColor, transmittance, dayScatter, warmDelta };
}

/**
 * Pure CPU mirror of `lut.wgsl`: builds the Hillaire-style flat-slab transmittance,
 * daytime in-scatter, and twilight warmth-delta LUTs using the zero-import synchronous WASM
 * kernel when available and falling back cleanly to pure TS.
 */
export function buildAtmosLutsCpu(
  ring: RingSpec,
  starColorOverride?: readonly [number, number, number],
): AtmosLutTables {
  const verticalTau = skyVerticalTau(ring);
  const tintRGB = ring.atmosphere.tintRGB;
  const starColor = starColorOverride ?? ring.star.colorRGB;
  const wasm = tryBuildAtmosLutsWasm(
    ATMOS_LUT_WIDTH,
    ATMOS_LUT_HEIGHT,
    verticalTau,
    tintRGB,
    starColor,
  );
  if (wasm) return wasm;
  return buildAtmosLutsCpuTs(ring, starColorOverride);
}

function sampleBilinearRgba(
  data: Float32Array,
  width: number,
  height: number,
  uParam: number,
  vParam: number,
): [number, number, number, number] {
  const fx = Math.min(1, Math.max(0, uParam)) * (width - 1);
  const fy = Math.min(1, Math.max(0, vParam)) * (height - 1);
  const x0 = Math.min(width - 1, Math.floor(fx));
  const y0 = Math.min(height - 1, Math.floor(fy));
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;

  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;

  const out: [number, number, number, number] = [0, 0, 0, 0];
  for (let c = 0; c < 4; c++) {
    const a = (data[i00 + c] ?? 0) * (1 - tx) + (data[i10 + c] ?? 0) * tx;
    const b = (data[i01 + c] ?? 0) * (1 - tx) + (data[i11 + c] ?? 0) * tx;
    out[c] = a * (1 - ty) + b * ty;
  }
  return out;
}

export interface AtmosSampleResult {
  readonly transmittance: number;
  readonly inScatter: [number, number, number];
}

/**
 * Bilinearly samples the precomputed LUTs at `(airmass, sunCos)` and modulates by
 * `(skyLight, warmth)` — exact CPU mirror of the near-slab LUT lookup in `atmosphere.wgsl`.
 */
export function sampleAtmosLutsCpu(
  luts: AtmosLutTables,
  airmass: number,
  sunCos: number,
  skyLight: number,
  warmth: number,
): AtmosSampleResult {
  if (
    !Number.isFinite(luts.verticalTau) ||
    luts.verticalTau <= 0 ||
    !Number.isFinite(airmass) ||
    airmass <= 0
  ) {
    return { transmittance: 1, inScatter: [0, 0, 0] };
  }
  const sl = Number.isFinite(skyLight) ? Math.max(0, skyLight) : 0;
  const w = Number.isFinite(warmth) ? Math.min(1, Math.max(0, warmth)) : 0;
  const safeSunCos = Number.isFinite(sunCos) ? Math.min(1, Math.max(-1, sunCos)) : 0;
  if (airmass > ATMOS_LUT_MAX_M) {
    return evalNearAtmosphere(
      airmass * luts.verticalTau,
      luts.tintRGB,
      luts.starColor,
      sl,
      w,
      safeSunCos,
    );
  }
  const u = airmassToLutU(airmass);
  const v = sunCosToLutV(safeSunCos);

  const tSample = sampleBilinearRgba(luts.transmittance, luts.width, luts.height, u, v);
  const dSample = sampleBilinearRgba(luts.dayScatter, luts.width, luts.height, u, v);
  const wSample = sampleBilinearRgba(luts.warmDelta, luts.width, luts.height, u, v);

  const T = tSample[0];
  const nightScale = dSample[3];

  const nightR = luts.tintRGB[0] * 0.008 * nightScale;
  const nightG = luts.tintRGB[1] * 0.011 * nightScale;
  const nightB = luts.tintRGB[2] * 0.016 * nightScale;

  return {
    transmittance: T,
    inScatter: [
      (dSample[0] + w * wSample[0]) * sl + nightR,
      (dSample[1] + w * wSample[1]) * sl + nightG,
      (dSample[2] + w * wSample[2]) * sl + nightB,
    ],
  };
}

const scratchLocalLight = createLightSample();
const scratchHitLight = createLightSample();

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(x) || !Number.isFinite(edge0) || !Number.isFinite(edge1)) return 0;
  const span = edge1 - edge0;
  if (!(span > 0)) return x >= edge1 ? 1 : 0;
  const t = Math.min(1, Math.max(0, (x - edge0) / span));
  return t * t * (3 - 2 * t);
}

/**
 * Computes atmospheric twilight / eclipse warmth in `[0, 1]` matching `sky.wgsl` exactly:
 * - `squares`: eclipse penumbra peaks at `0.75` during partial star occlusion.
 * - `orbital`: sunrise / sunset horizon warmth for low star elevation.
 * - `artificial`: `0`.
 */
export function computeAtmosWarmth(
  lightKind: RingSpec['light']['kind'],
  sunVisible: number,
  sunDirZ: number,
): number {
  if (lightKind === 'squares') {
    if (!Number.isFinite(sunVisible)) return 0;
    const v = Math.min(1, Math.max(0, sunVisible));
    return 4 * v * (1 - v) * 0.75;
  }
  if (lightKind === 'orbital') {
    if (!Number.isFinite(sunDirZ)) return 0;
    const lowWarm = 1 - smoothstep(0, 0.3, sunDirZ);
    return lowWarm * smoothstep(-0.18, 0.04, sunDirZ);
  }
  return 0;
}

// Synchronous scratch for `frameAtmosWarmth`, which runs in `encode` and allocates nothing.
const scratchCylinderLight = createCylinderSkyLight();

/**
 * The atmosphere warmth of the frame light at `absSM`: under `?flags=cylinder-light-sources` (`cylinderSources`) on a closed cylinder that lists light sources, the M1 sky pass's dusk tint for those sources (`cylinderSkyLightAt`); otherwise `computeAtmosWarmth(ring.light.kind, sunVisible, sunDirZ)`, with `sunVisible` and `sunDirZ` read from the frame light there (`frameLightAtInto` with the same flag). Allocates nothing.
 */
export function frameAtmosWarmth(
  ring: RingSpec,
  absSM: number,
  timeS: number,
  sunVisible: number,
  sunDirZ: number,
  cylinderSources: boolean,
): number {
  const sources = ring.lightSources;
  if (cylinderSources && sources !== undefined && hasCylinderLightSources(ring)) {
    const c = ring.circumferenceM;
    return cylinderSkyLightAt(
      sources,
      ring.radiusM,
      floorMod(absSM, c) / c,
      timeS,
      scratchCylinderLight,
    ).warmth;
  }
  return computeAtmosWarmth(ring.light.kind, sunVisible, sunDirZ);
}

/**
 * Lower clamp of the cosine between a view ray and the frame light's direction, as `sky.wgsl` uses it: 0 when the light can never come from below the floor (the artificial scheme, or a closed cylinder's own lamp and mirror beams under `cylinderSources`), -1 otherwise.
 */
export function frameAtmosSunCosFloor(ring: RingSpec, cylinderSources: boolean): number {
  return ring.light.kind === 'artificial' || (cylinderSources && hasCylinderLightSources(ring))
    ? 0
    : -1;
}

/** Computes `sunCos` matching `sky.wgsl` across all three light schemes. */
export function computeAtmosSunCos(
  lightKind: RingSpec['light']['kind'],
  setup: SkyCameraSetup,
  sunDirLocal: readonly [number, number, number],
  dx: number,
  dy: number,
  dz: number,
): number {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) return 0;
  const dLen = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(dLen) || dLen <= 1e-12) return 0;
  const ux = Math.abs(dLen - 1) > 1e-9 ? dx / dLen : dx;
  const uy = Math.abs(dLen - 1) > 1e-9 ? dy / dLen : dy;
  const uz = Math.abs(dLen - 1) > 1e-9 ? dz / dLen : dz;
  if (lightKind === 'squares') {
    if (!Number.isFinite(setup.u0OverR) || !Number.isFinite(setup.rc)) return 0;
    const sy = -setup.u0OverR;
    const sz = setup.rc;
    const sLen = Math.max(Math.hypot(sy, sz), 1e-5);
    if (!Number.isFinite(sLen)) return 0;
    return Math.min(1, Math.max(-1, uy * (sy / sLen) + uz * (sz / sLen)));
  }
  if (lightKind === 'orbital') {
    const sx = sunDirLocal[0];
    const sy = sunDirLocal[1];
    const sz = sunDirLocal[2];
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(sz)) return 0;
    const sLen = Math.max(Math.hypot(sx, sy, sz), 1e-5);
    if (!Number.isFinite(sLen)) return 0;
    return Math.min(1, Math.max(-1, ux * (sx / sLen) + uy * (sy / sLen) + uz * (sz / sLen)));
  }
  return Math.min(1, Math.max(0, uz));
}

/**
 * Evaluates full terrain aerial perspective on CPU for one pixel ray (`dx, dy, dz`, distance `distM`),
 * compositing far-shell (`m2`, shaded via `evalFarAtmosphere` using hit-point light) then near-slab
 * (`m1`, sampled from the precomputed LUTs using camera-local light) — matching `sky.wgsl` and
 * `atmosphere.wgsl` identically across all altitudes, presets, and times of day.
 */
export function evalTerrainAtmosphereCpu(
  ring: RingSpec,
  setup: SkyCameraSetup,
  luts: AtmosLutTables,
  timeS: number,
  dx: number,
  dy: number,
  dz: number,
  distM: number,
): AtmosSampleResult {
  if (
    !Number.isFinite(luts.verticalTau) ||
    luts.verticalTau <= 0 ||
    !Number.isFinite(distM) ||
    distM <= 0 ||
    !Number.isFinite(ring.radiusM) ||
    ring.radiusM <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0
  ) {
    return { transmittance: 1, inScatter: [0, 0, 0] };
  }
  const safeTimeS = Number.isFinite(timeS) ? timeS : 0;
  const { m1, m2 } = terrainAirPathAirmasses(ring, setup, dx, dy, dz, distM);
  if (m1 <= 0 && m2 <= 0) {
    return { transmittance: 1, inScatter: [0, 0, 0] };
  }

  const halfW = 0.5 * ring.widthM;
  const camU = Math.min(halfW, Math.max(-halfW, setup.u0Norm * halfW));

  // 1. Far air shell (m2 > 0: above-atmosphere entry or small-ring far-shell re-entry),
  //    shaded identically to sky.wgsl lines 381, 410, 419-421.
  let T2 = 1;
  let farR = 0;
  let farG = 0;
  let farB = 0;
  if (m2 > 0) {
    const tHit = distM / ring.radiusM;
    const phiHit = Math.atan2(tHit * dx, -(tHit * dz - setup.rc));
    const hitSNorm = floorMod(setup.camSNorm + phiHit * INV_TWO_PI, 1);
    const hitUM = Math.min(halfW, Math.max(-halfW, camU + distM * dy));
    lightAtInto(ring, hitSNorm * ring.circumferenceM, hitUM, safeTimeS, scratchHitLight);
    const surfaceLit =
      scratchHitLight.sunVisible * (0.35 + 0.65 * Math.max(scratchHitLight.sunDirLocal[2], 0));
    const far = evalFarAtmosphere(m2 * luts.verticalTau, luts.tintRGB, luts.starColor, surfaceLit);
    T2 = far.transmittance;
    farR = far.inScatter[0];
    farG = far.inScatter[1];
    farB = far.inScatter[2];
  }

  // 2. Near air slab (m1 > 0), sampled from the precomputed LUTs with camera-local illumination
  //    matching sky.wgsl lines 310 & 593-600 so dawn/dusk/eclipse horizons have zero seam.
  let T1 = 1;
  let nearR = 0;
  let nearG = 0;
  let nearB = 0;
  if (m1 > 0) {
    lightAtInto(ring, setup.camSNorm * ring.circumferenceM, camU, safeTimeS, scratchLocalLight);
    const warmth = computeAtmosWarmth(
      ring.light.kind,
      scratchLocalLight.sunVisible,
      scratchLocalLight.sunDirLocal[2],
    );
    const sunCos = computeAtmosSunCos(
      ring.light.kind,
      setup,
      scratchLocalLight.sunDirLocal,
      dx,
      dy,
      dz,
    );
    const near = sampleAtmosLutsCpu(luts, m1, sunCos, scratchLocalLight.skyLight, warmth);
    T1 = near.transmittance;
    nearR = near.inScatter[0];
    nearG = near.inScatter[1];
    nearB = near.inScatter[2];
  }

  // Exact compositing of far-shell followed by near-slab:
  //   out = (terrain * T2 + farScatter) * T1 + nearScatter
  //       = terrain * (T1 * T2) + (farScatter * T1 + nearScatter)
  return {
    transmittance: T1 * T2,
    inScatter: [farR * T1 + nearR, farG * T1 + nearG, farB * T1 + nearB],
  };
}

export const ATMOS_LUT_U_SCALE = (ATMOS_LUT_WIDTH - 1) / ATMOS_LUT_WIDTH;
export const ATMOS_LUT_U_BIAS = 0.5 / ATMOS_LUT_WIDTH;
export const ATMOS_LUT_V_SCALE = (0.5 * (ATMOS_LUT_HEIGHT - 1)) / ATMOS_LUT_HEIGHT;
export const ATMOS_LUT_V_BIAS = 0.5;

/** Shared WGSL warp & LUT coordinate helpers included by both `lut.wgsl` and `atmosphere.wgsl`. */
export const ATMOS_LUT_WGSL = /* wgsl */ `
const ATMOS_LUT_W: f32 = ${ATMOS_LUT_WIDTH}.0;
const ATMOS_LUT_H: f32 = ${ATMOS_LUT_HEIGHT}.0;
const ATMOS_LUT_M_HALF: f32 = ${ATMOS_LUT_M_HALF.toFixed(4)};
const ATMOS_LUT_WARP_K: f32 = ${ATMOS_LUT_WARP_K.toFixed(4)};
const ATMOS_LUT_MAX_M: f32 = ${ATMOS_LUT_MAX_M.toFixed(4)};
const ATMOS_LUT_U_SCALE: f32 = ${ATMOS_LUT_U_SCALE};
const ATMOS_LUT_U_BIAS: f32 = ${ATMOS_LUT_U_BIAS};
const ATMOS_LUT_V_SCALE: f32 = ${ATMOS_LUT_V_SCALE};
const ATMOS_LUT_V_BIAS: f32 = ${ATMOS_LUT_V_BIAS};

fn atmosLutUToAirmass(u: f32) -> f32 {
  let uc = clamp(u, 0.0, 1.0);
  let u2 = uc * uc;
  return (ATMOS_LUT_M_HALF * u2) / max(1.0 - ATMOS_LUT_WARP_K * u2, 1e-6);
}

fn atmosAirmassToLutU(airmass: f32) -> f32 {
  let m = clamp(airmass, 0.0, ATMOS_LUT_MAX_M);
  return sqrt(m / fma(m, ATMOS_LUT_WARP_K, ATMOS_LUT_M_HALF));
}

fn atmosLutVToSunCos(v: f32) -> f32 {
  return clamp(clamp(v, 0.0, 1.0) * 2.0 - 1.0, -1.0, 1.0);
}

fn atmosSunCosToLutV(sunCos: f32) -> f32 {
  return clamp(sunCos * 0.5 + 0.5, 0.0, 1.0);
}

fn atmosTexelCenterUv(p: f32, size: f32) -> f32 {
  return (0.5 + clamp(p, 0.0, 1.0) * (size - 1.0)) / size;
}

fn atmosFastLutUv(m1: f32, sunCos: f32) -> vec2<f32> {
  let m = clamp(m1, 0.0, ATMOS_LUT_MAX_M);
  let u = sqrt(m / fma(m, ATMOS_LUT_WARP_K, ATMOS_LUT_M_HALF));
  let sc = clamp(sunCos, -1.0, 1.0);
  return vec2<f32>(
    fma(u, ATMOS_LUT_U_SCALE, ATMOS_LUT_U_BIAS),
    fma(sc, ATMOS_LUT_V_SCALE, ATMOS_LUT_V_BIAS),
  );
}
`;
