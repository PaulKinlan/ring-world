// High-altitude summit snow-spindrift banners & windblown ice-crystal plumes render pass
// (`?flags=alpine-spindrift`, order 307). Auto-discovered by `packages/render/src/frame/passes.ts`.
// Uses hardware reversed-Z depth testing (`depthCompare: 'greater-equal'`, `depthWriteEnabled:
// false`, never sampling writable depth), coalesces cleanly into `ctx.sharedColorPass` with
// HiFi-TAA-safe `applySharedColorViewport`, supports `shader-f16` + `f32`, allocates zero heap
// objects in `encode()`, excludes O'Neill Option B window strips (`bands >= 2`), and fast-skips
// airless, wrecked, lowland/ocean (`no-peaks`), or inactive frames with 0 GPU work.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import alpineSpindriftBodyWgsl from './alpine-spindrift.wgsl?raw';
import {
  ALPINE_SPINDRIFT_FLAG,
  ALPINE_SPINDRIFT_INSTANCE_BYTES,
  ALPINE_SPINDRIFT_PASS_ORDER,
  ALPINE_SPINDRIFT_STORAGE_BYTES,
  ALPINE_SPINDRIFT_UNIFORM_BYTES,
  ALPINE_SPINDRIFT_VERTS_PER_BANNER,
  type AlpineHeightSampler,
  type AlpineSpindriftDebugOverride,
  type AlpineSpindriftSkipReason,
  createAlpineSpindriftScratch,
  packAlpineSpindriftInto,
} from './placement.ts';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const AS_F32_ALIASES = [
  'alias asf16 = f32;',
  'alias asvec2 = vec2<f32>;',
  'alias asvec3 = vec3<f32>;',
  'alias asvec4 = vec4<f32>;',
].join('\n');

const AS_F16_ALIASES = [
  'enable f16;',
  'alias asf16 = f16;',
  'alias asvec2 = vec2<f16>;',
  'alias asvec3 = vec3<f16>;',
  'alias asvec4 = vec4<f16>;',
].join('\n');

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export const flag = ALPINE_SPINDRIFT_FLAG;
export { ALPINE_SPINDRIFT_PASS_ORDER };

/** Composes WGSL for `AlpineSpindriftPass`, enabling `shader-f16` packed varyings when supported. */
export function composeAlpineSpindriftWgsl(useF16: boolean): string {
  const aliases = useF16 ? AS_F16_ALIASES : AS_F32_ALIASES;
  return `${aliases}\n${FRAME_UNIFORMS_WGSL}\n${CYLINDER_MATH_WGSL}\n${alpineSpindriftBodyWgsl}`;
}

export const ALPINE_SPINDRIFT_SHADER_WGSL = composeAlpineSpindriftWgsl(false);

export interface AlpineSpindriftPassOptions {
  readonly reducedMotion?: boolean;
  readonly heightSampler?: AlpineHeightSampler;
}

export class AlpineSpindriftPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'alpine-spindrift';
  readonly order = ALPINE_SPINDRIFT_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #storageBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #ring: RingSpec | null = null;

  #active = true;
  #reducedMotion: boolean;
  #useF16 = false;
  #heightSampler: AlpineHeightSampler;
  #override: AlpineSpindriftDebugOverride | null = null;

  readonly #scratch = createAlpineSpindriftScratch();
  readonly #uniformU32: Uint32Array;
  readonly #lastUniformU32: Uint32Array;
  #hasUploadedUniforms = false;
  readonly #instancesU32: Uint32Array;
  readonly #lastInstancesU32: Uint32Array;
  #lastUploadedInstanceCount = -1;
  readonly #packResult = {
    skip: true,
    reason: 'uninitialized' as AlpineSpindriftSkipReason,
    bannerCount: 0,
    cacheHit: false,
    snowlineM: 260,
  };
  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastDrawCalls = 0;
  lastBannerCount = 0;
  lastUploadedBytes = 0;
  lastCoalesced = false;
  lastCacheHit = false;
  lastSkipReason: AlpineSpindriftSkipReason = 'uninitialized';

  constructor(opts: AlpineSpindriftPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#heightSampler = opts.heightSampler ?? syntheticHeightAt;
    this.#uniformU32 = new Uint32Array(
      this.#scratch.uniforms.buffer,
      this.#scratch.uniforms.byteOffset,
      this.#scratch.uniforms.length,
    );
    this.#lastUniformU32 = new Uint32Array(this.#scratch.uniforms.length);
    this.#instancesU32 = new Uint32Array(
      this.#scratch.instances.buffer,
      this.#scratch.instances.byteOffset,
      this.#scratch.instances.length,
    );
    this.#lastInstancesU32 = new Uint32Array(this.#scratch.instances.length);
    this.#passDesc = {
      label: 'alpine-spindrift',
      colorAttachments: [this.#color],
      depthStencilAttachment: this.#depth,
    };
  }

  get active(): boolean {
    return this.#active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  get useF16(): boolean {
    return this.#useF16;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setHeightSampler(sampler: AlpineHeightSampler): void {
    this.#heightSampler = sampler ?? syntheticHeightAt;
    this.#scratch.cacheValid = false;
  }

  setDebugOverride(override: AlpineSpindriftDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    const layout = device.createBindGroupLayout({
      label: 'alpine-spindrift',
      entries: [
        { binding: 0, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        { binding: 2, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });

    const compilePipeline = async (wantF16: boolean): Promise<GPURenderPipeline> => {
      const module = device.createShaderModule({
        label: wantF16 ? 'alpine-spindrift-f16' : 'alpine-spindrift-f32',
        code: composeAlpineSpindriftWgsl(wantF16),
      });
      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'alpine-spindrift',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs' },
        fragment: {
          module,
          entryPoint: 'fs',
          targets: [
            {
              format: SCENE_COLOR_FORMAT,
              blend: {
                color: {
                  srcFactor: 'src-alpha',
                  dstFactor: 'one-minus-src-alpha',
                  operation: 'add',
                },
                alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-strip', cullMode: 'none' },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater-equal',
        },
      };
      if (typeof device.createRenderPipelineAsync === 'function') {
        try {
          return await device.createRenderPipelineAsync(pipelineDesc);
        } catch (asyncErr) {
          if (typeof device.createRenderPipeline === 'function') {
            return device.createRenderPipeline(pipelineDesc);
          }
          throw asyncErr;
        }
      }
      return device.createRenderPipeline(pipelineDesc);
    };

    let activeF16 = Boolean(device.features?.has?.('shader-f16'));
    let pipeline: GPURenderPipeline;
    try {
      pipeline = await compilePipeline(activeF16);
    } catch (err) {
      if (!activeF16 || this.#initToken !== token) {
        if (this.#initToken === token) this.destroy();
        throw err;
      }
      activeF16 = false;
      try {
        pipeline = await compilePipeline(false);
      } catch (fallbackErr) {
        if (this.#initToken === token) this.destroy();
        throw fallbackErr;
      }
    }
    if (this.#initToken !== token) return;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'alpine-spindrift-uniforms',
        size: ALPINE_SPINDRIFT_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'alpine-spindrift-storage',
        size: ALPINE_SPINDRIFT_STORAGE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      if (this.#initToken === token) this.destroy();
      throw err;
    }

    if (this.#initToken !== token) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      return;
    }

    this.#device = device;
    this.#layout = layout;
    this.#pipeline = pipeline;
    this.#uniformBuffer = uniformBuffer;
    this.#storageBuffer = storageBuffer;
    this.#useF16 = activeF16;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedInstanceCount = -1;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#scratch.cacheValid = false;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastBannerCount = 0;
    this.lastUploadedBytes = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    const ring = this.#ring;
    const hifiCtx = ctx as HifiFrameContext | undefined;
    const shared = hifiCtx?.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const hasStandalone = Boolean(
      ctx?.colorView &&
        ctx.depthView &&
        ctx.encoder &&
        typeof ctx.encoder.beginRenderPass === 'function',
    );
    if (
      !device ||
      !pipeline ||
      !uniformBuffer ||
      !storageBuffer ||
      !this.#layout ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!canCoalesce && !hasStandalone)
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    if (!this.#active) {
      this.lastSkipReason = 'inactive';
      return;
    }

    const targets = (ctx as HifiFrameContext).targets;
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
      this.lastSkipReason = 'zero-viewport';
      return;
    }

    const packed = packAlpineSpindriftInto(
      ring,
      ctx.view,
      ctx.timeS,
      this.#reducedMotion,
      this.#heightSampler,
      this.#override,
      this.#scratch,
      this.#packResult,
      this.#cylinderSources,
    );
    this.lastCacheHit = packed.cacheHit;
    if (packed.skip || packed.bannerCount <= 0) {
      this.lastSkipReason = packed.reason;
      return;
    }

    let uploadedBytes = 0;
    let uniformDirty = !this.#hasUploadedUniforms;
    if (!uniformDirty) {
      for (let i = 0; i < this.#uniformU32.length; i++) {
        if (this.#uniformU32[i] !== this.#lastUniformU32[i]) {
          uniformDirty = true;
          break;
        }
      }
    }
    if (uniformDirty) {
      device.queue.writeBuffer(uniformBuffer, 0, this.#scratch.uniforms);
      for (let i = 0; i < this.#uniformU32.length; i++) {
        this.#lastUniformU32[i] = this.#uniformU32[i] ?? 0;
      }
      this.#hasUploadedUniforms = true;
      uploadedBytes += ALPINE_SPINDRIFT_UNIFORM_BYTES;
    }

    const instWords = (packed.bannerCount * ALPINE_SPINDRIFT_INSTANCE_BYTES) >> 2;
    let instancesDirty = this.#lastUploadedInstanceCount !== packed.bannerCount;
    if (!instancesDirty) {
      for (let i = 0; i < instWords; i++) {
        if (this.#instancesU32[i] !== this.#lastInstancesU32[i]) {
          instancesDirty = true;
          break;
        }
      }
    }
    if (instancesDirty) {
      const instBytes = packed.bannerCount * ALPINE_SPINDRIFT_INSTANCE_BYTES;
      device.queue.writeBuffer(
        storageBuffer,
        0,
        this.#scratch.instances.buffer,
        this.#scratch.instances.byteOffset,
        instBytes,
      );
      for (let i = 0; i < instWords; i++) {
        this.#lastInstancesU32[i] = this.#instancesU32[i] ?? 0;
      }
      this.#lastUploadedInstanceCount = packed.bannerCount;
      uploadedBytes += instBytes;
    }
    this.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      const layout = this.#layout;
      if (!layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'alpine-spindrift',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuffer } },
          { binding: 2, resource: { buffer: storageBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    if (canCoalesce && shared) {
      applySharedColorViewport(
        shared.encoder,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(ALPINE_SPINDRIFT_VERTS_PER_BANNER, packed.bannerCount);
      this.lastDrawCalls = 1;
      this.lastBannerCount = packed.bannerCount;
      this.lastCoalesced = true;
      this.lastSkipReason = 'ok';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#color.view = ctx.colorView;
      this.#depth.view = ctx.depthView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(
        rp,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(ALPINE_SPINDRIFT_VERTS_PER_BANNER, packed.bannerCount);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#color.view = undefined as unknown as GPUTextureView;
        this.#depth.view = undefined as unknown as GPUTextureView;
      }
    }

    this.lastDrawCalls = 1;
    this.lastBannerCount = packed.bannerCount;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    this.#initToken++;
    this.#uniformBuffer = null;
    this.#storageBuffer = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#useF16 = false;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedInstanceCount = -1;
    this.#scratch.cacheValid = false;
    this.lastDrawCalls = 0;
    this.lastBannerCount = 0;
    this.lastUploadedBytes = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(uniformBuffer);
    safeDestroy(storageBuffer);
  }
}

const createAlpineSpindriftPass: RenderPassFactory = () => new AlpineSpindriftPass();
export default createAlpineSpindriftPass;
