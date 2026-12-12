// WGSL light functions included by the sky pass (@arcward/render).
// Kept beside its line-for-line TypeScript mirror in `./light-mirror.ts` so unit tests verify
// CPU and shader agreement across all schemes.

import { artificialLightWgsl } from '../artificial/artificial-wgsl.ts';
import { cylinderSourcesWgsl } from './cylinder-sources-wgsl.ts';

export const lightWgsl: string = /* wgsl */ `
const LIGHT_TWO_PI: f32 = 6.283185307179586;
const LIGHT_HALF_PI: f32 = 1.5707963267948966;

struct LightSampleWgsl {
  sunDirLocal: vec3<f32>,
  sunVisible: f32,
  skyLight: f32,
};

${artificialLightWgsl}
${cylinderSourcesWgsl}

fn lightPlateEdgeAngle(phi: f32, pOverR: f32) -> f32 {
  if (phi >= LIGHT_HALF_PI) {
    return LIGHT_HALF_PI;
  }
  if (phi <= -LIGHT_HALF_PI) {
    return -LIGHT_HALF_PI;
  }
  let c = cos(phi);
  if (c <= pOverR) {
    return select(-LIGHT_HALF_PI, LIGHT_HALF_PI, phi >= 0.0);
  }
  return atan2(pOverR * sin(phi), 1.0 - pOverR * c);
}

// Evaluates lighting at any ring point (sNorm in [0, 1), uNorm in [-1, 1]) from all 4
// individual vec4 rows of FrameUniforms.light packed by @arcward/light lightUniforms().
// Prefer this over passing array<vec4<f32>, 4> by value in fragment shaders that call it
// multiple times (avoids an Apple Metal 3 MTLCompiler internal error on array-by-value args).
fn lightSampleAtVec4x4(
  l0: vec4<f32>,
  l1: vec4<f32>,
  l2: vec4<f32>,
  l3: vec4<f32>,
  sNorm: f32,
  uNorm: f32,
) -> LightSampleWgsl {
  let header = l0;
  let p1 = l1;
  let p2 = l2;
  let kind = header.x;
  let alpha = max(header.y, 1e-6);
  let halfWidthOverR = header.z;
  let nightFloor = header.w;

  // Scheme A: shadow squares (kind == 0)
  if (kind < 0.5) {
    let count = p1.x;
    let pOverR = p1.y;
    let halfLen = p1.z;
    let slotPhase0 = p1.w;
    let slotAngle = p2.x;
    let twilightHalf = max(p2.z, 1e-6);

    let f = fract(slotPhase0 - count * sNorm);
    let signedSlot = select(f, f - 1.0, f >= 0.5);
    let delta = signedSlot * slotAngle;

    let betaMinus = lightPlateEdgeAngle(delta - halfLen, pOverR);
    let betaPlus = lightPlateEdgeAngle(delta + halfLen, pOverR);

    let covered = smoothstep(-alpha, alpha, betaPlus) - smoothstep(-alpha, alpha, betaMinus);
    let sunVisible = clamp(1.0 - covered, 0.0, 1.0);

    let twCovered =
      smoothstep(-twilightHalf, twilightHalf, betaPlus) -
      smoothstep(-twilightHalf, twilightHalf, betaMinus);
    let twVisible = clamp(1.0 - twCovered, 0.0, 1.0);
    let skyLight = nightFloor + (1.0 - nightFloor) * (0.7 * sunVisible + 0.3 * twVisible);

    let uOverR = uNorm * halfWidthOverR;
    let sunDirLocal = normalize(vec3<f32>(0.0, -uOverR, 1.0));
    return LightSampleWgsl(sunDirLocal, sunVisible, skyLight);
  }

  // Scheme B: orbital (kind == 1)
  if (kind < 1.5) {
    let cosTilt = p1.x;
    let sinTilt = p1.y;
    let spinPhaseRad = p1.z;
    let twilightLo = p2.x;
    let twilightHi = max(p2.y, twilightLo + 1e-6);

    let psi = LIGHT_TWO_PI * sNorm + spinPhaseRad;
    let sx = cosTilt * sin(psi);
    let sy = sinTilt;
    let sz = cosTilt * cos(psi);

    let sunVisible = smoothstep(-alpha, alpha, sz);
    let tw = smoothstep(twilightLo, twilightHi, sz);
    let skyLight = nightFloor + (1.0 - nightFloor) * tw;
    return LightSampleWgsl(vec3<f32>(sx, sy, sz), sunVisible, skyLight);
  }

  // A closed cylinder's own sources (kind == 3, cylinderSourcesUniforms): rows 1 to 3 are the
  // window, lamp and clock rows. The nearest landing patch gives the strip loop's value at
  // constant cost. Needs all four rows, so only this 4-row entry point reads it.
  if (kind > 2.5) {
    let c = cylSourcesLight(l1, l2, l3, sNorm, true);
    return LightSampleWgsl(c.sunDirLocal, c.sunVisible, c.skyLight);
  }

  // Scheme C: artificial light (kind == 2, axis-line and track-sun)
  return artificialLightSampleAtVec4(l0, l1, l2, l3, sNorm, uNorm);
}

// Backwards-compatible 3-row overload for shaders that only pass light[0..2].
// Artificial brownout segments fall back to dimGain = 0.5 unless lightSampleAtVec4x4 is used.
fn lightSampleAtVec4(
  l0: vec4<f32>,
  l1: vec4<f32>,
  l2: vec4<f32>,
  sNorm: f32,
  uNorm: f32,
) -> LightSampleWgsl {
  return lightSampleAtVec4x4(l0, l1, l2, vec4<f32>(0.5, 0.0, 0.0, 0.0), sNorm, uNorm);
}

// Convenience wrapper taking the full FrameUniforms.light array. For multi-call fragment
// shaders on Apple Metal 3, call lightSampleAtVec4x4(u.light[0], u.light[1], u.light[2], u.light[3], ...) instead.
fn lightSampleAt(light: array<vec4<f32>, 4>, sNorm: f32, uNorm: f32) -> LightSampleWgsl {
  return lightSampleAtVec4x4(light[0], light[1], light[2], light[3], sNorm, uNorm);
}
`;
