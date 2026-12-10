// Auto-discovered instanced 3D hero landmark & dusk waypoint beacon pass
// (`?flags=hero-landmarks`, order 234). Coalesces into `ctx.sharedColorPass` when available
// (zero extra render passes), supports both open rings and O'Neill Cylinders, keeps true
// physical monument scale across the full 4.5 km range (IGN dither fade in outer 3.5..4.5 km,
// zero scale shrinking), and allocates zero heap objects per frame in `encode()`.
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
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import landmarksBodyWgsl from './landmarks.wgsl?raw';
import { buildAllHeroLandmarkMeshes } from './meshes.ts';
import {
  createHeroLandmarkPackScratch,
  type GroundHeightSampler,
  HERO_LANDMARK_ARCHETYPE_COUNT,
  HERO_LANDMARK_DEFAULT_DRAW_DIST_M,
  HERO_LANDMARK_INSTANCE_BYTES,
  HERO_LANDMARK_INSTANCE_FLOATS,
  HERO_LANDMARK_MAX_VISIBLE,
  HERO_LANDMARK_VERTEX_BYTES,
  HERO_LANDMARKS_FLAG,
  HERO_LANDMARKS_PASS_ORDER,
  type HeroLandmarkMeshRange,
  type HeroLandmarksPassStats,
  packHeroLandmarksInto,
} from './placement.ts';

/** Feature flag gating sculpted 3D hero landmarks & dusk beacons (`?flags=hero-landmarks`). */
export const flag = HERO_LANDMARKS_FLAG;

const HL_F32_ALIASES = [
  'alias hlf16 = f32;',
  'alias hlvec2 = vec2<f32>;',
  'alias hlvec3 = vec3<f32>;',
  'alias hlvec4 = vec4<f32>;',
].join('\n');

const HL_F16_ALIASES = [
  'enable f16;',
  'alias hlf16 = f16;',
  'alias hlvec2 = vec2<f16>;',
  'alias hlvec3 = vec3<f16>;',
  'alias hlvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `HeroLandmarksPass`, enabling `shader-f16` packed varyings when supported
 * by the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildHeroLandmarksShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? HL_F16_ALIASES : HL_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    shadowAtWgsl(1),
    ambientSampleWgsl(2),
    landmarksBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const HERO_LANDMARKS_SHADER_WGSL = buildHeroLandmarksShaderWgsl(false);

/** Full composed `shader-f16` WGSL shader source for hardware `shader-f16` devices. */
export const HERO_LANDMARKS_SHADER_F16_WGSL = buildHeroLandmarksShaderWgsl(true);

/** Hue-preserving HDR ceiling enforced in `landmarks.wgsl` (`clampLandmarkHdr`). */
export const HERO_LANDMARKS_HDR_CAP = 8.0;

// Safe numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_INDEX = 0x10;
const GPU_USAGE_VERTEX = 0x20;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const HL_PARAMS_BYTES = 16;

export interface HeroLandmarksPassOptions {
  /** Initial enabled state (default `true`). */
  readonly enabled?: boolean;
  /** Freezes twilight beacon shimmer for WCAG `prefers-reduced-motion` (default `false`). */
  readonly reducedMotion?: boolean;
  /** Initial draw distance in metres, clamped to `[200, 8000]`. */
  readonly drawDistanceM?: number;
}

export class HeroLandmarksPass implements RenderPass {
  readonly name = 'hero-landmarks';
  readonly order = HERO_LANDMARKS_PASS_ORDER;

  readonly stats: HeroLandmarksPassStats = {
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
  #meshRanges: readonly HeroLandmarkMeshRange[] = [];

  #shadows: ShadowResources | null = null;
  #ambient: AmbientResources | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;

  #enabled = true;
  #reducedMotion = false;
  #usingF16 = false;
  #drawDistanceM = HERO_LANDMARK_DEFAULT_DRAW_DIST_M;
  #groundSampler: GroundHeightSampler = syntheticHeightAt;

  // Pre-allocated CPU scratch (zero per-frame heap allocations in encode()).
  readonly #scratch = createHeroLandmarkPackScratch(HERO_LANDMARK_MAX_VISIBLE);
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

  constructor(options: HeroLandmarksPassOptions = {}) {
    if (options.enabled !== undefined) this.#enabled = Boolean(options.enabled);
    if (options.reducedMotion !== undefined) this.#reducedMotion = Boolean(options.reducedMotion);
    if (options.drawDistanceM !== undefined && Number.isFinite(options.drawDistanceM)) {
      this.#drawDistanceM = Math.max(200, Math.min(8_000, options.drawDistanceM));
    }
    this.#passDesc = {
      label: 'hero-landmarks',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  /** True when the active pipeline was compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** True when twilight beacon shimmer is frozen for WCAG `prefers-reduced-motion`. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Enables or disables rendering cleanly (0-draw fast-skip when disabled). */
  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  /** Returns whether landmark rendering is currently enabled. */
  isEnabled(): boolean {
    return this.#enabled;
  }

  /** Freezes twilight beacon shimmer when `prefers-reduced-motion` is active. */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Configures visibility range in metres (clamped to `[200, 8000]`). */
  setDrawDistanceM(distM: number): void {
    if (Number.isFinite(distM)) {
      this.#drawDistanceM = Math.max(200, Math.min(8_000, distM));
    }
  }

  /** Supplies an optional ground-elevation sampler (defaults to `syntheticHeightAt`). */
  setGroundSampler(sampler: GroundHeightSampler | null): void {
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
    let shadows: ShadowResources | null = null;
    let ambient: AmbientResources | null = null;

    try {
      const atlas = buildAllHeroLandmarkMeshes();
      const hasF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const module = device.createShaderModule({
        label: 'hero-landmarks',
        code: hasF16 ? HERO_LANDMARKS_SHADER_F16_WGSL : HERO_LANDMARKS_SHADER_WGSL,
      });

      const layout = device.createBindGroupLayout({
        label: 'hero-landmarks',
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

      shadows = ShadowResources.acquire(device);
      ambient = AmbientResources.acquire(device);
      const pipelineLayout = device.createPipelineLayout({
        label: 'hero-landmarks',
        bindGroupLayouts: [layout, shadows.layout, ambient.layout],
      });

      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'hero-landmarks',
        layout: pipelineLayout,
        vertex: {
          module,
          entryPoint: 'vsHeroLandmark',
          buffers: [
            {
              arrayStride: HERO_LANDMARK_VERTEX_BYTES,
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x4' },
                { shaderLocation: 1, offset: 16, format: 'float32x4' },
              ],
            },
          ],
        },
        fragment: {
          module,
          entryPoint: 'fsHeroLandmark',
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
        label: 'hero-landmarks-vertices',
        size: atlas.vertices.byteLength,
        usage: GPU_USAGE_VERTEX | GPU_USAGE_COPY_DST,
      });
      device.queue.writeBuffer(vertexBuffer, 0, atlas.vertices as Float32Array<ArrayBuffer>);

      indexBuffer = device.createBuffer({
        label: 'hero-landmarks-indices',
        size: atlas.indices.byteLength,
        usage: GPU_USAGE_INDEX | GPU_USAGE_COPY_DST,
      });
      device.queue.writeBuffer(indexBuffer, 0, atlas.indices as Uint32Array<ArrayBuffer>);

      instanceBuffer = device.createBuffer({
        label: 'hero-landmarks-instances',
        size: HERO_LANDMARK_MAX_VISIBLE * HERO_LANDMARK_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'hero-landmarks-params',
        size: HL_PARAMS_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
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
      this.#pipeline = pipeline;
      this.#layout = layout;
      this.#vertexBuffer = vertexBuffer;
      this.#indexBuffer = indexBuffer;
      this.#instanceBuffer = instanceBuffer;
      this.#paramsBuffer = paramsBuffer;
      this.#meshRanges = atlas.ranges;
      this.#shadows = shadows;
      this.#ambient = ambient;
      this.#usingF16 = hasF16;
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
      throw err;
    }
  }

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;

    const ring = ctx.ring ?? this.#ring;
    if (
      !this.#enabled ||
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
      !ring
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

    this.#camPos.ts0 = ctx.view.ts0;
    this.#camPos.s = ctx.view.s;
    this.#camPos.u = ctx.view.u;
    this.#camPos.h = ctx.view.h;

    const visible = packHeroLandmarksInto(
      ring,
      this.#camPos,
      ctx.view.yaw,
      ctx.view.fovRad,
      this.#drawDistanceM,
      this.#scratch,
      this.#groundSampler,
    );
    if (visible <= 0) return;

    const timeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    // Wrap time gently while keeping f32 exact cache comparison (zero redundant queue writes).
    const animTime = Math.fround(this.#reducedMotion ? 0 : timeS % 1024);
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

    const floatCount = visible * HERO_LANDMARK_INSTANCE_FLOATS;
    this.#device.queue.writeBuffer(this.#instanceBuffer, 0, this.#scratch.instances, 0, floatCount);

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'hero-landmarks',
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
    // Coalesce into sharedColorPass when depth is writable (prepassRan !== true); otherwise open
    // a standalone writable-depth pass so landmarks self-occlude and write depth for water/SSR.
    const coalesced = Boolean(shared?.hasDepth && hifiCtx.prepassRan !== true);
    const targets = hifiCtx.targets;
    this.#shadows.flush();
    let pass: GPURenderPassEncoder | null = null;
    let draws = 0;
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
      pass.setBindGroup(1, this.#shadows.bindGroup);
      pass.setBindGroup(2, this.#ambient.bindGroup);
      pass.setVertexBuffer(0, this.#vertexBuffer);
      pass.setIndexBuffer(this.#indexBuffer, 'uint32');

      for (let a = 0; a < HERO_LANDMARK_ARCHETYPE_COUNT; a++) {
        const bucket = this.#scratch.buckets[a];
        if (!bucket || bucket.instanceCount <= 0) continue;
        const range = this.#meshRanges[a];
        if (!range || range.indexCount <= 0) continue;
        pass.drawIndexed(
          range.indexCount,
          bucket.instanceCount,
          range.firstIndex,
          0,
          bucket.firstInstance,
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

/** Named factory for `HeroLandmarksPass` supporting optional WCAG reduced-motion & draw-distance config. */
export function createHeroLandmarksPass(options?: HeroLandmarksPassOptions): HeroLandmarksPass {
  return new HeroLandmarksPass(options);
}

const factory: RenderPassFactory = () => createHeroLandmarksPass();
export default factory;
