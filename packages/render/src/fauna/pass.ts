// Instanced procedural fauna render pass (`?flags=fauna`, order 250, #1304).
// Auto-discovered by `packages/render/src/frame/passes.ts`. Coalesces directly into
// `ctx.sharedColorPass` (before `sceneCopy`) when available, receives CSM shadows (`@group(1)`)
// and GTAO ambient occlusion (`@group(2)`), and allocates zero objects per frame in `encode()`.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { AmbientResources, ambientSampleWgsl } from '../ambient/resources.ts';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { shadowAtWgsl } from '../shadows/shadow-at.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import { createFaunaPackScratch, packFaunaBatchInto } from './batch.ts';
import faunaBodyWgsl from './fauna.wgsl?raw';
import { buildAllFaunaMeshes } from './meshes.ts';
import {
  FAUNA_DRAW_DISTANCE_M,
  FAUNA_FLAG,
  FAUNA_INSTANCE_BYTES,
  FAUNA_INSTANCE_FLOATS,
  FAUNA_PASS_ORDER,
  FAUNA_PLAN_COUNT,
  FAUNA_VERTEX_BYTES,
  type FaunaMeshRange,
  type FaunaPassStats,
  type FaunaRenderBatch,
  MAX_VISIBLE_FAUNA,
} from './types.ts';

/** Feature flag gating procedural fauna rendering (`?flags=fauna`). */
export const flag = FAUNA_FLAG;

const FAUNA_F32_ALIASES = [
  'alias ff16 = f32;',
  'alias fvec2 = vec2<f32>;',
  'alias fvec3 = vec3<f32>;',
  'alias fvec4 = vec4<f32>;',
].join('\n');

const FAUNA_F16_ALIASES = [
  'enable f16;',
  'alias ff16 = f16;',
  'alias fvec2 = vec2<f16>;',
  'alias fvec3 = vec3<f16>;',
  'alias fvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `FaunaPass`, enabling `shader-f16` packed varyings and indirect/rim
 * shading when supported by the adapter (`f32` fallback for SwiftShader/non-f16).
 */
export function buildFaunaShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? FAUNA_F16_ALIASES : FAUNA_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    shadowAtWgsl(1),
    ambientSampleWgsl(2),
    faunaBodyWgsl,
  );
}

/** Full composed WGSL shader source (f32 fallback exported for unit/browser inspection). */
export const FAUNA_SHADER_WGSL = buildFaunaShaderWgsl(false);

/** Hardware `shader-f16` WGSL shader variant exported for inspection and unit tests. */
export const FAUNA_SHADER_F16_WGSL = buildFaunaShaderWgsl(true);

/** Optional constructor settings for `FaunaPass`. */
export interface FaunaPassOptions {
  /** Initial `prefers-reduced-motion` state freezing locomotion and bioluminescent pulse. */
  readonly reducedMotion?: boolean;
}

const FAUNA_PARAMS_BYTES = 16;

export class FaunaPass implements RenderPass {
  readonly name = 'fauna';
  readonly order = FAUNA_PASS_ORDER;

  readonly stats: FaunaPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastBindGroupRebuilds: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #vertexBuffer: GPUBuffer | null = null;
  #indexBuffer: GPUBuffer | null = null;
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #meshRanges: readonly FaunaMeshRange[] = [];

  #shadows: ShadowResources | null = null;
  #ambient: AmbientResources | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;

  #batch: FaunaRenderBatch | null = null;
  #reducedMotion = false;
  #usingF16 = false;
  #drawDistanceM = FAUNA_DRAW_DISTANCE_M;

  // Pre-allocated CPU scratch (zero heap allocations in encode()).
  readonly #scratch = createFaunaPackScratch(MAX_VISIBLE_FAUNA);
  readonly #paramsData = new Float32Array(4);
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

  constructor(opts?: FaunaPassOptions) {
    this.#reducedMotion = opts?.reducedMotion === true;
    this.#passDesc = {
      label: 'fauna',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  /** True when the active GPU pipeline was compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** True when `prefers-reduced-motion` freezes fauna locomotion and bioluminescent pulse. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Supplies the active creature SoA batch rendered by `FaunaPass` (`null` resets to 0 draws). */
  setFaunaBatch(batch: FaunaRenderBatch | null): void {
    this.#batch = batch;
  }

  /** Returns the currently bound batch (mostly for diagnostics/tests). */
  getFaunaBatch(): FaunaRenderBatch | null {
    return this.#batch;
  }

  /** Enables/disables skeletal-free locomotion cycles (`prefers-reduced-motion`). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = reduced;
  }

  /** Sets optional draw-distance override (`[50, FAUNA_DRAW_DISTANCE_M * 2]`). */
  setDrawDistanceM(distM: number): void {
    if (Number.isFinite(distM) && distM >= 50) {
      this.#drawDistanceM = Math.min(FAUNA_DRAW_DISTANCE_M * 2, distM);
    }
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
    let shadows: ShadowResources | null = null;
    let ambient: AmbientResources | null = null;

    try {
      const atlas = buildAllFaunaMeshes();
      const hasF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const module = device.createShaderModule({
        label: 'fauna',
        code: hasF16 ? FAUNA_SHADER_F16_WGSL : FAUNA_SHADER_WGSL,
      });

      const layout = device.createBindGroupLayout({
        label: 'fauna',
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: GPUShaderStage.VERTEX,
            buffer: { type: 'read-only-storage' },
          },
        ],
      });

      shadows = ShadowResources.acquire(device);
      ambient = AmbientResources.acquire(device);
      const pipelineLayout = device.createPipelineLayout({
        label: 'fauna',
        bindGroupLayouts: [layout, shadows.layout, ambient.layout],
      });

      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'fauna',
        layout: pipelineLayout,
        vertex: {
          module,
          entryPoint: 'vsFauna',
          buffers: [
            {
              arrayStride: FAUNA_VERTEX_BYTES,
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x4' },
                { shaderLocation: 1, offset: 16, format: 'float32x4' },
              ],
            },
          ],
        },
        fragment: {
          module,
          entryPoint: 'fsFauna',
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
      const pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(pipelineDesc)
          : device.createRenderPipeline(pipelineDesc);

      if (this.#destroyed || token !== this.#initToken) {
        shadows.release();
        ambient.release();
        return;
      }

      vertexBuffer = device.createBuffer({
        label: 'fauna-vertices',
        size: atlas.vertices.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(vertexBuffer, 0, atlas.vertices as Float32Array<ArrayBuffer>);

      indexBuffer = device.createBuffer({
        label: 'fauna-indices',
        size: atlas.indices.byteLength,
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(indexBuffer, 0, atlas.indices as Uint32Array<ArrayBuffer>);

      instanceBuffer = device.createBuffer({
        label: 'fauna-instances',
        size: MAX_VISIBLE_FAUNA * FAUNA_INSTANCE_BYTES,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'fauna-params',
        size: FAUNA_PARAMS_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      if (this.#destroyed || token !== this.#initToken) {
        vertexBuffer.destroy();
        indexBuffer.destroy();
        instanceBuffer.destroy();
        paramsBuffer.destroy();
        shadows.release();
        ambient.release();
        return;
      }

      this.#device = device;
      this.#usingF16 = hasF16;
      this.#pipeline = pipeline;
      this.#layout = layout;
      this.#vertexBuffer = vertexBuffer;
      this.#indexBuffer = indexBuffer;
      this.#instanceBuffer = instanceBuffer;
      this.#paramsBuffer = paramsBuffer;
      this.#meshRanges = atlas.ranges;
      this.#shadows = shadows;
      this.#ambient = ambient;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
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
      try {
        shadows?.release();
      } catch {}
      try {
        ambient?.release();
      } catch {}
      if (token === this.#initToken) {
        this.#destroyed = true;
      }
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;

    if (!ctx) return;

    const ring = this.#ring ?? ctx.ring;
    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipeline ||
      !this.#layout ||
      !this.#vertexBuffer ||
      !this.#indexBuffer ||
      !this.#instanceBuffer ||
      !this.#paramsBuffer ||
      !this.#shadows ||
      !this.#ambient ||
      !ring ||
      !ctx.frameUniforms ||
      !ctx.view ||
      !this.#batch ||
      this.#batch.count <= 0
    ) {
      return;
    }

    if (
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width < 1 ||
      ctx.height < 1
    ) {
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    // When M1.5 prepass ran, the coalesced opaque color pass (Terrain/Trees/GroundCover)
    // is opened with `depthReadOnly: true`. FaunaPass does not write prepass depth and needs
    // `depthWriteEnabled: true` for self-occlusion and downstream water/SSR depth, so it must
    // open its own writable-depth pass (flushing the read-only shared pass) rather than binding
    // a depth-writing pipeline into a read-only-depth sharedColorPass.
    const coalesced = Boolean(shared?.hasDepth && shared.encoder && hifiCtx.prepassRan !== true);
    if (
      !coalesced &&
      (!ctx.encoder ||
        typeof ctx.encoder.beginRenderPass !== 'function' ||
        !ctx.colorView ||
        !ctx.depthView)
    ) {
      return;
    }

    this.#camPos.ts0 = ctx.view.ts0;
    this.#camPos.s = ctx.view.s;
    this.#camPos.u = ctx.view.u;
    this.#camPos.h = ctx.view.h;

    const visible = packFaunaBatchInto(
      this.#batch,
      this.#camPos,
      ctx.view.yaw,
      ring,
      this.#scratch,
      this.#drawDistanceM,
      MAX_VISIBLE_FAUNA,
    );
    if (visible <= 0) return;

    const timeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    // `#paramsData` is a Float32Array: compare against the f32-rounded values, or a time or
    // distance that is not exactly representable in f32 would miss the cache every frame.
    const animTime = Math.fround(timeS % 1024);
    const motionScale = this.#reducedMotion ? 0 : 1;
    const drawDist = Math.fround(this.#drawDistanceM);
    if (
      this.#paramsData[0] !== animTime ||
      this.#paramsData[1] !== motionScale ||
      this.#paramsData[2] !== drawDist ||
      this.#paramsData[3] !== 0
    ) {
      this.#paramsData[0] = animTime;
      this.#paramsData[1] = motionScale;
      this.#paramsData[2] = drawDist;
      this.#paramsData[3] = 0;
      this.#device.queue.writeBuffer(this.#paramsBuffer, 0, this.#paramsData);
    }

    const floatCount = visible * FAUNA_INSTANCE_FLOATS;
    this.#device.queue.writeBuffer(
      this.#instanceBuffer,
      0,
      this.#scratch.outInstances,
      0,
      floatCount,
    );

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'fauna',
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

    const targets = hifiCtx.targets;
    this.#shadows.flush();
    let pass: GPURenderPassEncoder | null = null;
    let draws = 0;
    try {
      if (coalesced && shared) {
        pass = shared.encoder;
        applySharedColorViewport(
          pass,
          targets?.internalWidth,
          targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
      } else {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(
          pass,
          targets?.internalWidth,
          targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
      }

      pass.setPipeline(this.#pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.setBindGroup(1, this.#shadows.bindGroup);
      pass.setBindGroup(2, this.#ambient.bindGroup);
      pass.setVertexBuffer(0, this.#vertexBuffer);
      pass.setIndexBuffer(this.#indexBuffer, 'uint32');

      for (let planId = 0; planId < FAUNA_PLAN_COUNT; planId++) {
        const count = this.#scratch.bucketLens[planId] ?? 0;
        if (count <= 0) continue;
        const range = this.#meshRanges[planId];
        if (!range) continue;
        const firstInstance = this.#scratch.bucketOffsets[planId] ?? 0;
        pass.drawIndexed(
          range.indexCount,
          count,
          range.firstIndex,
          range.baseVertex,
          firstInstance,
        );
        draws++;
      }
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
    this.stats.lastDrawCalls = draws;
    this.stats.lastCoalesced = coalesced;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#usingF16 = false;
    this.#device = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#meshRanges = [];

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

    try {
      this.#shadows?.release();
    } catch {}
    this.#shadows = null;
    try {
      this.#ambient?.release();
    } catch {}
    this.#ambient = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
  }
}

const factory: RenderPassFactory = () => new FaunaPass();
export default factory;
