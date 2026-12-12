// Rising Volcanic Caldera Incandescent Embers & Ash Drift render pass (`?flags=volcanic-embers`,
// order 361). Auto-discovered by `packages/render/src/frame/passes.ts`.
// Uses hardware reversed-Z depth testing (`depthCompare: 'greater-equal'`, `depthWriteEnabled:
// false`, never sampling writable depth), coalesces into depth-attached `ctx.sharedColorPass`
// with HiFi-TAA-safe `applySharedColorViewport`, enables `shader-f16` automatically with `f32`
// fallback, allocates zero heap objects in `encode()`, excludes glacial/atoll worlds, oceans,
// flat lowlands, high altitudes (> 1,200 m AGL), and O'Neill Option B window strips (both even
// `6` and odd `3` bands), and fast-skips airless or wrecked frames with 0 GPU work.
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
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import {
  createVolcanicEmbersScratch,
  packVolcanicEmbersInto,
  VOLCANIC_EMBERS_FLAG,
  VOLCANIC_EMBERS_INSTANCE_BYTES,
  VOLCANIC_EMBERS_INSTANCE_FLOATS,
  VOLCANIC_EMBERS_PASS_ORDER,
  VOLCANIC_EMBERS_STORAGE_BYTES,
  VOLCANIC_EMBERS_STORAGE_FLOATS,
  VOLCANIC_EMBERS_UNIFORM_BYTES,
  VOLCANIC_EMBERS_UNIFORM_FLOATS,
  type VolcanicEmbersDebugOverride,
  type VolcanicEmbersHeightSampler,
  type VolcanicEmbersSkipReason,
} from './placement.ts';
import volcanicEmbersBodyWgsl from './volcanic-embers.wgsl?raw';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const VE_F32_ALIASES = [
  'alias vef16 = f32;',
  'alias vevec2 = vec2<f32>;',
  'alias vevec3 = vec3<f32>;',
  'alias vevec4 = vec4<f32>;',
].join('\n');

const VE_F16_ALIASES = [
  'enable f16;',
  'alias vef16 = f16;',
  'alias vevec2 = vec2<f16>;',
  'alias vevec3 = vec3<f16>;',
  'alias vevec4 = vec4<f16>;',
].join('\n');

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

function u32SliceChanged(src: Uint32Array, prev: Uint32Array, count: number): boolean {
  for (let i = 0; i < count; i++) {
    if (src[i] !== prev[i]) return true;
  }
  return false;
}

function copyU32Slice(src: Uint32Array, dst: Uint32Array, count: number): void {
  for (let i = 0; i < count; i++) {
    dst[i] = src[i] ?? 0;
  }
}

/** Composes WGSL for `VolcanicEmbersPass`, enabling `shader-f16` packed varyings when supported. */
export function buildVolcanicEmbersShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? VE_F16_ALIASES : VE_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    volcanicEmbersBodyWgsl,
  );
}

export const flag = VOLCANIC_EMBERS_FLAG;
export { VOLCANIC_EMBERS_PASS_ORDER };
export const VOLCANIC_EMBERS_SHADER_WGSL = buildVolcanicEmbersShaderWgsl(false);
export const VOLCANIC_EMBERS_SHADER_F16_WGSL = buildVolcanicEmbersShaderWgsl(true);

export interface VolcanicEmbersPassOptions {
  readonly reducedMotion?: boolean;
  readonly heightSampler?: VolcanicEmbersHeightSampler;
}

export class VolcanicEmbersPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'volcanic-embers';
  readonly order = VOLCANIC_EMBERS_PASS_ORDER;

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
  #usedF16 = false;
  #heightSampler: VolcanicEmbersHeightSampler;
  #override: VolcanicEmbersDebugOverride | null = null;

  readonly #scratch = createVolcanicEmbersScratch();
  readonly #uniformsU32 = new Uint32Array(
    this.#scratch.uniforms.buffer,
    this.#scratch.uniforms.byteOffset,
    this.#scratch.uniforms.length,
  );
  readonly #lastUniformsU32 = new Uint32Array(VOLCANIC_EMBERS_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #instancesU32 = new Uint32Array(
    this.#scratch.instances.buffer,
    this.#scratch.instances.byteOffset,
    this.#scratch.instances.length,
  );
  readonly #lastInstancesU32 = new Uint32Array(VOLCANIC_EMBERS_STORAGE_FLOATS);
  #lastUploadedEmberCount = -1;
  readonly #packResult = {
    skip: true,
    reason: 'uninitialized' as VolcanicEmbersSkipReason,
    emberCount: 0,
    glowGain: 0,
    cacheHit: false,
    probes: 0,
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
  lastEmberCount = 0;
  lastCoalesced = false;
  lastCacheHit = false;
  lastProbes = 0;
  lastGlowGain = 0;
  lastUploadedBytes = 0;
  lastSkipReason: VolcanicEmbersSkipReason = 'uninitialized';

  constructor(opts: VolcanicEmbersPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#heightSampler = opts.heightSampler ?? syntheticHeightAt;
    this.#passDesc = {
      label: 'volcanic-embers',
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

  get usedF16(): boolean {
    return this.#usedF16;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setHeightSampler(sampler: VolcanicEmbersHeightSampler | null | undefined): void {
    this.#heightSampler = sampler ?? syntheticHeightAt;
    this.#scratch.hasCache = false;
  }

  setDebugOverride(override: VolcanicEmbersDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    ++this.#initToken;
    this.#device = device;
    this.#ring = ring;
    this.#scratch.hasCache = false;
  }

  /** Lazily pre-compiles GPU pipelines asynchronously (no-op if already compiled or destroyed). */
  warmupGpu(): Promise<void> {
    if (!this.#device || this.#pipeline !== null) {
      return Promise.resolve();
    }
    return this.#compileGpuResources(this.#device, this.#initToken);
  }

  async #compileGpuResources(device: GPUDevice, token: number): Promise<void> {
    const isStale = () => this.#initToken !== token || this.#pipeline !== null;
    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      const wantsF16 = Boolean(device.features?.has?.('shader-f16'));
      const layout = device.createBindGroupLayout({
        label: 'volcanic-embers',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: GPU_STAGE_VERTEX,
            buffer: { type: 'read-only-storage' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });

      const compileVariant = async (f16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: f16 ? 'volcanic-embers-f16' : 'volcanic-embers-f32',
          code: buildVolcanicEmbersShaderWgsl(f16),
        });
        const pipelineDesc: GPURenderPipelineDescriptor = {
          label: 'volcanic-embers',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs' },
          fragment: {
            module,
            entryPoint: 'fs',
            targets: [
              {
                format: SCENE_COLOR_FORMAT,
                blend: {
                  color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
                  alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
                },
              },
            ],
          },
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'greater-equal',
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
        };
        if (typeof device.createRenderPipelineAsync === 'function') {
          try {
            return await device.createRenderPipelineAsync(pipelineDesc);
          } catch (asyncErr) {
            if (isStale()) throw asyncErr;
            if (typeof device.createRenderPipeline === 'function') {
              return device.createRenderPipeline(pipelineDesc);
            }
            throw asyncErr;
          }
        }
        return device.createRenderPipeline(pipelineDesc);
      };

      let useF16 = wantsF16;
      let pipeline: GPURenderPipeline;
      try {
        pipeline = await compileVariant(wantsF16);
      } catch (err) {
        if (!wantsF16 || isStale()) throw err;
        useF16 = false;
        pipeline = await compileVariant(false);
      }

      if (isStale()) return;

      uniformBuffer = device.createBuffer({
        label: 'volcanic-embers-uniforms',
        size: VOLCANIC_EMBERS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'volcanic-embers-instances',
        size: VOLCANIC_EMBERS_STORAGE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
      if (isStale()) {
        safeDestroy(uniformBuffer);
        safeDestroy(storageBuffer);
        return;
      }

      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#storageBuffer = storageBuffer;
      this.#usedF16 = useF16;
      this.#hasUploadedUniforms = false;
      this.#lastUploadedEmberCount = -1;
      this.lastUploadedBytes = 0;
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      if (this.#initToken === token && !this.#pipeline) {
        this.destroy();
      }
      throw err;
    }
  }

  #compileGpuResourcesSync(device: GPUDevice): boolean {
    if (this.#pipeline && this.#layout && this.#uniformBuffer && this.#storageBuffer) return true;
    if (typeof device.createRenderPipeline !== 'function') {
      void this.#compileGpuResources(device, this.#initToken).catch(() => {});
      return false;
    }
    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      const layout = device.createBindGroupLayout({
        label: 'volcanic-embers',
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
      const buildSync = (f16: boolean) => {
        const module = device.createShaderModule({
          label: f16 ? 'volcanic-embers-f16' : 'volcanic-embers-f32',
          code: buildVolcanicEmbersShaderWgsl(f16),
        });
        return device.createRenderPipeline({
          label: 'volcanic-embers',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs' },
          fragment: {
            module,
            entryPoint: 'fs',
            targets: [
              {
                format: SCENE_COLOR_FORMAT,
                blend: {
                  color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
                  alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
                },
              },
            ],
          },
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'greater-equal',
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
        });
      };
      let useF16 = Boolean(device.features?.has?.('shader-f16'));
      let pipeline: GPURenderPipeline;
      try {
        pipeline = buildSync(useF16);
      } catch {
        if (!useF16) return false;
        useF16 = false;
        pipeline = buildSync(false);
      }
      uniformBuffer = device.createBuffer({
        label: 'volcanic-embers-uniforms',
        size: VOLCANIC_EMBERS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'volcanic-embers-instances',
        size: VOLCANIC_EMBERS_STORAGE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#storageBuffer = storageBuffer;
      this.#usedF16 = useF16;
      this.#hasUploadedUniforms = false;
      this.#lastUploadedEmberCount = -1;
      this.lastUploadedBytes = 0;
      return true;
    } catch {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      return false;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#scratch.hasCache = false;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastEmberCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastProbes = 0;
    this.lastGlowGain = 0;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const ring = ctx?.ring ?? this.#ring;
    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const coalesced = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));

    if (
      !device ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!coalesced &&
        (!ctx.colorView ||
          !ctx.depthView ||
          !ctx.encoder ||
          typeof ctx.encoder.beginRenderPass !== 'function'))
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    if (!this.#active) {
      this.lastSkipReason = 'inactive';
      return;
    }

    const targets = (ctx as HifiFrameContext).targets;
    const targetW = targets?.internalWidth;
    const targetH = targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;
    if (w <= 0 || h <= 0) {
      this.lastSkipReason = 'zero-viewport';
      return;
    }

    const packed = packVolcanicEmbersInto(
      this.#scratch,
      ring,
      ctx.view,
      ctx.timeS,
      this.#reducedMotion,
      this.#heightSampler,
      this.#override,
      this.#packResult,
      this.#cylinderSources,
    );
    this.lastCacheHit = packed.cacheHit;
    this.lastProbes = packed.probes;

    if (packed.skip || packed.emberCount <= 0) {
      this.lastSkipReason = packed.reason;
      return;
    }

    if (!this.#pipeline && !this.#compileGpuResourcesSync(device)) {
      this.lastSkipReason = 'uninitialized';
      return;
    }
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    if (!pipeline || !layout || !uniformBuffer || !storageBuffer) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    let uploadedBytes = 0;
    if (
      !this.#hasUploadedUniforms ||
      u32SliceChanged(this.#uniformsU32, this.#lastUniformsU32, VOLCANIC_EMBERS_UNIFORM_FLOATS)
    ) {
      device.queue.writeBuffer(uniformBuffer, 0, this.#scratch.uniforms);
      copyU32Slice(this.#uniformsU32, this.#lastUniformsU32, VOLCANIC_EMBERS_UNIFORM_FLOATS);
      this.#hasUploadedUniforms = true;
      uploadedBytes += VOLCANIC_EMBERS_UNIFORM_BYTES;
    }

    const instFloats = packed.emberCount * VOLCANIC_EMBERS_INSTANCE_FLOATS;
    if (
      this.#lastUploadedEmberCount !== packed.emberCount ||
      u32SliceChanged(this.#instancesU32, this.#lastInstancesU32, instFloats)
    ) {
      const instBytes = packed.emberCount * VOLCANIC_EMBERS_INSTANCE_BYTES;
      device.queue.writeBuffer(
        storageBuffer,
        0,
        this.#scratch.instances.buffer,
        this.#scratch.instances.byteOffset,
        instBytes,
      );
      copyU32Slice(this.#instancesU32, this.#lastInstancesU32, instFloats);
      this.#lastUploadedEmberCount = packed.emberCount;
      uploadedBytes += instBytes;
    }

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'volcanic-embers',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuffer } },
          { binding: 2, resource: { buffer: storageBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    if (coalesced && shared) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(6, packed.emberCount);
      this.lastDrawCalls = 1;
      this.lastEmberCount = packed.emberCount;
      this.lastCoalesced = true;
      this.lastGlowGain = packed.glowGain;
      this.lastUploadedBytes = uploadedBytes;
      this.lastSkipReason = 'ok';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#color.view = ctx.colorView;
      this.#depth.view = ctx.depthView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(6, packed.emberCount);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#color.view = undefined as unknown as GPUTextureView;
        this.#depth.view = undefined as unknown as GPUTextureView;
      }
    }

    this.lastDrawCalls = 1;
    this.lastEmberCount = packed.emberCount;
    this.lastGlowGain = packed.glowGain;
    this.lastUploadedBytes = uploadedBytes;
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
    this.#usedF16 = false;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedEmberCount = -1;
    this.#scratch.hasCache = false;
    this.lastDrawCalls = 0;
    this.lastEmberCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastProbes = 0;
    this.lastGlowGain = 0;
    this.lastUploadedBytes = 0;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(uniformBuffer);
    safeDestroy(storageBuffer);
  }
}

const createVolcanicEmbersPass: RenderPassFactory = () => new VolcanicEmbersPass();
export default createVolcanicEmbersPass;
