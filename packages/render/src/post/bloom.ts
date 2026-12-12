// 6-level threshold-free, energy-conserving dual-filter compute bloom pyramid with level-0 Karis
// firefly suppression (docs/tasks/render-post.md). All downsample and upsample dispatches can be
// encoded inside one shared `GPUComputePassEncoder` via `prepare()` + `encodeIntoPass()`.
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import {
  type HdrRgbStorageFormat,
  MAX_RG11B10_FLOAT,
  selectHdrRgbStorageFormat,
} from '../device/capabilities.ts';
import { deviceSupportsSubgroup32 } from '../device/subgroups.ts';
import { composeWgsl } from '../wgsl/compose.ts';
import bloomWgsl from './bloom.wgsl?raw';

const GPU_STAGE_COMPUTE = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 0x4;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
const GPU_BUF_STORAGE = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x0080;
const GPU_BUF_INDIRECT = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDIRECT : 0x0100;
const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
const GPU_TEX_STORAGE =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.STORAGE_BINDING : 0x08;

import { luminanceRec709 } from './exposure.ts';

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

const BLOOM_FALLBACK_FORMAT: HdrRgbStorageFormat = 'rgba16float';
const BLOOM_WG_X = 8;
const BLOOM_WG_Y = 8;
const BLOOM_FUSED_WG_X = 16;
const BLOOM_FUSED_WG_Y = 8;
const BLOOM_PARAMS_FLOATS = 8;
const BLOOM_PARAMS_BYTES = BLOOM_PARAMS_FLOATS * 4; // 32
const INDIRECT_STRIDE_BYTES = 12; // 3 * u32 per mip level
const GATE_BASE_BYTES = BLOOM_LEVELS * 16; // array<vec4<u32>, 6>
const GATE_INDIRECT_BYTES = BLOOM_LEVELS * INDIRECT_STRIDE_BYTES;

const BLOOM_GATE_WGSL = composeWgsl(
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
const MAX_FP16 = 65504;
const BASE_WEIGHTS = [4, 1, 1, 1, 1] as const;

export type RgbTuple = readonly [number, number, number];

export interface BloomMipSize {
  readonly width: number;
  readonly height: number;
}

/** Computes `levels` progressive half-resolution mip dimensions, each clamped to at least 1×1. */
export function computeBloomMips(
  width: number,
  height: number,
  levels: number = BLOOM_LEVELS,
): BloomMipSize[] {
  const out: BloomMipSize[] = [];
  const count = Number.isFinite(levels) ? Math.max(0, Math.floor(levels)) : 0;
  let w = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
  let h = Number.isFinite(height) ? Math.max(1, Math.floor(height)) : 1;
  for (let i = 0; i < count; i++) {
    w = Math.max(1, Math.floor(w / 2));
    h = Math.max(1, Math.floor(h / 2));
    out.push({ width: w, height: h });
  }
  return out;
}

/**
 * Computes the active pyramid dimensions for `BloomPyramid`: full-size scenes (`min >= 512px`)
 * skip the expensive half-res level via a single 4×4 box Karis downsample (`levels - 2` mips,
 * capping barrier/dispatch latency on 4 quarter-res octaves), while smaller diagnostic targets
 * keep the half-res chain.
 */
export function computePyramidSizes(
  width: number,
  height: number,
  levels: number = BLOOM_LEVELS,
  maxQuarterLevels?: number,
): { readonly sizes: BloomMipSize[]; readonly quarterMode: boolean } {
  const count = Number.isFinite(levels) ? Math.max(0, Math.floor(levels)) : 0;
  const srcW = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
  const srcH = Number.isFinite(height) ? Math.max(1, Math.floor(height)) : 1;
  if (count === 0) return { sizes: [], quarterMode: false };
  const quarterMode = Math.min(srcW, srcH) >= QUARTER_BLOOM_MIN_DIM;
  if (!quarterMode) {
    return { sizes: computeBloomMips(srcW, srcH, count), quarterMode: false };
  }
  const defaultTarget = count > 2 ? count - 2 : 1;
  const targetLevels =
    maxQuarterLevels !== undefined && Number.isFinite(maxQuarterLevels)
      ? Math.min(defaultTarget, Math.max(1, Math.floor(maxQuarterLevels)))
      : defaultTarget;
  let w = Math.max(1, Math.floor(srcW / 4));
  let h = Math.max(1, Math.floor(srcH / 4));
  const out: BloomMipSize[] = [{ width: w, height: h }];
  for (let i = 1; i < targetLevels; i++) {
    w = Math.max(1, Math.floor(w / 2));
    h = Math.max(1, Math.floor(h / 2));
    out.push({ width: w, height: h });
  }
  return { sizes: out, quarterMode: true };
}

/**
 * Source blend weight `w` used when combining upsampled level `levelIndex + 1` into `levelIndex`
 * (`dst = mix(base, blurredCoarse, w)`). Yields an exact uniform `1 / levels` weight per octave.
 */
export function bloomUpsampleWeight(levelIndex: number, levels: number = BLOOM_LEVELS): number {
  if (!Number.isFinite(levelIndex) || !Number.isFinite(levels)) return 0;
  const combinedCount = levels - 1 - levelIndex;
  if (combinedCount <= 0) return 0;
  return combinedCount / (combinedCount + 1);
}

/** Evaluates the combined pyramid output for spatially uniform per-level luminances. */
export function simulateUniformBloomEnergy(levelLuminances: readonly number[]): number {
  const n = levelLuminances?.length ?? 0;
  if (n === 0) return 0;
  const last = levelLuminances[n - 1];
  let acc = typeof last === 'number' && Number.isFinite(last) ? last : 0;
  for (let i = n - 2; i >= 0; i--) {
    const w = bloomUpsampleWeight(i, n);
    const v = levelLuminances[i];
    const safeV = typeof v === 'number' && Number.isFinite(v) ? v : 0;
    acc = safeV * (1 - w) + acc * w;
  }
  return acc;
}

function sanitizeChannel(v: number | undefined): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return 0;
  return Math.min(v, MAX_FP16);
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device destroy errors during teardown.
  }
}

/** CPU mirror of level-0 `csDownFirst` Dual-Kawase downsample with Karis firefly weighting. */
export function karisDownsampleCpu(
  taps: readonly [RgbTuple, RgbTuple, RgbTuple, RgbTuple, RgbTuple],
  fireflyStrength: number = DEFAULT_FIREFLY_STRENGTH,
): [number, number, number] {
  let r = 0;
  let g = 0;
  let b = 0;
  let wSum = 0;
  const k = Number.isFinite(fireflyStrength)
    ? Math.max(0, fireflyStrength)
    : DEFAULT_FIREFLY_STRENGTH;
  for (let i = 0; i < 5; i++) {
    const tap = taps?.[i];
    const sr = sanitizeChannel(tap?.[0]);
    const sg = sanitizeChannel(tap?.[1]);
    const sb = sanitizeChannel(tap?.[2]);
    const base = BASE_WEIGHTS[i] as number;
    const w = k > 0 ? base / (1 + luminanceRec709(sr, sg, sb) * k) : base;
    r += sr * w;
    g += sg * w;
    b += sb * w;
    wSum += w;
  }
  const invW = 1 / Math.max(wSum, 1e-6);
  return [r * invW, g * invW, b * invW];
}

interface MipSlot {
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

/** Manages the 6-level compute HDR bloom textures and cached bind groups. */
export class BloomPyramid {
  readonly #device: GPUDevice;
  readonly #levels: number;
  readonly #storageFormat: HdrRgbStorageFormat;
  readonly #downLayout: GPUBindGroupLayout;
  readonly #upLayout: GPUBindGroupLayout;
  readonly #downPipeLayout: GPUPipelineLayout;
  readonly #module: GPUShaderModule;
  readonly #sampler: GPUSampler;
  readonly #downFirstPipeline: GPUComputePipeline;
  readonly #downFirstSpec: Array<GPUComputePipeline | null> = [null, null, null, null];
  readonly #downFirstSpecPending: boolean[] = [false, false, false, false];
  readonly #downFusedPipeline: GPUComputePipeline;
  readonly #downFusedSpec: Array<GPUComputePipeline | null> = [null, null];
  readonly #downFusedSpecPending: boolean[] = [false, false];
  readonly #pendingSpecialized = new Set<Promise<void>>();
  #usingF16 = false;
  #usingSubgroupFused = false;
  readonly #downPipeline: GPUComputePipeline;
  readonly #upPipeline: GPUComputePipeline;
  readonly #gateLayout: GPUBindGroupLayout;
  readonly #gatePipeline: GPUComputePipeline;
  readonly #gateBaseBuf: GPUBuffer;
  readonly #indirectBuf: GPUBuffer;
  readonly #gateBaseScratch = new Uint32Array(BLOOM_LEVELS * 4);
  readonly #passDesc: GPUComputePassDescriptor = { label: 'post.bloom' };
  readonly #scratch = new Float32Array(BLOOM_PARAMS_FLOATS);
  #slots: MipSlot[] = [];
  // 2-slot deferred GPU retirement queue for replaced/released mip targets (#1265).
  #retireSlotsPrev: MipSlot[] = [];
  #retireSlotsNow: MipSlot[] = [];
  #sourceWidth = 0;
  #sourceHeight = 0;
  #quarterMode = false;
  #fusedQuarter = false;
  #requestedMaxQuarter = 0;
  #level0DownBindGroups = new WeakMap<GPUTextureView, GPUBindGroup>();
  #level0DownBindGroup: GPUBindGroup | null = null;
  #seedDownUniform: GPUBuffer | null = null;
  #seedDownBindGroups = new WeakMap<GPUTextureView, GPUBindGroup>();
  #seedDownBindGroup: GPUBindGroup | null = null;
  #seedDownActive = false;
  #seedDownWgX = 0;
  #seedDownWgY = 0;
  #seedDownSrcW = 0;
  #seedDownSrcH = 0;
  #seedDownDstW = 0;
  #seedDownDstH = 0;
  #seedGateBaseBuf: GPUBuffer | null = null;
  readonly #seedGateBaseScratch = new Uint32Array(BLOOM_LEVELS * 4);
  #seedGateBindGroups = new WeakMap<GPUBuffer, GPUBindGroup>();
  #gateBindGroups = new WeakMap<GPUBuffer, GPUBindGroup>();
  #activeGateBindGroup: GPUBindGroup | null = null;
  #lastFirefly = -1;
  #lastRadius = -1;
  #destroyed = false;

  constructor(device: GPUDevice, levels: number = BLOOM_LEVELS) {
    this.#device = device;
    this.#levels = Number.isFinite(levels)
      ? Math.min(Math.max(1, Math.floor(levels)), BLOOM_LEVELS)
      : BLOOM_LEVELS;
    let gateBaseBuf: GPUBuffer | null = null;
    let indirectBuf: GPUBuffer | null = null;
    try {
      this.#sampler = device.createSampler({
        label: 'post.bloom.linear',
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
      const hasF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const wantsSubgroups = deviceSupportsSubgroup32(device);
      const preferredFormat = selectHdrRgbStorageFormat(device);

      const buildForFormat = (storageFormat: HdrRgbStorageFormat) => {
        const sharedEntries: GPUBindGroupLayoutEntry[] = [
          { binding: 0, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'float' } },
          { binding: 1, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
          {
            binding: 2,
            visibility: GPU_STAGE_COMPUTE,
            storageTexture: { access: 'write-only', format: storageFormat },
          },
          { binding: 3, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
        ];
        const downLayout = device.createBindGroupLayout({
          label: 'post.bloom.down',
          entries: sharedEntries,
        });
        const upLayout = device.createBindGroupLayout({
          label: 'post.bloom.up',
          entries: [
            ...sharedEntries,
            { binding: 4, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'float' } },
          ],
        });
        const downPipeLayout = device.createPipelineLayout({
          label: 'post.bloom.down',
          bindGroupLayouts: [downLayout],
        });
        const upPipeLayout = device.createPipelineLayout({
          label: 'post.bloom.up',
          bindGroupLayouts: [upLayout],
        });
        const buildBloomPipelines = (useSubgroups: boolean) => {
          const code =
            storageFormat === BLOOM_FALLBACK_FORMAT
              ? useSubgroups
                ? hasF16
                  ? BLOOM_F16_SUBGROUP_WGSL
                  : BLOOM_SUBGROUP_WGSL
                : hasF16
                  ? BLOOM_F16_WGSL
                  : BLOOM_WGSL
              : buildBloomWgsl(hasF16, useSubgroups, storageFormat);
          const mod = device.createShaderModule({
            label: useSubgroups ? 'post.bloom.subgroups' : 'post.bloom',
            code,
          });
          return {
            module: mod,
            downFirst: device.createComputePipeline({
              label: 'post.bloom.downFirst',
              layout: downPipeLayout,
              compute: { module: mod, entryPoint: 'csDownFirst' },
            }),
            downFused: device.createComputePipeline({
              label: useSubgroups ? 'post.bloom.downFused.subgroups' : 'post.bloom.downFused',
              layout: downPipeLayout,
              compute: { module: mod, entryPoint: 'csDownFused' },
            }),
            down: device.createComputePipeline({
              label: 'post.bloom.down',
              layout: downPipeLayout,
              compute: { module: mod, entryPoint: 'csDown' },
            }),
            up: device.createComputePipeline({
              label: 'post.bloom.up',
              layout: upPipeLayout,
              compute: { module: mod, entryPoint: 'csUp' },
            }),
          };
        };
        let usingSubgroups = false;
        let pipes: ReturnType<typeof buildBloomPipelines>;
        if (wantsSubgroups) {
          try {
            pipes = buildBloomPipelines(true);
            usingSubgroups = true;
          } catch {
            pipes = buildBloomPipelines(false);
            usingSubgroups = false;
          }
        } else {
          pipes = buildBloomPipelines(false);
          usingSubgroups = false;
        }
        return {
          storageFormat,
          downLayout,
          upLayout,
          downPipeLayout,
          usingSubgroups,
          ...pipes,
        };
      };

      let builtBloom: ReturnType<typeof buildForFormat>;
      if (preferredFormat !== BLOOM_FALLBACK_FORMAT) {
        try {
          builtBloom = buildForFormat(preferredFormat);
        } catch {
          builtBloom = buildForFormat(BLOOM_FALLBACK_FORMAT);
        }
      } else {
        builtBloom = buildForFormat(BLOOM_FALLBACK_FORMAT);
      }

      this.#storageFormat = builtBloom.storageFormat;
      this.#downLayout = builtBloom.downLayout;
      this.#upLayout = builtBloom.upLayout;
      this.#downPipeLayout = builtBloom.downPipeLayout;
      this.#usingSubgroupFused = builtBloom.usingSubgroups;
      this.#usingF16 = hasF16;
      this.#module = builtBloom.module;
      this.#downFirstPipeline = builtBloom.downFirst;
      this.#downFusedPipeline = builtBloom.downFused;
      this.#downPipeline = builtBloom.down;
      this.#upPipeline = builtBloom.up;
      gateBaseBuf = device.createBuffer({
        label: 'post.bloom.gate.base',
        size: GATE_BASE_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      indirectBuf = device.createBuffer({
        label: 'post.bloom.gate.indirect',
        size: GATE_INDIRECT_BYTES,
        usage: GPU_BUF_STORAGE | GPU_BUF_INDIRECT,
      });
      this.#gateBaseBuf = gateBaseBuf;
      this.#indirectBuf = indirectBuf;
      this.#gateLayout = device.createBindGroupLayout({
        label: 'post.bloom.gate',
        entries: [
          { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          { binding: 2, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
        ],
      });
      const gateModule = device.createShaderModule({
        label: 'post.bloom.gate',
        code: BLOOM_GATE_WGSL,
      });
      this.#gatePipeline = device.createComputePipeline({
        label: 'post.bloom.gate',
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.#gateLayout] }),
        compute: { module: gateModule, entryPoint: 'csGateBloom' },
      });
    } catch (err) {
      safeDestroy(gateBaseBuf);
      safeDestroy(indirectBuf);
      throw err;
    }
  }

  #resolvedOutputView(): GPUTextureView | null {
    const slot0 = this.#slots[0];
    if (!slot0) return null;
    if (this.#quarterMode && this.#slots.length >= 2) {
      return (
        this.#slots[1]?.upView ?? this.#slots[this.#slots.length - 1]?.downView ?? slot0.downView
      );
    }
    return slot0.upView ?? slot0.downView;
  }

  get outputView(): GPUTextureView | null {
    return this.#resolvedOutputView();
  }

  get mipSizes(): readonly BloomMipSize[] {
    return this.#slots;
  }

  /** True when `csDownFused` uses zero-barrier SIMD32+ subgroup quad reduction (#4798). */
  get usingSubgroupFused(): boolean {
    return this.#usingSubgroupFused;
  }

  /** Storage/sampled texture format used by pyramid mip targets (`rg11b10ufloat` on tier-1 GPUs). */
  get storageFormat(): HdrRgbStorageFormat {
    return this.#storageFormat;
  }

  /** Reallocates the pyramid only when the source HDR resolution or mip cap changes. */
  ensure(width: number, height: number, maxQuarterLevels?: number): boolean {
    if (this.#destroyed) return false;
    const w = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
    const h = Number.isFinite(height) ? Math.max(1, Math.floor(height)) : 1;
    const reqMax =
      maxQuarterLevels !== undefined && Number.isFinite(maxQuarterLevels)
        ? Math.max(1, Math.floor(maxQuarterLevels))
        : 0;
    if (
      this.#slots.length > 0 &&
      this.#sourceWidth === w &&
      this.#sourceHeight === h &&
      this.#requestedMaxQuarter === reqMax
    ) {
      return false;
    }
    this.#releaseSlots(true);

    const { sizes, quarterMode } = computePyramidSizes(w, h, this.#levels, maxQuarterLevels);
    const sz0 = sizes[0];
    const sz1 = sizes[1];
    // Any 2-level quarter-res bloom (>= 512 px, including odd Retina 2429x1518 -> 303x189)
    // fuses down0+down1 into one `csDownFused` 16x8 dispatch writing `down1` directly over the
    // full [0, 1] UV domain (virtual quarter `2 * down1`), eliminating `down0` VRAM, its
    // write/read bandwidth, compute barrier, and second dispatch (#4722).
    const fusedQuarter =
      quarterMode &&
      sizes.length === 2 &&
      sz0 !== undefined &&
      sz1 !== undefined &&
      sz1.width >= 1 &&
      sz1.height >= 1;
    this.#quarterMode = quarterMode;
    this.#fusedQuarter = fusedQuarter;
    this.#requestedMaxQuarter = reqMax;
    const usage = GPU_TEX_BINDING | GPU_TEX_STORAGE;
    const downTexs: GPUTexture[] = [];
    const downViews: GPUTextureView[] = [];
    const upTexs: (GPUTexture | null)[] = [];
    const upViews: (GPUTextureView | null)[] = [];
    const createdUniforms: GPUBuffer[] = [];

    try {
      const slots: MipSlot[] = [];
      if (fusedQuarter && sz0 && sz1) {
        const dt = this.#device.createTexture({
          label: 'post.bloom.down1',
          size: { width: sz1.width, height: sz1.height },
          format: this.#storageFormat,
          usage,
        });
        downTexs.push(dt);
        const downView = dt.createView();
        downViews.push(downView);
        const downUniform = this.#device.createBuffer({
          label: 'post.bloom.down.u1',
          size: BLOOM_PARAMS_BYTES,
          usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
        });
        createdUniforms.push(downUniform);
        slots.push({
          width: sz1.width,
          height: sz1.height,
          wgX: Math.ceil((sz1.width * 2) / BLOOM_FUSED_WG_X),
          wgY: Math.ceil((sz1.height * 2) / BLOOM_FUSED_WG_Y),
          downTexture: dt,
          downView,
          downUniform,
          downBindGroup: null,
          upTexture: null,
          upView: null,
          upUniform: null,
          upBindGroup: null,
          upWeight: 0,
        });
      } else {
        for (let i = 0; i < sizes.length; i++) {
          const sz = sizes[i] as BloomMipSize;
          const dt = this.#device.createTexture({
            label: `post.bloom.down${i}`,
            size: { width: sz.width, height: sz.height },
            format: this.#storageFormat,
            usage,
          });
          downTexs.push(dt);
          downViews.push(dt.createView());
          // Quarter-mode scenes (>= 512 px) skip the top up[0] pass so down[1]/up[1] feeds
          // fsTonemap's bilinear sampler at 1/8 res, saving a full 1/4-res pass & VRAM buffer.
          const needUp = (quarterMode && sizes.length >= 2 ? i > 0 : true) && i < sizes.length - 1;
          if (needUp) {
            const ut = this.#device.createTexture({
              label: `post.bloom.up${i}`,
              size: { width: sz.width, height: sz.height },
              format: this.#storageFormat,
              usage,
            });
            upTexs.push(ut);
            upViews.push(ut.createView());
          } else {
            upTexs.push(null);
            upViews.push(null);
          }
        }

        for (let i = 0; i < sizes.length; i++) {
          const sz = sizes[i] as BloomMipSize;
          const downView = downViews[i] as GPUTextureView;
          const upView = upViews[i] ?? null;
          const downUniform = this.#device.createBuffer({
            label: `post.bloom.down.u${i}`,
            size: BLOOM_PARAMS_BYTES,
            usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
          });
          createdUniforms.push(downUniform);
          const downBindGroup =
            i === 0
              ? null
              : this.#device.createBindGroup({
                  label: `post.bloom.down.bg${i}`,
                  layout: this.#downLayout,
                  entries: [
                    { binding: 0, resource: downViews[i - 1] as GPUTextureView },
                    { binding: 1, resource: this.#sampler },
                    { binding: 2, resource: downView },
                    { binding: 3, resource: { buffer: downUniform } },
                  ],
                });

          const hasUp = upView !== null;
          const upUniform = hasUp
            ? this.#device.createBuffer({
                label: `post.bloom.up.u${i}`,
                size: BLOOM_PARAMS_BYTES,
                usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
              })
            : null;
          if (upUniform) createdUniforms.push(upUniform);
          const coarseView = hasUp
            ? (upViews[i + 1] ?? (downViews[i + 1] as GPUTextureView))
            : null;
          const upBindGroup =
            hasUp && upUniform && coarseView
              ? this.#device.createBindGroup({
                  label: `post.bloom.up.bg${i}`,
                  layout: this.#upLayout,
                  entries: [
                    { binding: 0, resource: coarseView },
                    { binding: 1, resource: this.#sampler },
                    { binding: 2, resource: upView },
                    { binding: 3, resource: { buffer: upUniform } },
                    { binding: 4, resource: downView },
                  ],
                })
              : null;

          slots.push({
            width: sz.width,
            height: sz.height,
            wgX: Math.ceil(sz.width / BLOOM_WG_X),
            wgY: Math.ceil(sz.height / BLOOM_WG_Y),
            downTexture: downTexs[i] as GPUTexture,
            downView,
            downUniform,
            downBindGroup,
            upTexture: upTexs[i] ?? null,
            upView,
            upUniform,
            upBindGroup,
            upWeight: bloomUpsampleWeight(i, sizes.length),
          });
        }
      }
      this.#slots = slots;
      this.#sourceWidth = w;
      this.#sourceHeight = h;
      this.#gateBaseScratch.fill(0);
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i] as MipSlot;
        const o = i * 4;
        this.#gateBaseScratch[o] = slot.wgX;
        this.#gateBaseScratch[o + 1] = slot.wgY;
        this.#gateBaseScratch[o + 2] = 1;
      }
      this.#device.queue.writeBuffer(this.#gateBaseBuf, 0, this.#gateBaseScratch);
      this.#lastFirefly = -1;
      this.#lastRadius = -1;
      return true;
    } catch (err) {
      for (const dt of downTexs) safeDestroy(dt);
      for (const ut of upTexs) safeDestroy(ut);
      for (const buf of createdUniforms) safeDestroy(buf);
      this.#slots = [];
      this.#sourceWidth = 0;
      this.#sourceHeight = 0;
      this.#fusedQuarter = false;
      throw err;
    }
  }

  #uploadStepUniforms(fireflyStrength: number, radius: number): void {
    if (this.#lastFirefly === fireflyStrength && this.#lastRadius === radius) return;
    this.#lastFirefly = fireflyStrength;
    this.#lastRadius = radius;
    const s = this.#scratch;
    if (this.#fusedQuarter) {
      const slot = this.#slots[0] as MipSlot | undefined;
      if (!slot) return;
      const qW = slot.width * 2;
      const qH = slot.height * 2;
      s[0] = 1 / this.#sourceWidth;
      s[1] = 1 / this.#sourceHeight;
      s[2] = 1 / qW;
      s[3] = 1 / qH;
      s[4] = slot.width;
      s[5] = slot.height;
      s[6] = fireflyStrength;
      s[7] = 1;
      this.#device.queue.writeBuffer(
        slot.downUniform,
        0,
        s.buffer,
        s.byteOffset,
        BLOOM_PARAMS_BYTES,
      );
      return;
    }
    for (let i = 0; i < this.#slots.length; i++) {
      const slot = this.#slots[i] as MipSlot;
      const srcW = i === 0 ? this.#sourceWidth : (this.#slots[i - 1] as MipSlot).width;
      const srcH = i === 0 ? this.#sourceHeight : (this.#slots[i - 1] as MipSlot).height;
      s[0] = 1 / srcW;
      s[1] = 1 / srcH;
      s[2] = 1 / slot.width;
      s[3] = 1 / slot.height;
      s[4] = slot.width;
      s[5] = slot.height;
      s[6] = i === 0 ? fireflyStrength : 0;
      s[7] = i === 0 && this.#quarterMode ? 1 : 0;
      this.#device.queue.writeBuffer(
        slot.downUniform,
        0,
        s.buffer,
        s.byteOffset,
        BLOOM_PARAMS_BYTES,
      );

      if (slot.upUniform) {
        const coarse = this.#slots[i + 1] as MipSlot;
        s[0] = (0.5 / coarse.width) * radius;
        s[1] = (0.5 / coarse.height) * radius;
        s[2] = 1 / slot.width;
        s[3] = 1 / slot.height;
        s[4] = slot.width;
        s[5] = slot.height;
        s[6] = 0;
        s[7] = slot.upWeight;
        this.#device.queue.writeBuffer(
          slot.upUniform,
          0,
          s.buffer,
          s.byteOffset,
          BLOOM_PARAMS_BYTES,
        );
      }
    }
  }

  /** Ensures targets, step uniforms and source binding are ready before `encodeIntoPass()`. */
  prepare(
    sourceView: GPUTextureView,
    width: number,
    height: number,
    fireflyStrength: number = DEFAULT_FIREFLY_STRENGTH,
    radius: number = DEFAULT_BLOOM_RADIUS,
    gateFrameUniforms: GPUBuffer | null = null,
    maxQuarterLevels?: number,
  ): GPUTextureView {
    this.#seedDownActive = false;
    if (this.#destroyed) {
      this.#level0DownBindGroup = null;
      this.#activeGateBindGroup = null;
      return sourceView;
    }
    this.#flushRetiredSlots();
    this.ensure(width, height, maxQuarterLevels);
    const safeFirefly = Number.isFinite(fireflyStrength)
      ? Math.max(0, fireflyStrength)
      : DEFAULT_FIREFLY_STRENGTH;
    const safeRadius = Number.isFinite(radius) ? Math.max(0.25, radius) : DEFAULT_BLOOM_RADIUS;
    this.#uploadStepUniforms(safeFirefly, safeRadius);
    const level0 = this.#slots[0] as MipSlot;
    let bg = this.#level0DownBindGroups.get(sourceView);
    if (!bg) {
      bg = this.#device.createBindGroup({
        label: 'post.bloom.down.bg0',
        layout: this.#downLayout,
        entries: [
          { binding: 0, resource: sourceView },
          { binding: 1, resource: this.#sampler },
          { binding: 2, resource: level0.downView },
          { binding: 3, resource: { buffer: level0.downUniform } },
        ],
      });
      this.#level0DownBindGroups.set(sourceView, bg);
    }
    this.#level0DownBindGroup = bg;
    if (gateFrameUniforms) {
      let gateBg = this.#gateBindGroups.get(gateFrameUniforms);
      if (!gateBg) {
        gateBg = this.#device.createBindGroup({
          label: 'post.bloom.gate',
          layout: this.#gateLayout,
          entries: [
            { binding: 0, resource: { buffer: gateFrameUniforms } },
            { binding: 1, resource: { buffer: this.#gateBaseBuf } },
            { binding: 2, resource: { buffer: this.#indirectBuf } },
          ],
        });
        this.#gateBindGroups.set(gateFrameUniforms, gateBg);
      }
      this.#activeGateBindGroup = gateBg;
    } else {
      this.#activeGateBindGroup = null;
    }
    return this.#resolvedOutputView() ?? level0.downView;
  }

  /**
   * Prepares a single lightweight 1/4 -> 1/8 `csDown` pass from a pre-reduced quarter-res Karis
   * bloom seed emitted by `ResolvePass` (`csResolveSeed`), reusing `down1` and skipping the
   * full-resolution resolved history readback (#4722).
   */
  prepareFromQuarterSeed(
    seedView: GPUTextureView,
    sourceWidth: number,
    sourceHeight: number,
    seedWidth: number,
    seedHeight: number,
    gateFrameUniforms: GPUBuffer | null = null,
    maxQuarterLevels?: number,
  ): GPUTextureView {
    if (this.#destroyed) {
      this.#seedDownActive = false;
      this.#seedDownBindGroup = null;
      this.#activeGateBindGroup = null;
      return seedView;
    }
    this.#flushRetiredSlots();
    this.ensure(sourceWidth, sourceHeight, maxQuarterLevels);
    const dst = this.#slots[this.#slots.length - 1];
    if (!dst) {
      this.#seedDownActive = false;
      this.#seedDownBindGroup = null;
      this.#activeGateBindGroup = null;
      return seedView;
    }
    if (!this.#seedDownUniform) {
      this.#seedDownUniform = this.#device.createBuffer({
        label: 'post.bloom.seedDown.u',
        size: BLOOM_PARAMS_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
    }
    if (gateFrameUniforms && !this.#seedGateBaseBuf) {
      this.#seedGateBaseBuf = this.#device.createBuffer({
        label: 'post.bloom.seedGate.base',
        size: GATE_BASE_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
    }
    const safeSeedW = Number.isFinite(seedWidth) ? Math.max(1, Math.floor(seedWidth)) : 1;
    const safeSeedH = Number.isFinite(seedHeight) ? Math.max(1, Math.floor(seedHeight)) : 1;
    if (
      this.#seedDownSrcW !== safeSeedW ||
      this.#seedDownSrcH !== safeSeedH ||
      this.#seedDownDstW !== dst.width ||
      this.#seedDownDstH !== dst.height
    ) {
      const s = this.#scratch;
      s[0] = 1 / safeSeedW;
      s[1] = 1 / safeSeedH;
      s[2] = 1 / dst.width;
      s[3] = 1 / dst.height;
      s[4] = dst.width;
      s[5] = dst.height;
      s[6] = 0;
      s[7] = 0;
      this.#device.queue.writeBuffer(
        this.#seedDownUniform,
        0,
        s.buffer,
        s.byteOffset,
        BLOOM_PARAMS_BYTES,
      );
      this.#seedDownWgX = Math.ceil(dst.width / BLOOM_WG_X);
      this.#seedDownWgY = Math.ceil(dst.height / BLOOM_WG_Y);
      if (this.#seedGateBaseBuf) {
        this.#seedGateBaseScratch.fill(0);
        this.#seedGateBaseScratch[0] = this.#seedDownWgX;
        this.#seedGateBaseScratch[1] = this.#seedDownWgY;
        this.#seedGateBaseScratch[2] = 1;
        this.#device.queue.writeBuffer(this.#seedGateBaseBuf, 0, this.#seedGateBaseScratch);
      }
      this.#seedDownSrcW = safeSeedW;
      this.#seedDownSrcH = safeSeedH;
      this.#seedDownDstW = dst.width;
      this.#seedDownDstH = dst.height;
    } else if (this.#seedGateBaseBuf && this.#seedGateBaseScratch[0] !== this.#seedDownWgX) {
      this.#seedGateBaseScratch.fill(0);
      this.#seedGateBaseScratch[0] = this.#seedDownWgX;
      this.#seedGateBaseScratch[1] = this.#seedDownWgY;
      this.#seedGateBaseScratch[2] = 1;
      this.#device.queue.writeBuffer(this.#seedGateBaseBuf, 0, this.#seedGateBaseScratch);
    }

    let bg = this.#seedDownBindGroups.get(seedView);
    if (!bg) {
      bg = this.#device.createBindGroup({
        label: 'post.bloom.seedDown.bg',
        layout: this.#downLayout,
        entries: [
          { binding: 0, resource: seedView },
          { binding: 1, resource: this.#sampler },
          { binding: 2, resource: dst.downView },
          { binding: 3, resource: { buffer: this.#seedDownUniform } },
        ],
      });
      this.#seedDownBindGroups.set(seedView, bg);
    }
    this.#seedDownBindGroup = bg;
    if (gateFrameUniforms && this.#seedGateBaseBuf) {
      let gateBg = this.#seedGateBindGroups.get(gateFrameUniforms);
      if (!gateBg) {
        gateBg = this.#device.createBindGroup({
          label: 'post.bloom.seedGate',
          layout: this.#gateLayout,
          entries: [
            { binding: 0, resource: { buffer: gateFrameUniforms } },
            { binding: 1, resource: { buffer: this.#seedGateBaseBuf } },
            { binding: 2, resource: { buffer: this.#indirectBuf } },
          ],
        });
        this.#seedGateBindGroups.set(gateFrameUniforms, gateBg);
      }
      this.#activeGateBindGroup = gateBg;
    } else {
      this.#activeGateBindGroup = null;
    }
    this.#seedDownActive = true;
    return dst.downView;
  }

  /** True when the bloom pyramid compiled with hardware `shader-f16` (false after `destroy()`). */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Number of in-flight async specialized bloom compute pipeline compilations. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingSpecialized.size;
  }

  /** Resolves once all currently in-flight specialized bloom pipeline compilations settle. */
  async waitForPendingPipelines(): Promise<void> {
    while (this.#pendingSpecialized.size > 0) {
      await Promise.allSettled(Array.from(this.#pendingSpecialized));
    }
  }

  #resolveDownFirstPipeline(): GPUComputePipeline {
    const hasFirefly = this.#lastFirefly > 0;
    const slot = (this.#quarterMode ? 2 : 0) | (hasFirefly ? 1 : 0);
    const cached = this.#downFirstSpec[slot];
    if (cached) return cached;

    const createAsync = this.#device.createComputePipelineAsync;
    if (typeof createAsync === 'function' && !this.#downFirstSpecPending[slot]) {
      this.#downFirstSpecPending[slot] = true;
      const p = createAsync
        .call(this.#device, {
          label: `post.bloom.downFirst.spec-${slot}`,
          layout: this.#downPipeLayout,
          compute: {
            module: this.#module,
            entryPoint: 'csDownFirst',
            constants: {
              BL_USE_SPEC: 1,
              BL_QUARTER_BOX: this.#quarterMode ? 1 : 0,
              BL_HAS_FIREFLY: hasFirefly ? 1 : 0,
            },
          },
        })
        .then(
          (pipe) => {
            this.#downFirstSpecPending[slot] = false;
            if (!this.#destroyed) {
              this.#downFirstSpec[slot] = pipe;
            }
          },
          () => {
            this.#downFirstSpecPending[slot] = false;
          },
        )
        .finally(() => {
          this.#pendingSpecialized.delete(p);
        });
      this.#pendingSpecialized.add(p);
    }
    return this.#downFirstPipeline;
  }

  #resolveDownFusedPipeline(): GPUComputePipeline {
    const hasFirefly = this.#lastFirefly > 0;
    const slot = hasFirefly ? 1 : 0;
    const cached = this.#downFusedSpec[slot];
    if (cached) return cached;

    const createAsync = this.#device.createComputePipelineAsync;
    if (typeof createAsync === 'function' && !this.#downFusedSpecPending[slot]) {
      this.#downFusedSpecPending[slot] = true;
      const p = createAsync
        .call(this.#device, {
          label: `post.bloom.downFused.spec-${slot}`,
          layout: this.#downPipeLayout,
          compute: {
            module: this.#module,
            entryPoint: 'csDownFused',
            constants: {
              BL_USE_SPEC: 1,
              BL_HAS_FIREFLY: hasFirefly ? 1 : 0,
            },
          },
        })
        .then(
          (pipe) => {
            this.#downFusedSpecPending[slot] = false;
            if (!this.#destroyed) {
              this.#downFusedSpec[slot] = pipe;
            }
          },
          () => {
            this.#downFusedSpecPending[slot] = false;
          },
        )
        .finally(() => {
          this.#pendingSpecialized.delete(p);
        });
      this.#pendingSpecialized.add(p);
    }
    return this.#downFusedPipeline;
  }

  /**
   * Dispatches only the 1-thread `csGateBloom` indirect-argument writer (when GPU gating is active).
   * Callers sharing a compute pass with independent stages (e.g. `ExposureStage` histogram, #5297)
   * can schedule `encodeGateIntoPass` alongside `encodeHistogramIntoPass` so one unified barrier
   * satisfies both `indirectBuf` and `histogram` before `encodeDispatchesIntoPass`.
   */
  encodeGateIntoPass(pass: GPUComputePassEncoder): void {
    if (this.#destroyed) return;
    if (this.#seedDownActive) {
      if (!this.#seedDownBindGroup || !this.#activeGateBindGroup) return;
      pass.setPipeline(this.#gatePipeline);
      pass.setBindGroup(0, this.#activeGateBindGroup);
      pass.dispatchWorkgroups(1);
      return;
    }
    if (!this.#slots[0] || !this.#level0DownBindGroup || !this.#activeGateBindGroup) return;
    // Zero all pyramid workgroup counts on the GPU whenever frame.artDials.z <= 0.
    pass.setPipeline(this.#gatePipeline);
    pass.setBindGroup(0, this.#activeGateBindGroup);
    pass.dispatchWorkgroups(1);
  }

  /** Dispatches the bloom downsample/upsample pyramid after `encodeGateIntoPass` (if gated). */
  encodeDispatchesIntoPass(pass: GPUComputePassEncoder): void {
    if (this.#destroyed) return;
    if (this.#seedDownActive) {
      const bg = this.#seedDownBindGroup;
      if (!bg) return;
      const gateBg = this.#activeGateBindGroup;
      pass.setPipeline(this.#downPipeline);
      pass.setBindGroup(0, bg);
      if (gateBg) {
        pass.dispatchWorkgroupsIndirect(this.#indirectBuf, 0);
      } else {
        pass.dispatchWorkgroups(this.#seedDownWgX, this.#seedDownWgY, 1);
      }
      return;
    }
    const level0 = this.#slots[0];
    if (!level0 || !this.#level0DownBindGroup) return;
    const gateBg = this.#activeGateBindGroup;
    pass.setPipeline(
      this.#fusedQuarter ? this.#resolveDownFusedPipeline() : this.#resolveDownFirstPipeline(),
    );
    pass.setBindGroup(0, this.#level0DownBindGroup);
    if (gateBg) {
      pass.dispatchWorkgroupsIndirect(this.#indirectBuf, 0);
    } else {
      pass.dispatchWorkgroups(level0.wgX, level0.wgY, 1);
    }

    if (this.#slots.length > 1) {
      pass.setPipeline(this.#downPipeline);
      for (let i = 1; i < this.#slots.length; i++) {
        const slot = this.#slots[i] as MipSlot;
        pass.setBindGroup(0, slot.downBindGroup);
        if (gateBg) {
          pass.dispatchWorkgroupsIndirect(this.#indirectBuf, i * INDIRECT_STRIDE_BYTES);
        } else {
          pass.dispatchWorkgroups(slot.wgX, slot.wgY, 1);
        }
      }
      let upBound = false;
      for (let i = this.#slots.length - 2; i >= 0; i--) {
        const slot = this.#slots[i] as MipSlot;
        if (!slot.upBindGroup) continue;
        if (!upBound) {
          pass.setPipeline(this.#upPipeline);
          upBound = true;
        }
        pass.setBindGroup(0, slot.upBindGroup);
        if (gateBg) {
          pass.dispatchWorkgroupsIndirect(this.#indirectBuf, i * INDIRECT_STRIDE_BYTES);
        } else {
          pass.dispatchWorkgroups(slot.wgX, slot.wgY, 1);
        }
      }
    }
  }

  /** Dispatches gate + all downsample and upsample levels inside an open `GPUComputePassEncoder`. */
  encodeIntoPass(pass: GPUComputePassEncoder): void {
    this.encodeGateIntoPass(pass);
    this.encodeDispatchesIntoPass(pass);
  }

  /** Standalone entry point opening one compute pass and returning the combined bloom view. */
  encode(
    encoder: GPUCommandEncoder,
    sourceView: GPUTextureView,
    width: number,
    height: number,
    fireflyStrength: number = DEFAULT_FIREFLY_STRENGTH,
    radius: number = DEFAULT_BLOOM_RADIUS,
  ): GPUTextureView {
    const outView = this.prepare(sourceView, width, height, fireflyStrength, radius);
    const pass = encoder.beginComputePass(this.#passDesc);
    try {
      this.encodeIntoPass(pass);
    } finally {
      pass.end();
    }
    return outView;
  }

  /** Defers mip texture and uniform buffer destruction while bloom is idle (#1265). */
  releaseTargets(): void {
    this.#flushRetiredSlots();
    if (this.#slots.length === 0) return;
    this.#releaseSlots(true);
  }

  #destroySlotList(list: MipSlot[]): void {
    for (let i = 0; i < list.length; i++) {
      const slot = list[i] as MipSlot;
      safeDestroy(slot.downTexture);
      safeDestroy(slot.upTexture);
      safeDestroy(slot.downUniform);
      safeDestroy(slot.upUniform);
    }
    list.length = 0;
  }

  #flushRetiredSlots(): void {
    this.#destroySlotList(this.#retireSlotsPrev);
    if (this.#retireSlotsNow.length > 0) {
      const tmp = this.#retireSlotsPrev;
      this.#retireSlotsPrev = this.#retireSlotsNow;
      this.#retireSlotsNow = tmp;
    }
  }

  #releaseSlots(defer: boolean): void {
    if (defer) {
      for (let i = 0; i < this.#slots.length; i++) {
        this.#retireSlotsNow.push(this.#slots[i] as MipSlot);
      }
    } else {
      this.#destroySlotList(this.#slots);
    }
    this.#slots = [];
    this.#sourceWidth = 0;
    this.#sourceHeight = 0;
    this.#quarterMode = false;
    this.#fusedQuarter = false;
    this.#requestedMaxQuarter = 0;
    this.#lastFirefly = -1;
    this.#lastRadius = -1;
    this.#level0DownBindGroups = new WeakMap();
    this.#level0DownBindGroup = null;
    this.#seedDownBindGroups = new WeakMap();
    this.#seedDownBindGroup = null;
    this.#seedDownActive = false;
    this.#seedDownDstW = 0;
    this.#seedDownDstH = 0;
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#releaseSlots(false);
    this.#destroySlotList(this.#retireSlotsPrev);
    this.#destroySlotList(this.#retireSlotsNow);
    safeDestroy(this.#gateBaseBuf);
    safeDestroy(this.#indirectBuf);
    safeDestroy(this.#seedDownUniform);
    safeDestroy(this.#seedGateBaseBuf);
    this.#seedDownUniform = null;
    this.#seedGateBaseBuf = null;
    this.#seedGateBindGroups = new WeakMap();
    this.#seedDownSrcW = 0;
    this.#seedDownSrcH = 0;
    this.#seedDownWgX = 0;
    this.#seedDownWgY = 0;
    this.#seedGateBaseScratch.fill(0);
    this.#downFirstSpec.fill(null);
    this.#downFirstSpecPending.fill(false);
    this.#downFusedSpec.fill(null);
    this.#downFusedSpecPending.fill(false);
    this.#pendingSpecialized.clear();
    this.#usingF16 = false;
    this.#gateBindGroups = new WeakMap();
    this.#activeGateBindGroup = null;
  }
}
