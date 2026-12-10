// Auto-discovered Niven Ringworld Cat-Folk Sky-Riders flycycle patrols pass
// (`?flags=sky-riders`, order 236). Coalesces directly into `ctx.sharedColorPass` when writable
// depth is attached (`shared?.hasDepth && shared.hasReadOnlyDepth !== true && hifiCtx.prepassRan !== true`),
// fast-skips with 0 draws on airless/wrecked worlds or when disabled, runs in 1 single instanced
// draw call (`shader-f16` + `f32` fallback), and allocates zero heap objects per frame in `encode()`.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import { buildSkyRiderMesh } from './mesh.ts';
import {
  createSkyRidersPackScratch,
  packSkyRidersInto,
  SKY_RIDER_INSTANCE_BYTES,
  SKY_RIDER_INSTANCE_FLOATS,
  SKY_RIDER_VERTEX_BYTES,
  SKY_RIDERS_DEFAULT_DRAW_DIST_M,
  SKY_RIDERS_FLAG,
  SKY_RIDERS_MAX_CRAFT,
  SKY_RIDERS_PASS_ORDER,
  type SkyRiderGroundSampler,
  type SkyRidersPackResult,
  type SkyRidersPassStats,
  skyRidersSkipReason,
} from './placement.ts';
import skyRidersBodyWgsl from './sky-riders.wgsl?raw';

/** Feature flag gating procedural cat-folk sky-rider flycycle patrols (`?flags=sky-riders`). */
export const flag = SKY_RIDERS_FLAG;

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_INDEX = 0x10;
const GPU_USAGE_VERTEX = 0x20;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const SR_F32_ALIASES = [
  'alias sr_f16 = f32;',
  'alias sr_v2 = vec2<f32>;',
  'alias sr_v3 = vec3<f32>;',
  'alias sr_v4 = vec4<f32>;',
].join('\n');

const SR_F16_ALIASES = [
  'enable f16;',
  'alias sr_f16 = f16;',
  'alias sr_v2 = vec2<f16>;',
  'alias sr_v3 = vec3<f16>;',
  'alias sr_v4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `SkyRidersPass`, enabling `shader-f16` packed varyings when supported by
 * the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildSkyRidersShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? SR_F16_ALIASES : SR_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    skyRidersBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const SKY_RIDERS_SHADER_WGSL = buildSkyRidersShaderWgsl(false);
/** Full composed `shader-f16` WGSL shader source exported for unit/browser inspection. */
export const SKY_RIDERS_SHADER_F16_WGSL = buildSkyRidersShaderWgsl(true);

const SR_PARAMS_BYTES = 16;

export class SkyRidersPass implements RenderPass {
  readonly name = 'sky-riders';
  readonly order = SKY_RIDERS_PASS_ORDER;

  readonly stats: SkyRidersPassStats = {
    lastVisibleCount: 0,
    lastPatrolCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastSkippedReason: 'empty',
    lastBindGroupRebuilds: 0,
    lastUploadedBytes: 0,
  };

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
  #drawDistanceM = SKY_RIDERS_DEFAULT_DRAW_DIST_M;
  #groundSampler: SkyRiderGroundSampler = syntheticHeightAt;

  // Pre-allocated CPU scratch (zero per-frame heap allocations in encode()).
  readonly #scratch = createSkyRidersPackScratch(SKY_RIDERS_MAX_CRAFT);
  readonly #instanceBits = new Uint32Array(this.#scratch.instances.buffer);
  readonly #uploadedInstanceBits = new Uint32Array(
    SKY_RIDERS_MAX_CRAFT * SKY_RIDER_INSTANCE_FLOATS,
  );
  #uploadedInstanceCount = -1;
  readonly #packResult: SkyRidersPackResult = { craftCount: 0, patrolCount: 0 };
  readonly #paramsData = new Float32Array(4);
  readonly #paramsBits = new Uint32Array(this.#paramsData.buffer);
  readonly #uploadedParamsBits = new Uint32Array(4);
  #hasUploadedParams = false;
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
      label: 'sky-riders',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  /** Whether the initialized render pipeline uses `shader-f16` packed varyings. */
  get usesShaderF16(): boolean {
    return this.#usesShaderF16;
  }

  /** Enables or disables sky-rider patrol rendering (0-draw fast-skip when disabled). */
  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  /** Freezes patrol flight, cloak flutter & plasma chevron pulse cleanly (`prefers-reduced-motion`). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Configures visibility range in metres (clamped to `[300, 4500]`). */
  setDrawDistanceM(distM: number): void {
    if (Number.isFinite(distM)) {
      this.#drawDistanceM = Math.max(300, Math.min(4_500, distM));
    }
  }

  /** Supplies an optional ground-elevation sampler (defaults to `syntheticHeightAt`). */
  setGroundSampler(sampler: SkyRiderGroundSampler | null): void {
    this.#groundSampler = sampler ?? syntheticHeightAt;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;

    let vertexBuffer: GPUBuffer | null = null;
    let indexBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;
    let paramsBuffer: GPUBuffer | null = null;

    try {
      const mesh = buildSkyRiderMesh();
      let useF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');

      const layout = device.createBindGroupLayout({
        label: 'sky-riders',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_VERTEX,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: GPU_STAGE_VERTEX,
            buffer: { type: 'read-only-storage' },
          },
        ],
      });

      const pipelineLayout = device.createPipelineLayout({
        label: 'sky-riders',
        bindGroupLayouts: [layout],
      });

      const createPipeline = async (f16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: f16 ? 'sky-riders-f16' : 'sky-riders',
          code: f16 ? SKY_RIDERS_SHADER_F16_WGSL : SKY_RIDERS_SHADER_WGSL,
        });
        const pipelineDesc: GPURenderPipelineDescriptor = {
          label: f16 ? 'sky-riders-f16' : 'sky-riders',
          layout: pipelineLayout,
          vertex: {
            module,
            entryPoint: 'vsSkyRider',
            buffers: [
              {
                arrayStride: SKY_RIDER_VERTEX_BYTES,
                attributes: [
                  { shaderLocation: 0, offset: 0, format: 'float32x4' },
                  { shaderLocation: 1, offset: 16, format: 'float32x4' },
                ],
              },
            ],
          },
          fragment: {
            module,
            entryPoint: 'fsSkyRider',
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

      let pipeline: GPURenderPipeline;
      try {
        pipeline = await createPipeline(useF16);
      } catch (err) {
        if (!useF16 || this.#destroyed || token !== this.#initToken) {
          throw err;
        }
        useF16 = false;
        pipeline = await createPipeline(false);
      }

      if (this.#destroyed || token !== this.#initToken) {
        return;
      }

      vertexBuffer = device.createBuffer({
        label: 'sky-riders-vertices',
        size: mesh.vertices.byteLength,
        usage: GPU_USAGE_VERTEX | GPU_USAGE_COPY_DST,
      });
      device.queue.writeBuffer(vertexBuffer, 0, mesh.vertices as Float32Array<ArrayBuffer>);

      indexBuffer = device.createBuffer({
        label: 'sky-riders-indices',
        size: mesh.indices.byteLength,
        usage: GPU_USAGE_INDEX | GPU_USAGE_COPY_DST,
      });
      device.queue.writeBuffer(indexBuffer, 0, mesh.indices as Uint32Array<ArrayBuffer>);

      instanceBuffer = device.createBuffer({
        label: 'sky-riders-instances',
        size: SKY_RIDERS_MAX_CRAFT * SKY_RIDER_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'sky-riders-params',
        size: SR_PARAMS_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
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
      this.#usesShaderF16 = useF16;
      this.lastUsedF16 = useF16;
      this.#hasUploadedParams = false;
      this.#uploadedInstanceCount = -1;
      this.stats.lastUploadedBytes = 0;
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
    this.stats.lastPatrolCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastUploadedBytes = 0;

    if (!this.#enabled) {
      this.stats.lastSkippedReason = 'disabled';
      return;
    }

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
      !this.#ring ||
      !ctx?.view ||
      !ctx.frameUniforms
    ) {
      this.stats.lastSkippedReason = 'empty';
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    const coalesced = Boolean(
      shared?.encoder &&
        shared.hasDepth &&
        shared.hasReadOnlyDepth !== true &&
        hifiCtx.prepassRan !== true,
    );
    if (
      !coalesced &&
      (!ctx.colorView ||
        !ctx.depthView ||
        !ctx.encoder ||
        typeof ctx.encoder.beginRenderPass !== 'function')
    ) {
      this.stats.lastSkippedReason = 'empty';
      return;
    }

    const targets = hifiCtx.targets;
    const rawW =
      targets?.internalWidth !== undefined &&
      Number.isFinite(targets.internalWidth) &&
      targets.internalWidth >= 1
        ? targets.internalWidth
        : ctx.width;
    const rawH =
      targets?.internalHeight !== undefined &&
      Number.isFinite(targets.internalHeight) &&
      targets.internalHeight >= 1
        ? targets.internalHeight
        : ctx.height;
    if (!Number.isFinite(rawW) || !Number.isFinite(rawH) || rawW < 1 || rawH < 1) {
      this.stats.lastSkippedReason = 'empty';
      return;
    }

    const ring = this.#ring;
    const skip = skyRidersSkipReason(ring);
    if (skip !== 'none') {
      this.stats.lastSkippedReason = skip;
      return;
    }

    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    this.#camPos.ts0 = ctx.view.ts0;
    this.#camPos.s = ctx.view.s;
    this.#camPos.u = ctx.view.u;
    this.#camPos.h = ctx.view.h;

    const patrolTimeS = this.#reducedMotion ? 0 : safeTimeS;
    const visible = packSkyRidersInto(
      ring,
      this.#camPos,
      ctx.view.yaw,
      ctx.view.fovRad,
      this.#drawDistanceM,
      patrolTimeS,
      this.#scratch,
      this.#groundSampler,
      this.#packResult,
    );
    if (visible <= 0) {
      this.stats.lastSkippedReason = 'empty';
      return;
    }

    let uploadedBytes = 0;
    const wrappedTime = ((safeTimeS % 1024) + 1024) % 1024;
    const animTime = this.#reducedMotion ? 0 : wrappedTime === 0 ? 0 : wrappedTime;
    const motionScale = this.#reducedMotion ? 0 : 1;
    this.#paramsData[0] = animTime;
    this.#paramsData[1] = motionScale;
    this.#paramsData[2] = this.#drawDistanceM;
    this.#paramsData[3] = 0;
    let paramsChanged = !this.#hasUploadedParams;
    if (!paramsChanged) {
      for (let i = 0; i < 4; i++) {
        if (this.#paramsBits[i] !== this.#uploadedParamsBits[i]) {
          paramsChanged = true;
          break;
        }
      }
    }
    if (paramsChanged) {
      this.#uploadedParamsBits.set(this.#paramsBits);
      this.#hasUploadedParams = true;
      this.#device.queue.writeBuffer(
        this.#paramsBuffer,
        0,
        this.#paramsData.buffer,
        this.#paramsData.byteOffset,
        SR_PARAMS_BYTES,
      );
      uploadedBytes += SR_PARAMS_BYTES;
    }

    const instFloats = visible * SKY_RIDER_INSTANCE_FLOATS;
    let instChanged = visible !== this.#uploadedInstanceCount;
    if (!instChanged) {
      for (let i = 0; i < instFloats; i++) {
        if (this.#instanceBits[i] !== this.#uploadedInstanceBits[i]) {
          instChanged = true;
          break;
        }
      }
    }
    if (instChanged) {
      this.#uploadedInstanceBits.set(this.#instanceBits.subarray(0, instFloats));
      this.#uploadedInstanceCount = visible;
      const instBytes = visible * SKY_RIDER_INSTANCE_BYTES;
      this.#device.queue.writeBuffer(
        this.#instanceBuffer,
        0,
        this.#scratch.instances.buffer,
        this.#scratch.instances.byteOffset,
        instBytes,
      );
      uploadedBytes += instBytes;
    }
    this.stats.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'sky-riders',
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
        targets?.internalWidth,
        targets?.internalHeight,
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
    this.stats.lastPatrolCount = this.#packResult.patrolCount;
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
    this.lastUsedF16 = false;
    this.#hasUploadedParams = false;
    this.#uploadedInstanceCount = -1;
    this.stats.lastVisibleCount = 0;
    this.stats.lastPatrolCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastUploadedBytes = 0;
    this.stats.lastSkippedReason = 'empty';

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

const factory: RenderPassFactory = () => new SkyRidersPass();
export default factory;
