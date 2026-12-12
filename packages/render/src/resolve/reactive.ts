// TAAU r8unorm reactive mask helper & blend math (#5376, #5374, Prototype #3A T5).
// Provides 1-byte/px reactive target management (`r8unorm`) and CPU reference matching
// resolve.wgsl's reactive history attenuation (`alpha = max(alpha, 0.85 * r)`).
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { type HdrRgbStorageFormat, MAX_RG11B10_FLOAT } from '../device/capabilities.ts';
import resolveBodyWgsl from './resolve.wgsl?raw';
import resolveComputeBodyWgsl from './resolve-compute.wgsl?raw';
import resolveSeedBodyWgsl from './resolve-seed.wgsl?raw';

const GPU_TEX_RENDER =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.RENDER_ATTACHMENT : 0x10;
const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
const GPU_TEX_COPY_DST = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_DST : 0x02;

/** Minimum history blend factor forced at `reactive = 1.0`. */
export const DEFAULT_REACTIVE_ALPHA_BOOST = 0.85;
/** Maximum variance clamp box & history weight attenuation factor at `reactive = 1.0`. */
export const DEFAULT_REACTIVE_CLAMP_SHRINK = 0.65;

interface ReactiveBlendResult {
  readonly alpha: number;
  readonly weight: number;
  readonly boxWidth: number;
}

/**
 * Pure reference of `resolve.wgsl`'s reactive-mask blend adjustment.
 * Returns identical values when `reactive <= 0.001` so zero-mask pixels incur zero drift.
 */
export function computeReactiveBlend(
  baseAlpha: number,
  baseWeight: number,
  baseBoxWidth: number,
  reactive: number,
): ReactiveBlendResult {
  const r = Number.isFinite(reactive) ? Math.min(1, Math.max(0, reactive)) : 0;
  if (r <= 0.001) {
    return { alpha: baseAlpha, weight: baseWeight, boxWidth: baseBoxWidth };
  }
  const atten = 1 - DEFAULT_REACTIVE_CLAMP_SHRINK * r;
  return {
    alpha: Math.max(baseAlpha, DEFAULT_REACTIVE_ALPHA_BOOST * r),
    weight: baseWeight * atten,
    boxWidth: baseBoxWidth * atten,
  };
}

interface ReactiveMaskTarget {
  readonly texture: GPUTexture | null;
  readonly view: GPUTextureView | null;
  readonly width: number;
  readonly height: number;
  ensureSize(width: number, height: number): boolean;
  destroy(): void;
}

/**
 * Creates a reusable `r8unorm` (`1 B/px`) reactive-mask render target for post-opaque
 * translucent passes (water glints, fireflies, particles, boost gates).
 */
export function createReactiveMaskTarget(
  device: GPUDevice,
  label = 'resolve.reactive-mask',
): ReactiveMaskTarget {
  let texture: GPUTexture | null = null;
  let view: GPUTextureView | null = null;
  let width = 0;
  let height = 0;
  let destroyed = false;

  const ensureSize = (w: number, h: number): boolean => {
    if (destroyed) throw new Error('reactive mask target already destroyed');
    const safeW = Math.max(1, Math.floor(w));
    const safeH = Math.max(1, Math.floor(h));
    if (texture && width === safeW && height === safeH) return false;
    texture?.destroy();
    width = safeW;
    height = safeH;
    texture = device.createTexture({
      label,
      size: { width: safeW, height: safeH },
      format: 'r8unorm',
      usage: GPU_TEX_RENDER | GPU_TEX_BINDING | GPU_TEX_COPY_DST,
    });
    view = texture.createView({ label: `${label}.view` });
    return true;
  };

  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    texture?.destroy();
    texture = null;
    view = null;
    width = 0;
    height = 0;
  };

  return {
    get texture() {
      return texture;
    },
    get view() {
      return view;
    },
    get width() {
      return width;
    },
    get height() {
      return height;
    },
    ensureSize,
    destroy,
  };
}

/** Builds the render-path temporal resolve WGSL with optional `shader-f16` bounded blend math. */
export function buildResolveWgsl(useShaderF16 = false): string {
  const body = useShaderF16
    ? resolveBodyWgsl
        .replace('alias hf = f32;', 'alias hf = f16;')
        .replace('alias hvec3 = vec3<f32>;', 'alias hvec3 = vec3<f16>;')
    : resolveBodyWgsl;
  return `${useShaderF16 ? 'enable f16;\n' : ''}${FRAME_UNIFORMS_WGSL}\n${body}`;
}

/** Builds the compute-path temporal resolve WGSL with optional `shader-f16` bounded blend math. */
export function buildResolveComputeWgsl(useShaderF16 = false): string {
  return `${buildResolveWgsl(useShaderF16)}\n${resolveComputeBodyWgsl}`;
}

const RESOLVE_SEED_STORAGE_DECL = 'var bloomSeedOut: texture_storage_2d<rgba16float, write>;';
const RESOLVE_SEED_MAX_DECL = 'const SEED_MAX_FP16: vec3<f32> = vec3<f32>(65504.0);';

function resolveSeedBodyForFormat(seedFormat: HdrRgbStorageFormat): string {
  if (seedFormat !== 'rg11b10ufloat') return resolveSeedBodyWgsl;
  if (
    !resolveSeedBodyWgsl.includes(RESOLVE_SEED_STORAGE_DECL) ||
    !resolveSeedBodyWgsl.includes(RESOLVE_SEED_MAX_DECL)
  ) {
    throw new Error('resolve-seed.wgsl storage format anchor not found');
  }
  return resolveSeedBodyWgsl
    .replace(
      RESOLVE_SEED_STORAGE_DECL,
      'var bloomSeedOut: texture_storage_2d<rg11b10ufloat, write>;',
    )
    .replace(
      RESOLVE_SEED_MAX_DECL,
      `const SEED_MAX_FP16: vec3<f32> = vec3<f32>(${MAX_RG11B10_FLOAT.toFixed(1)});`,
    );
}

/** Builds the zero-barrier subgroup bloom-seed compute resolve WGSL (`enable subgroups;`). */
export function buildResolveSeedWgsl(
  useShaderF16 = false,
  seedFormat: HdrRgbStorageFormat = 'rgba16float',
): string {
  return `enable subgroups;\n${buildResolveComputeWgsl(useShaderF16)}\n${resolveSeedBodyForFormat(seedFormat)}`;
}

export const RESOLVE_COMPUTE_MOTION_BODY = resolveComputeBodyWgsl.replace(
  'if (params.mode.y <= 0.5)',
  'if (true)',
);

export function selectSeedModuleCode(
  useShaderF16: boolean,
  hasMotion: boolean,
  seedFormat: HdrRgbStorageFormat,
  presets: {
    readonly plain: string;
    readonly plainF16: string;
    readonly motion: string;
    readonly motionF16: string;
  },
): string {
  if (seedFormat === 'rgba16float') {
    if (hasMotion) return useShaderF16 ? presets.motionF16 : presets.motion;
    return useShaderF16 ? presets.plainF16 : presets.plain;
  }
  const wgsl = buildResolveWgsl(useShaderF16);
  const base = hasMotion
    ? `${wgsl}\n${RESOLVE_COMPUTE_MOTION_BODY}`
    : `${wgsl}\n${resolveComputeBodyWgsl}`;
  return `enable subgroups;\n${base}\n${resolveSeedBodyForFormat(seedFormat)}`;
}
