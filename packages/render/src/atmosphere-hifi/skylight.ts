// Sky irradiance integrator (`skylight.ts`) matching `demos/proof-of-look/src/wgsl-passes.js` AMBIENT:
// Integrates the Sky-View LUT + distant arch radiance (modulated by `archBrightness` and
// arch own air limb) into `(up, side, down, sunAtCam)` for any surface pass to read.
import type { RingSpec } from '@arcward/core';
import { absS } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { type AtmosLut2D, sampleSkyViewLutCpu, sampleTransmittanceLutCpu } from './luts.ts';
import {
  clamp,
  HIFI_PI,
  HIFI_SOLAR_IRRADIANCE,
  HIFI_TWO_PI,
  type HifiAtmosParams,
  smoothstep,
} from './model.ts';
import type { SkyLightSample } from './tiers.ts';

const SKY_LIGHT_SAMPLES = 128;
const FIB_GOLDEN_ANGLE = 2.39996323;
const INV_SOLAR = 1 / HIFI_SOLAR_IRRADIANCE;
const scratchArchLight = createLightSample();

/** Matches GPU SkyViewLUT twilight scattering visibility policy on orbital vs shadow-plate rings. */
export function effectiveSkyVis(ring: RingSpec, sunVisible: number): number {
  return ring.light.kind === 'orbital' ? 1 : clamp(sunVisible, 0, 1);
}

/**
 * Evaluates analytic ring-arch hit + arch's own air radiance along direction `dir` (local frame).
 * Returns RGB radiance before slab transmittance (`[0, 0, 0]` if ray misses ring band into space).
 */
export function evalArchAndOwnAirCpu(
  ring: RingSpec,
  params: HifiAtmosParams,
  camSNorm: number,
  camUMetres: number,
  camHMetres: number,
  timeS: number,
  dir: readonly [number, number, number],
  sunVis: number,
  cylinderSources: boolean,
): [number, number, number] {
  const R = ring.radiusM;
  const halfW = 0.5 * ring.widthM;
  const eh = camHMetres / R;
  const rc = 1 - eh;
  const dx = dir[0];
  const dy = dir[1];
  const dz = dir[2];

  // Must intersect opposite arc upward into the arch (t > 0, substantial arc angle).
  const a = dx * dx + dz * dz;
  if (a <= 1e-12) return [0, 0, 0];
  const b = rc * dz;
  const cCyl = eh * (2 - eh);
  const disc = b * b + a * cCyl;
  if (disc < 0) return [0, 0, 0];

  const tFar = ((b + Math.sqrt(disc)) / a) * R;
  // Ignore near foreground ground hits (< 0.15 R).
  if (tFar <= 0.15 * R) return [0, 0, 0];

  const uHit = camUMetres + dy * tFar;
  if (Math.abs(uHit) > halfW) return [0, 0, 0];

  // Hit angle round ring -> sample light at arch location.
  const qx = (tFar / R) * dx;
  const qz = (tFar / R) * dz - rc;
  const phi = Math.atan2(qx, -qz);
  const hitSNorm = (((camSNorm + phi / HIFI_TWO_PI) % 1) + 1) % 1;
  const hitS = hitSNorm * ring.circumferenceM;

  frameLightAtInto(
    ring,
    hitS,
    clamp(uHit, -halfW, halfW),
    timeS,
    scratchArchLight,
    cylinderSources,
  );
  const sL = scratchArchLight.sunDirLocal;
  const hitLit = scratchArchLight.sunVisible * smoothstep(-0.02, 0.08, sL[2]);

  // Cylinder inward normal at hit point: (-qx, 0, -qz); dot((-qx, 0, -qz), -dir) = qx*dx + qz*dz.
  const cosV = Math.max(0.02, qx * dx + qz * dz);
  // Arch's own thin air layer: limb blue glow when viewed edge-on (zeroed on vacuum rings).
  const archAirDepth = params.isVacuum ? 0 : 1 - Math.exp(-0.35 / cosV);
  const oceanBlend = clamp(ring.oceanFraction, 0, 1);
  const avgAlbedoR = 0.02 * oceanBlend + 0.28 * (1 - oceanBlend);
  const avgAlbedoG = 0.05 * oceanBlend + 0.24 * (1 - oceanBlend);
  const avgAlbedoB = 0.09 * oceanBlend + 0.16 * (1 - oceanBlend);

  const airLimbR = params.tintRGB[0] * 0.25 * archAirDepth;
  const airLimbG = params.tintRGB[1] * 0.35 * archAirDepth;
  const airLimbB = params.tintRGB[2] * 0.55 * archAirDepth;

  const ndl = Math.max(0, sL[2]);
  const directScale = hitLit * (0.12 + 0.88 * ndl) * (1 - archAirDepth * 0.55) * 1.15;
  const ambFill = 0.015 * scratchArchLight.skyLight;
  const mult = params.archBrightness;
  const sr = params.starRadiance[0] * INV_SOLAR;
  const sg = params.starRadiance[1] * INV_SOLAR;
  const sb = params.starRadiance[2] * INV_SOLAR;

  const totalVis = Math.max(0.02, 0.2 + 0.8 * sunVis);

  return [
    (avgAlbedoR * directScale + airLimbR * hitLit + ambFill) * sr * mult * totalVis,
    (avgAlbedoG * directScale + airLimbG * hitLit + ambFill) * sg * mult * totalVis,
    (avgAlbedoB * directScale + airLimbB * hitLit + ambFill) * sb * mult * totalVis,
  ];
}

/**
 * Pure TypeScript mirror of `skylight.wgsl` (`AMBIENT` compute integration):
 * Integrates 128 uniform Fibonacci hemisphere samples over SkyViewLUT + arch radiance
 * into `(up, side, down, sunAtCam)`. Strictly continuous across horizon crossings.
 */
export function integrateSkyLightCpu(
  ring: RingSpec,
  params: HifiAtmosParams,
  transLut: AtmosLut2D,
  skyView: AtmosLut2D,
  camSNorm: number,
  camUMetres: number,
  camHMetres: number,
  timeS: number,
  sunDir: readonly [number, number, number],
  sunVis: number,
  cylinderSources: boolean,
): SkyLightSample {
  const dw = HIFI_TWO_PI / SKY_LIGHT_SAMPLES;
  let upR = 0;
  let upG = 0;
  let upB = 0;
  let sideR = 0;
  let sideG = 0;
  let sideB = 0;

  for (let i = 0; i < SKY_LIGHT_SAMPLES; i++) {
    const z = 1 - (i + 0.5) / SKY_LIGHT_SAMPLES; // upper hemisphere [0, 1] uniform in solid angle
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    const phi = i * FIB_GOLDEN_ANGLE;
    const dx = Math.cos(phi) * r;
    const dy = Math.sin(phi) * r;
    const dz = z;

    const sv = sampleSkyViewLutCpu(skyView, [dx, dy, dz]);
    const arch = evalArchAndOwnAirCpu(
      ring,
      params,
      camSNorm,
      camUMetres,
      camHMetres,
      timeS,
      [dx, dy, dz],
      sunVis,
      cylinderSources,
    );

    const lr = sv.inScatter[0] + sv.transmittance * arch[0];
    const lg = sv.inScatter[1] + sv.transmittance * arch[1];
    const lb = sv.inScatter[2] + sv.transmittance * arch[2];

    upR += lr * dz * dw;
    upG += lg * dz * dw;
    upB += lb * dz * dw;

    // Horizontal half-hemisphere facing +s tangent (continuous across azimuth).
    const sideW = Math.max(0, dx) * dw;
    sideR += lr * sideW;
    sideG += lg * sideW;
    sideB += lb * sideW;
  }

  const invPi = 1 / HIFI_PI;
  upR *= invPi;
  upG *= invPi;
  upB *= invPi;
  sideR *= invPi;
  sideG *= invPi;
  sideB *= invPi;

  // Smooth ground solar illumination across horizon (continuous as sunDir.z crosses 0).
  const sunGroundT = sampleTransmittanceLutCpu(transLut, params, 0, sunDir[2]);
  const groundNdl = Math.max(0, sunDir[2]);
  const horizonGlow = smoothstep(-0.12, 0.06, sunDir[2]) * clamp(sunVis, 0, 1);
  const sunGroundR = params.starRadiance[0] * INV_SOLAR * sunGroundT[0] * groundNdl * horizonGlow;
  const sunGroundG = params.starRadiance[1] * INV_SOLAR * sunGroundT[1] * groundNdl * horizonGlow;
  const sunGroundB = params.starRadiance[2] * INV_SOLAR * sunGroundT[2] * groundNdl * horizonGlow;

  const downR = params.groundAlbedo[0] * (sunGroundR * 0.8 + upR);
  const downG = params.groundAlbedo[1] * (sunGroundG * 0.8 + upG);
  const downB = params.groundAlbedo[2] * (sunGroundB * 0.8 + upB);

  const sunCamT = sampleTransmittanceLutCpu(transLut, params, camHMetres, sunDir[2]);
  const sunAtCam: [number, number, number] = [
    params.starRadiance[0] * INV_SOLAR * sunCamT[0] * horizonGlow,
    params.starRadiance[1] * INV_SOLAR * sunCamT[1] * horizonGlow,
    params.starRadiance[2] * INV_SOLAR * sunCamT[2] * horizonGlow,
  ];

  return {
    up: [upR, upG, upB],
    side: [sideR + downR * 0.5, sideG + downG * 0.5, sideB + downB * 0.5],
    down: [downR, downG, downB],
    sunAtCam,
  };
}

/** Shared WGSL snippet allowing any lit pass (terrain, trees, groundcover, water) to read SkyLight. */
export const HIFI_SKYLIGHT_WGSL = /* wgsl */ `
struct SkyLightUniforms {
  up: vec4<f32>,       // xyz: up-facing sky irradiance
  side: vec4<f32>,     // xyz: horizontal sky+bounce irradiance
  down: vec4<f32>,     // xyz: ground bounce irradiance
  sunAtCam: vec4<f32>, // xyz: attenuated direct star radiance at camera height
};

fn evalHifiSkyAmbient(sl: SkyLightUniforms, nrmLocal: vec3<f32>) -> vec3<f32> {
  let nz = clamp(nrmLocal.z, -1.0, 1.0);
  let upW = max(nz, 0.0);
  let downW = max(-nz, 0.0);
  let sideW = 1.0 - abs(nz);
  return sl.up.xyz * upW + sl.side.xyz * sideW + sl.down.xyz * downW;
}
`;

// Avoid unused import warning while keeping absS handy for caller convenience.
export const _absS = absS;
