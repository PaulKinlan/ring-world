// Shared constants, WGSL builders, and types for the 6-level compute HDR bloom pyramid.
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { type HdrRgbStorageFormat, MAX_RG11B10_FLOAT } from '../device/capabilities.ts';
import { composeWgsl } from '../wgsl/compose.ts';
import bloomWgsl from './bloom.wgsl?raw';
import type { BloomPipelines } from './pipeline-init.ts';

export const GPU_STAGE_COMPUTE =
  typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 0x4;
export const GPU_BUF_COPY_DST =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
export const GPU_BUF_UNIFORM =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
export const GPU_BUF_STORAGE =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x0080;
export const GPU_BUF_INDIRECT =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDIRECT : 0x0100;
export const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
export const GPU_TEX_STORAGE =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.STORAGE_BINDING : 0x08;

export const BLOOM_LEVELS = 6;
export const QUARTER_BLOOM_MIN_DIM = 512;
export const DEFAULT_FIREFLY_STRENGTH = 0.25;
export const DEFAULT_BLOOM_RADIUS = 1.0;
export const BLOOM_WGSL = bloomWgsl;

const BLOOM_QUAD_TILE_DECL = 'var<workgroup> quadTile: array<bvec3, 128>;\n';
const BLOOM_FUSED_BARRIER_REDUCE = [
  '  let idx = lid.y * 16u + lid.x;',
  '  quadTile[idx] = cellCol;',
  '  workgroupBarrier();',
  '  if (((lid.x | lid.y) & 1u) == 0u) {',
  '    let outCoord = gid.xy >> vec2<u32>(1u);',
  '    if (outCoord.x < dstW && outCoord.y < dstH) {',
  '      let avg = quadTile[idx] + quadTile[idx + 1u] + quadTile[idx + 16u] + quadTile[idx + 17u];',
  '      textureStore(dstTex, vec2<i32>(outCoord), vec4<f32>(min(vec3<f32>(avg), MAX_FP16), 1.0));',
  '    }',
  '  }',
].join('\n');
const BLOOM_FUSED_SUBGROUP_REDUCE = [
  '  let pairX = cellCol + subgroupShuffleXor(cellCol, 1u);',
  '  let avg = pairX + subgroupShuffleXor(pairX, 16u);',
  '  if (((lid.x | lid.y) & 1u) == 0u) {',
  '    let outCoord = gid.xy >> vec2<u32>(1u);',
  '    if (outCoord.x < dstW && outCoord.y < dstH) {',
  '      textureStore(dstTex, vec2<i32>(outCoord), vec4<f32>(min(vec3<f32>(avg), MAX_FP16), 1.0));',
  '    }',
  '  }',
].join('\n');

const BLOOM_STORAGE_DECL = 'var dstTex: texture_storage_2d<rgba16float, write>;';
const BLOOM_MAX_FP16_DECL = 'const MAX_FP16: vec3<f32> = vec3<f32>(65504.0);';

/**
 * Builds compute bloom WGSL with optional `shader-f16` half-precision registers (#736),
 * optional zero-barrier SIMD32+ subgroup quad reduction in `csDownFused` (#4798), and
 * optional `texture-formats-tier1` `rg11b10ufloat` compact HDR storage (`-50%` VRAM & bandwidth).
 */
export function buildBloomWgsl(
  useF16: boolean,
  useSubgroups = false,
  storageFormat: HdrRgbStorageFormat = 'rgba16float',
): string {
  let body = BLOOM_WGSL;
  if (useF16) {
    body = body.replace(
      'alias bf16 = f32;\nalias bvec3 = vec3<f32>;',
      'alias bf16 = f16;\nalias bvec3 = vec3<f16>;',
    );
  }
  if (useSubgroups) {
    if (!body.includes(BLOOM_QUAD_TILE_DECL) || !body.includes(BLOOM_FUSED_BARRIER_REDUCE)) {
      throw new Error('bloom.wgsl subgroup csDownFused anchor not found');
    }
    body = body
      .replace(BLOOM_QUAD_TILE_DECL, '')
      .replace(BLOOM_FUSED_BARRIER_REDUCE, BLOOM_FUSED_SUBGROUP_REDUCE);
  }
  if (storageFormat === 'rg11b10ufloat') {
    if (!body.includes(BLOOM_STORAGE_DECL) || !body.includes(BLOOM_MAX_FP16_DECL)) {
      throw new Error('bloom.wgsl storage format anchor not found');
    }
    body = body
      .replace(BLOOM_STORAGE_DECL, 'var dstTex: texture_storage_2d<rg11b10ufloat, write>;')
      .replace(
        BLOOM_MAX_FP16_DECL,
        `const MAX_FP16: vec3<f32> = vec3<f32>(${MAX_RG11B10_FLOAT.toFixed(1)});`,
      );
  }
  const directives: string[] = [];
  if (useSubgroups) directives.push('enable subgroups;');
  if (useF16) directives.push('enable f16;');
  return directives.length > 0 ? `${directives.join('\n')}\n${body}` : body;
}

/** Pre-composed `shader-f16` compute bloom WGSL. */
export const BLOOM_F16_WGSL = buildBloomWgsl(true, false);
/** Pre-composed zero-barrier SIMD32+ subgroup compute bloom WGSL (`f32`). */
export const BLOOM_SUBGROUP_WGSL = buildBloomWgsl(false, true);
/** Pre-composed zero-barrier SIMD32+ subgroup compute bloom WGSL (`shader-f16`). */
export const BLOOM_F16_SUBGROUP_WGSL = buildBloomWgsl(true, true);

export const BLOOM_FALLBACK_FORMAT: HdrRgbStorageFormat = 'rgba16float';
export const BLOOM_WG_X = 8;
export const BLOOM_WG_Y = 8;
export const BLOOM_FUSED_WG_X = 16;
export const BLOOM_FUSED_WG_Y = 8;
export const BLOOM_PARAMS_FLOATS = 8;
export const BLOOM_PARAMS_BYTES = BLOOM_PARAMS_FLOATS * 4; // 32
export const INDIRECT_STRIDE_BYTES = 12; // 3 * u32 per mip level
export const GATE_BASE_BYTES = BLOOM_LEVELS * 16; // array<vec4<u32>, 6>
export const GATE_INDIRECT_BYTES = BLOOM_LEVELS * INDIRECT_STRIDE_BYTES;

export const BLOOM_GATE_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  /* wgsl */ `
struct BloomGateBase {
  levels: array<vec4<u32>, ${BLOOM_LEVELS}>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> baseWg: BloomGateBase;
@group(0) @binding(2) var<storage, read_write> indirect: array<u32, ${BLOOM_LEVELS * 3}>;

@compute @workgroup_size(1)
fn csGateBloom() {
  let enabled = frame.artDials.z > 0.0;
  for (var i = 0u; i < ${BLOOM_LEVELS}u; i++) {
    let wg = baseWg.levels[i];
    let o = i * 3u;
    indirect[o] = select(0u, wg.x, enabled);
    indirect[o + 1u] = select(0u, wg.y, enabled);
    indirect[o + 2u] = select(0u, wg.z, enabled);
  }
}
`,
);

export const MAX_FP16 = 65504;
export const BASE_WEIGHTS = [4, 1, 1, 1, 1] as const;

export type RgbTuple = readonly [number, number, number];

export interface BloomMipSize {
  readonly width: number;
  readonly height: number;
}

export interface MipSlot {
  readonly width: number;
  readonly height: number;
  readonly wgX: number;
  readonly wgY: number;
  readonly downTexture: GPUTexture;
  readonly downView: GPUTextureView;
  readonly downUniform: GPUBuffer;
  readonly downBindGroup: GPUBindGroup | null;
  readonly upTexture: GPUTexture | null;
  readonly upView: GPUTextureView | null;
  readonly upUniform: GPUBuffer | null;
  readonly upBindGroup: GPUBindGroup | null;
  readonly upWeight: number;
}

export interface BloomRuntimeState {
  readonly device: GPUDevice;
  readonly levels: number;
  readonly sampler: GPUSampler;
  readonly gateLayout: GPUBindGroupLayout;
  readonly gateBaseBuf: GPUBuffer;
  readonly indirectBuf: GPUBuffer;
  readonly gateBaseScratch: Uint32Array;
  readonly scratch: Float32Array;
  readonly downFirstSpec: Array<GPUComputePipeline | null>;
  readonly downFirstSpecPending: boolean[];
  readonly downFusedSpec: Array<GPUComputePipeline | null>;
  readonly downFusedSpecPending: boolean[];
  readonly pendingSpecialized: Set<Promise<void>>;
  readonly seedGateBaseScratch: Uint32Array;
  storageFormat: HdrRgbStorageFormat;
  pipelines: BloomPipelines | null;
  usingF16: boolean;
  usingSubgroupFused: boolean;
  slots: MipSlot[];
  retireSlotsPrev: MipSlot[];
  retireSlotsNow: MipSlot[];
  sourceWidth: number;
  sourceHeight: number;
  quarterMode: boolean;
  fusedQuarter: boolean;
  requestedMaxQuarter: number;
  level0DownBindGroups: WeakMap<GPUTextureView, GPUBindGroup>;
  level0DownBindGroup: GPUBindGroup | null;
  seedDownUniform: GPUBuffer | null;
  seedDownBindGroups: WeakMap<GPUTextureView, GPUBindGroup>;
  seedDownBindGroup: GPUBindGroup | null;
  seedDownActive: boolean;
  seedDownWgX: number;
  seedDownWgY: number;
  seedDownSrcW: number;
  seedDownSrcH: number;
  seedDownDstW: number;
  seedDownDstH: number;
  seedGateBaseBuf: GPUBuffer | null;
  seedGateBindGroups: WeakMap<GPUBuffer, GPUBindGroup>;
  gateBindGroups: WeakMap<GPUBuffer, GPUBindGroup>;
  activeGateBindGroup: GPUBindGroup | null;
  lastFirefly: number;
  lastRadius: number;
  destroyed: boolean;
}

export function resolvedBloomOutputView(s: BloomRuntimeState): GPUTextureView | null {
  const slot0 = s.slots[0];
  if (!slot0) return null;
  if (s.quarterMode && s.slots.length >= 2) {
    return s.slots[1]?.upView ?? s.slots[s.slots.length - 1]?.downView ?? slot0.downView;
  }
  return slot0.upView ?? slot0.downView;
}

export function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device destroy errors during teardown.
  }
}
