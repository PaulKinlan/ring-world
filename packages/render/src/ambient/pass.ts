// Ambient occlusion render pass (`#158 render-ambient`, order 160, flag `render-ambient`).
//
// Tier split (docs/tasks/render-ambient.md, docs/design/34-rendering-pipeline.md):
// - `laptop` (`quality === 'low'`): zero screen-space work; callers sample baked terrain horizon
//   occlusion directly (`HorizonOcclusionBaker` / `bakeHorizonOcclusionCpu`, `ambientAt` with
//   `gtaoStrength = 0`).
// - `hero` (`quality === 'high'`): half-resolution Jimenez (2016) GTAO + depth-aware 3x3 Gaussian
//   bilateral denoise + motion-reprojected temporal variance clamp in ONE GPUComputePassEncoder
//   (packed WebGPU-core-portable `r32uint` via `pack2x16float(ao, linZ)`), followed by a single
//   3-vertex fullscreen blit into the `r8unorm` half-res `ambient` target matching PR #334.
//
// Steady-state `encode(ctx)` performs zero GPU or JS object allocations.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  GPU_PASS_BUDGETS_MS,
  memMetric,
  PASS_ORDER,
  QUALITY_LEVEL_OF,
  QUALITY_TIERS,
  type QualityLevel,
  RENDER_TARGETS,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
  renderTargetExtent,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import { supportsR8UnormStorage } from '../device/capabilities.ts';
import { applySharedColorViewport } from '../frame/hifi-hooks.ts';
import { composeWgsl, DEPTH_RECONSTRUCT_WGSL, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import ambientAtWgsl from './ambient-at.wgsl?raw';
import { DEFAULT_GTAO_CONFIG, type GtaoConfig } from './gtao.ts';
import gtaoWgsl from './gtao.wgsl?raw';
import { AmbientResources } from './resources.ts';

export const PASS_ORDER_AMBIENT = PASS_ORDER.ambient;
export const AMBIENT_TARGET_FORMAT = RENDER_TARGETS.ambient.format;
export const AMBIENT_HERO_GPU_BUDGET_MS = GPU_PASS_BUDGETS_MS.hero.ambient;

/** Feature flag gate until `#152 render-hifi-integration` switches M1.5 AO on unconditionally. */
export const flag = 'render-ambient';

const GPU_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 2;
const GPU_STAGE_COMPUTE = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 4;
const GPU_BUF_COPY_SRC = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_SRC : 0x0004;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
const GPU_BUF_STORAGE = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x0080;
const GPU_TEX_COPY_SRC = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_SRC : 0x01;
const GPU_TEX_COPY_DST = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_DST : 0x02;
const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
const GPU_TEX_STORAGE =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.STORAGE_BINDING : 0x08;
const GPU_TEX_RENDER =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.RENDER_ATTACHMENT : 0x10;

const GTAO_PACKED_OUT_DECL =
  '@group(0) @binding(7) var packedOut: texture_storage_2d<r32uint, write>;';
const GTAO_EARLY_STORE_DECL =
  '    textureStore(packedOut, coord, vec4<u32>(packAoDepth(1.0, centerZ), 0u, 0u, 0u));';
const GTAO_FINAL_STORE_DECL =
  '  textureStore(packedOut, coord, vec4<u32>(packAoDepth(f32(finalAo), centerZ), 0u, 0u, 0u));';

/**
 * Builds the composed half-res GTAO + temporal bilateral WGSL with optional `shader-f16` math
 * and optional `texture-formats-tier1` fused direct `r8unorm` storage output (`#4798`), removing
 * the separate `csPackR8` dispatch, staging buffer, and `copyBufferToTexture` pass.
 */
export function buildGtaoShaderWgsl(enableF16: boolean, directR8Storage = false): string {
  let body = composeWgsl(FRAME_UNIFORMS_WGSL, DEPTH_RECONSTRUCT_WGSL, OCTAHEDRAL_WGSL, gtaoWgsl);
  if (directR8Storage) {
    if (
      !body.includes(GTAO_PACKED_OUT_DECL) ||
      !body.includes(GTAO_EARLY_STORE_DECL) ||
      !body.includes(GTAO_FINAL_STORE_DECL)
    ) {
      throw new Error('gtao.wgsl direct r8unorm storage anchor not found');
    }
    body = body
      .replace(
        GTAO_PACKED_OUT_DECL,
        `${GTAO_PACKED_OUT_DECL}\n@group(0) @binding(8) var ambientOut: texture_storage_2d<r8unorm, write>;`,
      )
      .replace(
        GTAO_EARLY_STORE_DECL,
        `${GTAO_EARLY_STORE_DECL}\n    textureStore(ambientOut, coord, vec4<f32>(1.0, 0.0, 0.0, 1.0));`,
      )
      .replace(
        GTAO_FINAL_STORE_DECL,
        [
          '  let outAo = select(1.0, clamp(f32(finalAo), 0.0, 1.0), f32(finalAo) >= 0.0);',
          '  textureStore(packedOut, coord, vec4<u32>(packAoDepth(outAo, centerZ), 0u, 0u, 0u));',
          '  textureStore(ambientOut, coord, vec4<f32>(outAo, 0.0, 0.0, 1.0));',
        ].join('\n'),
      );
  }
  if (!enableF16) return body;
  return `enable f16;\n${body
    .replace('alias gt_f = f32;', 'alias gt_f = f16;')
    .replace('alias gt_v2 = vec2<f32>;', 'alias gt_v2 = vec2<f16>;')
    .replace('alias gt_v3 = vec3<f32>;', 'alias gt_v3 = vec3<f16>;')
    .replace('alias gt_v4 = vec4<f32>;', 'alias gt_v4 = vec4<f16>;')
    .replace('alias bilat_v2 = vec2<f32>;', 'alias bilat_v2 = vec2<f16>;')}`;
}

/** Composed half-res GTAO + temporal bilateral compute WGSL module source (`f32` baseline). */
export const GTAO_SHADER_WGSL = buildGtaoShaderWgsl(false);
/** Composed half-res GTAO + temporal bilateral compute WGSL module source (`shader-f16` bilateral). */
export const GTAO_SHADER_F16_WGSL = buildGtaoShaderWgsl(true);

/** Reusable lit-pass occlusion hook WGSL (`ambientAt`, `combineAmbientOcclusion`, `applyAmbientOcclusion`). */
export const AMBIENT_AT_WGSL = ambientAtWgsl;

/** Fullscreen half-res blit unpacking `.x` visibility from `r32uint` into `r8unorm` (fallback when target lacks `COPY_DST`). */
export const AMBIENT_BLIT_WGSL = /* wgsl */ `
@group(0) @binding(0) var packedAoTex: texture_2d<u32>;

@vertex
fn vsFullscreen(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  let x = f32((vid << 1u) & 2u) * 2.0 - 1.0;
  let y = 1.0 - f32(vid & 2u) * 2.0;
  return vec4<f32>(x, y, 0.0, 1.0);
}

@fragment
fn fsBlitAmbient(@builtin(position) fragPos: vec4<f32>) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(packedAoTex));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(1.0, 0.0, 0.0, 1.0);
  }
  let coord = clamp(vec2<i32>(fragPos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let packed = unpack2x16float(textureLoad(packedAoTex, coord, 0).r);
  let ao = select(1.0, clamp(packed.x, 0.0, 1.0), packed.x >= 0.0);
  return vec4<f32>(ao, 0.0, 0.0, 1.0);
}
`;

/**
 * Compute shader packing 4 horizontal half-res `r32uint` AO texels into one `u32` (`4 x r8unorm`
 * bytes) inside the GTAO compute pass so `copyBufferToTexture` populates `r8unorm` with zero
 * `Compute -> Render` TBDR pass transition on Apple Metal 3.
 */
export const AMBIENT_PACK_R8_WGSL = /* wgsl */ `
struct PackR8Params {
  halfW: u32,
  halfH: u32,
  u32PerRow: u32,
  pad: u32,
};

@group(0) @binding(0) var<uniform> p: PackR8Params;
@group(0) @binding(1) var packedAoTex: texture_2d<u32>;
@group(0) @binding(2) var<storage, read_write> r8Out: array<u32>;

fn loadAoScalar(x: u32, y: i32, dims: vec2<i32>) -> f32 {
  if (x >= p.halfW || dims.x <= 0 || dims.y <= 0) {
    return 0.0;
  }
  let coord = clamp(vec2<i32>(i32(x), y), vec2<i32>(0), dims - vec2<i32>(1));
  let v = unpack2x16float(textureLoad(packedAoTex, coord, 0).r).x;
  return select(1.0, clamp(v, 0.0, 1.0), v >= 0.0);
}

@compute @workgroup_size(16, 4)
fn csPackR8(@builtin(global_invocation_id) gid: vec3<u32>) {
  let x0 = gid.x * 4u;
  if (x0 >= p.halfW || gid.y >= p.halfH) {
    return;
  }
  let dims = vec2<i32>(textureDimensions(packedAoTex));
  if (dims.x <= 0 || dims.y <= 0) {
    r8Out[gid.y * p.u32PerRow + gid.x] = 0u;
    return;
  }
  let y = i32(gid.y);
  var aoVec: vec4<f32>;
  if (x0 + 3u < p.halfW && dims.x >= i32(p.halfW) && y < dims.y) {
    let xi = i32(x0);
    let raw4 = vec4<f32>(
      unpack2x16float(textureLoad(packedAoTex, vec2<i32>(xi, y), 0).r).x,
      unpack2x16float(textureLoad(packedAoTex, vec2<i32>(xi + 1, y), 0).r).x,
      unpack2x16float(textureLoad(packedAoTex, vec2<i32>(xi + 2, y), 0).r).x,
      unpack2x16float(textureLoad(packedAoTex, vec2<i32>(xi + 3, y), 0).r).x,
    );
    aoVec = select(
      vec4<f32>(1.0),
      clamp(raw4, vec4<f32>(0.0), vec4<f32>(1.0)),
      raw4 >= vec4<f32>(0.0),
    );
  } else {
    aoVec = vec4<f32>(
      loadAoScalar(x0, y, dims),
      loadAoScalar(x0 + 1u, y, dims),
      loadAoScalar(x0 + 2u, y, dims),
      loadAoScalar(x0 + 3u, y, dims),
    );
  }
  r8Out[gid.y * p.u32PerRow + gid.x] = pack4x8unorm(aoVec);
}
`;

export { renderTargetExtent } from '@arcward/core';
export {
  applyAmbientOcclusion,
  combineAmbientOcclusion,
  DEFAULT_GTAO_CONFIG,
  type GtaoConfig,
  gtaoDistanceFalloff,
  gtaoIntegrateSlice,
  temporalVarianceClamp,
} from './gtao.ts';
export {
  bakeHorizonOcclusionCpu,
  HORIZON_ANGLE_OFFSET_RAD,
  HORIZON_ANGLE_STEP_RAD,
  HORIZON_DEFAULT_GAIN,
  HORIZON_DIRECTIONS,
  HORIZON_OCCLUSION_WGSL,
  HORIZON_STEPS,
  type HorizonBakeOptions,
  HorizonOcclusionBaker,
  sampleHorizonOcclusionAt,
} from './horizon.ts';
export { AMBIENT_BIND_GROUP, AmbientResources, ambientSampleWgsl } from './resources.ts';

/**
 * External G-buffer hook for standalone workbenches and tests until `#152 render-hifi-integration`
 * populates `ctx.targets` on every frame.
 */
export interface AmbientExternalInputs {
  depthView?: GPUTextureView;
  normalRoughnessView: GPUTextureView;
  motionView: GPUTextureView;
  /** Optional `r8unorm` half-res output override; if omitted an owned fallback texture is written. */
  ambientView?: GPUTextureView;
  /** Optional `COPY_DST` `r8unorm` texture handle enabling zero-render-pass `csPackR8` + `copyBufferToTexture`. */
  ambientTexture?: GPUTexture;
  /** Internal resolution width matching `depthView`/`normalRoughnessView`. Defaults to `ctx.width`. */
  internalWidth?: number;
  /** Internal resolution height matching `depthView`/`normalRoughnessView`. Defaults to `ctx.height`. */
  internalHeight?: number;
}

export interface AmbientPassOptions {
  /** Freezes temporal R2 noise rotation under `prefers-reduced-motion` (`false` by default). */
  readonly reducedMotion?: boolean;
}

export interface AmbientPassStats {
  tier: QualityLevel;
  enabled: boolean;
  internalWidth: number;
  internalHeight: number;
  halfWidth: number;
  halfHeight: number;
  historyValid: boolean;
  frameIndex: number;
  lastEncodeCpuMs: number;
  vramBytes: number;
}

const GTAO_UNIFORM_BYTES = 128;
const PACK_R8_UNIFORM_BYTES = 16;

function align256(n: number): number {
  return (n + 255) & ~255;
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

function safeRelease(resources: AmbientResources | null | undefined): void {
  try {
    resources?.release();
  } catch {
    // Ignore teardown errors on device loss.
  }
}

function firstValidDim(
  a: number | undefined,
  b: number | undefined,
  c: number | undefined,
): number {
  if (a !== undefined && Number.isFinite(a) && a >= 1) return Math.floor(a);
  if (b !== undefined && Number.isFinite(b) && b >= 1) return Math.floor(b);
  if (c !== undefined && Number.isFinite(c) && c >= 1) return Math.floor(c);
  return 1;
}

export class AmbientPass implements RenderPass {
  readonly name = 'ambient';
  readonly order = PASS_ORDER_AMBIENT;
  readonly stats: AmbientPassStats = {
    tier: 'laptop',
    enabled: false,
    internalWidth: 0,
    internalHeight: 0,
    halfWidth: 0,
    halfHeight: 0,
    historyValid: false,
    frameIndex: 0,
    lastEncodeCpuMs: 0,
    vramBytes: 0,
  };

  readonly #config: GtaoConfig = { ...DEFAULT_GTAO_CONFIG };
  readonly #uniformF32 = new Float32Array(GTAO_UNIFORM_BYTES / 4);
  readonly #uniformU32 = new Uint32Array(this.#uniformF32.buffer);
  readonly #lastUploadedUniformU32 = new Uint32Array(GTAO_UNIFORM_BYTES / 4);
  readonly #packParamsU32 = new Uint32Array(4);
  #hasUploadedUniforms = false;
  #lastUploadedBytes = 0;
  readonly #computePassDesc: GPUComputePassDescriptor = { label: 'ambient gtao+denoise' };
  readonly #copySrc: GPUTexelCopyBufferInfo = {
    buffer: undefined as unknown as GPUBuffer,
    offset: 0,
    bytesPerRow: 256,
  };
  readonly #copyDst: GPUTexelCopyTextureInfo = {
    texture: undefined as unknown as GPUTexture,
  };
  readonly #copySize: GPUExtent3DDict = { width: 1, height: 1 };
  readonly #blitAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 1, g: 0, b: 0, a: 1 },
    loadOp: 'clear',
    storeOp: 'store',
  };
  readonly #blitPassDesc: GPURenderPassDescriptor = {
    label: 'ambient r8unorm blit',
    colorAttachments: [this.#blitAttachment],
  };

  #device: GPUDevice | null = null;
  #resources: AmbientResources | null = null;
  #ringKey = '';
  #computeBgl: GPUBindGroupLayout | null = null;
  #gtaoPipeline: GPUComputePipeline | null = null;
  #denoisePipeline: GPUComputePipeline | null = null;
  #denoiseDirectBgl: GPUBindGroupLayout | null = null;
  #denoiseDirectPipeline: GPUComputePipeline | null = null;
  #packBgl: GPUBindGroupLayout | null = null;
  #packPipeline: GPUComputePipeline | null = null;
  #blitBgl: GPUBindGroupLayout | null = null;
  #blitPipeline: GPURenderPipeline | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #packParamsBuf: GPUBuffer | null = null;

  #rawTex: GPUTexture | null = null;
  #rawView: GPUTextureView | null = null;
  #historyTex: [GPUTexture, GPUTexture] | null = null;
  #historyViews: [GPUTextureView, GPUTextureView] | null = null;
  #fallbackAmbientTex: GPUTexture | null = null;
  #fallbackAmbientView: GPUTextureView | null = null;
  #r8StageBuf: GPUBuffer | null = null;
  #r8StageBytesPerRow = 0;
  // 2-slot deferred GPU retirement queue: keeps replaced textures/buffers alive across
  // the current GPUCommandEncoder submit if an earlier pass bound AmbientResources (#1240).
  #retireTexPrev: GPUTexture[] = [];
  #retireTexNow: GPUTexture[] = [];
  #retireBufPrev: GPUBuffer[] = [];
  #retireBufNow: GPUBuffer[] = [];

  #gtaoBindGroups: [GPUBindGroup, GPUBindGroup] | null = null;
  #denoiseBindGroups: [GPUBindGroup, GPUBindGroup] | null = null;
  #denoiseDirectBindGroups: [GPUBindGroup, GPUBindGroup] | null = null;
  #packBindGroups: [GPUBindGroup, GPUBindGroup] | null = null;
  #blitBindGroups: [GPUBindGroup, GPUBindGroup] | null = null;

  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #boundNormalRoughView: GPUTextureView | null = null;
  #boundMotionView: GPUTextureView | null = null;
  #boundDirectAmbientView: GPUTextureView | null = null;
  #lastUsedDirectR8 = false;

  #external: AmbientExternalInputs | null = null;
  #internalWidth = 0;
  #internalHeight = 0;
  #halfWidth = 0;
  #halfHeight = 0;
  #historyIndex: 0 | 1 = 0;
  #historyValid = false;
  #frameIndex = 0;
  #skipR8Blit = false;
  #reducedMotion = false;
  #usingF16 = false;
  #pendingPipelines = 0;
  #initPromise: Promise<void> | null = null;
  #initGen = 0;

  constructor(opts: AmbientPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
  }

  /** True when active GTAO bilateral compute pipelines compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Telemetry mirror of `usingF16` (`false` before `init`, after `destroy`, or on `f16 -> f32` fallback). */
  get lastUsedF16(): boolean {
    return this.#usingF16;
  }

  /** True when the device compiled the `texture-formats-tier1` fused direct `r8unorm` denoise pipeline (#4798). */
  get supportsDirectR8Storage(): boolean {
    return this.#denoiseDirectPipeline !== null;
  }

  /** True when the most recent `encode()` wrote `r8unorm` directly from `csTemporalBilateral` (zero staging/copy/blit). */
  get lastUsedDirectR8Storage(): boolean {
    return this.#lastUsedDirectR8;
  }

  /** Byte count uploaded by the most recent GTAO uniform upload (`0` when disabled or bit-identical). */
  get lastUploadedBytes(): number {
    return this.#lastUploadedBytes;
  }

  /** True when `prefers-reduced-motion` freezes temporal R2 sampling rotation cleanly. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Enables or disables `prefers-reduced-motion` temporal rotation freeze (resets history on toggle). */
  setReducedMotion(reduced: boolean): void {
    const next = Boolean(reduced);
    if (this.#reducedMotion !== next) {
      this.#reducedMotion = next;
      this.resetHistory();
    }
  }

  /** Number of asynchronous GPU pipeline compilations currently in flight for this pass. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingPipelines;
  }

  /** Resolves once any in-flight asynchronous pipeline compilation settles. */
  async waitForPendingPipelines(): Promise<void> {
    const p = this.#initPromise;
    if (p) {
      await p.catch(() => undefined);
    }
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    const run = this.#initInternal(device, ring);
    this.#initPromise = run;
    try {
      await run;
    } finally {
      if (this.#initPromise === run) {
        this.#initPromise = null;
      }
    }
  }

  async #initInternal(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const gen = ++this.#initGen;
    this.#pendingPipelines = 1;
    const nextRingKey = ringKey(ring);
    try {
      const computeEntries: GPUBindGroupLayoutEntry[] = [
        { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'depth' } },
        {
          binding: 3,
          visibility: GPU_STAGE_COMPUTE,
          texture: { sampleType: 'float', viewDimension: '2d' },
        },
        {
          binding: 4,
          visibility: GPU_STAGE_COMPUTE,
          texture: { sampleType: 'unfilterable-float', viewDimension: '2d' },
        },
        {
          binding: 5,
          visibility: GPU_STAGE_COMPUTE,
          texture: { sampleType: 'uint', viewDimension: '2d' },
        },
        {
          binding: 6,
          visibility: GPU_STAGE_COMPUTE,
          texture: { sampleType: 'uint', viewDimension: '2d' },
        },
        {
          binding: 7,
          visibility: GPU_STAGE_COMPUTE,
          storageTexture: { access: 'write-only', format: 'r32uint', viewDimension: '2d' },
        },
      ];
      const computeBgl = device.createBindGroupLayout({
        label: 'ambient gtao',
        entries: computeEntries,
      });
      const computeLayout = device.createPipelineLayout({
        label: 'ambient gtao',
        bindGroupLayouts: [computeBgl],
      });
      const requestedF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const packBgl = device.createBindGroupLayout({
        label: 'ambient pack r8',
        entries: [
          { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          {
            binding: 1,
            visibility: GPU_STAGE_COMPUTE,
            texture: { sampleType: 'uint', viewDimension: '2d' },
          },
          { binding: 2, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
        ],
      });
      const packLayout = device.createPipelineLayout({
        label: 'ambient pack r8',
        bindGroupLayouts: [packBgl],
      });
      const packModule = device.createShaderModule({
        label: 'ambient pack r8',
        code: AMBIENT_PACK_R8_WGSL,
      });
      const packDesc: GPUComputePipelineDescriptor = {
        label: 'ambient csPackR8',
        layout: packLayout,
        compute: { module: packModule, entryPoint: 'csPackR8' },
      };
      const compileComputePair = async (
        useF16: boolean,
      ): Promise<[GPUComputePipeline, GPUComputePipeline]> => {
        const computeModule = device.createShaderModule({
          label: useF16 ? 'ambient gtao.f16' : 'ambient gtao',
          code: useF16 ? GTAO_SHADER_F16_WGSL : GTAO_SHADER_WGSL,
        });
        const gtaoDesc: GPUComputePipelineDescriptor = {
          label: 'ambient csGtao',
          layout: computeLayout,
          compute: { module: computeModule, entryPoint: 'csGtao' },
        };
        const denoiseDesc: GPUComputePipelineDescriptor = {
          label: 'ambient csTemporalBilateral',
          layout: computeLayout,
          compute: { module: computeModule, entryPoint: 'csTemporalBilateral' },
        };
        return typeof device.createComputePipelineAsync === 'function'
          ? Promise.all([
              device.createComputePipelineAsync(gtaoDesc),
              device.createComputePipelineAsync(denoiseDesc),
            ])
          : [device.createComputePipeline(gtaoDesc), device.createComputePipeline(denoiseDesc)];
      };
      const createPackPipeline = (): Promise<GPUComputePipeline> =>
        typeof device.createComputePipelineAsync === 'function'
          ? device.createComputePipelineAsync(packDesc)
          : Promise.resolve(device.createComputePipeline(packDesc));
      let usingF16 = requestedF16;
      let gtaoPipeline: GPUComputePipeline;
      let denoisePipeline: GPUComputePipeline;
      let packPipeline: GPUComputePipeline;
      if (requestedF16) {
        const packP = createPackPipeline();
        try {
          [[gtaoPipeline, denoisePipeline], packPipeline] = await Promise.all([
            compileComputePair(true),
            packP,
          ]);
        } catch {
          usingF16 = false;
          [[gtaoPipeline, denoisePipeline], packPipeline] = await Promise.all([
            compileComputePair(false),
            packP,
          ]);
        }
      } else {
        [[gtaoPipeline, denoisePipeline], packPipeline] = await Promise.all([
          compileComputePair(false),
          createPackPipeline(),
        ]);
      }
      if (gen !== this.#initGen) return;

      let denoiseDirectBgl: GPUBindGroupLayout | null = null;
      let denoiseDirectPipeline: GPUComputePipeline | null = null;
      if (supportsR8UnormStorage(device)) {
        try {
          const directBgl = device.createBindGroupLayout({
            label: 'ambient gtao direct r8',
            entries: [
              ...computeEntries,
              {
                binding: 8,
                visibility: GPU_STAGE_COMPUTE,
                storageTexture: { access: 'write-only', format: 'r8unorm', viewDimension: '2d' },
              },
            ],
          });
          const directLayout = device.createPipelineLayout({
            label: 'ambient gtao direct r8',
            bindGroupLayouts: [directBgl],
          });
          const directMod = device.createShaderModule({
            label: usingF16 ? 'ambient gtao.f16.r8' : 'ambient gtao.r8',
            code: buildGtaoShaderWgsl(usingF16, true),
          });
          const directDesc: GPUComputePipelineDescriptor = {
            label: 'ambient csTemporalBilateral.r8',
            layout: directLayout,
            compute: { module: directMod, entryPoint: 'csTemporalBilateral' },
          };
          const directPipe =
            typeof device.createComputePipelineAsync === 'function'
              ? await device.createComputePipelineAsync(directDesc)
              : device.createComputePipeline(directDesc);
          if (gen !== this.#initGen) return;
          denoiseDirectBgl = directBgl;
          denoiseDirectPipeline = directPipe;
        } catch {
          denoiseDirectBgl = null;
          denoiseDirectPipeline = null;
        }
      }

      const blitBgl = device.createBindGroupLayout({
        label: 'ambient blit',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_FRAGMENT,
            texture: { sampleType: 'uint', viewDimension: '2d' },
          },
        ],
      });
      const blitModule = device.createShaderModule({
        label: 'ambient blit',
        code: AMBIENT_BLIT_WGSL,
      });
      const blitDesc: GPURenderPipelineDescriptor = {
        label: 'ambient r8unorm blit',
        layout: device.createPipelineLayout({
          label: 'ambient blit',
          bindGroupLayouts: [blitBgl],
        }),
        vertex: { module: blitModule, entryPoint: 'vsFullscreen' },
        fragment: {
          module: blitModule,
          entryPoint: 'fsBlitAmbient',
          targets: [{ format: AMBIENT_TARGET_FORMAT }],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      };
      const blitPipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(blitDesc)
          : device.createRenderPipeline(blitDesc);
      if (gen !== this.#initGen) return;

      const uniformBuffer = device.createBuffer({
        label: 'ambient gtao uniforms',
        size: GTAO_UNIFORM_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      let packParamsBuf: GPUBuffer | null = null;
      let resources: AmbientResources | null = null;
      try {
        packParamsBuf = device.createBuffer({
          label: 'ambient pack r8 params',
          size: PACK_R8_UNIFORM_BYTES,
          usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
        });
        resources = AmbientResources.acquire(device);
        resources.clear();
      } catch (err) {
        safeRelease(resources);
        safeDestroy(packParamsBuf);
        safeDestroy(uniformBuffer);
        throw err;
      }

      this.#device = device;
      this.#resources = resources;
      this.#ringKey = nextRingKey;
      this.#computeBgl = computeBgl;
      this.#gtaoPipeline = gtaoPipeline;
      this.#denoisePipeline = denoisePipeline;
      this.#denoiseDirectBgl = denoiseDirectBgl;
      this.#denoiseDirectPipeline = denoiseDirectPipeline;
      this.#packBgl = packBgl;
      this.#packPipeline = packPipeline;
      this.#blitBgl = blitBgl;
      this.#blitPipeline = blitPipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#packParamsBuf = packParamsBuf;
      this.#usingF16 = usingF16;
      this.#hasUploadedUniforms = false;
      this.#lastUploadedBytes = 0;
      this.resetHistory();
    } finally {
      if (gen === this.#initGen) {
        this.#pendingPipelines = 0;
      }
    }
  }

  setRing(ring: RingSpec): void {
    const next = ringKey(ring);
    if (next !== this.#ringKey) {
      this.#ringKey = next;
      this.resetHistory();
    }
  }

  /** Overrides selected GTAO runtime parameters without reallocating GPU pipelines. */
  setConfig(partial: Partial<GtaoConfig>): void {
    if (!partial || typeof partial !== 'object') return;
    for (const [k, v] of Object.entries(partial)) {
      if (v !== undefined && Object.hasOwn(DEFAULT_GTAO_CONFIG, k)) {
        (this.#config as unknown as Record<string, unknown>)[k] = v;
      }
    }
  }

  get config(): Readonly<GtaoConfig> {
    return this.#config;
  }

  /** Wires standalone G-buffer views before `#152 render-hifi-integration` supplies `ctx.targets`. */
  setExternalInputs(inputs: AmbientExternalInputs | null): void {
    this.#external = inputs;
    this.#invalidateBindGroups();
    this.resetHistory();
  }

  /** Diagnostic toggle allowing GPU checks to isolate compute cost from the `r8unorm` blit pass. */
  setSkipR8Blit(skip: boolean): void {
    this.#skipR8Blit = skip;
  }

  /** Discards temporal history on camera cuts, teleports, resize, or quality transitions. */
  resetHistory(): void {
    this.#historyValid = false;
    this.#frameIndex = 0;
    this.stats.historyValid = false;
    this.stats.frameIndex = 0;
  }

  /** Latest half-resolution packed `(ao, linZ)` `r32uint` texture view for `ambientAt(...)`. */
  get packedView(): GPUTextureView | null {
    if (!this.#historyViews || !this.stats.enabled) return null;
    const latest = 1 - this.#historyIndex;
    return this.#historyViews[latest] ?? null;
  }

  /** Fallback half-resolution `r8unorm` view written when neither `ctx.targets` nor external inputs pass one. */
  get ambientView(): GPUTextureView | null {
    return this.#fallbackAmbientView;
  }

  encode(ctx: FrameContext): void {
    const t0 = performance.now();
    this.#flushRetired();
    const tier: QualityLevel = Object.hasOwn(QUALITY_LEVEL_OF, ctx.quality)
      ? QUALITY_LEVEL_OF[ctx.quality]
      : 'laptop';
    this.stats.tier = tier;
    const scale = RENDER_TARGETS.ambient.scale[tier];
    if (
      !QUALITY_TIERS[tier].gtao ||
      scale <= 0 ||
      !this.#device ||
      !this.#gtaoPipeline ||
      !this.#denoisePipeline ||
      !this.#blitPipeline ||
      !this.#uniformBuffer
    ) {
      if (this.stats.enabled) this.resetHistory();
      this.stats.enabled = false;
      this.#lastUsedDirectR8 = false;
      this.#lastUploadedBytes = 0;
      this.#resources?.clear();
      // Defer-retire half-res GTAO targets on laptop downgrade so any pre-order pass in this
      // frame's command encoder referencing AmbientResources stays valid through queue.submit (#1240).
      if (this.#rawTex || this.#historyTex || this.#fallbackAmbientTex || this.#r8StageBuf) {
        this.#releaseTargets(true);
        this.#invalidateBindGroups();
      }
      this.stats.lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    const ext = this.#external;
    const targetViews = ctx.targets?.views;
    const depthView = ext?.depthView ?? ctx.depthView;
    const normalRoughView = ext?.normalRoughnessView ?? targetViews?.normalRoughness;
    const motionView = ext?.motionView ?? targetViews?.motion;
    if (!depthView || !normalRoughView || !motionView) {
      if (this.stats.enabled) this.resetHistory();
      this.stats.enabled = false;
      this.#lastUsedDirectR8 = false;
      this.#lastUploadedBytes = 0;
      this.#resources?.clear();
      this.stats.lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    const internalW = firstValidDim(ext?.internalWidth, ctx.targets?.internalWidth, ctx.width);
    const internalH = firstValidDim(ext?.internalHeight, ctx.targets?.internalHeight, ctx.height);
    const halfW = renderTargetExtent(internalW, scale);
    const halfH = renderTargetExtent(internalH, scale);
    const externalAmbient = ext?.ambientView ?? targetViews?.ambient;
    const targetTextures = (
      ctx.targets as { readonly textures?: { readonly ambient?: GPUTexture } } | undefined
    )?.textures;
    const externalAmbientTex = ext?.ambientTexture ?? targetTextures?.ambient ?? null;
    const needFallbackAmbient = !this.#skipR8Blit && externalAmbient === undefined;
    const externalAmbientDirectFits =
      externalAmbientTex !== null &&
      externalAmbient !== undefined &&
      ((externalAmbientTex.usage ?? 0) & GPU_TEX_STORAGE) !== 0 &&
      externalAmbientTex.width >= halfW &&
      externalAmbientTex.height >= halfH;
    const canDirectR8 =
      !this.#skipR8Blit &&
      this.#denoiseDirectPipeline !== null &&
      this.#denoiseDirectBgl !== null &&
      (externalAmbientTex !== null ? externalAmbientDirectFits : needFallbackAmbient);
    const externalAmbientFits =
      externalAmbientTex !== null &&
      ((externalAmbientTex.usage ?? 0) & GPU_TEX_COPY_DST) !== 0 &&
      externalAmbientTex.width >= halfW &&
      externalAmbientTex.height >= halfH;
    const canCopyPack =
      !this.#skipR8Blit &&
      !canDirectR8 &&
      typeof ctx.encoder.copyBufferToTexture === 'function' &&
      this.#packPipeline !== null &&
      this.#packBgl !== null &&
      this.#packParamsBuf !== null &&
      (externalAmbientTex !== null ? externalAmbientFits : needFallbackAmbient);

    this.#ensureTargets(
      this.#device,
      internalW,
      internalH,
      halfW,
      halfH,
      needFallbackAmbient,
      canCopyPack,
    );
    const directAmbientView = canDirectR8 ? (externalAmbient ?? this.#fallbackAmbientView) : null;
    this.#ensureBindGroups(
      this.#device,
      ctx.frameUniforms,
      depthView,
      normalRoughView,
      motionView,
      directAmbientView,
    );

    const gtaoBgs = this.#gtaoBindGroups;
    const denoiseBgs = this.#denoiseBindGroups;
    const blitBgs = this.#blitBindGroups;
    if (!gtaoBgs || !denoiseBgs || !blitBgs) {
      this.stats.enabled = false;
      this.#lastUsedDirectR8 = false;
      this.#resources?.clear();
      this.stats.lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    const curr = this.#historyIndex;
    this.#writeUniforms(ctx, internalW, internalH, halfW, halfH);

    const directBgs = this.#denoiseDirectBindGroups;
    const useDirectR8 =
      canDirectR8 &&
      this.#denoiseDirectPipeline !== null &&
      directBgs !== null &&
      directAmbientView !== null;
    const ambientTexOut = externalAmbientTex ?? this.#fallbackAmbientTex;
    const packBgs = this.#packBindGroups;
    const useComputePack =
      !useDirectR8 &&
      canCopyPack &&
      ambientTexOut !== null &&
      this.#r8StageBuf !== null &&
      packBgs !== null;

    const groupsX = (halfW + 7) >> 3;
    const groupsY = (halfH + 7) >> 3;
    const gtaoGroupsY = (halfH + 31) >> 5;
    const cpass = ctx.encoder.beginComputePass(this.#computePassDesc);
    try {
      cpass.setPipeline(this.#gtaoPipeline);
      cpass.setBindGroup(0, gtaoBgs[curr]);
      cpass.dispatchWorkgroups(groupsX, gtaoGroupsY);
      if (useDirectR8 && this.#denoiseDirectPipeline) {
        cpass.setPipeline(this.#denoiseDirectPipeline);
        cpass.setBindGroup(0, directBgs[curr]);
        cpass.dispatchWorkgroups((halfW + 15) >> 4, groupsY);
      } else {
        cpass.setPipeline(this.#denoisePipeline);
        cpass.setBindGroup(0, denoiseBgs[curr]);
        cpass.dispatchWorkgroups((halfW + 15) >> 4, groupsY);
        if (useComputePack && this.#packPipeline) {
          cpass.setPipeline(this.#packPipeline);
          cpass.setBindGroup(0, packBgs[curr]);
          cpass.dispatchWorkgroups((((halfW + 3) >> 2) + 15) >> 4, (halfH + 3) >> 2);
        }
      }
    } finally {
      cpass.end();
    }
    this.#lastUsedDirectR8 = useDirectR8;

    if (useDirectR8) {
      // r8unorm output already written directly inside csTemporalBilateral (#4798).
    } else if (useComputePack && this.#r8StageBuf && ambientTexOut) {
      this.#copySrc.buffer = this.#r8StageBuf;
      this.#copySrc.bytesPerRow = this.#r8StageBytesPerRow;
      this.#copyDst.texture = ambientTexOut;
      this.#copySize.width = halfW;
      this.#copySize.height = halfH;
      try {
        ctx.encoder.copyBufferToTexture(this.#copySrc, this.#copyDst, this.#copySize);
      } finally {
        this.#copySrc.buffer = undefined as unknown as GPUBuffer;
        this.#copyDst.texture = undefined as unknown as GPUTexture;
      }
    } else {
      const ambientOut = externalAmbient ?? this.#fallbackAmbientView;
      if (!this.#skipR8Blit && ambientOut) {
        this.#blitAttachment.view = ambientOut;
        let rpass: GPURenderPassEncoder | null = null;
        try {
          rpass = ctx.encoder.beginRenderPass(this.#blitPassDesc);
          applySharedColorViewport(
            rpass,
            halfW,
            halfH,
            externalAmbientTex?.width ?? halfW,
            externalAmbientTex?.height ?? halfH,
          );
          rpass.setPipeline(this.#blitPipeline);
          rpass.setBindGroup(0, blitBgs[curr]);
          rpass.draw(3);
        } finally {
          try {
            rpass?.end();
          } finally {
            this.#blitAttachment.view = undefined as unknown as GPUTextureView;
          }
        }
      }
    }

    this.#historyIndex = curr === 0 ? 1 : 0;
    this.#historyValid = true;
    this.#frameIndex = (this.#frameIndex + 1) >>> 0;
    this.#resources?.setPacked(this.#historyViews?.[curr] ?? null, 1);
    this.stats.enabled = true;
    this.stats.internalWidth = internalW;
    this.stats.internalHeight = internalH;
    this.stats.halfWidth = halfW;
    this.stats.halfHeight = halfH;
    this.stats.historyValid = true;
    this.stats.frameIndex = this.#frameIndex;
    this.stats.lastEncodeCpuMs = performance.now() - t0;
  }

  #writeUniforms(
    ctx: FrameContext,
    internalW: number,
    internalH: number,
    halfW: number,
    halfH: number,
  ): void {
    const yaw = Number.isFinite(ctx.view.yaw) ? ctx.view.yaw : 0;
    const pitch = Number.isFinite(ctx.view.pitch) ? ctx.view.pitch : 0;
    const fovY =
      Number.isFinite(ctx.view.fovRad) && ctx.view.fovRad > 1e-4 && ctx.view.fovRad < Math.PI - 1e-4
        ? ctx.view.fovRad
        : (60 * Math.PI) / 180;
    const aspect = internalW / Math.max(1, internalH);
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const tanHalf = Math.tan(fovY * 0.5);
    const f = 1 / Math.max(1e-5, tanHalf);
    const f32 = this.#uniformF32;
    const u32 = this.#uniformU32;
    const cfg = this.#config;
    const safeCfg = (v: number, fallback: number): number => (Number.isFinite(v) ? v : fallback);
    const fadeStartM = Math.max(0, safeCfg(cfg.fadeStartM, DEFAULT_GTAO_CONFIG.fadeStartM));
    const fadeEndM = Math.max(fadeStartM + 1, safeCfg(cfg.fadeEndM, DEFAULT_GTAO_CONFIG.fadeEndM));
    const slices = Math.max(
      1,
      Math.min(16, Math.floor(safeCfg(cfg.slices, DEFAULT_GTAO_CONFIG.slices))),
    );
    const stepsPerSide = Math.max(
      1,
      Math.min(16, Math.floor(safeCfg(cfg.stepsPerSide, DEFAULT_GTAO_CONFIG.stepsPerSide))),
    );
    const radiusM = Math.max(0.05, safeCfg(cfg.radiusM, DEFAULT_GTAO_CONFIG.radiusM));
    const falloffRatio = Math.max(
      0,
      Math.min(0.95, safeCfg(cfg.falloffStartRatio, DEFAULT_GTAO_CONFIG.falloffStartRatio)),
    );
    const biasRad = Math.max(0, safeCfg(cfg.horizonBiasRad, DEFAULT_GTAO_CONFIG.horizonBiasRad));
    const startM = radiusM * falloffRatio;

    // Matches camera.ts basis (right = (-sin yaw, cos yaw, 0), forward = (cp*cy, cp*sy, sp)).
    f32[0] = -sy;
    f32[1] = cy;
    f32[2] = 0;
    f32[3] = tanHalf * aspect;

    f32[4] = -sp * cy;
    f32[5] = -sp * sy;
    f32[6] = cp;
    f32[7] = tanHalf;

    f32[8] = cp * cy;
    f32[9] = cp * sy;
    f32[10] = sp;
    f32[11] = f;

    f32[12] = radiusM;
    f32[13] = falloffRatio;
    f32[14] = Math.max(1, safeCfg(cfg.maxScreenRadiusPx, DEFAULT_GTAO_CONFIG.maxScreenRadiusPx));
    f32[15] = biasRad;

    f32[16] = fadeStartM;
    f32[17] = fadeEndM;
    f32[18] = Math.max(
      0,
      Math.min(1, safeCfg(cfg.temporalAlpha, DEFAULT_GTAO_CONFIG.temporalAlpha)),
    );
    f32[19] = Math.max(0, safeCfg(cfg.varianceGamma, DEFAULT_GTAO_CONFIG.varianceGamma));

    u32[20] = halfW >>> 0;
    u32[21] = halfH >>> 0;
    u32[22] = internalW >>> 0;
    u32[23] = internalH >>> 0;

    u32[24] = slices >>> 0;
    u32[25] = stepsPerSide >>> 0;
    u32[26] = this.#reducedMotion ? 0 : this.#frameIndex >>> 0;
    u32[27] = this.#historyValid ? 1 : 0;

    f32[28] = Math.max(0.1, safeCfg(cfg.power, DEFAULT_GTAO_CONFIG.power));
    f32[29] = Math.sin(biasRad);
    f32[30] = startM;
    f32[31] = 1 / Math.max(1e-4, radiusM - startM);

    let changed = !this.#hasUploadedUniforms;
    if (!changed) {
      const prev = this.#lastUploadedUniformU32;
      for (let i = 0; i < u32.length; i++) {
        if (u32[i] !== prev[i]) {
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      this.#lastUploadedUniformU32.set(u32);
      this.#hasUploadedUniforms = true;
      this.#lastUploadedBytes = GTAO_UNIFORM_BYTES;
      this.#device?.queue.writeBuffer(this.#uniformBuffer as GPUBuffer, 0, f32);
    } else {
      this.#lastUploadedBytes = 0;
    }
  }

  #ensureTargets(
    device: GPUDevice,
    internalW: number,
    internalH: number,
    halfW: number,
    halfH: number,
    needFallbackAmbient: boolean,
    needR8Stage: boolean,
  ): void {
    const sizeChanged =
      !this.#rawTex ||
      !this.#historyTex ||
      this.#halfWidth !== halfW ||
      this.#halfHeight !== halfH ||
      this.#internalWidth !== internalW ||
      this.#internalHeight !== internalH;
    const fallbackChanged = needFallbackAmbient !== (this.#fallbackAmbientTex !== null);
    const stageChanged = needR8Stage !== (this.#r8StageBuf !== null);
    if (!sizeChanged && !fallbackChanged && !stageChanged) return;

    try {
      if (sizeChanged) {
        // Retire prior targets (deferred) and revert AmbientResources to fallback before
        // reallocating, so partial OOM never leaves a stale or synchronously destroyed view (#1240).
        this.#releaseTargets(true);
        const usage = GPU_TEX_STORAGE | GPU_TEX_BINDING | GPU_TEX_COPY_SRC;
        const desc: GPUTextureDescriptor = {
          size: { width: halfW, height: halfH },
          format: 'r32uint',
          usage,
        };
        let rawTex: GPUTexture | null = null;
        let h0: GPUTexture | null = null;
        let h1: GPUTexture | null = null;
        try {
          rawTex = device.createTexture({ ...desc, label: 'ambient raw packed' });
          const rawView = rawTex.createView();
          h0 = device.createTexture({ ...desc, label: 'ambient history 0' });
          h1 = device.createTexture({ ...desc, label: 'ambient history 1' });
          const h0View = h0.createView();
          const h1View = h1.createView();
          this.#rawTex = rawTex;
          this.#rawView = rawView;
          this.#historyTex = [h0, h1];
          this.#historyViews = [h0View, h1View];
        } catch (err) {
          safeDestroy(h1);
          safeDestroy(h0);
          safeDestroy(rawTex);
          this.#invalidateBindGroups();
          this.resetHistory();
          throw err;
        }
        this.#internalWidth = internalW;
        this.#internalHeight = internalH;
        this.#halfWidth = halfW;
        this.#halfHeight = halfH;
        this.#invalidateBindGroups();
        this.resetHistory();
      }

      if (needFallbackAmbient && !this.#fallbackAmbientTex) {
        let fallbackTex: GPUTexture | null = null;
        try {
          const fallbackUsage =
            GPU_TEX_RENDER |
            GPU_TEX_BINDING |
            GPU_TEX_COPY_SRC |
            GPU_TEX_COPY_DST |
            (this.#denoiseDirectPipeline !== null ? GPU_TEX_STORAGE : 0);
          fallbackTex = device.createTexture({
            label: 'ambient r8unorm fallback',
            size: { width: halfW, height: halfH },
            format: AMBIENT_TARGET_FORMAT,
            usage: fallbackUsage,
          });
          const fallbackView = fallbackTex.createView();
          this.#fallbackAmbientTex = fallbackTex;
          this.#fallbackAmbientView = fallbackView;
        } catch (err) {
          safeDestroy(fallbackTex);
          throw err;
        }
      } else if (!needFallbackAmbient && this.#fallbackAmbientTex) {
        this.#retireTexNow.push(this.#fallbackAmbientTex);
        this.#fallbackAmbientTex = null;
        this.#fallbackAmbientView = null;
      }

      if (needR8Stage && !this.#r8StageBuf) {
        const bpr = align256(halfW);
        const stageBuf = device.createBuffer({
          label: 'ambient r8 pack stage',
          size: bpr * halfH,
          usage: GPU_BUF_STORAGE | GPU_BUF_COPY_SRC,
        });
        this.#r8StageBuf = stageBuf;
        this.#r8StageBytesPerRow = bpr;
        if (this.#packParamsBuf) {
          this.#packParamsU32[0] = halfW >>> 0;
          this.#packParamsU32[1] = halfH >>> 0;
          this.#packParamsU32[2] = (bpr >>> 2) >>> 0;
          this.#packParamsU32[3] = 0;
          device.queue.writeBuffer(this.#packParamsBuf, 0, this.#packParamsU32);
        }
        this.#packBindGroups = null;
      } else if (!needR8Stage && this.#r8StageBuf) {
        this.#retireBufNow.push(this.#r8StageBuf);
        this.#r8StageBuf = null;
        this.#r8StageBytesPerRow = 0;
        this.#packBindGroups = null;
      }
    } finally {
      const activeHalfPixels = this.#halfWidth * this.#halfHeight;
      const packedBytes =
        (this.#rawTex ? activeHalfPixels * 4 : 0) + (this.#historyTex ? activeHalfPixels * 8 : 0);
      const fallbackBytes = this.#fallbackAmbientTex ? activeHalfPixels : 0;
      const stageBytes = this.#r8StageBuf ? this.#r8StageBytesPerRow * this.#halfHeight : 0;
      const bytes =
        packedBytes +
        fallbackBytes +
        stageBytes +
        (packedBytes > 0 || fallbackBytes > 0 || stageBytes > 0
          ? GTAO_UNIFORM_BYTES + PACK_R8_UNIFORM_BYTES
          : 0);
      const delta = bytes - this.stats.vramBytes;
      this.stats.vramBytes = bytes;
      if (delta !== 0) obs.count(memMetric('ambient'), delta);
    }
  }

  #ensureBindGroups(
    device: GPUDevice,
    frameUniforms: GPUBuffer,
    depthView: GPUTextureView,
    normalRoughView: GPUTextureView,
    motionView: GPUTextureView,
    directAmbientView: GPUTextureView | null,
  ): void {
    const historyViews = this.#historyViews;
    if (
      this.#r8StageBuf &&
      !this.#packBindGroups &&
      this.#packBgl &&
      this.#packParamsBuf &&
      historyViews
    ) {
      this.#packBindGroups = [
        device.createBindGroup({
          label: 'ambient pack r8 0',
          layout: this.#packBgl,
          entries: [
            { binding: 0, resource: { buffer: this.#packParamsBuf } },
            { binding: 1, resource: historyViews[0] },
            { binding: 2, resource: { buffer: this.#r8StageBuf } },
          ],
        }),
        device.createBindGroup({
          label: 'ambient pack r8 1',
          layout: this.#packBgl,
          entries: [
            { binding: 0, resource: { buffer: this.#packParamsBuf } },
            { binding: 1, resource: historyViews[1] },
            { binding: 2, resource: { buffer: this.#r8StageBuf } },
          ],
        }),
      ];
    }

    const baseRefsMatch =
      this.#boundFrameUniforms === frameUniforms &&
      this.#boundDepthView === depthView &&
      this.#boundNormalRoughView === normalRoughView &&
      this.#boundMotionView === motionView;

    if (
      this.#gtaoBindGroups &&
      this.#denoiseBindGroups &&
      this.#blitBindGroups &&
      baseRefsMatch &&
      this.#boundDirectAmbientView === directAmbientView &&
      (directAmbientView === null || this.#denoiseDirectBindGroups !== null)
    ) {
      return;
    }
    const computeBgl = this.#computeBgl;
    const blitBgl = this.#blitBgl;
    const uniformBuffer = this.#uniformBuffer;
    const rawView = this.#rawView;
    if (!computeBgl || !blitBgl || !uniformBuffer || !rawView || !historyViews) return;

    if (
      !this.#gtaoBindGroups ||
      !this.#denoiseBindGroups ||
      !this.#blitBindGroups ||
      !baseRefsMatch
    ) {
      const makeComputeBg = (
        label: string,
        auxIn: GPUTextureView,
        historyPrev: GPUTextureView,
        packedOut: GPUTextureView,
      ): GPUBindGroup =>
        device.createBindGroup({
          label,
          layout: computeBgl,
          entries: [
            { binding: 0, resource: { buffer: frameUniforms } },
            { binding: 1, resource: { buffer: uniformBuffer } },
            { binding: 2, resource: depthView },
            { binding: 3, resource: normalRoughView },
            { binding: 4, resource: motionView },
            { binding: 5, resource: auxIn },
            { binding: 6, resource: historyPrev },
            { binding: 7, resource: packedOut },
          ],
        });

      // For csGtao, bind `history[prev]` to unused read slots 5 and 6 so `rawView` is strictly write-only.
      this.#gtaoBindGroups = [
        makeComputeBg('ambient gtao 0', historyViews[1], historyViews[1], rawView),
        makeComputeBg('ambient gtao 1', historyViews[0], historyViews[0], rawView),
      ];
      this.#denoiseBindGroups = [
        makeComputeBg('ambient denoise 0', rawView, historyViews[1], historyViews[0]),
        makeComputeBg('ambient denoise 1', rawView, historyViews[0], historyViews[1]),
      ];
      this.#blitBindGroups = [
        device.createBindGroup({
          label: 'ambient blit 0',
          layout: blitBgl,
          entries: [{ binding: 0, resource: historyViews[0] }],
        }),
        device.createBindGroup({
          label: 'ambient blit 1',
          layout: blitBgl,
          entries: [{ binding: 0, resource: historyViews[1] }],
        }),
      ];
      this.#boundFrameUniforms = frameUniforms;
      this.#boundDepthView = depthView;
      this.#boundNormalRoughView = normalRoughView;
      this.#boundMotionView = motionView;
      this.#denoiseDirectBindGroups = null;
      this.#boundDirectAmbientView = null;
    }

    if (directAmbientView !== null && this.#denoiseDirectBgl) {
      if (this.#boundDirectAmbientView !== directAmbientView || !this.#denoiseDirectBindGroups) {
        const directBgl = this.#denoiseDirectBgl;
        const makeDirectBg = (
          label: string,
          historyPrev: GPUTextureView,
          packedOut: GPUTextureView,
        ): GPUBindGroup =>
          device.createBindGroup({
            label,
            layout: directBgl,
            entries: [
              { binding: 0, resource: { buffer: frameUniforms } },
              { binding: 1, resource: { buffer: uniformBuffer } },
              { binding: 2, resource: depthView },
              { binding: 3, resource: normalRoughView },
              { binding: 4, resource: motionView },
              { binding: 5, resource: rawView },
              { binding: 6, resource: historyPrev },
              { binding: 7, resource: packedOut },
              { binding: 8, resource: directAmbientView },
            ],
          });
        this.#denoiseDirectBindGroups = [
          makeDirectBg('ambient denoise r8 0', historyViews[1], historyViews[0]),
          makeDirectBg('ambient denoise r8 1', historyViews[0], historyViews[1]),
        ];
        this.#boundDirectAmbientView = directAmbientView;
      }
    } else {
      this.#denoiseDirectBindGroups = null;
      this.#boundDirectAmbientView = null;
    }
  }

  #invalidateBindGroups(): void {
    this.#gtaoBindGroups = null;
    this.#denoiseBindGroups = null;
    this.#denoiseDirectBindGroups = null;
    this.#packBindGroups = null;
    this.#blitBindGroups = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#boundNormalRoughView = null;
    this.#boundMotionView = null;
    this.#boundDirectAmbientView = null;
  }

  #flushRetired(): void {
    for (let i = 0; i < this.#retireTexPrev.length; i++) {
      safeDestroy(this.#retireTexPrev[i]);
    }
    this.#retireTexPrev.length = 0;
    if (this.#retireTexNow.length > 0) {
      const tmp = this.#retireTexPrev;
      this.#retireTexPrev = this.#retireTexNow;
      this.#retireTexNow = tmp;
    }
    for (let i = 0; i < this.#retireBufPrev.length; i++) {
      safeDestroy(this.#retireBufPrev[i]);
    }
    this.#retireBufPrev.length = 0;
    if (this.#retireBufNow.length > 0) {
      const tmp = this.#retireBufPrev;
      this.#retireBufPrev = this.#retireBufNow;
      this.#retireBufNow = tmp;
    }
  }

  #flushAllRetired(): void {
    for (let i = 0; i < this.#retireTexPrev.length; i++) safeDestroy(this.#retireTexPrev[i]);
    for (let i = 0; i < this.#retireTexNow.length; i++) safeDestroy(this.#retireTexNow[i]);
    this.#retireTexPrev.length = 0;
    this.#retireTexNow.length = 0;
    for (let i = 0; i < this.#retireBufPrev.length; i++) safeDestroy(this.#retireBufPrev[i]);
    for (let i = 0; i < this.#retireBufNow.length; i++) safeDestroy(this.#retireBufNow[i]);
    this.#retireBufPrev.length = 0;
    this.#retireBufNow.length = 0;
  }

  #releaseTargets(defer: boolean): void {
    // Revert shared lit-pass bindGroup to fallback BEFORE retiring/destroying history textures so
    // downstream lit passes never sample a destroyed view if reallocating targets throws.
    try {
      this.#resources?.clear();
    } catch {
      // Ignore lost-device errors while reverting fallback bind group.
    }
    if (this.#rawTex) {
      const raw = this.#rawTex;
      this.#rawTex = null;
      this.#rawView = null;
      if (defer) this.#retireTexNow.push(raw);
      else safeDestroy(raw);
    }
    if (this.#historyTex) {
      const [h0, h1] = this.#historyTex;
      this.#historyTex = null;
      this.#historyViews = null;
      if (defer) {
        this.#retireTexNow.push(h0, h1);
      } else {
        safeDestroy(h0);
        safeDestroy(h1);
      }
    }
    if (this.#fallbackAmbientTex) {
      const fb = this.#fallbackAmbientTex;
      this.#fallbackAmbientTex = null;
      this.#fallbackAmbientView = null;
      if (defer) this.#retireTexNow.push(fb);
      else safeDestroy(fb);
    }
    if (this.#r8StageBuf) {
      const stage = this.#r8StageBuf;
      this.#r8StageBuf = null;
      this.#r8StageBytesPerRow = 0;
      if (defer) this.#retireBufNow.push(stage);
      else safeDestroy(stage);
    }
    this.#packBindGroups = null;
    this.#blitAttachment.view = undefined as unknown as GPUTextureView;
    this.#copySrc.buffer = undefined as unknown as GPUBuffer;
    this.#copySrc.bytesPerRow = 0;
    this.#copyDst.texture = undefined as unknown as GPUTexture;
    this.#internalWidth = 0;
    this.#internalHeight = 0;
    this.#halfWidth = 0;
    this.#halfHeight = 0;
    if (this.stats.vramBytes !== 0) {
      const prevBytes = this.stats.vramBytes;
      this.stats.vramBytes = 0;
      try {
        obs.count(memMetric('ambient'), -prevBytes);
      } catch {
        // Ignore telemetry sink errors during teardown.
      }
    }
  }

  destroy(): void {
    const uniformBuffer = this.#uniformBuffer;
    const packParamsBuf = this.#packParamsBuf;
    const resources = this.#resources;
    this.#initGen++;
    this.#usingF16 = false;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedBytes = 0;
    this.#pendingPipelines = 0;
    this.#initPromise = null;
    this.#releaseTargets(false);
    this.#flushAllRetired();
    this.#invalidateBindGroups();
    this.#uniformBuffer = null;
    this.#packParamsBuf = null;
    this.#computeBgl = null;
    this.#gtaoPipeline = null;
    this.#denoisePipeline = null;
    this.#denoiseDirectBgl = null;
    this.#denoiseDirectPipeline = null;
    this.#lastUsedDirectR8 = false;
    this.#packBgl = null;
    this.#packPipeline = null;
    this.#blitBgl = null;
    this.#blitPipeline = null;
    this.#resources = null;
    this.#device = null;
    this.stats.enabled = false;
    this.resetHistory();
    safeDestroy(uniformBuffer);
    safeDestroy(packParamsBuf);
    try {
      resources?.clear();
    } catch {
      // Ignore lost-device errors during teardown.
    }
    safeRelease(resources);
  }
}

const createAmbientPass: RenderPassFactory = () => new AmbientPass();
export default createAmbientPass;
