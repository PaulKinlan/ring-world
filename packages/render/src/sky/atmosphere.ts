// Shared flat-slab / thin-shell atmosphere model for render-sky and render-atmosphere
// (docs/tasks/render-atmosphere.md consumes the sky pass's haze parameters and WGSL include
// so terrain aerial perspective joins the sky pass with < 1% discrepancy at the far plane).
import type { RingSpec } from '@arcward/core';

export interface SkyAtmosParams {
  /** Vertical optical depth across one full air shell (haze * density). */
  readonly verticalTau: number;
  /** Linear Rayleigh zenith tint RGB from ring.atmosphere.tintRGB. */
  readonly tintRGB: readonly [number, number, number];
  /** Relative air density (1 = Earth). */
  readonly density: number;
  /** Art-directed haze strength (0 = clear). */
  readonly haze: number;
}

/** Extracts clamped vertical optical depth (`haze * density`), preserving 0 for vacuum rings. */
export function skyVerticalTau(ring: RingSpec): number {
  const density = Math.max(0, ring.atmosphere.density);
  const haze = Math.max(0, ring.atmosphere.haze);
  return Math.min(2.5, Math.max(0, haze * density));
}

/** Extracts clamped atmosphere parameters for one ring. */
export function skyAtmosParams(ring: RingSpec): SkyAtmosParams {
  const density = Math.max(0, ring.atmosphere.density);
  const haze = Math.max(0, ring.atmosphere.haze);
  return {
    verticalTau: skyVerticalTau(ring),
    tintRGB: ring.atmosphere.tintRGB,
    density,
    haze,
  };
}

/** Optical transmittance for airmass `m` and vertical optical depth `verticalTau`. */
export function atmosTransmittance(airmass: number, verticalTau: number): number {
  return Math.exp(-Math.max(0, airmass) * Math.max(0, verticalTau));
}

/**
 * Evaluates near-air in-scattered radiance and transmittance for a ray of optical depth `tau1`.
 * Exact TypeScript mirror of `skyNearAtmosphere` in `SKY_ATMOS_WGSL`.
 */
export function evalNearAtmosphere(
  tau1: number,
  tintRGB: readonly [number, number, number],
  starColor: readonly [number, number, number],
  skyLight: number,
  warmth: number,
  sunCos: number,
): { transmittance: number; inScatter: [number, number, number] } {
  const t = Math.max(0, tau1);
  const T1 = Math.exp(-t);
  const zenR = tintRGB[0] * 0.78;
  const zenG = tintRGB[1] * 0.86;
  const zenB = tintRGB[2] * 0.94;
  const horR = 0.72 * 0.75 + tintRGB[0] * 0.25;
  const horG = 0.82 * 0.75 + tintRGB[1] * 0.25;
  const horB = 0.96 * 0.75 + tintRGB[2] * 0.25;

  const hMix = 1 - Math.exp(-t * 1.15);
  let skyR = zenR + (horR - zenR) * hMix;
  let skyG = zenG + (horG - zenG) * hMix;
  let skyB = zenB + (horB - zenB) * hMix;

  // Twilight / eclipse warmth concentrated toward the horizon and solar azimuth.
  const sunForward = 0.55 + 0.45 * Math.max(0, sunCos);
  const wAmt = Math.min(1, Math.max(0, warmth)) * (1 - Math.exp(-t * 0.75)) * 0.82 * sunForward;
  skyR = skyR + (1.05 - skyR) * wAmt;
  skyG = skyG + (0.46 - skyG) * wAmt;
  skyB = skyB + (0.2 - skyB) * wAmt;

  // Mild Rayleigh + Mie forward phase boost around the star direction.
  const rayleigh = 0.78 + 0.22 * sunCos * sunCos;
  const mie = 0.16 * Math.max(0, sunCos) ** 6 * (1 - Math.exp(-t * 1.4));
  const phase = rayleigh + mie;

  const lightScale = Math.max(0, skyLight) * 1.45 * phase;
  const nightR = tintRGB[0] * 0.008;
  const nightG = tintRGB[1] * 0.011;
  const nightB = tintRGB[2] * 0.016;

  const scatter = 1 - T1;
  return {
    transmittance: T1,
    inScatter: [
      (skyR * starColor[0] * lightScale + nightR) * scatter,
      (skyG * starColor[1] * lightScale + nightG) * scatter,
      (skyB * starColor[2] * lightScale + nightB) * scatter,
    ],
  };
}

/**
 * Evaluates the thin blue atmospheric limb & haze shell over the distant arch (`tau2`).
 * Exact TypeScript mirror of `skyFarAtmosphere` in `SKY_ATMOS_WGSL`.
 */
export function evalFarAtmosphere(
  tau2: number,
  tintRGB: readonly [number, number, number],
  starColor: readonly [number, number, number],
  farLit: number,
): { transmittance: number; inScatter: [number, number, number] } {
  const t = Math.max(0, tau2);
  const T2 = Math.exp(-t);
  const limbMix = 1 - Math.exp(-t * 0.65);
  const baseR = tintRGB[0] * 0.72;
  const baseG = tintRGB[1] * 0.86;
  const baseB = tintRGB[2] * 1.0;
  const limbR = baseR + (0.42 - baseR) * limbMix;
  const limbG = baseG + (0.62 - baseG) * limbMix;
  const limbB = baseB + (0.96 - baseB) * limbMix;
  const scale = Math.max(0, farLit) * 0.22 * (1 - T2);
  return {
    transmittance: T2,
    inScatter: [
      limbR * starColor[0] * scale,
      limbG * starColor[1] * scale,
      limbB * starColor[2] * scale,
    ],
  };
}

/**
 * Shared WGSL atmosphere functions included by `sky.wgsl` and available for `render-atmosphere`
 * (Wave 4) so aerial perspective over terrain matches the sky pass's flat-slab haze seamlessly.
 */
export const SKY_ATMOS_WGSL = /* wgsl */ `
struct SkyAtmosResult {
  transmittance: f32,
  inScatter: vec3<f32>,
};

fn skyNearAtmosphere(
  tau1: f32,
  tintRGB: vec3<f32>,
  starColor: vec3<f32>,
  skyLight: f32,
  warmth: f32,
  sunCos: f32,
) -> SkyAtmosResult {
  let t = max(tau1, 0.0);
  if (t <= 0.0) {
    return SkyAtmosResult(1.0, vec3<f32>(0.0));
  }
  let T1 = exp(-t);
  let zen = tintRGB * vec3<f32>(0.78, 0.86, 0.94);
  let hor = mix(vec3<f32>(0.72, 0.82, 0.96), tintRGB, 0.25);
  var skyCol = mix(zen, hor, 1.0 - exp(-t * 1.15));

  let wClamped = clamp(warmth, 0.0, 1.0);
  if (wClamped > 1e-5) {
    let sunForward = 0.55 + 0.45 * max(sunCos, 0.0);
    let wAmt = wClamped * (1.0 - exp(-t * 0.75)) * 0.82 * sunForward;
    skyCol = mix(skyCol, vec3<f32>(1.05, 0.46, 0.20), wAmt);
  }

  let rayleigh = 0.78 + 0.22 * sunCos * sunCos;
  var mie: f32 = 0.0;
  if (sunCos > 0.0) {
    let sc2 = sunCos * sunCos;
    mie = 0.16 * (sc2 * sc2 * sc2) * (1.0 - exp(-t * 1.4));
  }
  let phase = rayleigh + mie;

  let nightGlow = tintRGB * vec3<f32>(0.008, 0.011, 0.016);
  let nearAir = skyCol * starColor * (max(skyLight, 0.0) * 1.45 * phase) + nightGlow;
  return SkyAtmosResult(T1, nearAir * (1.0 - T1));
}

fn skyFarAtmosphere(
  tau2: f32,
  tintRGB: vec3<f32>,
  starColor: vec3<f32>,
  farLit: f32,
) -> SkyAtmosResult {
  let t = max(tau2, 0.0);
  let T2 = exp(-t);
  let baseLimb = tintRGB * vec3<f32>(0.72, 0.86, 1.0);
  let limbCol = mix(baseLimb, vec3<f32>(0.42, 0.62, 0.96), 1.0 - exp(-t * 0.65));
  let scatter = max(farLit, 0.0) * 0.22 * (1.0 - T2);
  return SkyAtmosResult(T2, limbCol * starColor * scatter);
}
`;
