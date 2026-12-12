// High-Altitude Ocean Sun-Glitter Sparkle Road render pass (`?flags=sun-glitter`, order 289).
// Auto-discovered by `packages/render/src/frame/passes.ts`.
// Uses hardware reversed-Z depth testing (`depthCompare: 'greater-equal'`, `depthWriteEnabled:
// false`, never sampling writable depth), coalesces into depth-attached `ctx.sharedColorPass`
// with HiFi-TAA-safe `applySharedColorViewport`, enables `shader-f16` automatically with `f32`
// fallback, allocates zero heap objects in `encode()`, excludes dry land & O'Neill Option B
// window strips (`bands >= 2`), and fast-skips night, airless, wrecked, dry-world,
// away-from-sun, or no-ocean frames with 0 GPU work.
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
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import {
  createSunGlitterScratch,
  packSunGlitterInto,
  SUN_GLITTER_FLAG,
  SUN_GLITTER_INSTANCE_BYTES,
  SUN_GLITTER_INSTANCE_FLOATS,
  SUN_GLITTER_MIN_AIR_DENSITY,
  SUN_GLITTER_MIN_OCEAN_FRAC,
  SUN_GLITTER_PASS_ORDER,
  SUN_GLITTER_STORAGE_BYTES,
  SUN_GLITTER_STORAGE_FLOATS,
  SUN_GLITTER_UNIFORM_BYTES,
  SUN_GLITTER_UNIFORM_FLOATS,
  type SunGlitterDebugOverride,
  type SunGlitterHeightSampler,
  type SunGlitterSkipReason,
} from './placement.ts';
import sunGlitterBodyWgsl from './sun-glitter.wgsl?raw';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const SG_F32_ALIASES = [
  'alias sgf16 = f32;',
  'alias sgvec2 = vec2<f32>;',
  'alias sgvec3 = vec3<f32>;',
  'alias sgvec4 = vec4<f32>;',
].join('\n');

const SG_F16_ALIASES = [
  'enable f16;',
  'alias sgf16 = f16;',
  'alias sgvec2 = vec2<f16>;',
  'alias sgvec3 = vec3<f16>;',
  'alias sgvec4 = vec4<f16>;',
].join('\n');

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

/** Composes WGSL for `SunGlitterPass`, enabling `shader-f16` packed varyings when supported. */
export function buildSunGlitterShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? SG_F16_ALIASES : SG_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    sunGlitterBodyWgsl,
  );
}

export const flag = SUN_GLITTER_FLAG;
export { SUN_GLITTER_PASS_ORDER };
export const SUN_GLITTER_SHADER_WGSL = buildSunGlitterShaderWgsl(false);
export const SUN_GLITTER_SHADER_F16_WGSL = buildSunGlitterShaderWgsl(true);

export interface SunGlitterPassOptions {
  readonly reducedMotion?: boolean;
  readonly heightSampler?: SunGlitterHeightSampler;
}

export class SunGlitterPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'sun-glitter';
  readonly order = SUN_GLITTER_PASS_ORDER;

  #initToken = 0;
  #destroyed = false;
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
  #compiling = false;
  #heightSampler: SunGlitterHeightSampler;
  #override: SunGlitterDebugOverride | null = null;

  readonly #scratch = createSunGlitterScratch();
  readonly #uniformU32 = new Uint32Array(this.#scratch.uniforms.buffer);
  readonly #uploadedUniformU32 = new Uint32Array(SUN_GLITTER_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #instancesU32 = new Uint32Array(this.#scratch.instances.buffer);
  readonly #uploadedInstancesU32 = new Uint32Array(SUN_GLITTER_STORAGE_FLOATS);
  #uploadedPatchCount = -1;
  readonly #packResult = {
    skip: true,
    reason: 'uninitialized' as SunGlitterSkipReason,
    patchCount: 0,
    strength: 0,
    sunElevRad: 0,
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
  lastPatchCount = 0;
  lastCoalesced = false;
  lastCacheHit = false;
  lastProbes = 0;
  lastStrength = 0;
  lastUploadedBytes = 0;
  lastSkipReason: SunGlitterSkipReason = 'uninitialized';

  constructor(opts: SunGlitterPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#heightSampler = opts.heightSampler ?? syntheticHeightRaw;
    this.#passDesc = {
      label: 'sun-glitter',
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

  setHeightSampler(sampler: SunGlitterHeightSampler | null | undefined): void {
    this.#heightSampler = sampler ?? syntheticHeightRaw;
    this.#scratch.hasCache = false;
  }

  setDebugOverride(override: SunGlitterDebugOverride | null): void {
    this.#override = override;
  }

  #ringIneligibleReason(ring: Readonly<RingSpec> | null): SunGlitterSkipReason | null {
    if (!ring || typeof ring !== 'object') return 'uninitialized';
    if (typeof ring.condition === 'string' && ring.condition.trim().toLowerCase() === 'wrecked') {
      return 'wrecked';
    }
    const density = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
    if (density <= SUN_GLITTER_MIN_AIR_DENSITY) return 'vacuum';
    const ocean = Number.isFinite(ring.oceanFraction) ? ring.oceanFraction : 0;
    if (ocean <= SUN_GLITTER_MIN_OCEAN_FRAC) return 'dry-world';
    return null;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#device = device;
    this.#ring = ring;
    this.#scratch.hasCache = false;
    // Dry / vacuum / wrecked rings never render ocean sun-glitter — skip eager boot-time GPU compile (#5009).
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
        label: 'sun-glitter',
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

      const compileVariant = async (f16: boolean): Promise<GPURenderPipeline | null> => {
        const module = device.createShaderModule({
          label: f16 ? 'sun-glitter-f16' : 'sun-glitter-f32',
          code: f16 ? SUN_GLITTER_SHADER_F16_WGSL : SUN_GLITTER_SHADER_WGSL,
        });
        const desc: GPURenderPipelineDescriptor = {
          label: f16 ? 'sun-glitter-f16' : 'sun-glitter-f32',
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
        const pipe =
          typeof device.createRenderPipelineAsync === 'function'
            ? await device
                .createRenderPipelineAsync(desc)
                .catch(() => device.createRenderPipeline(desc))
            : device.createRenderPipeline(desc);
        if (this.#pipeline || this.#initToken !== token || this.#destroyed) return null;
        return pipe;
      };

      const wantsF16 = Boolean(device.features?.has?.('shader-f16'));
      let useF16 = wantsF16;
      let pipeline: GPURenderPipeline | null = null;
      if (wantsF16) {
        try {
          pipeline = await compileVariant(true);
        } catch {
          useF16 = false;
        }
      }
      if (!pipeline && !this.#pipeline && this.#initToken === token && !this.#destroyed) {
        useF16 = false;
        pipeline = await compileVariant(false);
      }

      if (!pipeline || this.#pipeline || this.#initToken !== token || this.#destroyed) return;

      uniformBuffer = device.createBuffer({
        label: 'sun-glitter-uniforms',
        size: SUN_GLITTER_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'sun-glitter-instances',
        size: SUN_GLITTER_STORAGE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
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
      this.#usedF16 = useF16;
      this.#hasUploadedUniforms = false;
      this.#uploadedPatchCount = -1;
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
        label: 'sun-glitter',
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
      const buildSync = (f16: boolean) => {
        const module = device.createShaderModule({
          label: f16 ? 'sun-glitter-f16' : 'sun-glitter-f32',
          code: f16 ? SUN_GLITTER_SHADER_F16_WGSL : SUN_GLITTER_SHADER_WGSL,
        });
        return device.createRenderPipeline({
          label: f16 ? 'sun-glitter-f16' : 'sun-glitter-f32',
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
      const wantsF16 = Boolean(device.features?.has?.('shader-f16'));
      let useF16 = wantsF16;
      let pipeline: GPURenderPipeline;
      try {
        pipeline = buildSync(useF16);
      } catch {
        useF16 = false;
        pipeline = buildSync(false);
      }
      uniformBuffer = device.createBuffer({
        label: 'sun-glitter-uniforms',
        size: SUN_GLITTER_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'sun-glitter-instances',
        size: SUN_GLITTER_STORAGE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#storageBuffer = storageBuffer;
      this.#usedF16 = useF16;
      this.#hasUploadedUniforms = false;
      this.#uploadedPatchCount = -1;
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
    if (
      this.#device &&
      !this.#destroyed &&
      !this.#pipeline &&
      !this.#compiling &&
      this.#ringIneligibleReason(ring) === null
    ) {
      void this.#compileGpuResources(this.#device, this.#initToken).catch(() => {});
    }
  }

  #syncUniformBuffer(device: GPUDevice, uniformBuffer: GPUBuffer): number {
    let changed = !this.#hasUploadedUniforms;
    if (!changed) {
      for (let i = 0; i < SUN_GLITTER_UNIFORM_FLOATS; i++) {
        if (this.#uniformU32[i] !== this.#uploadedUniformU32[i]) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return 0;
    device.queue.writeBuffer(uniformBuffer, 0, this.#scratch.uniforms);
    this.#uploadedUniformU32.set(this.#uniformU32);
    this.#hasUploadedUniforms = true;
    return SUN_GLITTER_UNIFORM_BYTES;
  }

  #syncInstancesBuffer(device: GPUDevice, storageBuffer: GPUBuffer, patchCount: number): number {
    const floatCount = patchCount * SUN_GLITTER_INSTANCE_FLOATS;
    let changed = patchCount !== this.#uploadedPatchCount;
    if (!changed) {
      for (let i = 0; i < floatCount; i++) {
        if (this.#instancesU32[i] !== this.#uploadedInstancesU32[i]) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return 0;
    const instBytes = patchCount * SUN_GLITTER_INSTANCE_BYTES;
    device.queue.writeBuffer(storageBuffer, 0, this.#scratch.instances.buffer, 0, instBytes);
    for (let i = 0; i < floatCount; i++) {
      this.#uploadedInstancesU32[i] = this.#instancesU32[i] ?? 0;
    }
    this.#uploadedPatchCount = patchCount;
    return instBytes;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastPatchCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastProbes = 0;
    this.lastStrength = 0;
    this.lastUploadedBytes = 0;

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    const useShared = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const device = this.#device;
    const ring = this.#ring;
    if (
      this.#destroyed ||
      !device ||
      !ring ||
      !ctx?.view ||
      !ctx.depthView ||
      !ctx.frameUniforms ||
      (!useShared && (!ctx.colorView || typeof ctx.encoder?.beginRenderPass !== 'function'))
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    if (!this.#active) {
      this.lastSkipReason = 'inactive';
      return;
    }

    if (!this.#pipeline || !this.#layout || !this.#uniformBuffer || !this.#storageBuffer) {
      const ineligible = this.#ringIneligibleReason(ring);
      if (ineligible !== null) {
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

    const targets = hifiCtx.targets;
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

    const packed = packSunGlitterInto(
      this.#scratch,
      ring,
      ctx.view,
      w,
      h,
      ctx.timeS,
      this.#reducedMotion,
      this.#heightSampler,
      this.#override,
      this.#packResult,
      this.#cylinderSources,
    );
    this.lastCacheHit = packed.cacheHit;
    this.lastProbes = packed.probes;

    if (packed.skip || packed.patchCount <= 0) {
      this.lastSkipReason = packed.reason;
      return;
    }

    let uploadedBytes = 0;
    uploadedBytes += this.#syncUniformBuffer(device, uniformBuffer);
    uploadedBytes += this.#syncInstancesBuffer(device, storageBuffer, packed.patchCount);
    this.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'sun-glitter',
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
      shared.encoder.draw(6, packed.patchCount);
      this.lastDrawCalls = 1;
      this.lastPatchCount = packed.patchCount;
      this.lastCoalesced = true;
      this.lastStrength = packed.strength;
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
      rp.draw(6, packed.patchCount);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#color.view = undefined as unknown as GPUTextureView;
        this.#depth.view = undefined as unknown as GPUTextureView;
      }
    }

    this.lastDrawCalls = 1;
    this.lastPatchCount = packed.patchCount;
    this.lastStrength = packed.strength;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    this.#initToken++;
    this.#destroyed = true;
    this.#compiling = false;
    this.#uniformBuffer = null;
    this.#storageBuffer = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#hasUploadedUniforms = false;
    this.#uploadedPatchCount = -1;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usedF16 = false;
    this.#scratch.hasCache = false;
    this.lastDrawCalls = 0;
    this.lastPatchCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastProbes = 0;
    this.lastStrength = 0;
    this.lastUploadedBytes = 0;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(uniformBuffer);
    safeDestroy(storageBuffer);
  }
}

const createSunGlitterPass: RenderPassFactory = () => new SunGlitterPass();
export default createSunGlitterPass;
