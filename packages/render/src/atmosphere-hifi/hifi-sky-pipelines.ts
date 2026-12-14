// Pipeline descriptors, WGSL builder, and star-cover helpers extracted from `hifi-sky-pass.ts`
// to keep individual source modules compact cleanly under the repository `max-loc` budget (#6262).
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { SKY_ARTIFICIAL_WGSL } from '../sky/artificial/index.ts';
import { SKY_ATMOS_WGSL } from '../sky/atmosphere.ts';
import { CYLINDER_SOURCES_SKY_WGSL, type CylinderSourcesMode } from '../sky/cylinder-sources.ts';
import { SKY_LIGHT_WGSL } from '../sky/light-compat.ts';
import { SKY_ENDCAP_WGSL } from '../sky/oneill.ts';
import commonWgsl from './common.wgsl?raw';
import hifiSkyBodyWgsl from './hifi-sky.wgsl?raw';
import { hifiPrecisionHeaderWgsl } from './wgsl-precision.ts';

/** Builds the order-500 hi-fi sky shader with `f16` or `f32` precision aliases. */
export function buildHifiSkyShaderWgsl(useF16 = false): string {
  return `${hifiPrecisionHeaderWgsl(useF16)}\n${FRAME_UNIFORMS_WGSL}\n${SKY_LIGHT_WGSL}\n${SKY_ATMOS_WGSL}\n${SKY_ARTIFICIAL_WGSL}\n${SKY_ENDCAP_WGSL}\n${CYLINDER_SOURCES_SKY_WGSL}\n${commonWgsl}\n${hifiSkyBodyWgsl}`;
}

export const HIFI_SKY_SHADER_WGSL = buildHifiSkyShaderWgsl(false);

/** Pipeline variants: 36 scheme-lit (see `hifiSkyPipelineSlot`) times 3 cylinder-source modes. */
export const HIFI_SKY_PIPELINE_SLOTS = 36 * 3;

export function finiteNonNeg(v: number | undefined, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback;
}

export function clamp(x: number, lo: number, hi: number): number {
  if (!Number.isFinite(x)) return lo;
  return Math.min(hi, Math.max(lo, x));
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(edge0) || !Number.isFinite(edge1) || !Number.isFinite(x)) return 0;
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Conservative `[0, 1]` atmospheric cover factor packed into `sky.hifi.w` (float32-rounded so CPU
 * pipeline selection and WGSL smooth fades agree bit-for-bit).
 */
export function computeHifiSkyStarCover(
  insideAir: boolean,
  skyLightF32: number,
  density: number,
  verticalTau: number,
  starLuminositySun: number,
  heightM: number,
  airThicknessM: number,
  absU0NormF32: number,
): number {
  if (!insideAir || airThicknessM <= 0) return 0;
  const densityCover = smoothstep(0.45, 0.85, density);
  const tauCover = smoothstep(0.06, 0.12, verticalTau);
  const lumCover = smoothstep(0.35, 0.75, starLuminositySun);
  const scaleHeightM = Math.max(1000, airThicknessM * 0.28);
  const altCover = smoothstep(0.35, 0.7, Math.exp(-Math.max(0, heightM) / scaleHeightM));
  const rimCover = 1 - smoothstep(0.96, 1.0, absU0NormF32);
  return Math.fround(
    clamp(skyLightF32, 0, 1) * densityCover * tauCover * lumCover * altCover * rimCover,
  );
}

const STAR_MODE_0_COVER_F32 = Math.fround(0.85);
const STAR_MODE_1_COVER_F32 = Math.fround(0.22);

/**
 * Picks the `HSKY_STAR_MODE` specialization strictly at points where the matching WGSL fade in
 * `hskyStarfieldVisible` has already reached `0` (`nightFade2 = 0` at `0.22`, `dayFade1 = 0` at `0.85`).
 */
export function selectHifiSkyStarMode(starCoverF32: number): 0 | 1 | 2 {
  return starCoverF32 >= STAR_MODE_0_COVER_F32 ? 0 : starCoverF32 >= STAR_MODE_1_COVER_F32 ? 1 : 2;
}

export function hifiSkyPipelineSlot(
  lightKind: 0 | 1 | 2,
  starMode: 0 | 1 | 2,
  insideAir: boolean,
  isCapped: boolean,
  cylMode: CylinderSourcesMode = 0,
): number {
  return (
    (((lightKind * 3 + starMode) * 2 + (insideAir ? 1 : 0)) * 2 + (isCapped ? 1 : 0)) * 3 + cylMode
  );
}

export function buildHifiSkyPipelineDesc(
  module: GPUShaderModule,
  layout: GPUPipelineLayout,
  lightKind: 0 | 1 | 2,
  starMode: 0 | 1 | 2,
  insideAir: boolean,
  isCapped: boolean,
  cylMode: CylinderSourcesMode = 0,
  hasBands = false,
  fullCylAir = false,
): GPURenderPipelineDescriptor {
  return {
    label: `hifi-sky k${lightKind}-s${starMode}-${insideAir ? 'air' : 'gen'}-${isCapped ? 'cap' : 'rim'}${cylMode !== 0 ? `-cyl${cylMode}` : ''}${hasBands ? '-bands' : ''}${fullCylAir ? '-fullair' : ''}`,
    layout,
    vertex: { module, entryPoint: 'vs' },
    fragment: {
      module,
      entryPoint: 'fs',
      targets: [{ format: SCENE_COLOR_FORMAT }],
      constants: {
        HSKY_LIGHT_KIND: lightKind,
        HSKY_STAR_MODE: starMode,
        HSKY_INSIDE_AIR: insideAir ? 1 : 0,
        HSKY_IS_CAPPED: isCapped ? 1 : 0,
        ...(cylMode !== 0 ? { HSKY_CYL_SOURCES: cylMode } : {}),
        ...(hasBands ? { HSKY_HAS_BANDS: 1 } : {}),
        ...(fullCylAir ? { HSKY_FULL_CYL_AIR: 1 } : {}),
      },
    },
    depthStencil: {
      format: SCENE_DEPTH_FORMAT,
      depthWriteEnabled: false,
      depthCompare: 'equal',
    },
    primitive: { topology: 'triangle-list' },
  };
}
