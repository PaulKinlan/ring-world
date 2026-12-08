// Flat-slab / thin-shell Hillaire-style atmosphere LUT mathematics and CPU mirror
// (docs/tasks/render-atmosphere.md).
//
// Consumes `skyVerticalTau`, `evalNearAtmosphere`, and `SKY_ATMOS_WGSL` from `../sky/atmosphere.ts`
// and `ringAirThicknessM` from `../sky/geometry.ts` so aerial perspective over terrain joins the
// analytic sky pass with < 1% discrepancy at the far plane.
import { floorMod, type RingSpec } from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { evalNearAtmosphere, skyVerticalTau } from '../sky/atmosphere.ts';
import { ringAirThicknessM, type SkyCameraSetup } from '../sky/geometry.ts';

/** Texel width of the precomputed transmittance and in-scatter LUTs (airmass axis). */
export const ATMOS_LUT_WIDTH = 128;
/** Texel height of the precomputed LUTs (solar phase cosine axis, [-1, 1]). */
export const ATMOS_LUT_HEIGHT = 64;

/**
 * Non-linear Hillaire-style airmass warp parameters:
 *   m(u) = M_HALF * u^2 / (1 - WARP_K * u^2)
 *   u(m) = sqrt(m / (M_HALF + WARP_K * m))
 * Maps u in [0, 1] monotonically to m in [0, 80] airmasses (0 .. 2,400 km at 30 km air shell),
 * dedicating ~60% of texels to the first 60 km for crisp near-field aerial perspective while
 * retaining smooth precision out to the far terrain horizon.
 */
export const ATMOS_LUT_M_HALF = 2.0;
export const ATMOS_LUT_WARP_K = 0.975;
export const ATMOS_LUT_MAX_M = ATMOS_LUT_M_HALF / (1 - ATMOS_LUT_WARP_K); // 80.0

const TWO_PI = Math.PI * 2;
const INV_TWO_PI = 1 / TWO_PI;

/** Maps normalized LUT coordinate `u in [0, 1]` to airmass `m in [0, ATMOS_LUT_MAX_M]`. */
export function lutUToAirmass(u: number): number {
  const uc = Math.min(1, Math.max(0, u));
  const u2 = uc * uc;
  return (ATMOS_LUT_M_HALF * u2) / Math.max(1 - ATMOS_LUT_WARP_K * u2, 1e-6);
}

/** Exact monotonic inverse of `lutUToAirmass`: maps airmass `m >= 0` to `u in [0, 1]`. */
export function airmassToLutU(airmass: number): number {
  const m = Math.min(ATMOS_LUT_MAX_M, Math.max(0, airmass));
  return Math.sqrt(m / (ATMOS_LUT_M_HALF + ATMOS_LUT_WARP_K * m));
}

/** Maps normalized LUT coordinate `v in [0, 1]` to solar phase cosine `sunCos in [-1, 1]`. */
export function lutVToSunCos(v: number): number {
  return Math.min(1, Math.max(-1, Math.min(1, Math.max(0, v)) * 2 - 1));
}

/** Exact inverse of `lutVToSunCos`: maps `sunCos in [-1, 1]` to `v in [0, 1]`. */
export function sunCosToLutV(sunCos: number): number {
  return Math.min(1, Math.max(0, sunCos * 0.5 + 0.5));
}

/** Converts a parameter `p in [0, 1]` to texel-center UV for a texture of size `size`. */
export function texelCenterUv(p: number, size: number): number {
  const pc = Math.min(1, Math.max(0, p));
  return (0.5 + pc * (size - 1)) / size;
}

export interface TerrainAirSegment {
  /** Optical path through the ring's air shell, in airmasses (pathM / airThicknessM). */
  readonly airmass: number;
  /** Start distance along the ray where air begins (metres, 0 when camera is inside air). */
  readonly startM: number;
  /** End distance along the ray where air ends (metres, <= distM). */
  readonly endM: number;
}

/**
 * Computes the optical airmass `m1` and air-containing distance segment `[startM, endM]` for a
 * ray starting at `setup` in unit local-frame direction `(dx, dy, dz)` and terminating on
 * terrain at distance `distM` metres. Matches `sky.wgsl`'s near-slab air path identically
 * (cancellation-free in metres across all ring scales from 2 m to 100,000 km).
 */
export function terrainAirPathAirmass(
  ring: RingSpec,
  setup: SkyCameraSetup,
  dx: number,
  dy: number,
  dz: number,
  distM: number,
): TerrainAirSegment {
  const airThicknessM = ringAirThicknessM(ring);
  if (airThicknessM <= 0 || distM <= 0 || setup.airOverR <= 0) {
    return { airmass: 0, startM: 0, endM: 0 };
  }

  const R = ring.radiusM;
  const h0 = setup.eh * R;
  const halfW = 0.5 * ring.widthM;
  const camU = setup.u0Norm * halfW;

  let dWallPlaneM = Number.POSITIVE_INFINITY;
  if (Math.abs(dy) > 1e-9) {
    const wallDist = dy > 0 ? halfW - camU : -(halfW + camU);
    const d = wallDist / dy;
    if (d >= 0) dWallPlaneM = d;
  }

  const dClip = Math.min(distM, dWallPlaneM);
  const a = dx * dx + dz * dz;
  const b = setup.rc * dz;
  const discAir = b * b - a * setup.cAir;
  const twoMinusSum = 2 - setup.airOverR - setup.eh;

  // Case 1: camera strictly inside the near air slab (including dry basins below h = 0) and between the rim walls.
  if (setup.eh > -0.1 && setup.eh < setup.airOverR && Math.abs(setup.u0Norm) <= 1) {
    if (b <= 0 || discAir <= 0 || a <= 1e-12) {
      return { airmass: dClip / airThicknessM, startM: 0, endM: dClip };
    }
    const sd = Math.sqrt(discAir);
    // Cancellation-free exit distance in metres: cAir * R = (H_air - h0) * (2 - airOverR - eh).
    const dExitM = ((airThicknessM - h0) * twoMinusSum) / Math.max(b + sd, 1e-12);
    const dEnd = Math.min(dExitM, dClip);
    let m1 = dEnd / airThicknessM;
    // Small-ring far re-entry: if very distant terrain crosses vacuum and re-enters the far air shell.
    const dReenterM = ((b + sd) / a) * R;
    if (dClip > dReenterM) {
      m1 += (dClip - dReenterM) / airThicknessM;
    }
    return { airmass: Math.max(0, m1), startM: 0, endM: Math.max(0, dEnd) };
  }

  // Case 2: camera above the air slab (e.g. flying at 50 km) looking down into the ring air.
  if (setup.eh >= setup.airOverR && a > 1e-12 && discAir >= 0) {
    const sd = Math.sqrt(discAir);
    if (setup.cAir <= 0 || b > 0) {
      const dEnterM =
        b <= 0
          ? ((h0 - airThicknessM) * twoMinusSum) / Math.max(sd - b, 1e-12)
          : ((b + sd) / a) * R;
      if (dClip > dEnterM) {
        return {
          airmass: (dClip - dEnterM) / airThicknessM,
          startM: dEnterM,
          endM: dClip,
        };
      }
    }
  }

  return { airmass: 0, startM: 0, endM: 0 };
}

/**
 * Float32 precision mirror of `atmosphere.wgsl`'s cancellation-free airmass calculation,
 * verifying great-ring precision at h = 2 m, h = 50 km, and grazing horizon rays.
 */
export function terrainAirPathAirmassF32(
  ring: RingSpec,
  setup: SkyCameraSetup,
  dx: number,
  dy: number,
  dz: number,
  distM: number,
): number {
  const f = Math.fround;
  const airThicknessM = f(ringAirThicknessM(ring));
  const dM = f(distM);
  const airOverR = f(setup.airOverR);
  if (airThicknessM <= 0 || dM <= 0 || airOverR <= 0) return 0;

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
      return f(dClip / airThicknessM);
    }
    const sd = f(Math.sqrt(discAir));
    const dExit = f(f(airMinusH * twoMinusSum) / Math.max(f(b + sd), f(1e-12)));
    const dEnd = Math.min(dExit, dClip);
    let m1 = f(dEnd / airThicknessM);
    const dReenter = f(f(f(b + sd) / a) * R);
    if (dClip > dReenter) {
      m1 = f(m1 + f(f(dClip - dReenter) / airThicknessM));
    }
    return Math.max(0, m1);
  }

  if (eh >= airOverR && a > 1e-12 && discAir >= 0) {
    const sd = f(Math.sqrt(discAir));
    if (cAir <= 0 || b > 0) {
      const dEnter =
        b <= 0
          ? f(f(f(-airMinusH) * twoMinusSum) / Math.max(f(sd - b), f(1e-12)))
          : f(f(f(b + sd) / a) * R);
      if (dClip > dEnter) {
        return f(f(dClip - dEnter) / airThicknessM);
      }
    }
  }

  return 0;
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
 * Pure TypeScript mirror of `lut.wgsl`: builds the Hillaire-style flat-slab transmittance,
 * daytime in-scatter, and twilight warmth-delta LUTs using `evalNearAtmosphere` from
 * `packages/render/src/sky/atmosphere.ts`.
 */
export function buildAtmosLutsCpu(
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
 * `(skyLight, warmth)` — exact CPU mirror of `atmosphere.wgsl`.
 */
export function sampleAtmosLutsCpu(
  luts: AtmosLutTables,
  airmass: number,
  sunCos: number,
  skyLight: number,
  warmth: number,
): AtmosSampleResult {
  if (luts.verticalTau <= 0 || airmass <= 0) {
    return { transmittance: 1, inScatter: [0, 0, 0] };
  }
  const u = airmassToLutU(airmass);
  const v = sunCosToLutV(sunCos);

  const tSample = sampleBilinearRgba(luts.transmittance, luts.width, luts.height, u, v);
  const dSample = sampleBilinearRgba(luts.dayScatter, luts.width, luts.height, u, v);
  const wSample = sampleBilinearRgba(luts.warmDelta, luts.width, luts.height, u, v);

  const T = tSample[0];
  const sl = Math.max(0, skyLight);
  const w = Math.min(1, Math.max(0, warmth));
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

const scratchLight = createLightSample();

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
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
    const v = Math.min(1, Math.max(0, sunVisible));
    return 4 * v * (1 - v) * 0.75;
  }
  if (lightKind === 'orbital') {
    const lowWarm = 1 - smoothstep(0, 0.3, sunDirZ);
    return lowWarm * smoothstep(-0.18, 0.04, sunDirZ);
  }
  return 0;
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
  if (lightKind === 'squares') {
    const sx = 0;
    const sy = -setup.u0OverR;
    const sz = setup.rc;
    const invLen = 1 / Math.max(Math.hypot(sx, sy, sz), 1e-5);
    return Math.min(1, Math.max(-1, (dx * sx + dy * sy + dz * sz) * invLen));
  }
  if (lightKind === 'orbital') {
    const invLen = 1 / Math.max(Math.hypot(sunDirLocal[0], sunDirLocal[1], sunDirLocal[2]), 1e-5);
    return Math.min(
      1,
      Math.max(-1, (dx * sunDirLocal[0] + dy * sunDirLocal[1] + dz * sunDirLocal[2]) * invLen),
    );
  }
  return Math.min(1, Math.max(0, dz));
}

/**
 * Integrates shadow-plate / orbital / artificial sky light and twilight warmth along the
 * air-containing ray segment `[startM, endM]` using 3-point Simpson quadrature (`0.25, 0.5, 0.25`).
 * Exact TypeScript mirror of `integrateRayLight` in `atmosphere.wgsl`.
 */
export function integrateRayLightCpu(
  ring: RingSpec,
  setup: SkyCameraSetup,
  timeS: number,
  dx: number,
  dy: number,
  dz: number,
  startM: number,
  endM: number,
): { skyLight: number; warmth: number; sunDir: [number, number, number] } {
  const R = ring.radiusM;
  const halfW = 0.5 * ring.widthM;
  const camU = setup.u0Norm * halfW;

  const evalAt = (dM: number) => {
    const t = dM / R;
    const qx = t * dx;
    const qz = t * dz - setup.rc;
    const phi = Math.atan2(qx, -qz);
    const sNorm = floorMod(setup.camSNorm + phi * INV_TWO_PI, 1);
    const uM = Math.min(halfW, Math.max(-halfW, camU + dM * dy));
    lightAtInto(ring, sNorm * ring.circumferenceM, uM, timeS, scratchLight);
    return {
      skyLight: scratchLight.skyLight,
      warmth: computeAtmosWarmth(
        ring.light.kind,
        scratchLight.sunVisible,
        scratchLight.sunDirLocal[2],
      ),
      sunDir: [
        scratchLight.sunDirLocal[0],
        scratchLight.sunDirLocal[1],
        scratchLight.sunDirLocal[2],
      ] as [number, number, number],
    };
  };

  const p0 = evalAt(startM);
  const pMid = evalAt(0.5 * (startM + endM));
  const p1 = evalAt(endM);

  return {
    skyLight: 0.25 * p0.skyLight + 0.5 * pMid.skyLight + 0.25 * p1.skyLight,
    warmth: 0.25 * p0.warmth + 0.5 * pMid.warmth + 0.25 * p1.warmth,
    sunDir: p0.sunDir,
  };
}

/**
 * Evaluates full terrain aerial perspective on CPU for one pixel ray (`dx, dy, dz`, distance `distM`)
 * using the precomputed LUTs and shadow-plate light integration.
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
  const seg = terrainAirPathAirmass(ring, setup, dx, dy, dz, distM);
  if (seg.airmass <= 0 || luts.verticalTau <= 0) {
    return { transmittance: 1, inScatter: [0, 0, 0] };
  }
  const rayLight = integrateRayLightCpu(ring, setup, timeS, dx, dy, dz, seg.startM, seg.endM);
  const sunCos = computeAtmosSunCos(ring.light.kind, setup, rayLight.sunDir, dx, dy, dz);
  return sampleAtmosLutsCpu(luts, seg.airmass, sunCos, rayLight.skyLight, rayLight.warmth);
}

/** Shared WGSL warp & LUT coordinate helpers included by both `lut.wgsl` and `atmosphere.wgsl`. */
export const ATMOS_LUT_WGSL = /* wgsl */ `
const ATMOS_LUT_W: f32 = ${ATMOS_LUT_WIDTH}.0;
const ATMOS_LUT_H: f32 = ${ATMOS_LUT_HEIGHT}.0;
const ATMOS_LUT_M_HALF: f32 = ${ATMOS_LUT_M_HALF.toFixed(4)};
const ATMOS_LUT_WARP_K: f32 = ${ATMOS_LUT_WARP_K.toFixed(4)};
const ATMOS_LUT_MAX_M: f32 = ${ATMOS_LUT_MAX_M.toFixed(4)};

fn atmosLutUToAirmass(u: f32) -> f32 {
  let uc = clamp(u, 0.0, 1.0);
  let u2 = uc * uc;
  return (ATMOS_LUT_M_HALF * u2) / max(1.0 - ATMOS_LUT_WARP_K * u2, 1e-6);
}

fn atmosAirmassToLutU(airmass: f32) -> f32 {
  let m = clamp(airmass, 0.0, ATMOS_LUT_MAX_M);
  return sqrt(m / (ATMOS_LUT_M_HALF + ATMOS_LUT_WARP_K * m));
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
`;
