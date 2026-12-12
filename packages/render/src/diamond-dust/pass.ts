// Sunlit Frigid-Air Alpine Diamond-Dust Ice Crystal Sparkle render pass (`?flags=diamond-dust`,
// order 401). Auto-discovered by `packages/render/src/frame/passes.ts`.
// Uses hardware reversed-Z depth testing (`depthCompare: 'greater-equal'`, `depthWriteEnabled:
// false`, never sampling writable depth), coalesces into depth-attached `ctx.sharedColorPass`
// with HiFi-TAA-safe `applySharedColorViewport`, enables `shader-f16` automatically with `f32`
// fallback, allocates zero heap objects in `encode()`, excludes warm lowlands, ocean, high
// altitudes (> 180 m AGL), and O'Neill Option B window strips (`bands >= 2`), and fast-skips
// airless, wrecked, or night frames with 0 GPU work.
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
import diamondDustBodyWgsl from './diamond-dust.wgsl?raw';
import {
  createDiamondDustScratch,
  DIAMOND_DUST_FLAG,
  DIAMOND_DUST_INSTANCE_BYTES,
  DIAMOND_DUST_INSTANCE_FLOATS,
  DIAMOND_DUST_PASS_ORDER,
  DIAMOND_DUST_STORAGE_BYTES,
  DIAMOND_DUST_STORAGE_FLOATS,
  DIAMOND_DUST_UNIFORM_BYTES,
  DIAMOND_DUST_UNIFORM_FLOATS,
  type DiamondDustDebugOverride,
  type DiamondDustHeightSampler,
  type DiamondDustSkipReason,
  packDiamondDustInto,
} from './placement.ts';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const DD_F32_ALIASES = [
  'alias ddf16 = f32;',
  'alias ddvec2 = vec2<f32>;',
  'alias ddvec3 = vec3<f32>;',
  'alias ddvec4 = vec4<f32>;',
].join('\n');

const DD_F16_ALIASES = [
  'enable f16;',
  'alias ddf16 = f16;',
  'alias ddvec2 = vec2<f16>;',
  'alias ddvec3 = vec3<f16>;',
  'alias ddvec4 = vec4<f16>;',
].join('\n');

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

/** Composes WGSL for `DiamondDustPass`, enabling `shader-f16` packed varyings when supported. */
export function buildDiamondDustShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? DD_F16_ALIASES : DD_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    diamondDustBodyWgsl,
  );
}

export const flag = DIAMOND_DUST_FLAG;
export { DIAMOND_DUST_PASS_ORDER };
export const DIAMOND_DUST_SHADER_WGSL = buildDiamondDustShaderWgsl(false);
export const DIAMOND_DUST_SHADER_F16_WGSL = buildDiamondDustShaderWgsl(true);

export interface DiamondDustPassOptions {
  readonly reducedMotion?: boolean;
  readonly heightSampler?: DiamondDustHeightSampler;
}

export class DiamondDustPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'diamond-dust';
  readonly order = DIAMOND_DUST_PASS_ORDER;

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
  #heightSampler: DiamondDustHeightSampler;
  #override: DiamondDustDebugOverride | null = null;

  readonly #scratch = createDiamondDustScratch();
  readonly #uniformU32: Uint32Array;
  readonly #instanceU32: Uint32Array;
  readonly #lastUniformU32 = new Uint32Array(DIAMOND_DUST_UNIFORM_FLOATS);
  readonly #lastInstanceU32 = new Uint32Array(DIAMOND_DUST_STORAGE_FLOATS);
  #hasUploadedUniforms = false;
  #lastUploadedInstanceCount = -1;
  readonly #packResult = {
    skip: true,
    reason: 'uninitialized' as DiamondDustSkipReason,
    crystalCount: 0,
    strength: 0,
    snowlineM: 0,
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
  lastCrystalCount = 0;
  lastCoalesced = false;
  lastCacheHit = false;
  lastProbes = 0;
  lastStrength = 0;
  lastSkipReason: DiamondDustSkipReason = 'uninitialized';
  /** Bytes uploaded via `queue.writeBuffer` on the last frame (`0` when steady-state deduplicated). */
  lastUploadedBytes = 0;

  constructor(opts: DiamondDustPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#heightSampler = opts.heightSampler ?? syntheticHeightAt;
    this.#uniformU32 = new Uint32Array(
      this.#scratch.uniforms.buffer,
      this.#scratch.uniforms.byteOffset,
      DIAMOND_DUST_UNIFORM_FLOATS,
    );
    this.#instanceU32 = new Uint32Array(
      this.#scratch.instances.buffer,
      this.#scratch.instances.byteOffset,
      DIAMOND_DUST_STORAGE_FLOATS,
    );
    this.#passDesc = {
      label: 'diamond-dust',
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

  setHeightSampler(sampler: DiamondDustHeightSampler | null | undefined): void {
    this.#heightSampler = sampler ?? syntheticHeightAt;
    this.#scratch.hasCache = false;
  }

  setDebugOverride(override: DiamondDustDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    ++this.#initToken;
    this.#ring = ring && typeof ring === 'object' ? ring : null;
    this.#scratch.hasCache = false;
    if (!this.#ring) return;
    this.#device = device;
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
        label: 'diamond-dust',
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

      const compilePipeline = async (useF16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: useF16 ? 'diamond-dust-f16' : 'diamond-dust-f32',
          code: useF16 ? DIAMOND_DUST_SHADER_F16_WGSL : DIAMOND_DUST_SHADER_WGSL,
        });
        const pipelineDesc: GPURenderPipelineDescriptor = {
          label: 'diamond-dust',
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

      let usedF16 = wantsF16;
      let pipeline: GPURenderPipeline;
      try {
        pipeline = await compilePipeline(wantsF16);
      } catch (err) {
        if (!wantsF16 || isStale()) throw err;
        usedF16 = false;
        pipeline = await compilePipeline(false);
      }

      if (isStale()) return;

      uniformBuffer = device.createBuffer({
        label: 'diamond-dust-uniforms',
        size: DIAMOND_DUST_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'diamond-dust-instances',
        size: DIAMOND_DUST_STORAGE_BYTES,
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
      this.#usedF16 = usedF16;
      this.#hasUploadedUniforms = false;
      this.#lastUploadedInstanceCount = -1;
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
        label: 'diamond-dust',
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
      const buildSync = (useF16: boolean) => {
        const module = device.createShaderModule({
          label: useF16 ? 'diamond-dust-f16' : 'diamond-dust-f32',
          code: useF16 ? DIAMOND_DUST_SHADER_F16_WGSL : DIAMOND_DUST_SHADER_WGSL,
        });
        return device.createRenderPipeline({
          label: 'diamond-dust',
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
      let usedF16 = Boolean(device.features?.has?.('shader-f16'));
      let pipeline: GPURenderPipeline;
      try {
        pipeline = buildSync(usedF16);
      } catch {
        if (!usedF16) return false;
        usedF16 = false;
        pipeline = buildSync(false);
      }
      uniformBuffer = device.createBuffer({
        label: 'diamond-dust-uniforms',
        size: DIAMOND_DUST_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'diamond-dust-instances',
        size: DIAMOND_DUST_STORAGE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#storageBuffer = storageBuffer;
      this.#usedF16 = usedF16;
      this.#hasUploadedUniforms = false;
      this.#lastUploadedInstanceCount = -1;
      return true;
    } catch {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      return false;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring && typeof ring === 'object' ? ring : null;
    this.#scratch.hasCache = false;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastCrystalCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastProbes = 0;
    this.lastStrength = 0;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const ring = ctx?.ring ?? this.#ring;
    const hifiCtx = ctx as HifiFrameContext | undefined;
    const shared = hifiCtx?.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const hasStandalone = Boolean(
      ctx?.colorView &&
        ctx.depthView &&
        ctx.encoder &&
        typeof ctx.encoder.beginRenderPass === 'function',
    );
    if (!device || !ring || !ctx?.view || !ctx.frameUniforms || (!canCoalesce && !hasStandalone)) {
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

    const timeS = ctx.timeS ?? ctx.view.timeS;
    const packed = packDiamondDustInto(
      this.#scratch,
      ring,
      ctx.view,
      timeS,
      this.#reducedMotion,
      this.#heightSampler,
      this.#override,
      this.#packResult,
      this.#cylinderSources,
    );
    this.lastCacheHit = packed.cacheHit;
    this.lastProbes = packed.probes;

    if (packed.skip || packed.crystalCount <= 0) {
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

    let uniformsChanged = !this.#hasUploadedUniforms;
    if (!uniformsChanged) {
      for (let i = 0; i < DIAMOND_DUST_UNIFORM_FLOATS; i++) {
        if (this.#uniformU32[i] !== this.#lastUniformU32[i]) {
          uniformsChanged = true;
          break;
        }
      }
    }
    if (uniformsChanged) {
      device.queue.writeBuffer(
        uniformBuffer,
        0,
        this.#scratch.uniforms.buffer,
        this.#scratch.uniforms.byteOffset,
        DIAMOND_DUST_UNIFORM_BYTES,
      );
      this.#lastUniformU32.set(this.#uniformU32);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes += DIAMOND_DUST_UNIFORM_BYTES;
    }

    const instFloatCount = packed.crystalCount * DIAMOND_DUST_INSTANCE_FLOATS;
    let instancesChanged = this.#lastUploadedInstanceCount !== packed.crystalCount;
    if (!instancesChanged) {
      for (let i = 0; i < instFloatCount; i++) {
        if (this.#instanceU32[i] !== this.#lastInstanceU32[i]) {
          instancesChanged = true;
          break;
        }
      }
    }
    if (instancesChanged) {
      const instBytes = packed.crystalCount * DIAMOND_DUST_INSTANCE_BYTES;
      device.queue.writeBuffer(
        storageBuffer,
        0,
        this.#scratch.instances.buffer,
        this.#scratch.instances.byteOffset,
        instBytes,
      );
      for (let i = 0; i < instFloatCount; i++) {
        this.#lastInstanceU32[i] = this.#instanceU32[i] as number;
      }
      this.#lastUploadedInstanceCount = packed.crystalCount;
      this.lastUploadedBytes += instBytes;
    }

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'diamond-dust',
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
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(6, packed.crystalCount);
      this.lastDrawCalls = 1;
      this.lastCrystalCount = packed.crystalCount;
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
      rp.draw(6, packed.crystalCount);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#color.view = undefined as unknown as GPUTextureView;
        this.#depth.view = undefined as unknown as GPUTextureView;
      }
    }

    this.lastDrawCalls = 1;
    this.lastCrystalCount = packed.crystalCount;
    this.lastStrength = packed.strength;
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
    this.#hasUploadedUniforms = false;
    this.#lastUploadedInstanceCount = -1;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usedF16 = false;
    this.#scratch.hasCache = false;
    this.lastDrawCalls = 0;
    this.lastCrystalCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastProbes = 0;
    this.lastStrength = 0;
    this.lastSkipReason = 'uninitialized';
    this.lastUploadedBytes = 0;
    safeDestroy(uniformBuffer);
    safeDestroy(storageBuffer);
  }
}

const createDiamondDustPass: RenderPassFactory = () => new DiamondDustPass();
export default createDiamondDustPass;
