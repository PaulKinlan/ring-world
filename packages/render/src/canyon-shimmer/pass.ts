// Auto-discovered Sunlit Badlands & Desert Red-Rock Thermal Heat-Haze Shimmer pass
// (`?flags=canyon-shimmer`, unused order 327 = PASS_ORDER.clouds + 17). Uses hardware
// reversed-Z depth testing (`depthCompare: 'greater-equal'`, `depthWriteEnabled: false`,
// never sampling writable depth), coalesces into depth-attached `ctx.sharedColorPass` with
// HiFi-TAA-safe `applySharedColorViewport`, enables `shader-f16` automatically with `f32`
// fallback, allocates zero heap objects in `encode()`, enforces strict generator/cool-sun/
// vacuum/wrecked/high-altitude/O'Neill-Option-B skips, and freezes 0-byte under `reducedMotion`.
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
import canyonShimmerBodyWgsl from './canyon-shimmer.wgsl?raw';
import {
  CANYON_SHIMMER_FLAG,
  CANYON_SHIMMER_INSTANCE_BYTES,
  CANYON_SHIMMER_INSTANCE_FLOATS,
  CANYON_SHIMMER_MIN_AIR_DENSITY,
  CANYON_SHIMMER_PASS_ORDER,
  CANYON_SHIMMER_STORAGE_BYTES,
  CANYON_SHIMMER_STORAGE_FLOATS,
  CANYON_SHIMMER_UNIFORM_BYTES,
  CANYON_SHIMMER_UNIFORM_FLOATS,
  type CanyonShimmerBiomeMode,
  type CanyonShimmerDebugOverride,
  type CanyonShimmerHeightSampler,
  type CanyonShimmerSkipReason,
  classifyCanyonShimmerBiome,
  createCanyonShimmerScratch,
  packCanyonShimmerInto,
} from './placement.ts';

// Numeric WebGPU bitflags so Node unit tests run cleanly without WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;
const BUFFER_USAGE_STORAGE = 0x80;

const SH_F32_ALIASES = [
  'alias shf16 = f32;',
  'alias shvec2 = vec2<f32>;',
  'alias shvec3 = vec3<f32>;',
  'alias shvec4 = vec4<f32>;',
].join('\n');

const SH_F16_ALIASES = [
  'enable f16;',
  'alias shf16 = f16;',
  'alias shvec2 = vec2<f16>;',
  'alias shvec3 = vec3<f16>;',
  'alias shvec4 = vec4<f16>;',
].join('\n');

/** Feature flag gating this pass (`?flags=canyon-shimmer`). */
export const flag = CANYON_SHIMMER_FLAG;
export { CANYON_SHIMMER_PASS_ORDER };

/** Builds `CanyonShimmerPass` WGSL source with optional `shader-f16` precision aliases. */
export function buildCanyonShimmerShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? SH_F16_ALIASES : SH_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    canyonShimmerBodyWgsl,
  );
}

/** Composed `f32` WGSL source for `CanyonShimmerPass`. */
export const CANYON_SHIMMER_SHADER_WGSL = buildCanyonShimmerShaderWgsl(false);

/** Composed `shader-f16` WGSL source for `CanyonShimmerPass`. */
export const CANYON_SHIMMER_SHADER_F16_WGSL = buildCanyonShimmerShaderWgsl(true);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore device-lost / double-destroy teardown errors.
  }
}

export interface CanyonShimmerPassOptions {
  readonly reducedMotion?: boolean;
  readonly active?: boolean;
  readonly heightSampler?: CanyonShimmerHeightSampler;
}

export class CanyonShimmerPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'canyon-shimmer';
  readonly order = CANYON_SHIMMER_PASS_ORDER;

  #initToken = 0;
  #destroyed = false;
  #compiling = false;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #storageBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #ring: RingSpec | null = null;
  #usingF16 = false;
  #active: boolean;
  #reducedMotion: boolean;
  #heightSampler: CanyonShimmerHeightSampler;
  #override: CanyonShimmerDebugOverride | null = null;

  // Pre-allocated CPU scratch & pass descriptors (zero per-frame allocations).
  readonly #scratch = createCanyonShimmerScratch();
  readonly #uniformU32 = new Uint32Array(this.#scratch.uniforms.buffer);
  readonly #uploadedUniformU32 = new Uint32Array(CANYON_SHIMMER_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #instancesU32 = new Uint32Array(this.#scratch.instances.buffer);
  readonly #uploadedInstancesU32 = new Uint32Array(CANYON_SHIMMER_STORAGE_FLOATS);
  #uploadedVeilCount = -1;
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor;

  /** Last frame's encoded draw call count (`0` when fast-skipped). */
  lastDrawCalls = 0;
  /** Last frame's visible heat-haze veil count. */
  lastVeilCount = 0;
  /** Last frame's skip/active reason. */
  lastSkipReason: CanyonShimmerSkipReason = 'uninitialized';
  /** Last resolved generator biome mode. */
  lastBiomeMode: CanyonShimmerBiomeMode = 'non-arid';
  /** True when the last active draw coalesced into `ctx.sharedColorPass`. */
  lastCoalesced = false;
  /** True when the last frame reused the warm 0-probe cache (cell or AGL). */
  lastCacheHit = false;
  /** Number of terrain height probes executed on the last frame (`0` on warm cache hit). */
  lastProbes = 0;
  /** GPU buffer bytes uploaded during the last `encode()` (`0` on steady-state dedup). */
  lastUploadedBytes = 0;

  constructor(opts: CanyonShimmerPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#active = opts.active !== false;
    this.#heightSampler = opts.heightSampler ?? syntheticHeightAt;
    this.#passDesc = {
      label: 'canyon-shimmer',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get active(): boolean {
    return this.#active;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setHeightSampler(sampler: CanyonShimmerHeightSampler | null): void {
    this.#heightSampler = sampler ?? syntheticHeightAt;
  }

  #ringIneligibleReason(ring: Readonly<RingSpec> | null): CanyonShimmerSkipReason | null {
    if (!ring || typeof ring !== 'object') return 'uninitialized';
    const rec = ring as Readonly<RingSpec> & {
      readonly condition?: unknown;
      readonly wrecked?: unknown;
    };
    const wrecked =
      (typeof rec.condition === 'string' && rec.condition.trim().toLowerCase() === 'wrecked') ||
      rec.wrecked === true;
    if (wrecked) return 'wrecked';
    const density = ring.atmosphere?.density ?? 0;
    if (!Number.isFinite(density) || density <= CANYON_SHIMMER_MIN_AIR_DENSITY) return 'vacuum';
    const mode = this.#override?.biomeMode ?? classifyCanyonShimmerBiome(ring);
    if (mode === 'non-arid') return 'non-arid';
    return null;
  }

  setDebugOverride(override: CanyonShimmerDebugOverride | null): void {
    this.#override = override;
    if (
      this.#device &&
      !this.#destroyed &&
      !this.#pipeline &&
      !this.#compiling &&
      this.#ringIneligibleReason(this.#ring) === null
    ) {
      void this.#compileGpuResources(this.#device, this.#initToken).catch(() => {});
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring && typeof ring === 'object' ? ring : null;
    if (
      this.#ring &&
      this.#device &&
      !this.#destroyed &&
      !this.#pipeline &&
      !this.#compiling &&
      this.#ringIneligibleReason(this.#ring) === null
    ) {
      void this.#compileGpuResources(this.#device, this.#initToken).catch(() => {});
    }
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    if (!ring || typeof ring !== 'object') return;
    this.#device = device;
    this.#ring = ring;
    // Non-arid / vacuum / wrecked rings never render thermal shimmer — skip eager boot-time GPU compile (#5009).
    if (this.#ringIneligibleReason(ring) !== null) return;
    await this.#compileGpuResources(device, token);
  }

  async #compileGpuResources(device: GPUDevice, token: number): Promise<void> {
    if (this.#compiling || this.#pipeline || this.#initToken !== token || this.#destroyed) return;
    this.#compiling = true;
    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      const layout = device.createBindGroupLayout({
        label: 'canyon-shimmer',
        entries: [
          {
            binding: 0,
            visibility: SHADER_STAGE_VERTEX,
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
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });

      const compileVariant = async (f16: boolean): Promise<GPURenderPipeline | null> => {
        const module = device.createShaderModule({
          label: f16 ? 'canyon-shimmer.f16' : 'canyon-shimmer',
          code: f16 ? CANYON_SHIMMER_SHADER_F16_WGSL : CANYON_SHIMMER_SHADER_WGSL,
        });
        const desc: GPURenderPipelineDescriptor = {
          label: f16 ? 'canyon-shimmer.f16' : 'canyon-shimmer',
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
                    srcFactor: 'one',
                    dstFactor: 'one-minus-src-alpha',
                    operation: 'add',
                  },
                  alpha: {
                    srcFactor: 'zero',
                    dstFactor: 'one',
                    operation: 'add',
                  },
                },
              },
            ],
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'greater-equal',
          },
        };
        const p =
          typeof device.createRenderPipelineAsync === 'function'
            ? await device
                .createRenderPipelineAsync(desc)
                .catch(() => device.createRenderPipeline(desc))
            : device.createRenderPipeline(desc);
        if (this.#pipeline || this.#initToken !== token || this.#destroyed) {
          return null;
        }
        return p;
      };

      const wantsF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      let hasF16 = wantsF16;
      let pipeline: GPURenderPipeline | null = null;
      if (wantsF16) {
        try {
          pipeline = await compileVariant(true);
        } catch {
          hasF16 = false;
        }
      }
      if (!pipeline && !this.#pipeline && this.#initToken === token && !this.#destroyed) {
        hasF16 = false;
        pipeline = await compileVariant(false);
      }
      if (!pipeline || this.#pipeline || this.#initToken !== token || this.#destroyed) {
        return;
      }

      uniformBuffer = device.createBuffer({
        label: 'canyon-shimmer-uniforms',
        size: CANYON_SHIMMER_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'canyon-shimmer-veils',
        size: CANYON_SHIMMER_STORAGE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });
      if (this.#pipeline || this.#initToken !== token || this.#destroyed) {
        safeDestroy(uniformBuffer);
        safeDestroy(storageBuffer);
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#storageBuffer = storageBuffer;
      this.#usingF16 = hasF16;
      this.#hasUploadedUniforms = false;
      this.#uploadedVeilCount = -1;
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      if (this.#initToken === token && !this.#pipeline) {
        this.destroy();
      }
      throw err;
    } finally {
      this.#compiling = false;
    }
  }

  #compileGpuResourcesSync(device: GPUDevice): boolean {
    if (typeof device.createRenderPipeline !== 'function' || this.#destroyed) return false;
    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      const layout = device.createBindGroupLayout({
        label: 'canyon-shimmer',
        entries: [
          {
            binding: 0,
            visibility: SHADER_STAGE_VERTEX,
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
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const buildSync = (f16: boolean) => {
        const module = device.createShaderModule({
          label: f16 ? 'canyon-shimmer.f16' : 'canyon-shimmer',
          code: f16 ? CANYON_SHIMMER_SHADER_F16_WGSL : CANYON_SHIMMER_SHADER_WGSL,
        });
        return device.createRenderPipeline({
          label: f16 ? 'canyon-shimmer.f16' : 'canyon-shimmer',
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
                    srcFactor: 'one',
                    dstFactor: 'one-minus-src-alpha',
                    operation: 'add',
                  },
                  alpha: {
                    srcFactor: 'zero',
                    dstFactor: 'one',
                    operation: 'add',
                  },
                },
              },
            ],
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'greater-equal',
          },
        });
      };
      const wantsF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      let hasF16 = wantsF16;
      let pipeline: GPURenderPipeline;
      try {
        pipeline = buildSync(hasF16);
      } catch {
        hasF16 = false;
        pipeline = buildSync(false);
      }
      uniformBuffer = device.createBuffer({
        label: 'canyon-shimmer-uniforms',
        size: CANYON_SHIMMER_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'canyon-shimmer-veils',
        size: CANYON_SHIMMER_STORAGE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#storageBuffer = storageBuffer;
      this.#usingF16 = hasF16;
      this.#hasUploadedUniforms = false;
      this.#uploadedVeilCount = -1;
      return true;
    } catch {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      return false;
    }
  }

  #syncUniformBuffer(device: GPUDevice, uniformBuffer: GPUBuffer): number {
    let changed = !this.#hasUploadedUniforms;
    if (!changed) {
      for (let i = 0; i < CANYON_SHIMMER_UNIFORM_FLOATS; i++) {
        if (this.#uniformU32[i] !== this.#uploadedUniformU32[i]) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return 0;
    device.queue.writeBuffer(
      uniformBuffer,
      0,
      this.#scratch.uniforms.buffer,
      this.#scratch.uniforms.byteOffset,
      CANYON_SHIMMER_UNIFORM_BYTES,
    );
    this.#uploadedUniformU32.set(this.#uniformU32);
    this.#hasUploadedUniforms = true;
    return CANYON_SHIMMER_UNIFORM_BYTES;
  }

  #syncInstancesBuffer(device: GPUDevice, storageBuffer: GPUBuffer, veilCount: number): number {
    const floatCount = veilCount * CANYON_SHIMMER_INSTANCE_FLOATS;
    let changed = veilCount !== this.#uploadedVeilCount;
    if (!changed) {
      for (let i = 0; i < floatCount; i++) {
        if (this.#instancesU32[i] !== this.#uploadedInstancesU32[i]) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return 0;
    const byteLen = veilCount * CANYON_SHIMMER_INSTANCE_BYTES;
    device.queue.writeBuffer(
      storageBuffer,
      0,
      this.#scratch.instances.buffer,
      this.#scratch.instances.byteOffset,
      byteLen,
    );
    for (let i = 0; i < floatCount; i++) {
      this.#uploadedInstancesU32[i] = this.#instancesU32[i] ?? 0;
    }
    this.#uploadedVeilCount = veilCount;
    return byteLen;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastVeilCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastProbes = 0;
    this.lastUploadedBytes = 0;

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx?.sharedColorPass;
    const useShared = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const device = this.#device;
    const ring = ctx?.ring ?? this.#ring;
    if (
      this.#destroyed ||
      !device ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!useShared &&
        (!ctx.colorView || !ctx.depthView || typeof ctx.encoder?.beginRenderPass !== 'function'))
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }
    if (!this.#pipeline || !this.#layout || !this.#uniformBuffer || !this.#storageBuffer) {
      if (!this.#active) {
        this.lastSkipReason = 'disabled';
        return;
      }
      const ineligible = this.#ringIneligibleReason(ring);
      if (ineligible !== null) {
        this.lastBiomeMode = this.#override?.biomeMode ?? classifyCanyonShimmerBiome(ring);
        this.lastSkipReason = ineligible;
        return;
      }
      if (!this.#compileGpuResourcesSync(device)) {
        if (!this.#compiling) {
          void this.#compileGpuResources(device, this.#initToken).catch(() => {});
        }
        this.lastSkipReason = 'uninitialized';
        return;
      }
    }
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    if (!pipeline || !layout || !uniformBuffer || !storageBuffer) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const targetW = hifiCtx.targets?.internalWidth;
    const targetH = hifiCtx.targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;

    const timeS = ctx.timeS ?? ctx.view.timeS;
    const qualityHigh = ctx.quality !== 'low';
    const packed = packCanyonShimmerInto(
      ring,
      ctx.view,
      timeS,
      w,
      h,
      this.#active,
      this.#reducedMotion,
      qualityHigh,
      this.#heightSampler,
      this.#override,
      this.#scratch,
      this.#cylinderSources,
    );
    this.lastBiomeMode = packed.biomeMode;
    this.lastCacheHit = packed.cacheHit;
    this.lastProbes = packed.probes;

    if (!packed.active || packed.veilCount <= 0) {
      this.lastSkipReason = packed.reason;
      return;
    }

    this.lastSkipReason = 'active';
    this.lastVeilCount = packed.veilCount;

    let uploadedBytes = 0;
    uploadedBytes += this.#syncUniformBuffer(device, uniformBuffer);
    uploadedBytes += this.#syncInstancesBuffer(device, storageBuffer, packed.veilCount);
    this.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'canyon-shimmer',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuffer } },
          { binding: 2, resource: { buffer: storageBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    if (useShared && shared) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(6, packed.veilCount);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      this.#depthAttachment.view = ctx.depthView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(6, packed.veilCount);
      this.lastDrawCalls = 1;
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#compiling = false;
    safeDestroy(this.#uniformBuffer);
    safeDestroy(this.#storageBuffer);
    this.#uniformBuffer = null;
    this.#storageBuffer = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#hasUploadedUniforms = false;
    this.#uploadedVeilCount = -1;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usingF16 = false;
    this.lastDrawCalls = 0;
    this.lastVeilCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastProbes = 0;
    this.lastUploadedBytes = 0;
  }
}

export function createCanyonShimmerPass(opts: CanyonShimmerPassOptions = {}): CanyonShimmerPass {
  return new CanyonShimmerPass(opts);
}

const factory: RenderPassFactory = () => createCanyonShimmerPass();
export default factory;
