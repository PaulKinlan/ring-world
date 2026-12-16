// Shared WGSL composition, WebGPU pipeline targets, uniform layout constants, and vector helpers.
import { FRAME_UNIFORMS_WGSL, type FrameContext, type RingSpec } from '@arcward/core';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import delightersBodyWgsl from './delighters.wgsl?raw';
import { MAX_ARCH_STORMS, MAX_METEOR_SLOTS, MAX_SISTER_RINGS } from './schedule.ts';

/** Feature flag gating this pass (`?flags=sky-delighters`). */
export const flag = 'sky-delighters';

/** Runs immediately after `SkyPass` (260) and before `scene-copy` (270) / `atmosphere` (300). */
export const SKY_DELIGHTERS_PASS_ORDER = 265;
/** Hue-preserving HDR radiance ceiling matching `delighters.wgsl` `SKY_DELIGHTERS_HDR_CAP`. */
export const SKY_DELIGHTERS_HDR_CAP = 6.0;

// Numeric WebGPU bitflags so pure Node tests run cleanly without DOM/WebGPU globals.
export const SHADER_STAGE_VERTEX = 0x1;
export const SHADER_STAGE_FRAGMENT = 0x2;
export const BUFFER_USAGE_UNIFORM = 0x40;
export const BUFFER_USAGE_COPY_DST = 0x8;

const DELIGHTERS_F32_HEADER = ['alias sdf16 = f32;', 'alias sdvec3 = vec3<f32>;'].join('\n');
const DELIGHTERS_F16_HEADER = [
  'enable f16;',
  'alias sdf16 = f16;',
  'alias sdvec3 = vec3<f16>;',
].join('\n');

/**
 * Composes the full WGSL source for `SkyDelightersPass`, enabling `shader-f16` aliases when
 * supported and falling back to pure `f32` otherwise.
 */
export function buildSkyDelightersShaderWgsl(useF16: boolean): string {
  return `${useF16 ? DELIGHTERS_F16_HEADER : DELIGHTERS_F32_HEADER}\n${FRAME_UNIFORMS_WGSL}\n${delightersBodyWgsl}`;
}

/** Full composed `f32` WGSL source for the sky delighters pass. */
export const SKY_DELIGHTERS_SHADER_WGSL = buildSkyDelightersShaderWgsl(false);
/** Full composed `shader-f16` WGSL source for the sky delighters pass. */
export const SKY_DELIGHTERS_SHADER_F16_WGSL = buildSkyDelightersShaderWgsl(true);

export const MAX_QUADS = MAX_SISTER_RINGS + MAX_METEOR_SLOTS + MAX_ARCH_STORMS + 1; // 9
export const HEADER_VEC4S = 2;
export const QUAD_VEC4S = 5;
export const QUAD_FLOATS = QUAD_VEC4S * 4; // 20
export const UNIFORM_VEC4S = HEADER_VEC4S + MAX_QUADS * QUAD_VEC4S; // 47
export const UNIFORM_FLOATS = UNIFORM_VEC4S * 4; // 188
export const UNIFORM_BYTES = UNIFORM_FLOATS * 4; // 752

export const QUAD_KIND_SISTER = 0;
export const QUAD_KIND_METEOR = 1;
export const QUAD_KIND_STORM = 2;
export const QUAD_KIND_CORONA = 3;

// Specialized pipeline slots: sister(0/1 = archInside false/true), storm(2/3), meteor(4), corona(5).
export const SPEC_SLOT_COUNT = 6;
export const COLOR_TARGETS: GPUColorTargetState[] = [
  {
    format: SCENE_COLOR_FORMAT,
    blend: {
      color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
    },
  },
];
export const DEPTH_STENCIL_STATE: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: false,
  depthCompare: 'equal',
};

export interface SkyDelightersPassOptions {
  /** Freeze shooting-star motion, arch-storm pulsing, and sky precession (`prefers-reduced-motion`). */
  readonly reducedMotion?: boolean;
}

export interface SkyDelightersDebugOverride {
  /** Override night visibility in `[0, 1]` for deterministic tests/workbenches. */
  readonly nightGain?: number;
  /** Override partial-eclipse `sunVisible` in `[0, 1]` for deterministic corona tests. */
  readonly sunVisible?: number;
  /** Override shadow-square contact limb (`+1` dusk ingress, `-1` dawn egress) for tests. */
  readonly eclipseEdgeSign?: number;
}

export function writeNormalizedCrossFallback(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  out: Float32Array,
  offset: number,
): void {
  let x = ay * bz - az * by;
  let y = az * bx - ax * bz;
  let z = ax * by - ay * bx;
  let len = Math.hypot(x, y, z);
  if (!Number.isFinite(len) || len <= 1e-4) {
    // Fallback cross against (0, 1, 0), or (1, 0, 0) if `a` aligns with +Y/-Y.
    if (Math.abs(ay) < 0.9) {
      x = -az;
      y = 0;
      z = ax;
    } else {
      x = 0;
      y = az;
      z = -ay;
    }
    len = Math.hypot(x, y, z);
  }
  const inv = len > 1e-6 ? 1 / len : 0;
  out[offset] = inv > 0 ? x * inv : 0;
  out[offset + 1] = inv > 0 ? y * inv : 1;
  out[offset + 2] = inv > 0 ? z * inv : 0;
}

export function resolveDelighterSpecSlot(kind: number, archInside: boolean): number {
  if (kind === QUAD_KIND_SISTER) return archInside ? 1 : 0;
  if (kind === QUAD_KIND_STORM) return archInside ? 3 : 2;
  return kind === QUAD_KIND_METEOR ? 4 : 5;
}

export function createDelighterBindGroupLayout(device: GPUDevice): GPUBindGroupLayout {
  return device.createBindGroupLayout({
    label: 'sky-delighters',
    entries: [
      {
        binding: 0,
        visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
        buffer: { type: 'uniform' },
      },
      {
        binding: 1,
        visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
        buffer: { type: 'uniform' },
      },
    ],
  });
}

export function hasValidDelighterEncodeInputs(
  ring: RingSpec,
  timeS: number,
  ctx: FrameContext,
): boolean {
  return (
    ring.radiusM > 0 &&
    Number.isFinite(ring.radiusM) &&
    ring.widthM > 0 &&
    Number.isFinite(ring.widthM) &&
    ring.circumferenceM > 0 &&
    Number.isFinite(ring.circumferenceM) &&
    Number.isFinite(timeS) &&
    Number.isFinite(ctx.view.ts0) &&
    Number.isFinite(ctx.view.s) &&
    Number.isFinite(ctx.view.u) &&
    Number.isFinite(ctx.view.h) &&
    Number.isFinite(ctx.view.yaw) &&
    Number.isFinite(ctx.view.pitch) &&
    Number.isFinite(ctx.view.fovRad) &&
    ctx.view.fovRad > 0 &&
    ctx.width >= 1 &&
    Number.isFinite(ctx.width) &&
    ctx.height >= 1 &&
    Number.isFinite(ctx.height)
  );
}
