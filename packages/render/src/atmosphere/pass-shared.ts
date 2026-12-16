// Shared WGSL composition, GPU constants, specialization keys, and utility helpers for AtmospherePass.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  floorMod,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { lightWgsl } from '@arcward/light';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { SKY_ATMOS_WGSL } from '../sky/atmosphere.ts';
import atmosphereBodyWgsl from './atmosphere.wgsl?raw';
import { ATMOS_LUT_MAX_M, ATMOS_LUT_WGSL } from './lut.ts';
import lutBodyWgsl from './lut.wgsl?raw';

/** Feature flag gating this pass until m1-integration turns it on by default. */
export const flag = 'render-atmosphere';

/** Superseded by `?flags=atmo-hifi`, which provides Hillaire froxel/sky-view aerial perspective (#736). */
export const supersededBy: readonly string[] = ['atmo-hifi'];

/** Full composed WGSL source for the LUT builder pass. */
export const ATMOS_LUT_SHADER_WGSL = `${SKY_ATMOS_WGSL}\n${ATMOS_LUT_WGSL}\n${lutBodyWgsl}`;

/** Builds the aerial perspective screen WGSL, enabling `shader-f16` color math when supported. */
export function buildAtmosShaderWgsl(useShaderF16 = false): string {
  const body = useShaderF16
    ? atmosphereBodyWgsl
        .replace('alias hf = f32;', 'alias hf = f16;')
        .replace('alias hvec3 = vec3<f32>;', 'alias hvec3 = vec3<f16>;')
        .replace('alias hvec4 = vec4<f32>;', 'alias hvec4 = vec4<f16>;')
    : atmosphereBodyWgsl;
  return `${useShaderF16 ? 'enable f16;\n' : ''}${FRAME_UNIFORMS_WGSL}\n${lightWgsl}\n${SKY_ATMOS_WGSL}\n${ATMOS_LUT_WGSL}\n${body}`;
}

/** Finite hue-preserving HDR in-scatter cap (matches `ATMOS_HDR_CAP` in `atmosphere.wgsl`). */
export const ATMOS_HDR_CAP = 32;

/** Full composed WGSL source for the aerial perspective screen pass (pure f32 fallback). */
export const ATMOS_SHADER_WGSL = buildAtmosShaderWgsl(false);

/** Full composed WGSL source for the aerial perspective screen pass (`shader-f16` color math). */
export const ATMOS_SHADER_F16_WGSL = buildAtmosShaderWgsl(true);

export const GPU_STAGE_VERTEX = 0x1;
export const GPU_STAGE_FRAGMENT = 0x2;
export const GPU_BUF_COPY_DST = 0x8;
export const GPU_BUF_UNIFORM = 0x40;
export const GPU_TEX_BINDING = 0x4;
export const GPU_TEX_RENDER_ATTACHMENT = 0x10;

export const LUT_UNIFORM_FLOATS = 8; // 2 vec4s = 32 bytes
export const LUT_UNIFORM_BYTES = LUT_UNIFORM_FLOATS * 4;
export const BLEND_UNIFORM_BYTES = 16; // 1 vec4<f32> (x = warmth)
export const ATMOS_UNIFORM_FLOATS = 48; // 8 vec4s + 4 vec4s fallbackLight = 192 bytes
export const ATMOS_UNIFORM_BYTES = ATMOS_UNIFORM_FLOATS * 4;

export const LUT_FORMAT: GPUTextureFormat = 'rgba16float';

// Slowest exponential in skyNearAtmosphere is exp(-0.75 * tau); at tau >= 20, exp(-15) <= 3.06e-7,
// matching the analytic horizon asymptote to zero rgba16float ULPs when clamped to ATMOS_LUT_MAX_M.
const ATMOS_LUT_SATURATION_TAU = 20;
const ATMOS_INSIDE_FAST_MAX_AIR_OVER_R = Math.fround(0.99);
const ATMOS_SKY_LIGHT_EPS_F32 = Math.fround(1e-5);
export const ATMOS_VARIANT_SLOTS = 128;

export const ATMOS_COLOR_TARGETS: GPUColorTargetState[] = [
  {
    format: SCENE_COLOR_FORMAT,
    // Single-pass HDR aerial perspective blend:
    //   dst.rgb = 1.0 * inScatter + transmittance * dst.rgb
    //   dst.a   = dst.a
    blend: {
      color: { srcFactor: 'one', dstFactor: 'src-alpha', operation: 'add' },
      alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
    },
  },
];

export const ATMOS_DEPTH_STENCIL: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: false,
  depthCompare: 'less',
};

export type AtmosSlabMode = 0 | 1 | 2;
export type AtmosSkyMode = 0 | 1 | 2;
/** Specialized `ATMOS_LIGHT_KIND` override (`0 = squares`, `1 = orbital`, `2 = artificial`, `3 = dynamic`). */
export type AtmosLightKind = 0 | 1 | 2 | 3;

/** Maps a ring's lighting scheme to its `ATMOS_LIGHT_KIND` specialization index. */
export function atmosLightKindForRing(ring: Pick<RingSpec, 'light'>): AtmosLightKind {
  switch (ring.light.kind) {
    case 'squares':
      return 0;
    case 'orbital':
      return 1;
    case 'artificial':
      return 2;
  }
}

/** Returns true when `m = ATMOS_LUT_MAX_M` already saturates `skyNearAtmosphere` (`tau >= 20`). */
export function shouldClampAtmosLut(verticalTau: number): boolean {
  return Math.fround(verticalTau) * ATMOS_LUT_MAX_M >= ATMOS_LUT_SATURATION_TAU;
}

/** Encodes `(slabMode, skyMode, clampLut, lightKind)` specialization overrides into a compact cache index. */
export function atmosPipelineKey(
  slabMode: AtmosSlabMode,
  skyMode: AtmosSkyMode,
  clampLut: boolean,
  lightKind: AtmosLightKind = 3,
): number {
  return ((lightKind & 3) << 5) | (slabMode << 3) | (skyMode << 1) | (clampLut ? 1 : 0);
}

export const DYNAMIC_ATMOS_KEY = atmosPipelineKey(0, 0, false, 3);

/** Every pipeline key `selectAtmosPipelineKey` can return (all precompiled asynchronously in `init`). */
export const PRECOMPILED_ATMOS_KEYS: readonly number[] = [
  atmosPipelineKey(1, 1, true, 3),
  atmosPipelineKey(1, 2, true, 3),
  atmosPipelineKey(1, 1, false, 3),
  atmosPipelineKey(1, 2, false, 3),
  atmosPipelineKey(2, 2, true, 0),
  atmosPipelineKey(2, 2, true, 1),
  atmosPipelineKey(2, 2, true, 2),
  atmosPipelineKey(2, 2, true, 3),
  DYNAMIC_ATMOS_KEY,
];

/** Encodes the exact pipeline specialization key for the float32 uniform words in `AtmosUniforms`. */
export function selectAtmosPipelineKey(
  insideNearSlabF32: number,
  airOverRF32: number,
  airMinusHF32: number,
  rcF32: number,
  verticalTauF32: number,
  skyLightF32: number,
  lightKind: AtmosLightKind = 3,
): number {
  if (insideNearSlabF32 <= 0.5) {
    // Above/outside the local slab: m1 is identically 0, so collapse near-slab override axes
    // and specialize the far-shell (m2) lighting branch on `ATMOS_LIGHT_KIND`.
    return atmosPipelineKey(2, 2, true, lightKind);
  }
  if (!(airOverRF32 < ATMOS_INSIDE_FAST_MAX_AIR_OVER_R && airMinusHF32 >= 0 && rcF32 > 0)) {
    return DYNAMIC_ATMOS_KEY;
  }
  const clampLut = shouldClampAtmosLut(verticalTauF32);
  const skyMode: AtmosSkyMode = skyLightF32 > ATMOS_SKY_LIGHT_EPS_F32 ? 1 : 2;
  return atmosPipelineKey(1, skyMode, clampLut, 3);
}

export const SCATTER_BLEND_WGSL = /* wgsl */ `
@group(0) @binding(0) var<uniform> blendParams: vec4<f32>;
@group(0) @binding(1) var dayTex: texture_2d<f32>;
@group(0) @binding(2) var warmTex: texture_2d<f32>;

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  let x = f32(i32(vid & 1u) * 4 - 1);
  let y = f32(i32(vid >> 1u) * 4 - 1);
  return vec4<f32>(x, y, 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(dayTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let ij = clamp(vec2<i32>(pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  return textureLoad(dayTex, ij, 0) + blendParams.x * textureLoad(warmTex, ij, 0);
}
`;

export interface AtmospherePassStats {
  lutRebuilds: number;
  lastEncodeCpuMs: number;
  lastUploadedBytes: number;
  enabled: boolean;
}

/**
 * Overflow-safe along-ring arc coordinate wrapped into `[0, circ)` using `TILE_BASE_M` modular
 * arithmetic so extreme tile indices (`ts0 = 5 * 2 ** 1018`) stay exact without `absS` overflow.
 */
export function wrapAtmosAbsS(pos: Readonly<Pick<RingPos, 'ts0' | 's'>>, circ: number): number {
  if (
    !(circ > 0) ||
    !Number.isFinite(circ) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return 0;
  }
  const tilesPerCirc = circ / TILE_BASE_M;
  if (Number.isFinite(tilesPerCirc) && tilesPerCirc > 0 && Number.isInteger(tilesPerCirc)) {
    const wrappedTiles = floorMod(pos.ts0, tilesPerCirc);
    const wrapped = floorMod(wrappedTiles * TILE_BASE_M + pos.s, circ);
    return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : 0;
  }
  const direct = absS(pos as RingPos);
  if (Number.isFinite(direct)) {
    const wrapped = floorMod(direct, circ);
    return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : 0;
  }
  const reducedTiles = floorMod(pos.ts0, circ);
  const wrapped = floorMod(reducedTiles * TILE_BASE_M + pos.s, circ);
  return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : 0;
}

export function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export function finiteOr(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

export function finiteNonNeg(v: number, fallback = 0): number {
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

export function createAtmosPassDescriptors() {
  const blendAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'clear',
    storeOp: 'store',
    clearValue: { r: 0, g: 0, b: 0, a: 0 },
  };
  const lutAttachments: [
    GPURenderPassColorAttachment,
    GPURenderPassColorAttachment,
    GPURenderPassColorAttachment,
  ] = [
    {
      view: undefined as unknown as GPUTextureView,
      loadOp: 'clear',
      storeOp: 'store',
      clearValue: { r: 1, g: 1, b: 1, a: 1 },
    },
    {
      view: undefined as unknown as GPUTextureView,
      loadOp: 'clear',
      storeOp: 'store',
      clearValue: { r: 0, g: 0, b: 0, a: 0 },
    },
    {
      view: undefined as unknown as GPUTextureView,
      loadOp: 'clear',
      storeOp: 'store',
      clearValue: { r: 0, g: 0, b: 0, a: 1 },
    },
  ];
  const color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  const depth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  return {
    blendAttachment,
    blendPassDesc: { label: 'atmosphere scatter blend', colorAttachments: [blendAttachment] },
    lutAttachments,
    lutPassDesc: { label: 'atmosphere lut', colorAttachments: lutAttachments },
    color,
    depth,
    passDesc: { label: 'atmosphere', colorAttachments: [color], depthStencilAttachment: depth },
  };
}
