// Auto-discovered Niven Ringworld 1,600 km Rim-Wall Containment Buttresses, Jagged Dredged
// Spill-Mountain Spires & Sunlit Stratospheric Cloud-Shelf Caps pass (`?flags=rim-spires`,
// order 258). Coalesces directly into `ctx.sharedColorPass` when writable depth is attached
// (`shared?.hasDepth && shared.hasReadOnlyDepth !== true && hifiCtx.prepassRan !== true`),
// fast-skips with 0 draws on closed O'Neill cylinders (`ends === 'caps'`), rings without rim
// walls, underground cameras, or disabled state, runs in 1 single instanced draw call
// (`shader-f16` + `f32` fallback), and allocates zero heap objects per frame in `encode()`.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import { buildRimSpireMesh } from './mesh.ts';
import {
  createRimSpiresPackScratch,
  DEFAULT_RIM_SPIRES_GROUND_SAMPLER,
  packRimSpiresInto,
  RIM_SPIRE_INSTANCE_BYTES,
  RIM_SPIRE_INSTANCE_FLOATS,
  RIM_SPIRE_VERTEX_BYTES,
  RIM_SPIRES_FLAG,
  RIM_SPIRES_MAX_INSTANCES,
  RIM_SPIRES_PASS_ORDER,
  type RimSpiresGroundSampler,
  type RimSpiresPackResult,
  type RimSpiresPassStats,
  rimSpiresSkipReason,
  wrapRimSpiresAbsS,
} from './placement.ts';
import rimSpiresBodyWgsl from './rim-spires.wgsl?raw';

// Standard numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_INDEX = 0x10;
const BUFFER_USAGE_VERTEX = 0x20;
const BUFFER_USAGE_UNIFORM = 0x40;
const BUFFER_USAGE_STORAGE = 0x80;

/** Feature flag gating Niven Ringworld rim-wall buttresses & spill-mountain spires (`?flags=rim-spires`). */
export const flag = RIM_SPIRES_FLAG;

const RS_F32_ALIASES = [
  'alias rs_f16 = f32;',
  'alias rs_v2 = vec2<f32>;',
  'alias rs_v3 = vec3<f32>;',
  'alias rs_v4 = vec4<f32>;',
].join('\n');

const RS_F16_ALIASES = [
  'enable f16;',
  'alias rs_f16 = f16;',
  'alias rs_v2 = vec2<f16>;',
  'alias rs_v3 = vec3<f16>;',
  'alias rs_v4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `RimSpiresPass`, enabling `shader-f16` packed varyings when supported by
 * the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildRimSpiresShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? RS_F16_ALIASES : RS_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    rimSpiresBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const RIM_SPIRES_SHADER_WGSL = buildRimSpiresShaderWgsl(false);

/** Full composed `shader-f16` WGSL shader source for `RimSpiresPass`. */
export const RIM_SPIRES_SHADER_F16_WGSL = buildRimSpiresShaderWgsl(true);

const RS_PARAMS_FLOATS = 8;
const RS_PARAMS_BYTES = RS_PARAMS_FLOATS * 4;

function clampFinite(v: number | undefined, lo: number, hi: number, fallback: number): number {
  if (v === undefined || !Number.isFinite(v)) return fallback;
  return Math.max(lo, Math.min(hi, v));
}

export class RimSpiresPass implements RenderPass {
  readonly name = 'rim-spires';
  readonly order = RIM_SPIRES_PASS_ORDER;

  readonly stats: RimSpiresPassStats = {
    lastVisibleCount: 0,
    lastSpinwardCount: 0,
    lastAntispinwardCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastSkippedReason: 'empty',
    lastBindGroupRebuilds: 0,
    lastUploadedBytes: 0,
    lastUsedF16: false,
  };

  lastUploadedBytes = 0;
  lastUsedF16 = false;

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #vertexBuffer: GPUBuffer | null = null;
  #indexBuffer: GPUBuffer | null = null;
  #indexCount = 0;
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #usesShaderF16 = false;

  #enabled = true;
  #reducedMotion = false;
  #groundSampler: RimSpiresGroundSampler = DEFAULT_RIM_SPIRES_GROUND_SAMPLER;

  // Pre-allocated CPU scratch (zero per-frame heap allocations in encode()).
  readonly #scratch = createRimSpiresPackScratch(RIM_SPIRES_MAX_INSTANCES);
  readonly #packResult: RimSpiresPackResult = {
    totalCount: 0,
    spinwardCount: 0,
    antispinwardCount: 0,
  };
  readonly #paramsData = new Float32Array(RS_PARAMS_FLOATS);
  readonly #lastUploadedInstances = new Float32Array(
    RIM_SPIRES_MAX_INSTANCES * RIM_SPIRE_INSTANCE_FLOATS,
  );
  #lastUploadedCount = -1;
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  constructor() {
    this.#passDesc = {
      label: 'rim-spires',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  /** Whether the initialized render pipeline uses `shader-f16` packed varyings. */
  get usesShaderF16(): boolean {
    return this.#usesShaderF16;
  }

  /** Enables or disables rim-wall buttress & spill-mountain rendering (0-draw skip when off). */
  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  /** Freezes stratospheric cloud-shelf drift cleanly (`prefers-reduced-motion`). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Supplies an optional signed ground-elevation sampler (defaults to `syntheticHeightRaw`). */
  setGroundSampler(sampler: RimSpiresGroundSampler | null): void {
    this.#groundSampler = sampler ?? DEFAULT_RIM_SPIRES_GROUND_SAMPLER;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring && typeof ring === 'object' ? ring : null;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring && typeof ring === 'object' ? ring : null;

    let vertexBuffer: GPUBuffer | null = null;
    let indexBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;
    let paramsBuffer: GPUBuffer | null = null;

    try {
      const mesh = buildRimSpireMesh();
      const hasF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');

      const layout = device.createBindGroupLayout({
        label: 'rim-spires',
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
          {
            binding: 2,
            visibility: SHADER_STAGE_VERTEX,
            buffer: { type: 'read-only-storage' },
          },
        ],
      });

      const pipelineLayout = device.createPipelineLayout({
        label: 'rim-spires',
        bindGroupLayouts: [layout],
      });

      const compilePipeline = async (useF16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: useF16 ? 'rim-spires-f16' : 'rim-spires',
          code: useF16 ? RIM_SPIRES_SHADER_F16_WGSL : RIM_SPIRES_SHADER_WGSL,
        });
        const pipelineDesc: GPURenderPipelineDescriptor = {
          label: 'rim-spires',
          layout: pipelineLayout,
          vertex: {
            module,
            entryPoint: 'vsRimSpire',
            buffers: [
              {
                arrayStride: RIM_SPIRE_VERTEX_BYTES,
                attributes: [
                  { shaderLocation: 0, offset: 0, format: 'float32x4' },
                  { shaderLocation: 1, offset: 16, format: 'float32x4' },
                ],
              },
            ],
          },
          fragment: {
            module,
            entryPoint: 'fsRimSpire',
            targets: [{ format: SCENE_COLOR_FORMAT }],
          },
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: true,
            depthCompare: 'greater',
          },
          primitive: {
            topology: 'triangle-list',
            cullMode: 'back',
            frontFace: 'cw',
          },
        };
        return typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(pipelineDesc)
          : device.createRenderPipeline(pipelineDesc);
      };

      let usedF16 = hasF16;
      let pipeline: GPURenderPipeline;
      if (hasF16) {
        try {
          pipeline = await compilePipeline(true);
        } catch {
          if (this.#destroyed || token !== this.#initToken) {
            return;
          }
          usedF16 = false;
          pipeline = await compilePipeline(false);
        }
      } else {
        pipeline = await compilePipeline(false);
      }

      if (this.#destroyed || token !== this.#initToken) {
        return;
      }

      vertexBuffer = device.createBuffer({
        label: 'rim-spires-vertices',
        size: mesh.vertices.byteLength,
        usage: BUFFER_USAGE_VERTEX | BUFFER_USAGE_COPY_DST,
      });
      device.queue.writeBuffer(vertexBuffer, 0, mesh.vertices as Float32Array<ArrayBuffer>);

      indexBuffer = device.createBuffer({
        label: 'rim-spires-indices',
        size: mesh.indices.byteLength,
        usage: BUFFER_USAGE_INDEX | BUFFER_USAGE_COPY_DST,
      });
      device.queue.writeBuffer(indexBuffer, 0, mesh.indices as Uint32Array<ArrayBuffer>);

      instanceBuffer = device.createBuffer({
        label: 'rim-spires-instances',
        size: RIM_SPIRES_MAX_INSTANCES * RIM_SPIRE_INSTANCE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'rim-spires-params',
        size: RS_PARAMS_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      if (this.#destroyed || token !== this.#initToken) {
        vertexBuffer.destroy();
        indexBuffer.destroy();
        instanceBuffer.destroy();
        paramsBuffer.destroy();
        return;
      }

      this.#device = device;
      this.#pipeline = pipeline;
      this.#layout = layout;
      this.#vertexBuffer = vertexBuffer;
      this.#indexBuffer = indexBuffer;
      this.#indexCount = mesh.indices.length;
      this.#instanceBuffer = instanceBuffer;
      this.#paramsBuffer = paramsBuffer;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#usesShaderF16 = usedF16;
      this.#lastUploadedCount = -1;
      this.stats.lastUsedF16 = usedF16;
      this.stats.lastUploadedBytes = 0;
      this.lastUsedF16 = usedF16;
      this.lastUploadedBytes = 0;
      this.#paramsData.fill(Number.NaN);
    } catch (err) {
      try {
        vertexBuffer?.destroy();
      } catch {}
      try {
        indexBuffer?.destroy();
      } catch {}
      try {
        instanceBuffer?.destroy();
      } catch {}
      try {
        paramsBuffer?.destroy();
      } catch {}
      throw err;
    }
  }

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastSpinwardCount = 0;
    this.stats.lastAntispinwardCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastUploadedBytes = 0;
    this.lastUploadedBytes = 0;

    if (!this.#enabled) {
      this.stats.lastSkippedReason = 'disabled';
      return;
    }

    const ring = this.#ring ?? ctx?.ring;
    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx?.sharedColorPass;
    const coalesced = Boolean(
      shared?.encoder &&
        shared.hasDepth &&
        shared.hasReadOnlyDepth !== true &&
        hifiCtx.prepassRan !== true,
    );

    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipeline ||
      !this.#layout ||
      !this.#vertexBuffer ||
      !this.#indexBuffer ||
      this.#indexCount <= 0 ||
      !this.#instanceBuffer ||
      !this.#paramsBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!coalesced &&
        (!ctx.colorView ||
          !ctx.depthView ||
          !ctx.encoder ||
          typeof ctx.encoder.beginRenderPass !== 'function'))
    ) {
      this.stats.lastSkippedReason = 'empty';
      return;
    }

    if (
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width < 1 ||
      ctx.height < 1
    ) {
      this.stats.lastSkippedReason = 'empty';
      return;
    }

    const C = ring.circumferenceM;
    let camGroundH = Number.NaN;
    if (
      ring.ends !== 'caps' &&
      Number.isFinite(C) &&
      C > 0 &&
      Number.isFinite(ctx.view.ts0) &&
      Number.isFinite(ctx.view.s) &&
      Number.isFinite(ctx.view.u)
    ) {
      const camAbsS = wrapRimSpiresAbsS(ctx.view.ts0, ctx.view.s, C);
      const camTs0 = Math.floor(camAbsS / TILE_BASE_M);
      const camS = camAbsS - camTs0 * TILE_BASE_M;
      try {
        camGroundH = this.#groundSampler(ring, camTs0, camS, ctx.view.u);
      } catch {
        camGroundH = Number.NaN;
      }
    }

    const skip = rimSpiresSkipReason(ring, ctx.view.h, camGroundH);
    if (skip !== 'none') {
      this.stats.lastSkippedReason = skip;
      return;
    }

    this.#camPos.ts0 = ctx.view.ts0;
    this.#camPos.s = ctx.view.s;
    this.#camPos.u = ctx.view.u;
    this.#camPos.h = ctx.view.h;

    const visible = packRimSpiresInto(
      ring,
      this.#camPos,
      ctx.view.yaw,
      ctx.view.fovRad,
      this.#scratch,
      this.#packResult,
    );
    if (visible <= 0) {
      this.stats.lastSkippedReason = 'empty';
      return;
    }

    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const wrappedTime = ((safeTimeS % 1024) + 1024) % 1024;
    const p0 = Math.fround(this.#reducedMotion ? 0 : wrappedTime);
    const p1 = this.#reducedMotion ? 0 : 1;
    const p2 = Math.fround(clampFinite(ring.atmosphere?.density, 0, 2, 1));
    const p3 = Math.fround(clampFinite(ring.atmosphere?.haze, 0, 1, 0.25));
    const tint = ring.atmosphere?.tintRGB;
    const p4 = Math.fround(clampFinite(tint?.[0], 0, 2, 0.5));
    const p5 = Math.fround(clampFinite(tint?.[1], 0, 2, 0.7));
    const p6 = Math.fround(clampFinite(tint?.[2], 0, 2, 1.0));
    const p7 = 0;

    let uploadedBytes = 0;
    if (
      this.#paramsData[0] !== p0 ||
      this.#paramsData[1] !== p1 ||
      this.#paramsData[2] !== p2 ||
      this.#paramsData[3] !== p3 ||
      this.#paramsData[4] !== p4 ||
      this.#paramsData[5] !== p5 ||
      this.#paramsData[6] !== p6 ||
      this.#paramsData[7] !== p7
    ) {
      this.#paramsData[0] = p0;
      this.#paramsData[1] = p1;
      this.#paramsData[2] = p2;
      this.#paramsData[3] = p3;
      this.#paramsData[4] = p4;
      this.#paramsData[5] = p5;
      this.#paramsData[6] = p6;
      this.#paramsData[7] = p7;
      this.#device.queue.writeBuffer(this.#paramsBuffer, 0, this.#paramsData);
      uploadedBytes += RS_PARAMS_BYTES;
    }

    const instFloats = visible * RIM_SPIRE_INSTANCE_FLOATS;
    let instancesDirty = visible !== this.#lastUploadedCount;
    if (!instancesDirty) {
      for (let i = 0; i < instFloats; i++) {
        if (this.#scratch.instances[i] !== this.#lastUploadedInstances[i]) {
          instancesDirty = true;
          break;
        }
      }
    }
    if (instancesDirty) {
      this.#device.queue.writeBuffer(
        this.#instanceBuffer,
        0,
        this.#scratch.instances,
        0,
        instFloats,
      );
      this.#lastUploadedInstances.set(this.#scratch.instances.subarray(0, instFloats), 0);
      this.#lastUploadedCount = visible;
      uploadedBytes += instFloats * 4;
    }
    this.stats.lastUploadedBytes = uploadedBytes;
    this.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'rim-spires',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: this.#paramsBuffer } },
          { binding: 2, resource: { buffer: this.#instanceBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.stats.lastBindGroupRebuilds++;
    }

    let pass: GPURenderPassEncoder | null = null;
    try {
      if (coalesced && shared) {
        pass = shared.encoder;
      } else {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
      }

      applySharedColorViewport(
        pass,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );

      pass.setPipeline(this.#pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.setVertexBuffer(0, this.#vertexBuffer);
      pass.setIndexBuffer(this.#indexBuffer, 'uint32');
      pass.drawIndexed(this.#indexCount, visible, 0, 0, 0);
    } finally {
      if (!coalesced) {
        try {
          pass?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
          this.#depthAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    }

    this.stats.lastVisibleCount = visible;
    this.stats.lastSpinwardCount = this.#packResult.spinwardCount;
    this.stats.lastAntispinwardCount = this.#packResult.antispinwardCount;
    this.stats.lastDrawCalls = 1;
    this.stats.lastCoalesced = coalesced;
    this.stats.lastSkippedReason = 'none';
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#device = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#indexCount = 0;
    this.#usesShaderF16 = false;
    this.#lastUploadedCount = -1;
    this.#paramsData.fill(Number.NaN);
    this.stats.lastUploadedBytes = 0;
    this.stats.lastUsedF16 = false;
    this.lastUploadedBytes = 0;
    this.lastUsedF16 = false;

    try {
      this.#vertexBuffer?.destroy();
    } catch {}
    this.#vertexBuffer = null;
    try {
      this.#indexBuffer?.destroy();
    } catch {}
    this.#indexBuffer = null;
    try {
      this.#instanceBuffer?.destroy();
    } catch {}
    this.#instanceBuffer = null;
    try {
      this.#paramsBuffer?.destroy();
    } catch {}
    this.#paramsBuffer = null;

    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
  }
}

const factory: RenderPassFactory = () => new RimSpiresPass();
export default factory;
