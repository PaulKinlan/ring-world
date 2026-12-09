// CPU mirrors and table builders for render-atmosphere-hifi LUTs and 3D froxel volume:
//   1. Transmittance LUT (128x32 rgba16float)
//   2. Energy-conserving Multiple-Scattering LUT (32x32 rgba16float, Hillaire 2020)
//   3. Sky-View LUT (192x96 rgba16float): RGB = in-scatter, A = mean slab transmittance
//   4. Aerial-Perspective Froxel Volume (32x16xN rgba16float)

import {
  clamp,
  HIFI_INV_FOUR_PI,
  HIFI_PI,
  HIFI_TWO_PI,
  type HifiAtmosParams,
  lutSlabDistanceM,
  miePhaseCornetteShanks,
  rayleighPhase,
  sampleMediumAtHeight,
  smoothstep,
  transmittanceSlabDistanceM,
} from './model.ts';
import type { HifiAtmosTierSettings } from './tiers.ts';
import {
  buildMultiScatterLutWasm,
  buildSkyViewLutWasm,
  buildTransmittanceLutWasm,
} from './wasm/index.ts';

export const TRANS_COS_MIN = -0.15;

export interface AtmosLut2D {
  readonly width: number;
  readonly height: number;
  readonly data: Float32Array;
}

export interface AtmosFroxelVolumeCpu {
  readonly width: number;
  readonly height: number;
  readonly slices: number;
  readonly maxDistM: number;
  readonly data: Float32Array;
}

/** Monotonic mapping `cosZenith in [-0.15, 1]` -> `u in [0, 1]` concentrating resolution near 0. */
export function transCosToU(cosZ: number): number {
  const c = clamp(cosZ, TRANS_COS_MIN, 1);
  if (c >= 0) return 0.5 + 0.5 * Math.sqrt(c);
  return 0.5 - 0.5 * Math.sqrt(-c / -TRANS_COS_MIN);
}

/** Exact inverse of `transCosToU`: maps `u in [0, 1]` -> `cosZenith in [-0.15, 1]`. */
export function uToTransCos(u: number): number {
  const uc = clamp(u, 0, 1);
  if (uc >= 0.5) {
    const t = 2 * uc - 1;
    return t * t;
  }
  const t = 1 - 2 * uc;
  return TRANS_COS_MIN * t * t;
}

/** Maps sky-view elevation `el in [-pi/2, pi/2]` -> `v in [0, 1]` concentrating near horizon. */
export function skyViewElToV(elRad: number): number {
  const halfPi = HIFI_PI * 0.5;
  const e = clamp(elRad, -halfPi, halfPi);
  const s = e < 0 ? -1 : 1;
  return 0.5 + 0.5 * s * Math.sqrt(Math.abs(e) / halfPi);
}

/** Exact inverse of `skyViewElToV`. */
export function vToSkyViewEl(v: number): number {
  const vc = clamp(v, 0, 1);
  const d = vc - 0.5;
  const s = d < 0 ? -1 : 1;
  const t = 2 * Math.abs(d);
  return s * (HIFI_PI * 0.5) * t * t;
}

export function texelUvFromNorm(p: number, size: number): number {
  const pc = clamp(p, 0, 1);
  return (0.5 + pc * (size - 1)) / size;
}

/** Bilinearly samples a packed RGBA Float32 LUT at normalized `(u, v) in [0, 1]^2` with endpoint-exact texel centers. */
export function sampleLut2DCpu(
  lut: AtmosLut2D,
  u: number,
  v: number,
): [number, number, number, number] {
  const fx = clamp(u, 0, 1) * (lut.width - 1);
  const fy = clamp(v, 0, 1) * (lut.height - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(lut.width - 1, x0 + 1);
  const y1 = Math.min(lut.height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;

  const i00 = (y0 * lut.width + x0) * 4;
  const i10 = (y0 * lut.width + x1) * 4;
  const i01 = (y1 * lut.width + x0) * 4;
  const i11 = (y1 * lut.width + x1) * 4;
  const d = lut.data;
  const out: [number, number, number, number] = [0, 0, 0, 0];
  for (let c = 0; c < 4; c++) {
    const a = (d[i00 + c] ?? 0) * (1 - tx) + (d[i10 + c] ?? 0) * tx;
    const b = (d[i01 + c] ?? 0) * (1 - tx) + (d[i11 + c] ?? 0) * tx;
    out[c] = a * (1 - ty) + b * ty;
  }
  return out;
}

/** Integrates transmittance toward space/star along `(hMetres, cosZ)` using midpoint quadrature. */
export function integrateSlabTransmittanceCpu(
  params: HifiAtmosParams,
  hMetres: number,
  cosZ: number,
  steps = 32,
): [number, number, number] {
  if (params.isVacuum) return [1, 1, 1];
  const distM = transmittanceSlabDistanceM(hMetres, cosZ, params.airThicknessM);
  if (distM <= 0) return [1, 1, 1];

  const dt = distM / steps;
  // Below horizon (cosZ < 0), ray dips slightly into denser air before escaping out the limb.
  const effCos = cosZ >= 0 ? cosZ : cosZ * 0.25;
  let tauR = 0;
  let tauG = 0;
  let tauB = 0;
  for (let i = 0; i < steps; i++) {
    const t = (i + 0.5) * dt;
    const y = clamp(hMetres + effCos * t, 0, params.airThicknessM);
    const med = sampleMediumAtHeight(params, y);
    tauR += med.totalExt[0] * dt;
    tauG += med.totalExt[1] * dt;
    tauB += med.totalExt[2] * dt;
  }
  return [Math.exp(-tauR), Math.exp(-tauG), Math.exp(-tauB)];
}

/** Pure TypeScript reference implementation for `buildTransmittanceLutCpu`. */
export function buildTransmittanceLutCpuTs(
  params: HifiAtmosParams,
  width = 128,
  height = 32,
  steps = 40,
): AtmosLut2D {
  const data = new Float32Array(width * height * 4);
  for (let j = 0; j < height; j++) {
    const v = height > 1 ? j / (height - 1) : 0;
    const h = v * params.airThicknessM;
    for (let i = 0; i < width; i++) {
      const u = width > 1 ? i / (width - 1) : 0;
      const cosZ = uToTransCos(u);
      const t = integrateSlabTransmittanceCpu(params, h, cosZ, steps);
      const idx = (j * width + i) * 4;
      data[idx] = t[0];
      data[idx + 1] = t[1];
      data[idx + 2] = t[2];
      data[idx + 3] = 1;
    }
  }
  return { width, height, data };
}

export function buildTransmittanceLutCpu(
  params: HifiAtmosParams,
  width = 128,
  height = 32,
  steps = 40,
): AtmosLut2D {
  const data = buildTransmittanceLutWasm(params, width, height, steps);
  if (data !== null) return { width, height, data };
  return buildTransmittanceLutCpuTs(params, width, height, steps);
}

export function sampleTransmittanceLutCpu(
  lut: AtmosLut2D,
  params: HifiAtmosParams,
  hMetres: number,
  cosZ: number,
): [number, number, number] {
  if (params.isVacuum || params.airThicknessM <= 0) return [1, 1, 1];
  if (hMetres >= params.airThicknessM && cosZ >= 0) return [1, 1, 1];
  const u = transCosToU(cosZ);
  const v = clamp(hMetres / params.airThicknessM, 0, 1);
  const s = sampleLut2DCpu(lut, u, v);
  return [s[0], s[1], s[2]];
}

const MS_DIR_COUNT = 64;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/**
 * Evaluates a single texel of the Hillaire (2020) energy-conserving multiple-scattering LUT.
 * Exposed for unit verification of single-scattering albedo = 1 conservation.
 */
export function evalMultiScatterPointCpu(
  params: HifiAtmosParams,
  transLut: AtmosLut2D,
  hMetres: number,
  sunCosZenith: number,
  raySteps = 20,
): {
  psiMs: [number, number, number];
  fMs: [number, number, number];
  l2: [number, number, number];
} {
  if (params.isVacuum || params.airThicknessM <= 0) {
    return { psiMs: [0, 0, 0], fMs: [0, 0, 0], l2: [0, 0, 0] };
  }

  let l2R = 0;
  let l2G = 0;
  let l2B = 0;
  let fMsR = 0;
  let fMsG = 0;
  let fMsB = 0;

  const sunHorizonVis = smoothstep(-0.12, 0.06, sunCosZenith);
  const sunGroundT = sampleTransmittanceLutCpu(transLut, params, 0, sunCosZenith);
  const groundNdl = Math.max(0, sunCosZenith);

  for (let d = 0; d < MS_DIR_COUNT; d++) {
    // Stratified Fibonacci sphere sample (exact 1/N uniform solid angle weight).
    const z = 1 - (2 * (d + 0.5)) / MS_DIR_COUNT;
    const dist = lutSlabDistanceM(hMetres, z, params.airThicknessM);
    const dt = dist / raySteps;

    let accTR = 1;
    let accTG = 1;
    let accTB = 1;
    let rayLR = 0;
    let rayLG = 0;
    let rayLB = 0;
    let rayFR = 0;
    let rayFG = 0;
    let rayFB = 0;

    for (let s = 0; s < raySteps; s++) {
      const tMid = (s + 0.5) * dt;
      const y = clamp(hMetres + z * tMid, 0, params.airThicknessM);
      const med = sampleMediumAtHeight(params, y);
      const sunT = sampleTransmittanceLutCpu(transLut, params, y, sunCosZenith);

      const stepTR = Math.exp(-med.totalExt[0] * dt);
      const stepTG = Math.exp(-med.totalExt[1] * dt);
      const stepTB = Math.exp(-med.totalExt[2] * dt);

      const integR = med.totalExt[0] > 1e-12 ? (1 - stepTR) / med.totalExt[0] : dt;
      const integG = med.totalExt[1] > 1e-12 ? (1 - stepTG) / med.totalExt[1] : dt;
      const integB = med.totalExt[2] > 1e-12 ? (1 - stepTB) / med.totalExt[2] : dt;

      // Second-order scattered radiance (isotropic 1/(4pi) phase * direct sun radiance).
      rayLR +=
        accTR *
        med.totalScat[0] *
        HIFI_INV_FOUR_PI *
        params.starRadiance[0] *
        sunT[0] *
        sunHorizonVis *
        integR;
      rayLG +=
        accTG *
        med.totalScat[1] *
        HIFI_INV_FOUR_PI *
        params.starRadiance[1] *
        sunT[1] *
        sunHorizonVis *
        integG;
      rayLB +=
        accTB *
        med.totalScat[2] *
        HIFI_INV_FOUR_PI *
        params.starRadiance[2] *
        sunT[2] *
        sunHorizonVis *
        integB;

      // Isotropic transfer factor f_ms: fraction of unit ambient luminance scattered back.
      rayFR += accTR * med.totalScat[0] * integR;
      rayFG += accTG * med.totalScat[1] * integG;
      rayFB += accTB * med.totalScat[2] * integB;

      accTR *= stepTR;
      accTG *= stepTG;
      accTB *= stepTB;
    }

    // Downward ray hits the ring floor at h = 0: diffuse ground bounce contributes to L_2nd & f_ms.
    if (z < 0 && -z * 450_000 > hMetres) {
      rayLR +=
        accTR *
        (params.groundAlbedo[0] / HIFI_PI) *
        groundNdl *
        params.starRadiance[0] *
        sunGroundT[0] *
        sunHorizonVis;
      rayLG +=
        accTG *
        (params.groundAlbedo[1] / HIFI_PI) *
        groundNdl *
        params.starRadiance[1] *
        sunGroundT[1] *
        sunHorizonVis;
      rayLB +=
        accTB *
        (params.groundAlbedo[2] / HIFI_PI) *
        groundNdl *
        params.starRadiance[2] *
        sunGroundT[2] *
        sunHorizonVis;
      rayFR += accTR * params.groundAlbedo[0];
      rayFG += accTG * params.groundAlbedo[1];
      rayFB += accTB * params.groundAlbedo[2];
    }

    l2R += rayLR;
    l2G += rayLG;
    l2B += rayLB;
    fMsR += rayFR;
    fMsG += rayFG;
    fMsB += rayFB;
  }

  const invN = 1 / MS_DIR_COUNT;
  const avgL2: [number, number, number] = [l2R * invN, l2G * invN, l2B * invN];
  const avgF: [number, number, number] = [
    clamp(fMsR * invN, 0, 0.9999),
    clamp(fMsG * invN, 0, 0.9999),
    clamp(fMsB * invN, 0, 0.9999),
  ];

  // Geometric series sum: L_2nd / (1 - f_ms). Clamping denominator at 1e-4 preserves finite limit when albedo=1.
  const psiMs: [number, number, number] = [
    avgL2[0] / Math.max(1 - avgF[0], 1e-4),
    avgL2[1] / Math.max(1 - avgF[1], 1e-4),
    avgL2[2] / Math.max(1 - avgF[2], 1e-4),
  ];
  return { psiMs, fMs: avgF, l2: avgL2 };
}

/** Pure TypeScript reference implementation for `buildMultiScatterLutCpu`. */
export function buildMultiScatterLutCpuTs(
  params: HifiAtmosParams,
  transLut: AtmosLut2D,
  size = 32,
  raySteps = 20,
): AtmosLut2D {
  const data = new Float32Array(size * size * 4);
  for (let j = 0; j < size; j++) {
    const v = size > 1 ? j / (size - 1) : 0;
    const h = v * params.airThicknessM;
    for (let i = 0; i < size; i++) {
      const u = size > 1 ? i / (size - 1) : 0;
      const sunCos = u * 2 - 1;
      const res = evalMultiScatterPointCpu(params, transLut, h, sunCos, raySteps);
      const idx = (j * size + i) * 4;
      data[idx] = res.psiMs[0];
      data[idx + 1] = res.psiMs[1];
      data[idx + 2] = res.psiMs[2];
      data[idx + 3] = (res.fMs[0] + res.fMs[1] + res.fMs[2]) / 3;
    }
  }
  return { width: size, height: size, data };
}

export function buildMultiScatterLutCpu(
  params: HifiAtmosParams,
  transLut: AtmosLut2D,
  size = 32,
  raySteps = 20,
): AtmosLut2D {
  const data = buildMultiScatterLutWasm(params, transLut, size, raySteps);
  if (data !== null) return { width: size, height: size, data };
  return buildMultiScatterLutCpuTs(params, transLut, size, raySteps);
}

export function sampleMultiScatterCpu(
  msLut: AtmosLut2D,
  params: HifiAtmosParams,
  hMetres: number,
  sunCosZenith: number,
): [number, number, number] {
  if (params.isVacuum || params.airThicknessM <= 0) return [0, 0, 0];
  const u = clamp(sunCosZenith * 0.5 + 0.5, 0, 1);
  const v = clamp(hMetres / params.airThicknessM, 0, 1);
  const s = sampleLut2DCpu(msLut, u, v);
  return [s[0], s[1], s[2]];
}

/** Ray-marches atmospheric single + multiple scattering over distance `maxDistM` from `camHMetres`. */
export function integrateSkyRayCpu(
  params: HifiAtmosParams,
  transLut: AtmosLut2D,
  msLut: AtmosLut2D,
  camHMetres: number,
  dir: readonly [number, number, number],
  sunDir: readonly [number, number, number],
  sunVis: number,
  maxDistM: number,
  steps: number,
): { inScatter: [number, number, number]; transmittance: [number, number, number] } {
  if (params.isVacuum || maxDistM <= 0 || params.airThicknessM <= 0) {
    return { inScatter: [0, 0, 0], transmittance: [1, 1, 1] };
  }

  const dz = dir[2];
  const mu = clamp(dir[0] * sunDir[0] + dir[1] * sunDir[1] + dz * sunDir[2], -1, 1);
  const pr = rayleighPhase(mu);
  const pm = miePhaseCornetteShanks(mu, params.mieG);
  const sunHorizonVis = smoothstep(-0.12, 0.06, sunDir[2]) * clamp(sunVis, 0, 1);

  let accTR = 1;
  let accTG = 1;
  let accTB = 1;
  let lR = 0;
  let lG = 0;
  let lB = 0;
  let tPrev = 0;

  for (let i = 0; i < steps; i++) {
    const fMid = (i + 0.5) / steps;
    const fNext = (i + 1) / steps;
    // Quadratic concentration puts higher resolution near the camera (matching proof-of-look:229).
    const tMid = maxDistM * fMid * fMid;
    const tNext = maxDistM * fNext * fNext;
    const dt = tNext - tPrev;
    tPrev = tNext;

    const y = clamp(camHMetres + dz * tMid, 0, params.airThicknessM);
    const med = sampleMediumAtHeight(params, y);
    const sunT = sampleTransmittanceLutCpu(transLut, params, y, sunDir[2]);
    const ms = sampleMultiScatterCpu(msLut, params, y, sunDir[2]);

    const stepTR = Math.exp(-med.totalExt[0] * dt);
    const stepTG = Math.exp(-med.totalExt[1] * dt);
    const stepTB = Math.exp(-med.totalExt[2] * dt);

    const integR = med.totalExt[0] > 1e-12 ? (1 - stepTR) / med.totalExt[0] : dt;
    const integG = med.totalExt[1] > 1e-12 ? (1 - stepTG) / med.totalExt[1] : dt;
    const integB = med.totalExt[2] > 1e-12 ? (1 - stepTB) / med.totalExt[2] : dt;

    const sunLitR = params.starRadiance[0] * sunT[0] * sunHorizonVis;
    const sunLitG = params.starRadiance[1] * sunT[1] * sunHorizonVis;
    const sunLitB = params.starRadiance[2] * sunT[2] * sunHorizonVis;

    const nightR = params.tintRGB[0] * 0.004 * med.totalExt[0];
    const nightG = params.tintRGB[1] * 0.0055 * med.totalExt[1];
    const nightB = params.tintRGB[2] * 0.008 * med.totalExt[2];

    const sR =
      (med.rayScat[0] * pr + med.mieScat * pm) * sunLitR + med.totalScat[0] * ms[0] + nightR;
    const sG =
      (med.rayScat[1] * pr + med.mieScat * pm) * sunLitG + med.totalScat[1] * ms[1] + nightG;
    const sB =
      (med.rayScat[2] * pr + med.mieScat * pm) * sunLitB + med.totalScat[2] * ms[2] + nightB;

    lR += accTR * sR * integR;
    lG += accTG * sG * integG;
    lB += accTB * sB * integB;

    accTR *= stepTR;
    accTG *= stepTG;
    accTB *= stepTB;
  }

  return {
    inScatter: [lR, lG, lB],
    transmittance: [accTR, accTG, accTB],
  };
}

/** Pure TypeScript reference implementation for `buildSkyViewLutCpu`. */
export function buildSkyViewLutCpuTs(
  params: HifiAtmosParams,
  transLut: AtmosLut2D,
  msLut: AtmosLut2D,
  camHMetres: number,
  sunDir: readonly [number, number, number],
  sunVis: number,
  width = 192,
  height = 96,
  steps = 24,
): AtmosLut2D {
  const data = new Float32Array(width * height * 4);
  for (let j = 0; j < height; j++) {
    const v = height > 1 ? j / (height - 1) : 0.5;
    const el = vToSkyViewEl(v);
    const cosEl = Math.cos(el);
    const dz = Math.sin(el);
    const dist = lutSlabDistanceM(camHMetres, dz, params.airThicknessM);
    for (let i = 0; i < width; i++) {
      const u = width > 1 ? i / (width - 1) : 0;
      const az = u * HIFI_TWO_PI;
      const dx = Math.cos(az) * cosEl;
      const dy = Math.sin(az) * cosEl;
      const res = integrateSkyRayCpu(
        params,
        transLut,
        msLut,
        camHMetres,
        [dx, dy, dz],
        sunDir,
        sunVis,
        dist,
        steps,
      );
      const idx = (j * width + i) * 4;
      data[idx] = res.inScatter[0];
      data[idx + 1] = res.inScatter[1];
      data[idx + 2] = res.inScatter[2];
      data[idx + 3] = (res.transmittance[0] + res.transmittance[1] + res.transmittance[2]) / 3;
    }
  }
  return { width, height, data };
}

export function buildSkyViewLutCpu(
  params: HifiAtmosParams,
  transLut: AtmosLut2D,
  msLut: AtmosLut2D,
  camHMetres: number,
  sunDir: readonly [number, number, number],
  sunVis: number,
  width = 192,
  height = 96,
  steps = 24,
): AtmosLut2D {
  const data = buildSkyViewLutWasm(
    params,
    transLut,
    msLut,
    camHMetres,
    sunDir,
    sunVis,
    width,
    height,
    steps,
  );
  if (data !== null) return { width, height, data };
  return buildSkyViewLutCpuTs(
    params,
    transLut,
    msLut,
    camHMetres,
    sunDir,
    sunVis,
    width,
    height,
    steps,
  );
}

export function sampleSkyViewLutCpu(
  skyView: AtmosLut2D,
  dir: readonly [number, number, number],
): { inScatter: [number, number, number]; transmittance: number } {
  let az = Math.atan2(dir[1], dir[0]);
  if (az < 0) az += HIFI_TWO_PI;
  const el = Math.asin(clamp(dir[2], -1, 1));
  const u = az / HIFI_TWO_PI;
  const v = skyViewElToV(el);
  const s = sampleLut2DCpu(skyView, u, v);
  return { inScatter: [s[0], s[1], s[2]], transmittance: s[3] };
}

/** Builds a CPU mirror of the 3D aerial-perspective froxel volume along an arbitrary column direction. */
export function buildFroxelRaySlicesCpu(
  params: HifiAtmosParams,
  transLut: AtmosLut2D,
  msLut: AtmosLut2D,
  tier: HifiAtmosTierSettings,
  camHMetres: number,
  dir: readonly [number, number, number],
  sunDir: readonly [number, number, number],
  sunVis: number,
): { distancesM: number[]; inScatter: [number, number, number][]; transmittances: number[] } {
  const distancesM: number[] = [];
  const inScatter: [number, number, number][] = [];
  const transmittances: number[] = [];
  const maxDist = Math.min(
    tier.froxelMaxDistM,
    lutSlabDistanceM(camHMetres, dir[2], params.airThicknessM),
  );
  const denom = Math.max(tier.froxelSlices - 1, 1);
  for (let s = 0; s < tier.froxelSlices; s++) {
    if (s === 0) {
      distancesM.push(0);
      inScatter.push([0, 0, 0]);
      transmittances.push(1);
      continue;
    }
    const f = s / denom;
    const d = tier.froxelMaxDistM * f * f;
    const dClamped = Math.min(d, maxDist);
    const res = integrateSkyRayCpu(
      params,
      transLut,
      msLut,
      camHMetres,
      dir,
      sunDir,
      sunVis,
      dClamped,
      Math.max(4, Math.round(f * 24)),
    );
    distancesM.push(d);
    inScatter.push(res.inScatter);
    transmittances.push((res.transmittance[0] + res.transmittance[1] + res.transmittance[2]) / 3);
  }
  return { distancesM, inScatter, transmittances };
}

// Unused import suppression check for GOLDEN_ANGLE kept in module constants for skylight.ts parity.
export const HIFI_FIB_GOLDEN_ANGLE = GOLDEN_ANGLE;
