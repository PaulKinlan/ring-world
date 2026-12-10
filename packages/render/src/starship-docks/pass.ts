// Auto-discovered No Man's Sky-inspired coastal & highland starship landing pads + animated
// holographic approach funnels pass (`?flags=starship-docks`, order 232). Coalesces directly
// into `ctx.sharedColorPass` when writable depth is attached
// (`shared?.hasDepth && shared.hasReadOnlyDepth !== true && hifiCtx.prepassRan !== true`),
// fast-skips with 0 draws when underground, wrecked, or disabled, runs in 1 single instanced draw
// call (`shader-f16` + `f32` fallback), and allocates zero heap objects per frame in `encode()`.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import { buildStarshipDockMesh } from './mesh.ts';
import {
  createStarshipDocksPackScratch,
  packStarshipDocksInto,
  STARSHIP_DOCK_INSTANCE_BYTES,
  STARSHIP_DOCK_INSTANCE_FLOATS,
  STARSHIP_DOCK_VERTEX_BYTES,
  STARSHIP_DOCKS_DEFAULT_DRAW_DIST_M,
  STARSHIP_DOCKS_FLAG,
  STARSHIP_DOCKS_MAX_DOCKS,
  STARSHIP_DOCKS_PASS_ORDER,
  type StarshipDockGroundSampler,
  type StarshipDocksPackResult,
  type StarshipDocksPassStats,
  starshipDocksSkipReason,
} from './placement.ts';
import starshipDocksBodyWgsl from './starship-docks.wgsl?raw';

/** Feature flag gating glowing starship landing pads & holographic approach funnels (`?flags=starship-docks`). */
export const flag = STARSHIP_DOCKS_FLAG;

const SD_F32_ALIASES = [
  'alias sd_f16 = f32;',
  'alias sd_v2 = vec2<f32>;',
  'alias sd_v3 = vec3<f32>;',
  'alias sd_v4 = vec4<f32>;',
].join('\n');

const SD_F16_ALIASES = [
  'enable f16;',
  'alias sd_f16 = f16;',
  'alias sd_v2 = vec2<f16>;',
  'alias sd_v3 = vec3<f16>;',
  'alias sd_v4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `StarshipDocksPass`, enabling `shader-f16` packed varyings when supported by
 * the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildStarshipDocksShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? SD_F16_ALIASES : SD_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    starshipDocksBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const STARSHIP_DOCKS_SHADER_WGSL = buildStarshipDocksShaderWgsl(false);

/** Full composed `shader-f16` WGSL shader source for hardware `shader-f16` devices. */
export const STARSHIP_DOCKS_SHADER_F16_WGSL = buildStarshipDocksShaderWgsl(true);

/** Hue-preserving HDR ceiling enforced in `starship-docks.wgsl` (`clampStarshipDockHdr`). */
export const STARSHIP_DOCKS_HDR_CAP = 8.0;

// Safe numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_INDEX = 0x10;
const GPU_USAGE_VERTEX = 0x20;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const SD_PARAMS_BYTES = 16;

export interface StarshipDocksPassOptions {
  /** Initial enabled state (default `true`). */
  readonly enabled?: boolean;
  /** Freezes holographic pulse & beacon strobe for WCAG `prefers-reduced-motion` (default `false`). */
  readonly reducedMotion?: boolean;
  /** Initial draw distance in metres, clamped to `[300, 5000]`. */
  readonly drawDistanceM?: number;
}

export class StarshipDocksPass implements RenderPass {
  readonly name = 'starship-docks';
  readonly order = STARSHIP_DOCKS_PASS_ORDER;

  readonly stats: StarshipDocksPassStats = {
    lastVisibleCount: 0,
    lastApproachingCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastSkippedReason: 'empty',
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
  #indexCount = 0;
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #usesShaderF16 = false;

  #enabled = true;
  #reducedMotion = false;
  #drawDistanceM = STARSHIP_DOCKS_DEFAULT_DRAW_DIST_M;
  #groundSampler: StarshipDockGroundSampler = syntheticHeightRaw;

  // Pre-allocated CPU scratch (zero per-frame heap allocations in encode()).
  readonly #scratch = createStarshipDocksPackScratch(STARSHIP_DOCKS_MAX_DOCKS);
  readonly #packResult: StarshipDocksPackResult = { dockCount: 0, approachingCount: 0 };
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

  constructor(options: StarshipDocksPassOptions = {}) {
    if (options.enabled !== undefined) this.#enabled = Boolean(options.enabled);
    if (options.reducedMotion !== undefined) this.#reducedMotion = Boolean(options.reducedMotion);
    if (options.drawDistanceM !== undefined && Number.isFinite(options.drawDistanceM)) {
      this.#drawDistanceM = Math.max(300, Math.min(5_000, options.drawDistanceM));
    }
    this.#passDesc = {
      label: 'starship-docks',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  /** Whether the initialized render pipeline uses `shader-f16` packed varyings. */
  get usesShaderF16(): boolean {
    return this.#usesShaderF16;
  }

  /** Standard alias for `usesShaderF16` (true when compiled with hardware `shader-f16`). */
  get usingF16(): boolean {
    return this.#usesShaderF16;
  }

  /** True when starship dock rendering is enabled. */
  get enabled(): boolean {
    return this.#enabled;
  }

  /** True when holographic pulses & beacon strobes are frozen for WCAG `prefers-reduced-motion`. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Enables or disables starship dock rendering (0-draw fast-skip when disabled). */
  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  /** Freezes holographic pulse & beacon strobe cleanly (`prefers-reduced-motion`). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Configures visibility range in metres (clamped to `[300, 5000]`). */
  setDrawDistanceM(distM: number): void {
    if (Number.isFinite(distM)) {
      this.#drawDistanceM = Math.max(300, Math.min(5_000, distM));
    }
  }

  /** Supplies an optional signed ground-elevation sampler (defaults to `syntheticHeightRaw`). */
  setGroundSampler(sampler: StarshipDockGroundSampler | null): void {
    this.#groundSampler = sampler ?? syntheticHeightRaw;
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
      const mesh = buildStarshipDockMesh();
      const hasF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const module = device.createShaderModule({
        label: 'starship-docks',
        code: hasF16 ? STARSHIP_DOCKS_SHADER_F16_WGSL : STARSHIP_DOCKS_SHADER_WGSL,
      });

      const layout = device.createBindGroupLayout({
        label: 'starship-docks',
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
        label: 'starship-docks',
        bindGroupLayouts: [layout],
      });

      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'starship-docks',
        layout: pipelineLayout,
        vertex: {
          module,
          entryPoint: 'vsStarshipDock',
          buffers: [
            {
              arrayStride: STARSHIP_DOCK_VERTEX_BYTES,
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x4' },
                { shaderLocation: 1, offset: 16, format: 'float32x4' },
              ],
            },
          ],
        },
        fragment: {
          module,
          entryPoint: 'fsStarshipDock',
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
        return;
      }

      vertexBuffer = device.createBuffer({
        label: 'starship-docks-vertices',
        size: mesh.vertices.byteLength,
        usage: GPU_USAGE_VERTEX | GPU_USAGE_COPY_DST,
      });
      device.queue.writeBuffer(vertexBuffer, 0, mesh.vertices as Float32Array<ArrayBuffer>);

      indexBuffer = device.createBuffer({
        label: 'starship-docks-indices',
        size: mesh.indices.byteLength,
        usage: GPU_USAGE_INDEX | GPU_USAGE_COPY_DST,
      });
      device.queue.writeBuffer(indexBuffer, 0, mesh.indices as Uint32Array<ArrayBuffer>);

      instanceBuffer = device.createBuffer({
        label: 'starship-docks-instances',
        size: STARSHIP_DOCKS_MAX_DOCKS * STARSHIP_DOCK_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'starship-docks-params',
        size: SD_PARAMS_BYTES,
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
      this.#usesShaderF16 = hasF16;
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
    this.stats.lastApproachingCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;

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
      !this.#ring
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

    const ring = this.#ring;
    const C = ring.circumferenceM;
    let camGroundH = Number.NaN;
    if (
      Number.isFinite(C) &&
      C > 0 &&
      Number.isFinite(ctx.view.ts0) &&
      Number.isFinite(ctx.view.s) &&
      Number.isFinite(ctx.view.u)
    ) {
      const camAbsS = floorMod(ctx.view.ts0 * TILE_BASE_M + ctx.view.s, C);
      const camTs0 = Math.floor(camAbsS / TILE_BASE_M);
      const camS = camAbsS - camTs0 * TILE_BASE_M;
      camGroundH = this.#groundSampler(ring, camTs0, camS, ctx.view.u);
    }

    const skip = starshipDocksSkipReason(ring, ctx.view.h, camGroundH);
    if (skip !== 'none') {
      this.stats.lastSkippedReason = skip;
      return;
    }

    this.#camPos.ts0 = ctx.view.ts0;
    this.#camPos.s = ctx.view.s;
    this.#camPos.u = ctx.view.u;
    this.#camPos.h = ctx.view.h;

    const visible = packStarshipDocksInto(
      ring,
      this.#camPos,
      ctx.view.yaw,
      ctx.view.fovRad,
      this.#drawDistanceM,
      this.#scratch,
      this.#groundSampler,
      this.#packResult,
    );
    if (visible <= 0) {
      this.stats.lastSkippedReason = 'empty';
      return;
    }

    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const wrappedTime = ((safeTimeS % 1024) + 1024) % 1024;
    const animTime = Math.fround(this.#reducedMotion ? 0 : wrappedTime);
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

    this.#device.queue.writeBuffer(
      this.#instanceBuffer,
      0,
      this.#scratch.instances,
      0,
      visible * STARSHIP_DOCK_INSTANCE_FLOATS,
    );

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'starship-docks',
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

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    const coalesced = Boolean(
      shared?.hasDepth && shared.hasReadOnlyDepth !== true && hifiCtx.prepassRan !== true,
    );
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
    this.stats.lastApproachingCount = this.#packResult.approachingCount;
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

/** Named factory for `StarshipDocksPass` supporting optional WCAG reduced-motion & draw-distance config. */
export function createStarshipDocksPass(options?: StarshipDocksPassOptions): StarshipDocksPass {
  return new StarshipDocksPass(options);
}

const factory: RenderPassFactory = () => createStarshipDocksPass();
export default factory;
