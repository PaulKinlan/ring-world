// Shared constants, WGSL assembly, math helpers, and public option/scheme types for SkyPass.
import { FRAME_UNIFORMS_WGSL, PASS_ORDER, type RingSpec } from '@arcward/core';
import { SKY_ARTIFICIAL_WGSL } from './artificial/index.ts';
import { SKY_ATMOS_WGSL } from './atmosphere.ts';
import { CYLINDER_SOURCE_UNIFORM_FLOATS, CYLINDER_SOURCES_SKY_WGSL } from './cylinder-sources.ts';
import { SKY_PASS_ORDER } from './geometry.ts';
import { SKY_LIGHT_WGSL } from './light-compat.ts';
import { SKY_ENDCAP_WGSL } from './oneill.ts';
import skyBodyWgsl from './sky.wgsl?raw';

export { PASS_ORDER, SKY_PASS_ORDER };

/** Feature flag gating this pass until m1-integration turns it on by default. */
export const flag = 'render-sky';

/** Superseded by `?flags=atmo-hifi`, which swaps in `HifiSkyPass` backed by `SkyViewLUT` (#736). */
export const supersededBy: readonly string[] = ['atmo-hifi'];

/** Hue-preserving HDR radiance cap enforced on sky disc, corona, glare, and horizon output. */
export const SKY_HDR_CAP = 42.0;

export const GPU_STAGE_VERTEX =
  typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x01;
export const GPU_STAGE_FRAGMENT =
  typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x02;
export const GPU_BUF_COPY_DST =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x08;
export const GPU_BUF_UNIFORM =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x40;
export const GPU_TEX_COPY_DST =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_DST : 0x02;
export const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;

/** Builds the complete sky WGSL module, optionally enabling hardware `shader-f16` (`enable f16;`). */
export function buildSkyShaderWgsl(useF16 = false): string {
  const body = useF16 ? skyBodyWgsl.replace('alias hf = f32;', 'alias hf = f16;') : skyBodyWgsl;
  const full = `${FRAME_UNIFORMS_WGSL}\n${SKY_LIGHT_WGSL}\n${SKY_ATMOS_WGSL}\n${SKY_ARTIFICIAL_WGSL}\n${SKY_ENDCAP_WGSL}\n${CYLINDER_SOURCES_SKY_WGSL}\n${body}`;
  return useF16 ? `enable f16;\n${full}` : full;
}

/** Full composed `f32` WGSL source for the sky pass. */
export const SKY_SHADER_WGSL = buildSkyShaderWgsl(false);

/** Full composed `shader-f16` WGSL source for the sky pass. */
export const SKY_SHADER_F16_WGSL = buildSkyShaderWgsl(true);

// 11 vec4s + 4 vec4s fallbackLight + 4 vec4s atmosPre + 3 vec4s cylinder sources = 352 bytes.
export const SKY_UNIFORM_FLOATS = 76 + CYLINDER_SOURCE_UNIFORM_FLOATS;
/** Float offset of the packed cylinder sources (`cylWin`, `cylLamp`, `cylClock`). */
export const SKY_CYL_SOURCES_OFFSET = 76;
export const SKY_UNIFORM_BYTES = SKY_UNIFORM_FLOATS * 4;
export const TWO_PI = Math.PI * 2;

export const CONDITION_SCORE: Record<RingSpec['condition'], number> = {
  pristine: 1,
  weathered: 0.85,
  failing: 0.5,
  wrecked: 0.2,
};

export function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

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

export function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore secondary GPU teardown errors (e.g., lost device).
  }
}

function skyArtSegValueCpu(
  idx: number,
  deadMask: number,
  dimMask: number,
  dimGain: number,
): number {
  if (idx < 0 || idx >= 32) return 1;
  if (((deadMask >>> idx) & 1) !== 0) return 0;
  if (((dimMask >>> idx) & 1) !== 0) return dimGain;
  return 1;
}

export function skyArtSegHealthCpu(
  sNorm: number,
  segCountF: number,
  deadMaskF: number,
  dimMaskF: number,
  dimGain: number,
): number {
  const segCount = Math.max(Math.round(segCountF), 1);
  const deadMask = Math.round(Math.max(deadMaskF, 0)) >>> 0;
  const dimMask = Math.round(Math.max(dimMaskF, 0)) >>> 0;
  const sWrap = sNorm - Math.floor(sNorm);
  const scaled = sWrap * segCount;
  const idx = Math.floor(scaled) % segCount;
  const local = scaled - Math.floor(scaled);
  const cur = skyArtSegValueCpu(idx, deadMask, dimMask, dimGain);
  if (local < 0.1) {
    const prevIdx = (idx + segCount - 1) % segCount;
    const prev = skyArtSegValueCpu(prevIdx, deadMask, dimMask, dimGain);
    return prev + (cur - prev) * smoothstep(0, 1, 0.5 + 0.5 * (local / 0.1));
  }
  if (local > 0.9) {
    const nextIdx = (idx + 1) % segCount;
    const next = skyArtSegValueCpu(nextIdx, deadMask, dimMask, dimGain);
    return next + (cur - next) * smoothstep(0, 1, 0.5 + 0.5 * ((1 - local) / 0.1));
  }
  return cur;
}

/** Specialized WGSL `SKY_LIGHT_KIND` index (`0 = squares`, `1 = orbital`, `2 = artificial`). */
export type SkyLightKindIndex = 0 | 1 | 2;

export const ALL_SKY_LIGHT_KINDS: readonly SkyLightKindIndex[] = [0, 1, 2];

/** Maps a ring's lighting scheme to its specialized `SkyPass` pipeline variant (#182). */
export function skyLightKindForRing(ring: RingSpec): SkyLightKindIndex {
  switch (ring.light.kind) {
    case 'squares':
      return 0;
    case 'orbital':
      return 1;
    case 'artificial':
      return 2;
  }
}

export interface SkyPassOptions {
  /** Freeze dynamic sky time (plate motion, orbital sun drift, starfield spin, flicker) for `prefers-reduced-motion` (default false). */
  reducedMotion?: boolean;
}
