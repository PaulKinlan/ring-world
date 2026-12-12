// Layered Orographic Mountain-Peak Lenticular Cap Clouds render pass (`?flags=lenticular-caps`,
// order 317). Auto-discovered by `packages/render/src/frame/passes.ts`.
// Coalesces cleanly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe
// `applySharedColorViewport`, premultiplied alpha (`one`, `one-minus-src-alpha`),
// `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, automatic
// `shader-f16` + `f32` fallback, zero per-frame allocations, O'Neill Option B window-strip
// exclusion (`bands >= 2`), and strict `0`-draw skips on airless, wrecked, or flat worlds.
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
import lenticularCapsBodyWgsl from './lenticular-caps.wgsl?raw';
import {
  createLenticularCapsScratch,
  LENTICULAR_CAPS_FLAG,
  LENTICULAR_CAPS_INSTANCE_BYTES,
  LENTICULAR_CAPS_INSTANCE_FLOATS,
  LENTICULAR_CAPS_PASS_ORDER,
  LENTICULAR_CAPS_STORAGE_BYTES,
  LENTICULAR_CAPS_STORAGE_FLOATS,
  LENTICULAR_CAPS_UNIFORM_BYTES,
  LENTICULAR_CAPS_UNIFORM_FLOATS,
  type LenticularCapsDebugOverride,
  type LenticularCapsSkipReason,
  type LenticularHeightSampler,
  packLenticularCapsInto,
} from './placement.ts';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

/** 16 spokes x 5 triangles x 3 vertices = 240 vertices per stacked lenticular saucer. */
export const LENTICULAR_VERTS_PER_TIER = 240;

const LC_F32_ALIASES = [
  'alias lcf16 = f32;',
  'alias lcvec2 = vec2<f32>;',
  'alias lcvec3 = vec3<f32>;',
  'alias lcvec4 = vec4<f32>;',
].join('\n');

const LC_F16_ALIASES = [
  'enable f16;',
  'alias lcf16 = f16;',
  'alias lcvec2 = vec2<f16>;',
  'alias lcvec3 = vec3<f16>;',
  'alias lcvec4 = vec4<f16>;',
].join('\n');

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

/** Composes WGSL for `LenticularCapsPass`, enabling `shader-f16` packed varyings when supported. */
export function buildLenticularCapsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? LC_F16_ALIASES : LC_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    lenticularCapsBodyWgsl,
  );
}

export const flag = LENTICULAR_CAPS_FLAG;
export { LENTICULAR_CAPS_PASS_ORDER };
export const LENTICULAR_CAPS_SHADER_WGSL = buildLenticularCapsShaderWgsl(false);
export const LENTICULAR_CAPS_SHADER_F16_WGSL = buildLenticularCapsShaderWgsl(true);

export interface LenticularCapsPassOptions {
  readonly reducedMotion?: boolean;
  readonly heightSampler?: LenticularHeightSampler;
}

export class LenticularCapsPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'lenticular-caps';
  readonly order = LENTICULAR_CAPS_PASS_ORDER;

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
  #heightSampler: LenticularHeightSampler;
  #override: LenticularCapsDebugOverride | null = null;

  readonly #scratch = createLenticularCapsScratch();
  readonly #uniformWords = new Uint32Array(this.#scratch.uniforms.buffer);
  readonly #lastUploadedUniformWords = new Uint32Array(LENTICULAR_CAPS_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #storageWords = new Uint32Array(this.#scratch.instances.buffer);
  readonly #lastUploadedStorageWords = new Uint32Array(LENTICULAR_CAPS_STORAGE_FLOATS);
  #lastUploadedTierCount = -1;
  readonly #packResult = {
    skip: true,
    reason: 'uninitialized' as LenticularCapsSkipReason,
    peakCount: 0,
    tierCount: 0,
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
  lastPeakCount = 0;
  lastTierCount = 0;
  lastCoalesced = false;
  lastCacheHit = false;
  lastProbes = 0;
  lastUploadedBytes = 0;
  lastSkipReason: LenticularCapsSkipReason = 'uninitialized';

  constructor(opts: LenticularCapsPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#heightSampler = opts.heightSampler ?? syntheticHeightAt;
    this.#passDesc = {
      label: 'lenticular-caps',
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

  setHeightSampler(sampler: LenticularHeightSampler | null | undefined): void {
    this.#heightSampler = sampler ?? syntheticHeightAt;
    this.#scratch.hasCache = false;
  }

  setDebugOverride(override: LenticularCapsDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#scratch.hasCache = false;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedTierCount = -1;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      const wantsF16 = Boolean(device.features?.has?.('shader-f16'));

      const layout = device.createBindGroupLayout({
        label: 'lenticular-caps',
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

      const compilePipeline = async (f16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: f16 ? 'lenticular-caps-f16' : 'lenticular-caps-f32',
          code: buildLenticularCapsShaderWgsl(f16),
        });
        const desc: GPURenderPipelineDescriptor = {
          label: 'lenticular-caps',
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
                    srcFactor: 'one',
                    dstFactor: 'one-minus-src-alpha',
                    operation: 'add',
                  },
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
        if (!wantsF16 || this.#initToken !== token) throw err;
        usedF16 = false;
        pipeline = await compilePipeline(false);
      }

      if (this.#initToken !== token) return;

      uniformBuffer = device.createBuffer({
        label: 'lenticular-caps-uniforms',
        size: LENTICULAR_CAPS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'lenticular-caps-instances',
        size: LENTICULAR_CAPS_STORAGE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });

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
      this.#usedF16 = usedF16;
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      if (this.#initToken === token) {
        this.destroy();
      }
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    if (!ring || typeof ring !== 'object') return;
    this.#ring = ring;
    this.#scratch.hasCache = false;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastPeakCount = 0;
    this.lastTierCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastProbes = 0;
    this.lastUploadedBytes = 0;

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx?.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const hasStandalone = Boolean(
      ctx?.colorView &&
        ctx.depthView &&
        ctx.encoder &&
        typeof ctx.encoder.beginRenderPass === 'function',
    );
    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    const layout = this.#layout;
    const ring = ctx?.ring ?? this.#ring;
    if (
      !device ||
      !pipeline ||
      !uniformBuffer ||
      !storageBuffer ||
      !layout ||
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

    const packed = packLenticularCapsInto(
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

    if (packed.skip || packed.tierCount <= 0) {
      this.lastSkipReason = packed.reason;
      return;
    }

    let uploadedBytes = 0;
    let uniformChanged = !this.#hasUploadedUniforms;
    if (!uniformChanged) {
      for (let i = 0; i < LENTICULAR_CAPS_UNIFORM_FLOATS; i++) {
        if (this.#uniformWords[i] !== this.#lastUploadedUniformWords[i]) {
          uniformChanged = true;
          break;
        }
      }
    }
    if (uniformChanged) {
      device.queue.writeBuffer(uniformBuffer, 0, this.#scratch.uniforms);
      this.#lastUploadedUniformWords.set(this.#uniformWords);
      this.#hasUploadedUniforms = true;
      uploadedBytes += LENTICULAR_CAPS_UNIFORM_BYTES;
    }

    const activeWords = packed.tierCount * LENTICULAR_CAPS_INSTANCE_FLOATS;
    let storageChanged = this.#lastUploadedTierCount !== packed.tierCount;
    if (!storageChanged) {
      for (let i = 0; i < activeWords; i++) {
        if (this.#storageWords[i] !== this.#lastUploadedStorageWords[i]) {
          storageChanged = true;
          break;
        }
      }
    }
    if (storageChanged) {
      const instBytes = packed.tierCount * LENTICULAR_CAPS_INSTANCE_BYTES;
      device.queue.writeBuffer(
        storageBuffer,
        0,
        this.#scratch.instances.buffer,
        this.#scratch.instances.byteOffset,
        instBytes,
      );
      for (let i = 0; i < activeWords; i++) {
        this.#lastUploadedStorageWords[i] = this.#storageWords[i] ?? 0;
      }
      this.#lastUploadedTierCount = packed.tierCount;
      uploadedBytes += instBytes;
    }

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'lenticular-caps',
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
      shared.encoder.draw(LENTICULAR_VERTS_PER_TIER, packed.tierCount);
      this.lastDrawCalls = 1;
      this.lastPeakCount = packed.peakCount;
      this.lastTierCount = packed.tierCount;
      this.lastCoalesced = true;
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
      rp.draw(LENTICULAR_VERTS_PER_TIER, packed.tierCount);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#color.view = undefined as unknown as GPUTextureView;
        this.#depth.view = undefined as unknown as GPUTextureView;
      }
    }

    this.lastDrawCalls = 1;
    this.lastPeakCount = packed.peakCount;
    this.lastTierCount = packed.tierCount;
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
    this.#lastUploadedTierCount = -1;
    this.#scratch.hasCache = false;
    this.lastDrawCalls = 0;
    this.lastPeakCount = 0;
    this.lastTierCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastProbes = 0;
    this.lastUploadedBytes = 0;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(uniformBuffer);
    safeDestroy(storageBuffer);
  }
}

const createLenticularCapsPass: RenderPassFactory = () => new LenticularCapsPass();
export default createLenticularCapsPass;
