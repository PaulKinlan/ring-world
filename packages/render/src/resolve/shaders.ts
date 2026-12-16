// WGSL shader composition helpers for `ResolvePass` (separated from `reactive.ts` so Stage-0
// `render-boot` / `render-core-shared` never pulls resolve WGSL shaders or Stage-1 `render-shared`,
// #6633).
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { type HdrRgbStorageFormat, MAX_RG11B10_FLOAT } from '../device/capabilities.ts';
import resolveBodyWgsl from './resolve.wgsl?raw';
import resolveComputeBodyWgsl from './resolve-compute.wgsl?raw';
import resolveSeedBodyWgsl from './resolve-seed.wgsl?raw';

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
