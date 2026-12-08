// Compatibility bridge with @arcward/light's 16-float FrameUniforms.light layout and WGSL API
// (aligned with PR #123 / board #24 and #28).
//
// Once @arcward/light merges to main, SkyPass automatically reads `frame.light` whenever
// `frame.light[0].y > 0.0` (i.e. lightUniforms populated it); if render-core's placeholder
// `defaultLight` zeroed `frame.light`, SkyPass falls back cleanly to `packSkyLightBlock`.
import { floorMod, type RingSpec } from '@arcward/core';
import type { LightFill } from '../frame/uniforms.ts';
import { ringFraction } from '../frame/view.ts';

const TWO_PI = 2 * Math.PI;
const NIGHT_SKY_FLOOR = 0.02;
const ORBITAL_TWILIGHT_LO = -0.18;
const ORBITAL_TWILIGHT_HI = 0.35;

/** Day length in seconds for a ring spec (matches @arcward/light dayLengthS). */
export function skyDayLengthS(spec: RingSpec): number {
  switch (spec.light.kind) {
    case 'squares':
      return spec.light.plates.periodS / Math.max(1, spec.light.plates.count);
    case 'orbital':
      return spec.light.orbit.dayLengthS;
    case 'artificial':
      return spec.light.artificial.dayLengthS;
  }
}

/**
 * Packs the 16-float `FrameUniforms.light` block identically to `@arcward/light`'s
 * `lightUniforms(spec, timeS, out)`. Allocates nothing.
 */
export function packSkyLightBlock(spec: RingSpec, timeS: number, out: Float32Array): void {
  const alpha = Math.max(spec.star.angularRadiusRad, 1e-6);
  const halfWidthOverR = (0.5 * spec.widthM) / spec.radiusM;
  out.fill(0, 0, 16);
  out[1] = alpha;
  out[2] = halfWidthOverR;
  out[3] = NIGHT_SKY_FLOOR;

  if (spec.light.kind === 'squares') {
    const p = spec.light.plates;
    const count = Math.max(1, p.count);
    const dayS = p.periodS / count;
    const slotPhase0 = floorMod((count * p.phase) / TWO_PI + timeS / dayS, 1);
    const plateRingAngle0 = floorMod(p.phase + TWO_PI * floorMod(timeS / p.periodS, 1), TWO_PI);
    out[0] = 0;
    out[4] = count;
    out[5] = p.plateRadiusM / spec.radiusM;
    out[6] = 0.5 * p.angularLength;
    out[7] = slotPhase0;
    out[8] = TWO_PI / count;
    out[9] = plateRingAngle0;
    out[10] = 2 * alpha;
    out[11] = 0;
    return;
  }

  if (spec.light.kind === 'orbital') {
    const o = spec.light.orbit;
    const spinPhaseRad = floorMod(timeS / o.dayLengthS + o.phase / TWO_PI, 1) * TWO_PI;
    out[0] = 1;
    out[4] = Math.cos(o.tiltRad);
    out[5] = Math.sin(o.tiltRad);
    out[6] = spinPhaseRad;
    out[7] = o.tiltRad;
    out[8] = ORBITAL_TWILIGHT_LO;
    out[9] = ORBITAL_TWILIGHT_HI;
    return;
  }

  const a = spec.light.artificial;
  const dayPhase = floorMod(timeS / a.dayLengthS + a.phase / TWO_PI, 1);
  out[0] = 2;
  out[4] = a.kind === 'track-sun' ? 1 : 0;
  out[5] = dayPhase;
  out[6] = a.condition;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / Math.max(1e-12, e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * Evaluates local light at `(sNorm, uNorm)` directly from a packed 16-float light block,
 * matching `lightSampleAt` in WGSL.
 */
export function sampleLightFromBlock(
  light: Float32Array,
  sNorm: number,
  uNorm: number,
): { sunDirLocal: [number, number, number]; sunVisible: number; skyLight: number } {
  const kind = light[0] ?? 0;
  const alpha = Math.max(light[1] ?? 1e-6, 1e-6);
  const halfW = light[2] ?? 0;
  const nightFloor = light[3] ?? NIGHT_SKY_FLOOR;

  if (kind < 0.5) {
    const count = light[4] ?? 0;
    if (count <= 0) {
      return { sunDirLocal: [0, 0, 1], sunVisible: 1, skyLight: 1 };
    }
    const pOverR = light[5] ?? 0.3;
    const halfLen = light[6] ?? 0;
    const slotPhase0 = light[7] ?? 0;
    const slotAngle = light[8] ?? TWO_PI / count;
    const twilightHalf = Math.max(light[10] ?? 2 * alpha, alpha);
    const f = floorMod(slotPhase0 - count * sNorm + 0.5, 1) - 0.5;
    const delta = Math.abs(f) * slotAngle;
    const phiEdge = halfLen - delta;
    const edgeAngle = Math.atan2(pOverR * Math.sin(phiEdge), 1 - pOverR * Math.cos(phiEdge));
    const sunVisible = 1 - smoothstep(-alpha, alpha, edgeAngle);
    const skyLight =
      nightFloor + (1 - nightFloor) * (1 - smoothstep(-twilightHalf, twilightHalf, edgeAngle));
    return { sunDirLocal: [0, 0, 1], sunVisible, skyLight };
  }

  if (kind < 1.5) {
    const cosTilt = light[4] ?? 1;
    const sinTilt = light[5] ?? 0;
    const spinPhase = light[6] ?? 0;
    const twLo = light[8] ?? ORBITAL_TWILIGHT_LO;
    const twHi = light[9] ?? ORBITAL_TWILIGHT_HI;
    const psi = TWO_PI * sNorm + spinPhase;
    const sx = cosTilt * Math.sin(psi);
    const sy = sinTilt;
    const sz = cosTilt * Math.cos(psi);
    const aboveHorizon = smoothstep(-alpha, alpha, sz);
    // Self-occlusion by the opposite side of the ring when tilt is shallow.
    // Computed continuously for sz >= 0 (tExit = 0 when sz <= 0) to avoid any seam at sz == 0.
    const a = Math.max(cosTilt * cosTilt, 1e-6);
    const tExit = (2 * Math.max(sz, 0)) / a;
    const uExit = uNorm * halfW + tExit * sy;
    const pen = alpha * Math.max(tExit, 0.02) + 1e-6;
    const ringOpen = smoothstep(halfW - pen, halfW + pen, Math.abs(uExit));
    const sunVisible = aboveHorizon * ringOpen;
    const skyLight = nightFloor + (1 - nightFloor) * smoothstep(twLo, twHi, sz);
    return { sunDirLocal: [sx, sy, sz], sunVisible, skyLight };
  }

  // Artificial fallback (until #35 light-artificial lands).
  const dayPhase = light[5] ?? 0;
  const condition = light[6] ?? 1;
  const cycle = smoothstep(-0.25, 0.25, Math.cos(TWO_PI * dayPhase));
  const bright = cycle * (0.25 + 0.75 * condition);
  const skyLight = nightFloor + (1 - nightFloor) * bright;
  return { sunDirLocal: [0, 0, 1], sunVisible: bright, skyLight };
}

/**
 * `LightFill` adapter for `Renderer.uniforms.lightFill` (workbenches and tests), packing the
 * exact 16-float light block, `sunDir`, `sunColor`, and `time` vector.
 */
export const skyLightFill: LightFill = (ring, view, sunDir, sunColor, light, time) => {
  packSkyLightBlock(ring, view.timeS, light);
  const sNorm = ringFraction(view.ts0, view.s, ring.circumferenceM);
  const uNorm = ring.widthM > 0 ? view.u / (0.5 * ring.widthM) : 0;
  const sample = sampleLightFromBlock(light, sNorm, uNorm);
  sunDir[0] = sample.sunDirLocal[0];
  sunDir[1] = sample.sunDirLocal[1];
  sunDir[2] = sample.sunDirLocal[2];
  sunDir[3] = sample.sunVisible;
  const c = ring.star.colorRGB;
  sunColor[0] = c[0];
  sunColor[1] = c[1];
  sunColor[2] = c[2];
  sunColor[3] = ring.star.angularRadiusRad;
  const dayS = skyDayLengthS(ring);
  const daySec = dayS > 0 ? floorMod(view.timeS, dayS) : view.timeS;
  time[0] = daySec;
  time[1] = dayS > 0 ? daySec / dayS : 0;
};

/**
 * WGSL mirror of `@arcward/light`'s `lightWgsl` (`LightSampleWgsl`, `lightPlateEdgeAngle`,
 * `lightSampleAtVec4`) matching the exact 16-float `array<vec4<f32>, 4>` layout.
 * Takes `vec4<f32>` registers directly rather than `array<vec4<f32>, 4>` by value to avoid
 * an Apple Metal MTLCompiler internal error on macOS arm64.
 */
export const SKY_LIGHT_WGSL = /* wgsl */ `
const LIGHT_TWO_PI: f32 = 6.283185307179586;

struct LightSampleWgsl {
  sunDirLocal: vec3<f32>,
  sunVisible: f32,
  skyLight: f32,
};

fn lightPlateEdgeAngle(phi: f32, pOverR: f32) -> f32 {
  return atan2(pOverR * sin(phi), 1.0 - pOverR * cos(phi));
}

fn lightSampleAtVec4(
  l0: vec4<f32>,
  l1: vec4<f32>,
  l2: vec4<f32>,
  sNorm: f32,
  uNorm: f32,
) -> LightSampleWgsl {
  let kind = l0.x;
  let alpha = max(l0.y, 1e-6);
  let halfW = l0.z;
  let nightFloor = l0.w;

  if (kind < 0.5) {
    let count = l1.x;
    if (count <= 0.0) {
      return LightSampleWgsl(vec3<f32>(0.0, 0.0, 1.0), 1.0, 1.0);
    }
    let pOverR = l1.y;
    let halfLen = l1.z;
    let slotPhase0 = l1.w;
    let slotAngle = l2.x;
    let twilightHalf = max(l2.z, alpha);
    let f = fract(slotPhase0 - count * sNorm + 0.5) - 0.5;
    let delta = abs(f) * slotAngle;
    let edgeAngle = lightPlateEdgeAngle(halfLen - delta, pOverR);
    let sunVisible = 1.0 - smoothstep(-alpha, alpha, edgeAngle);
    let skyLight = nightFloor + (1.0 - nightFloor) * (1.0 - smoothstep(-twilightHalf, twilightHalf, edgeAngle));
    return LightSampleWgsl(vec3<f32>(0.0, 0.0, 1.0), sunVisible, skyLight);
  }

  if (kind < 1.5) {
    let cosTilt = l1.x;
    let sinTilt = l1.y;
    let spinPhase = l1.z;
    let twLo = l2.x;
    let twHi = l2.y;
    let psi = LIGHT_TWO_PI * sNorm + spinPhase;
    let sx = cosTilt * sin(psi);
    let sy = sinTilt;
    let sz = cosTilt * cos(psi);
    let above = smoothstep(-alpha, alpha, sz);
    let a = max(cosTilt * cosTilt, 1e-6);
    let tExit = (2.0 * max(sz, 0.0)) / a;
    let uExit = uNorm * halfW + tExit * sy;
    let pen = alpha * max(tExit, 0.02) + 1e-6;
    let ringOpen = smoothstep(halfW - pen, halfW + pen, abs(uExit));
    let sunVisible = above * ringOpen;
    let skyLight = nightFloor + (1.0 - nightFloor) * smoothstep(twLo, twHi, sz);
    return LightSampleWgsl(vec3<f32>(sx, sy, sz), sunVisible, skyLight);
  }

  let dayPhase = l1.y;
  let condition = l1.z;
  let cycle = smoothstep(-0.25, 0.25, cos(LIGHT_TWO_PI * dayPhase));
  let bright = cycle * (0.25 + 0.75 * condition);
  let skyLight = nightFloor + (1.0 - nightFloor) * bright;
  return LightSampleWgsl(vec3<f32>(0.0, 0.0, 1.0), bright, skyLight);
}
`;
