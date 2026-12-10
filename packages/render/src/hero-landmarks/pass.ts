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

const HL_PARAMS_BYTES = 16;
const HL_DIST_FADE_OFFSET = 5; // orientStyle.y
export const HERO_LANDMARK_OPAQUE_FADE_THRESHOLD = 0.995;

/**
 * Partitions an archetype bucket slice `[firstInstance, firstInstance + instanceCount)` of
 * `instances` in-place (zero heap allocations) so fully opaque landmarks (`distFade >= 0.995`)
 * occupy `[firstInstance, firstInstance + opaqueCount)` and outer-range IGN-dithered landmarks
 * occupy `[firstInstance + opaqueCount, firstInstance + instanceCount)`.
 */
export function partitionOpaqueHeroLandmarksInPlace(
  instances: Float32Array,
  firstInstance: number,
  instanceCount: number,
): number {
  const stride = HERO_LANDMARK_INSTANCE_FLOATS;
  const end = firstInstance + instanceCount;
  let lo = firstInstance;
  let hi = end - 1;
  while (lo <= hi) {
    const fadeLo = instances[lo * stride + HL_DIST_FADE_OFFSET] ?? 0;
    if (fadeLo >= HERO_LANDMARK_OPAQUE_FADE_THRESHOLD) {
      lo++;
      continue;
    }
    const fadeHi = instances[hi * stride + HL_DIST_FADE_OFFSET] ?? 0;
    if (fadeHi < HERO_LANDMARK_OPAQUE_FADE_THRESHOLD) {
      hi--;
      continue;
    }
    const offA = lo * stride;
    const offB = hi * stride;
    for (let k = 0; k < stride; k++) {
      const tmp = instances[offA + k] ?? 0;
      instances[offA + k] = instances[offB + k] ?? 0;
      instances[offB + k] = tmp;
    }
    lo++;
    hi--;
  }
  return lo - firstInstance;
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
  #opaquePipeline: GPURenderPipeline | null = null;
  #ditherPipeline: GPURenderPipeline | null = null;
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
  #drawDistanceM = HERO_LANDMARK_DEFAULT_DRAW_DIST_M;
  #groundSampler: GroundHeightSampler = syntheticHeightAt;

  // Pre-allocated CPU scratch (zero per-frame heap allocations in encode()).
  readonly #scratch = createHeroLandmarkPackScratch(HERO_LANDMARK_MAX_VISIBLE);
  readonly #opaqueCounts = new Int32Array(HERO_LANDMARK_ARCHETYPE_COUNT);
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

  constructor() {
    this.#passDesc = {
      label: 'hero-landmarks',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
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
        code: hasF16 ? buildHeroLandmarksShaderWgsl(true) : HERO_LANDMARKS_SHADER_WGSL,
      });

      const layout = device.createBindGroupLayout({
        label: 'hero-landmarks',
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPUShaderStage.VERTEX,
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
        label: 'hero-landmarks',
        bindGroupLayouts: [layout, shadows.layout, ambient.layout],
      });

      const vertexState: GPUVertexState = {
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
      };
      const depthStencil: GPUDepthStencilState = {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'greater',
      };
      const primitive: GPUPrimitiveState = {
        topology: 'triangle-list',
        cullMode: 'back',
        frontFace: 'cw',
      };

      const opaqueDesc: GPURenderPipelineDescriptor = {
        label: 'hero-landmarks-opaque',
        layout: pipelineLayout,
        vertex: vertexState,
        fragment: {
          module,
          entryPoint: 'fsHeroLandmarkOpaque',
          targets: [{ format: SCENE_COLOR_FORMAT }],
        },
        depthStencil,
        primitive,
      };
      const ditherDesc: GPURenderPipelineDescriptor = {
        label: 'hero-landmarks',
        layout: pipelineLayout,
        vertex: vertexState,
        fragment: {
          module,
          entryPoint: 'fsHeroLandmark',
          targets: [{ format: SCENE_COLOR_FORMAT }],
        },
        depthStencil,
        primitive,
      };

      const opaquePipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(opaqueDesc)
          : device.createRenderPipeline(opaqueDesc);

      if (this.#destroyed || token !== this.#initToken) {
        shadows.release();
        ambient.release();
        return;
      }

      const ditherPipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(ditherDesc)
          : device.createRenderPipeline(ditherDesc);

      if (this.#destroyed || token !== this.#initToken) {
        shadows.release();
        ambient.release();
        return;
      }

      vertexBuffer = device.createBuffer({
        label: 'hero-landmarks-vertices',
        size: atlas.vertices.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(vertexBuffer, 0, atlas.vertices as Float32Array<ArrayBuffer>);

      indexBuffer = device.createBuffer({
        label: 'hero-landmarks-indices',
        size: atlas.indices.byteLength,
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(indexBuffer, 0, atlas.indices as Uint32Array<ArrayBuffer>);

      instanceBuffer = device.createBuffer({
        label: 'hero-landmarks-instances',
        size: HERO_LANDMARK_MAX_VISIBLE * HERO_LANDMARK_INSTANCE_BYTES,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'hero-landmarks-params',
        size: HL_PARAMS_BYTES,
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
      this.#opaquePipeline = opaquePipeline;
      this.#ditherPipeline = ditherPipeline;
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
      !this.#opaquePipeline ||
      !this.#ditherPipeline ||
      !this.#layout ||
      !this.#vertexBuffer ||
      !this.#indexBuffer ||
      !this.#instanceBuffer ||
      !this.#paramsBuffer ||
      !this.#shadows ||
      !this.#ambient ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.encoder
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
    // Coalesce into sharedColorPass when depth is writable (prepassRan !== true); otherwise open
    // a standalone writable-depth pass so landmarks self-occlude and write depth for water/SSR.
    const coalesced = Boolean(shared?.hasDepth && hifiCtx.prepassRan !== true);
    if (
      !coalesced &&
      (!ctx.colorView || !ctx.depthView || typeof ctx.encoder.beginRenderPass !== 'function')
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

    // Partition each archetype bucket in-place into opaque (< 3.5 km, zero-discard Early-Z)
    // and outer-range IGN-dithered (3.5..4.5 km) sub-ranges before uploading.
    let anyOpaque = false;
    let anyDither = false;
    for (let a = 0; a < HERO_LANDMARK_ARCHETYPE_COUNT; a++) {
      const bucket = this.#scratch.buckets[a];
      if (!bucket || bucket.instanceCount <= 0) {
        this.#opaqueCounts[a] = 0;
        continue;
      }
      const opaqueCount = partitionOpaqueHeroLandmarksInPlace(
        this.#scratch.instances,
        bucket.firstInstance,
        bucket.instanceCount,
      );
      this.#opaqueCounts[a] = opaqueCount;
      if (opaqueCount > 0) anyOpaque = true;
      if (opaqueCount < bucket.instanceCount) anyDither = true;
    }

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

    this.#shadows.flush();
    let pass: GPURenderPassEncoder | null = null;
    let draws = 0;
    try {
      if (coalesced && shared) {
        pass = shared.encoder;
        applySharedColorViewport(
          pass,
          hifiCtx.targets?.internalWidth,
          hifiCtx.targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
      } else {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(
          pass,
          hifiCtx.targets?.internalWidth,
          hifiCtx.targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
      }

      pass.setBindGroup(0, this.#bindGroup);
      pass.setBindGroup(1, this.#shadows.bindGroup);
      pass.setBindGroup(2, this.#ambient.bindGroup);
      pass.setVertexBuffer(0, this.#vertexBuffer);
      pass.setIndexBuffer(this.#indexBuffer, 'uint32');

      if (anyOpaque) {
        pass.setPipeline(this.#opaquePipeline);
        for (let a = 0; a < HERO_LANDMARK_ARCHETYPE_COUNT; a++) {
          const bucket = this.#scratch.buckets[a];
          const opaqueCount = this.#opaqueCounts[a] ?? 0;
          if (!bucket || opaqueCount <= 0) continue;
          const range = this.#meshRanges[a];
          if (!range || range.indexCount <= 0) continue;
          pass.drawIndexed(
            range.indexCount,
            opaqueCount,
            range.firstIndex,
            0,
            bucket.firstInstance,
          );
          draws++;
        }
      }

      if (anyDither) {
        pass.setPipeline(this.#ditherPipeline);
        for (let a = 0; a < HERO_LANDMARK_ARCHETYPE_COUNT; a++) {
          const bucket = this.#scratch.buckets[a];
          const opaqueCount = this.#opaqueCounts[a] ?? 0;
          if (!bucket) continue;
          const ditherCount = bucket.instanceCount - opaqueCount;
          if (ditherCount <= 0) continue;
          const range = this.#meshRanges[a];
          if (!range || range.indexCount <= 0) continue;
          pass.drawIndexed(
            range.indexCount,
            ditherCount,
            range.firstIndex,
            0,
            bucket.firstInstance + opaqueCount,
          );
          draws++;
        }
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
    this.#device = null;
    this.#opaquePipeline = null;
    this.#ditherPipeline = null;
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

const factory: RenderPassFactory = () => new HeroLandmarksPass();
export default factory;
