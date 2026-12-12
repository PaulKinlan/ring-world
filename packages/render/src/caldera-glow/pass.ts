// Auto-discovered Volcanic Caldera Magma-Fissure & Vent Glow pass (`?flags=caldera-glow`,
// order 392 = PASS_ORDER.clouds + 82). Uses hardware reversed-Z depth testing
// (`depthCompare: 'greater-equal'`, `depthWriteEnabled: false`, never sampling writable depth),
// coalesces into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe `applySharedColorViewport`,
// enables `shader-f16` automatically with `f32` fallback, allocates zero heap objects in `encode()`,
// enforces strict generator/high-noon/wrecked/O'Neill-Option-B skips, and freezes 0-byte under
// `reducedMotion`.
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
import calderaGlowBodyWgsl from './caldera-glow.wgsl?raw';
import {
  CALDERA_GLOW_FLAG,
  CALDERA_GLOW_INSTANCE_BYTES,
  CALDERA_GLOW_INSTANCE_FLOATS,
  CALDERA_GLOW_PASS_ORDER,
  CALDERA_GLOW_STORAGE_BYTES,
  CALDERA_GLOW_STORAGE_FLOATS,
  CALDERA_GLOW_UNIFORM_BYTES,
  CALDERA_GLOW_UNIFORM_FLOATS,
  type CalderaGlowBiomeMode,
  type CalderaGlowDebugOverride,
  type CalderaGlowHeightSampler,
  type CalderaGlowSkipReason,
  classifyCalderaGlowBiome,
  createCalderaGlowScratch,
  packCalderaGlowInto,
} from './placement.ts';

// Numeric WebGPU bitflags so Node unit tests run cleanly without WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;
const BUFFER_USAGE_STORAGE = 0x80;

const CG_F32_ALIASES = [
  'alias cgf16 = f32;',
  'alias cgvec2 = vec2<f32>;',
  'alias cgvec3 = vec3<f32>;',
  'alias cgvec4 = vec4<f32>;',
].join('\n');

const CG_F16_ALIASES = [
  'enable f16;',
  'alias cgf16 = f16;',
  'alias cgvec2 = vec2<f16>;',
  'alias cgvec3 = vec3<f16>;',
  'alias cgvec4 = vec4<f16>;',
].join('\n');

/** Feature flag gating this pass (`?flags=caldera-glow`). */
export const flag = CALDERA_GLOW_FLAG;
export { CALDERA_GLOW_PASS_ORDER };

/** Builds `CalderaGlowPass` WGSL source with optional `shader-f16` precision aliases. */
export function buildCalderaGlowShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? CG_F16_ALIASES : CG_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    calderaGlowBodyWgsl,
  );
}

/** Composed `f32` WGSL source for `CalderaGlowPass`. */
export const CALDERA_GLOW_SHADER_WGSL = buildCalderaGlowShaderWgsl(false);

/** Composed `shader-f16` WGSL source for `CalderaGlowPass`. */
export const CALDERA_GLOW_SHADER_F16_WGSL = buildCalderaGlowShaderWgsl(true);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore device-lost / double-destroy teardown errors.
  }
}

export interface CalderaGlowPassOptions {
  readonly reducedMotion?: boolean;
  readonly active?: boolean;
  readonly heightSampler?: CalderaGlowHeightSampler;
}

export class CalderaGlowPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'caldera-glow';
  readonly order = CALDERA_GLOW_PASS_ORDER;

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
  #heightSampler: CalderaGlowHeightSampler;
  #override: CalderaGlowDebugOverride | null = null;

  // Pre-allocated CPU scratch & pass descriptors (zero per-frame allocations).
  readonly #scratch = createCalderaGlowScratch();
  readonly #uniformU32 = new Uint32Array(
    this.#scratch.uniforms.buffer,
    this.#scratch.uniforms.byteOffset,
    CALDERA_GLOW_UNIFORM_FLOATS,
  );
  readonly #lastUniformU32 = new Uint32Array(CALDERA_GLOW_UNIFORM_FLOATS);
  readonly #instanceU32 = new Uint32Array(
    this.#scratch.instances.buffer,
    this.#scratch.instances.byteOffset,
    CALDERA_GLOW_STORAGE_FLOATS,
  );
  readonly #lastInstanceU32 = new Uint32Array(CALDERA_GLOW_STORAGE_FLOATS);
  #hasUploadedUniforms = false;
  #lastUploadedVentCount = -1;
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
  /** Last frame's visible volcanic vent count. */
  lastVentCount = 0;
  /** Last frame's skip/active reason. */
  lastSkipReason: CalderaGlowSkipReason = 'uninitialized';
  /** Last resolved generator biome mode. */
  lastBiomeMode: CalderaGlowBiomeMode = 'non-volcanic';
  /** True when the last active draw coalesced into `ctx.sharedColorPass`. */
  lastCoalesced = false;
  /** True when the last active frame reused the warm 0-probe vent cache. */
  lastCacheHit = false;
  /** Number of terrain height probes executed on the last frame (`0` on warm cache hit). */
  lastProbes = 0;
  /** Bytes uploaded via `writeBuffer` on the last frame (`0` on skip or steady-state dedup). */
  lastUploadedBytes = 0;

  constructor(opts: CalderaGlowPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#active = opts.active !== false;
    this.#heightSampler = opts.heightSampler ?? syntheticHeightAt;
    this.#passDesc = {
      label: 'caldera-glow',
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

  setHeightSampler(sampler: CalderaGlowHeightSampler | null): void {
    this.#heightSampler = sampler ?? syntheticHeightAt;
  }

  #isRingEligible(ring: Readonly<RingSpec> | null): boolean {
    if (!ring || typeof ring !== 'object') return false;
    const rec = ring as Readonly<RingSpec> & {
      readonly condition?: unknown;
      readonly wrecked?: unknown;
    };
    const wrecked =
      (typeof rec.condition === 'string' && rec.condition.trim().toLowerCase() === 'wrecked') ||
      rec.wrecked === true;
    if (wrecked) return false;
    const mode = this.#override?.biomeMode ?? classifyCalderaGlowBiome(ring);
    return mode !== 'non-volcanic';
  }

  setDebugOverride(override: CalderaGlowDebugOverride | null): void {
    this.#override = override;
    if (
      this.#device &&
      !this.#destroyed &&
      !this.#pipeline &&
      !this.#compiling &&
      this.#isRingEligible(this.#ring)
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
      this.#isRingEligible(this.#ring)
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
    // Non-volcanic / wrecked rings never render magma vents — skip eager boot-time GPU compile (#5009).
    if (!this.#isRingEligible(ring)) return;
    await this.#compileGpuResources(device, token);
  }

  async #compileGpuResources(device: GPUDevice, token: number): Promise<void> {
    if (this.#compiling || this.#pipeline || this.#initToken !== token || this.#destroyed) return;
    this.#compiling = true;
    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      const wantsF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const layout = device.createBindGroupLayout({
        label: 'caldera-glow',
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
      const createPipe = async (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> => {
        if (typeof device.createRenderPipelineAsync === 'function') {
          try {
            return await device.createRenderPipelineAsync(desc);
          } catch (asyncErr) {
            if (this.#initToken !== token || this.#destroyed) throw asyncErr;
            if (typeof device.createRenderPipeline === 'function') {
              return device.createRenderPipeline(desc);
            }
            throw asyncErr;
          }
        }
        return device.createRenderPipeline(desc);
      };
      const buildPipeline = async (enableF16: boolean): Promise<GPURenderPipeline | null> => {
        const code = enableF16 ? CALDERA_GLOW_SHADER_F16_WGSL : CALDERA_GLOW_SHADER_WGSL;
        const module = device.createShaderModule({
          label: enableF16 ? 'caldera-glow.f16' : 'caldera-glow',
          code,
        });
        const desc: GPURenderPipelineDescriptor = {
          label: 'caldera-glow',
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
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'greater-equal',
          },
        };
        const built = await createPipe(desc);
        if (this.#pipeline || this.#initToken !== token || this.#destroyed) {
          return null;
        }
        return built;
      };

      let hasF16 = wantsF16;
      let pipeline: GPURenderPipeline | null;
      try {
        pipeline = await buildPipeline(hasF16);
      } catch (err) {
        if (this.#pipeline || !hasF16 || this.#initToken !== token || this.#destroyed) throw err;
        hasF16 = false;
        pipeline = await buildPipeline(false);
      }
      if (!pipeline || this.#pipeline || this.#initToken !== token || this.#destroyed) {
        return;
      }

      uniformBuffer = device.createBuffer({
        label: 'caldera-glow-uniforms',
        size: CALDERA_GLOW_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'caldera-glow-vents',
        size: CALDERA_GLOW_STORAGE_BYTES,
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
      this.#hasUploadedUniforms = false;
      this.#lastUploadedVentCount = -1;
      this.lastUploadedBytes = 0;
      this.#usingF16 = hasF16;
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
      const wantsF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const layout = device.createBindGroupLayout({
        label: 'caldera-glow',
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
      const buildSync = (enableF16: boolean) => {
        const module = device.createShaderModule({
          label: enableF16 ? 'caldera-glow.f16' : 'caldera-glow',
          code: enableF16 ? CALDERA_GLOW_SHADER_F16_WGSL : CALDERA_GLOW_SHADER_WGSL,
        });
        return device.createRenderPipeline({
          label: 'caldera-glow',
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
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'greater-equal',
          },
        });
      };
      let hasF16 = wantsF16;
      let pipeline: GPURenderPipeline;
      try {
        pipeline = buildSync(hasF16);
      } catch {
        hasF16 = false;
        pipeline = buildSync(false);
      }
      uniformBuffer = device.createBuffer({
        label: 'caldera-glow-uniforms',
        size: CALDERA_GLOW_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'caldera-glow-vents',
        size: CALDERA_GLOW_STORAGE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#storageBuffer = storageBuffer;
      this.#hasUploadedUniforms = false;
      this.#lastUploadedVentCount = -1;
      this.#usingF16 = hasF16;
      return true;
    } catch {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      return false;
    }
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastVentCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastProbes = 0;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const ring = ctx?.ring ?? this.#ring;
    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx?.sharedColorPass;
    const isCoalesced = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    if (
      this.#destroyed ||
      !device ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!isCoalesced &&
        (!ctx.colorView || !ctx.depthView || typeof ctx.encoder?.beginRenderPass !== 'function'))
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }
    if (!this.#pipeline || !this.#uniformBuffer || !this.#storageBuffer || !this.#layout) {
      if (!this.#active) {
        this.lastSkipReason = 'disabled';
        return;
      }
      if (!this.#isRingEligible(ring)) {
        const rec = ring as Readonly<RingSpec> & {
          readonly condition?: unknown;
          readonly wrecked?: unknown;
        };
        const wrecked =
          (typeof rec.condition === 'string' && rec.condition.trim().toLowerCase() === 'wrecked') ||
          rec.wrecked === true;
        this.lastBiomeMode = this.#override?.biomeMode ?? classifyCalderaGlowBiome(ring);
        this.lastSkipReason = wrecked ? 'wrecked' : 'non-volcanic';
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
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    if (!pipeline || !uniformBuffer || !storageBuffer || !this.#layout) {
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
    const packed = packCalderaGlowInto(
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

    if (!packed.active || packed.ventCount <= 0) {
      this.lastSkipReason = packed.reason;
      return;
    }

    this.lastSkipReason = 'active';
    this.lastVentCount = packed.ventCount;

    let uploaded = 0;
    let uniformDirty = !this.#hasUploadedUniforms;
    if (!uniformDirty) {
      for (let i = 0; i < CALDERA_GLOW_UNIFORM_FLOATS; i++) {
        if (this.#uniformU32[i] !== this.#lastUniformU32[i]) {
          uniformDirty = true;
          break;
        }
      }
    }
    if (uniformDirty) {
      device.queue.writeBuffer(
        uniformBuffer,
        0,
        this.#scratch.uniforms.buffer,
        this.#scratch.uniforms.byteOffset,
        CALDERA_GLOW_UNIFORM_BYTES,
      );
      this.#lastUniformU32.set(this.#uniformU32);
      this.#hasUploadedUniforms = true;
      uploaded += CALDERA_GLOW_UNIFORM_BYTES;
    }

    const activeFloats = packed.ventCount * CALDERA_GLOW_INSTANCE_FLOATS;
    let storageDirty = this.#lastUploadedVentCount !== packed.ventCount;
    if (!storageDirty) {
      for (let i = 0; i < activeFloats; i++) {
        if (this.#instanceU32[i] !== this.#lastInstanceU32[i]) {
          storageDirty = true;
          break;
        }
      }
    }
    if (storageDirty) {
      const storageBytes = packed.ventCount * CALDERA_GLOW_INSTANCE_BYTES;
      device.queue.writeBuffer(
        storageBuffer,
        0,
        this.#scratch.instances.buffer,
        this.#scratch.instances.byteOffset,
        storageBytes,
      );
      for (let i = 0; i < activeFloats; i++) {
        this.#lastInstanceU32[i] = this.#instanceU32[i] ?? 0;
      }
      this.#lastUploadedVentCount = packed.ventCount;
      uploaded += storageBytes;
    }
    this.lastUploadedBytes = uploaded;

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      if (!this.#layout) {
        return;
      }
      this.#bindGroup = device.createBindGroup({
        label: 'caldera-glow',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuffer } },
          { binding: 2, resource: { buffer: storageBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    if (isCoalesced && shared) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(6, packed.ventCount);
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
      rp.draw(6, packed.ventCount);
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
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usingF16 = false;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedVentCount = -1;
    this.lastUploadedBytes = 0;
  }
}

export function createCalderaGlowPass(opts: CalderaGlowPassOptions = {}): CalderaGlowPass {
  return new CalderaGlowPass(opts);
}

const factory: RenderPassFactory = () => createCalderaGlowPass();
export default factory;
