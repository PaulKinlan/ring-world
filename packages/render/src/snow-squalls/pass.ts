// Auto-discovered Alpine & Glacial Wind-Sheared Snowfall Squall Curtains pass (`?flags=snow-squalls`,
// order 395 = PASS_ORDER.clouds + 85). Uses hardware reversed-Z depth testing
// (`depthCompare: 'greater-equal'`, `depthWriteEnabled: false`, never sampling writable depth),
// coalesces into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe `applySharedColorViewport`,
// enables `shader-f16` automatically with `f32` fallback, allocates zero heap objects in `encode()`,
// enforces strict generator/vacuum/wrecked/O'Neill-Option-B skips, and freezes 0-byte under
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
import {
  createSnowSquallsScratch,
  packSnowSquallsInto,
  SNOW_SQUALLS_FLAG,
  SNOW_SQUALLS_INSTANCE_BYTES,
  SNOW_SQUALLS_INSTANCE_FLOATS,
  SNOW_SQUALLS_PASS_ORDER,
  SNOW_SQUALLS_STORAGE_BYTES,
  SNOW_SQUALLS_STORAGE_FLOATS,
  SNOW_SQUALLS_UNIFORM_BYTES,
  SNOW_SQUALLS_UNIFORM_FLOATS,
  type SnowSquallsBiomeMode,
  type SnowSquallsDebugOverride,
  type SnowSquallsHeightSampler,
  type SnowSquallsSkipReason,
} from './placement.ts';
import snowSquallsBodyWgsl from './snow-squalls.wgsl?raw';

// Numeric WebGPU bitflags so Node unit tests run cleanly without WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;
const BUFFER_USAGE_STORAGE = 0x80;

const SQ_F32_ALIASES = [
  'alias sqf16 = f32;',
  'alias sqvec2 = vec2<f32>;',
  'alias sqvec3 = vec3<f32>;',
  'alias sqvec4 = vec4<f32>;',
].join('\n');

const SQ_F16_ALIASES = [
  'enable f16;',
  'alias sqf16 = f16;',
  'alias sqvec2 = vec2<f16>;',
  'alias sqvec3 = vec3<f16>;',
  'alias sqvec4 = vec4<f16>;',
].join('\n');

/** Feature flag gating this pass (`?flags=snow-squalls`). */
export const flag = SNOW_SQUALLS_FLAG;
export { SNOW_SQUALLS_PASS_ORDER };

/** Builds `SnowSquallsPass` WGSL source with optional `shader-f16` precision aliases. */
export function buildSnowSquallsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? SQ_F16_ALIASES : SQ_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    snowSquallsBodyWgsl,
  );
}

/** Composed `f32` WGSL source for `SnowSquallsPass`. */
export const SNOW_SQUALLS_SHADER_WGSL = buildSnowSquallsShaderWgsl(false);

/** Composed `shader-f16` WGSL source for `SnowSquallsPass`. */
export const SNOW_SQUALLS_SHADER_F16_WGSL = buildSnowSquallsShaderWgsl(true);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore device-lost / double-destroy teardown errors.
  }
}

export interface SnowSquallsPassOptions {
  readonly reducedMotion?: boolean;
  readonly active?: boolean;
  readonly heightSampler?: SnowSquallsHeightSampler;
}

export class SnowSquallsPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'snow-squalls';
  readonly order = SNOW_SQUALLS_PASS_ORDER;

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
  #usingF16 = false;
  #active: boolean;
  #reducedMotion: boolean;
  #heightSampler: SnowSquallsHeightSampler;
  #override: SnowSquallsDebugOverride | null = null;

  // Pre-allocated CPU scratch & pass descriptors (zero per-frame allocations).
  readonly #scratch = createSnowSquallsScratch();
  readonly #uniformWords = new Uint32Array(this.#scratch.uniforms.buffer);
  readonly #lastUploadedUniformWords = new Uint32Array(SNOW_SQUALLS_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #storageWords = new Uint32Array(this.#scratch.instances.buffer);
  readonly #lastUploadedStorageWords = new Uint32Array(SNOW_SQUALLS_STORAGE_FLOATS);
  #lastUploadedSquallCount = -1;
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
  /** Last frame's visible snow-squall curtain count. */
  lastSquallCount = 0;
  /** Last frame's skip/active reason. */
  lastSkipReason: SnowSquallsSkipReason = 'uninitialized';
  /** Last resolved generator biome mode. */
  lastBiomeMode: SnowSquallsBiomeMode = 'warm-arid';
  /** True when the last active draw coalesced into `ctx.sharedColorPass`. */
  lastCoalesced = false;
  /** True when the last active frame reused the warm 0-probe cell cache. */
  lastCacheHit = false;
  /** Number of terrain height probes executed on the last frame (`0` on warm cache hit). */
  lastProbes = 0;
  /** Number of GPU buffer bytes uploaded on the last frame (`0` on steady-state dedup). */
  lastUploadedBytes = 0;

  constructor(opts: SnowSquallsPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#active = opts.active !== false;
    this.#heightSampler = opts.heightSampler ?? syntheticHeightAt;
    this.#passDesc = {
      label: 'snow-squalls',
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

  setHeightSampler(sampler: SnowSquallsHeightSampler | null): void {
    this.#heightSampler = sampler ?? syntheticHeightAt;
  }

  setDebugOverride(override: SnowSquallsDebugOverride | null): void {
    this.#override = override;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring && typeof ring === 'object' ? ring : null;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    if (!ring || typeof ring !== 'object') return;
    this.#ring = ring;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedSquallCount = -1;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      const wantsF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const layout = device.createBindGroupLayout({
        label: 'snow-squalls',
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

      const compilePipeline = async (f16: boolean): Promise<GPURenderPipeline> => {
        const code = f16 ? SNOW_SQUALLS_SHADER_F16_WGSL : SNOW_SQUALLS_SHADER_WGSL;
        const module = device.createShaderModule({
          label: f16 ? 'snow-squalls.f16' : 'snow-squalls',
          code,
        });
        const desc: GPURenderPipelineDescriptor = {
          label: 'snow-squalls',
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
        if (typeof device.createRenderPipelineAsync === 'function') {
          try {
            return await device.createRenderPipelineAsync(desc);
          } catch (asyncErr) {
            if (typeof device.createRenderPipeline === 'function') {
              return device.createRenderPipeline(desc);
            }
            throw asyncErr;
          }
        }
        return device.createRenderPipeline(desc);
      };

      let usedF16 = wantsF16;
      let pipeline: GPURenderPipeline;
      try {
        pipeline = await compilePipeline(wantsF16);
      } catch (err) {
        if (!wantsF16 || this.#initToken !== token || this.#destroyed) throw err;
        usedF16 = false;
        pipeline = await compilePipeline(false);
      }
      if (this.#initToken !== token || this.#destroyed) {
        return;
      }

      uniformBuffer = device.createBuffer({
        label: 'snow-squalls-uniforms',
        size: SNOW_SQUALLS_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'snow-squalls-instances',
        size: SNOW_SQUALLS_STORAGE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });
      if (this.#initToken !== token || this.#destroyed) {
        safeDestroy(uniformBuffer);
        safeDestroy(storageBuffer);
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#storageBuffer = storageBuffer;
      this.#usingF16 = usedF16;
      this.lastUploadedBytes = 0;
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      if (this.#initToken === token) {
        this.destroy();
      }
      throw err;
    }
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastSquallCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastProbes = 0;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    const layout = this.#layout;
    const ring = ctx?.ring ?? this.#ring;
    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx?.sharedColorPass;
    const isCoalesced = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    if (
      this.#destroyed ||
      !device ||
      !pipeline ||
      !uniformBuffer ||
      !storageBuffer ||
      !layout ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!isCoalesced &&
        (!ctx.colorView || !ctx.depthView || typeof ctx.encoder?.beginRenderPass !== 'function'))
    ) {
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
    const packed = packSnowSquallsInto(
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

    if (!packed.active || packed.squallCount <= 0) {
      this.lastSkipReason = packed.reason;
      return;
    }

    this.lastSkipReason = 'active';
    this.lastSquallCount = packed.squallCount;

    let uploadedBytes = 0;
    let uniformChanged = !this.#hasUploadedUniforms;
    if (!uniformChanged) {
      for (let i = 0; i < SNOW_SQUALLS_UNIFORM_FLOATS; i++) {
        if (this.#uniformWords[i] !== this.#lastUploadedUniformWords[i]) {
          uniformChanged = true;
          break;
        }
      }
    }
    if (uniformChanged) {
      device.queue.writeBuffer(
        uniformBuffer,
        0,
        this.#scratch.uniforms.buffer,
        this.#scratch.uniforms.byteOffset,
        SNOW_SQUALLS_UNIFORM_BYTES,
      );
      this.#lastUploadedUniformWords.set(this.#uniformWords);
      this.#hasUploadedUniforms = true;
      uploadedBytes += SNOW_SQUALLS_UNIFORM_BYTES;
    }

    const activeWords = packed.squallCount * SNOW_SQUALLS_INSTANCE_FLOATS;
    let storageChanged = this.#lastUploadedSquallCount !== packed.squallCount;
    if (!storageChanged) {
      for (let i = 0; i < activeWords; i++) {
        if (this.#storageWords[i] !== this.#lastUploadedStorageWords[i]) {
          storageChanged = true;
          break;
        }
      }
    }
    if (storageChanged) {
      const byteLen = packed.squallCount * SNOW_SQUALLS_INSTANCE_BYTES;
      device.queue.writeBuffer(
        storageBuffer,
        0,
        this.#scratch.instances.buffer,
        this.#scratch.instances.byteOffset,
        byteLen,
      );
      for (let i = 0; i < activeWords; i++) {
        this.#lastUploadedStorageWords[i] = this.#storageWords[i] ?? 0;
      }
      this.#lastUploadedSquallCount = packed.squallCount;
      uploadedBytes += byteLen;
    }

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'snow-squalls',
        layout,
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
      shared.encoder.draw(6, packed.squallCount);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      this.lastUploadedBytes = uploadedBytes;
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
      rp.draw(6, packed.squallCount);
      this.lastDrawCalls = 1;
      this.lastUploadedBytes = uploadedBytes;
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
    this.#lastUploadedSquallCount = -1;
    this.lastUploadedBytes = 0;
  }
}

export function createSnowSquallsPass(opts: SnowSquallsPassOptions = {}): SnowSquallsPass {
  return new SnowSquallsPass(opts);
}

const factory: RenderPassFactory = () => createSnowSquallsPass();
export default factory;
