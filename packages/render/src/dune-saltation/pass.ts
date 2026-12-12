// Wind-Blown Golden Desert Dune-Crest Sand Saltation & Ridge Streamers render pass
// (`?flags=dune-saltation`, order 370 = PASS_ORDER.clouds + 60).
// Auto-discovered by `packages/render/src/frame/passes.ts`.
// Coalesces cleanly into depth-attached or `hasReadOnlyDepth` `ctx.sharedColorPass` with
// HiFi-TAA-safe `applySharedColorViewport`, premultiplied alpha (`one`, `one-minus-src-alpha`),
// `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, automatic
// `shader-f16` + `f32` fallback, zero per-frame allocations, `0`-probe warm-frame cache,
// generator-aware aridity gating, O'Neill Option B glass window-strip exclusion (`bands >= 2`,
// even & odd), and strict `0`-draw fast-skips (`inactive`, `vacuum`, `wrecked`, `non-arid`,
// `night`, `high-altitude > 320 m AGL`, `no-dunes`, `zero-viewport`).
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
import duneSaltationBodyWgsl from './dune-saltation.wgsl?raw';
import {
  createDuneSaltationScratch,
  DUNE_SALTATION_FLAG,
  DUNE_SALTATION_INSTANCE_BYTES,
  DUNE_SALTATION_PASS_ORDER,
  DUNE_SALTATION_STORAGE_BYTES,
  DUNE_SALTATION_UNIFORM_BYTES,
  type DuneGeneratorMode,
  type DuneHeightSampler,
  type DuneSaltationDebugOverride,
  type DuneSaltationPackResult,
  type DuneSaltationSkipReason,
  packDuneSaltationInto,
} from './placement.ts';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const DS_F32_ALIASES = 'alias dsf16 = f32;\nalias dsvec3 = vec3<f32>;\nalias dsvec4 = vec4<f32>;';
const DS_F16_ALIASES =
  'enable f16;\nalias dsf16 = f16;\nalias dsvec3 = vec3<f16>;\nalias dsvec4 = vec4<f16>;';

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

/** Composes WGSL for `DuneSaltationPass`, enabling `shader-f16` packed varyings when supported. */
export function buildDuneSaltationShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? DS_F16_ALIASES : DS_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    duneSaltationBodyWgsl,
  );
}

/** Auto-discovery flag for `packages/render/src/frame/passes.ts`. */
export const flag = DUNE_SALTATION_FLAG;
export { DUNE_SALTATION_PASS_ORDER };
export const DUNE_SALTATION_SHADER_WGSL = buildDuneSaltationShaderWgsl(false);
export const DUNE_SALTATION_SHADER_F16_WGSL = buildDuneSaltationShaderWgsl(true);

export interface DuneSaltationPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: DuneHeightSampler;
}

export class DuneSaltationPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'dune-saltation';
  readonly order = DUNE_SALTATION_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #storageBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #ring: RingSpec | null = null;

  #active: boolean;
  #reducedMotion: boolean;
  #usedF16 = false;
  #heightSampler: DuneHeightSampler;
  #override: DuneSaltationDebugOverride | null = null;

  readonly #scratch = createDuneSaltationScratch();
  readonly #uniformU32: Uint32Array;
  readonly #lastUniformU32: Uint32Array;
  #hasUploadedUniforms = false;
  readonly #instancesU32: Uint32Array;
  readonly #lastInstancesU32: Uint32Array;
  #lastUploadedInstanceCount = -1;
  readonly #packResult: DuneSaltationPackResult = {
    skip: true,
    reason: 'uninitialized',
    streamerCount: 0,
    cacheHit: false,
    probes: 0,
    generatorMode: 'selective',
    camAglM: 0,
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
  lastStreamerCount = 0;
  lastUploadedBytes = 0;
  lastCoalesced = false;
  lastCacheHit = false;
  lastProbes = 0;
  lastGeneratorMode: DuneGeneratorMode = 'selective';
  lastCamAglM = 0;
  lastSkipReason: DuneSaltationSkipReason = 'uninitialized';

  constructor(opts: DuneSaltationPassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#heightSampler = opts.heightSampler ?? syntheticHeightRaw;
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
      label: 'dune-saltation',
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

  setHeightSampler(sampler: DuneHeightSampler | null | undefined): void {
    this.#heightSampler = sampler ?? syntheticHeightRaw;
    this.#scratch.hasCache = false;
  }

  setDebugOverride(override: DuneSaltationDebugOverride | null): void {
    this.#override = override;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#scratch.hasCache = false;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#scratch.hasCache = false;

    const layout = device.createBindGroupLayout({
      label: 'dune-saltation',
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

    const compilePipeline = async (wantF16: boolean): Promise<GPURenderPipeline> => {
      const module = device.createShaderModule({
        label: wantF16 ? 'dune-saltation-f16' : 'dune-saltation-f32',
        code: buildDuneSaltationShaderWgsl(wantF16),
      });
      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'dune-saltation',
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
        label: 'dune-saltation-uniforms',
        size: DUNE_SALTATION_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'dune-saltation-streamers',
        size: DUNE_SALTATION_STORAGE_BYTES,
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
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#usedF16 = activeF16;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedInstanceCount = -1;
    this.lastSkipReason = 'ok';
  }

  #ensureBindGroup(frameUniforms: GPUBuffer): GPUBindGroup | null {
    if (!this.#device || !this.#layout || !this.#uniformBuffer || !this.#storageBuffer) {
      return null;
    }
    if (this.#bindGroup && this.#boundFrameUniforms === frameUniforms) {
      return this.#bindGroup;
    }
    this.#bindGroup = this.#device.createBindGroup({
      label: 'dune-saltation',
      layout: this.#layout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: this.#uniformBuffer } },
        { binding: 2, resource: { buffer: this.#storageBuffer } },
      ],
    });
    this.#boundFrameUniforms = frameUniforms;
    return this.#bindGroup;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastStreamerCount = 0;
    this.lastUploadedBytes = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastProbes = 0;
    this.lastCamAglM = 0;

    const hifi = ctx as HifiFrameContext | undefined;
    const shared = hifi?.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const hasStandalone = Boolean(
      ctx?.colorView &&
        ctx.depthView &&
        ctx.encoder &&
        typeof ctx.encoder.beginRenderPass === 'function',
    );
    if (
      !this.#device ||
      !this.#pipeline ||
      !this.#uniformBuffer ||
      !this.#storageBuffer ||
      !this.#layout ||
      !this.#ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!canCoalesce && !hasStandalone)
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const targets = hifi?.targets;
    const targetW = targets?.internalWidth;
    const targetH = targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const drawW = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const drawH = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;

    const pack = packDuneSaltationInto(
      this.#scratch,
      this.#ring,
      ctx.view,
      ctx.timeS,
      drawW,
      drawH,
      this.#active,
      this.#reducedMotion,
      ctx.quality,
      this.#heightSampler,
      this.#override,
      this.#packResult,
      this.#cylinderSources,
    );

    this.lastCacheHit = pack.cacheHit;
    this.lastProbes = pack.probes;
    this.lastGeneratorMode = pack.generatorMode;
    this.lastCamAglM = pack.camAglM;
    this.lastSkipReason = pack.reason;

    if (pack.skip || pack.streamerCount <= 0) {
      return;
    }

    const bindGroup = this.#ensureBindGroup(ctx.frameUniforms);
    if (!bindGroup) {
      this.lastSkipReason = 'uninitialized';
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
      this.#device.queue.writeBuffer(
        this.#uniformBuffer,
        0,
        this.#scratch.uniforms.buffer,
        this.#scratch.uniforms.byteOffset,
        DUNE_SALTATION_UNIFORM_BYTES,
      );
      for (let i = 0; i < this.#uniformU32.length; i++) {
        this.#lastUniformU32[i] = this.#uniformU32[i] ?? 0;
      }
      this.#hasUploadedUniforms = true;
      uploadedBytes += DUNE_SALTATION_UNIFORM_BYTES;
    }

    const instWords = (pack.streamerCount * DUNE_SALTATION_INSTANCE_BYTES) >> 2;
    let instancesDirty = this.#lastUploadedInstanceCount !== pack.streamerCount;
    if (!instancesDirty) {
      for (let i = 0; i < instWords; i++) {
        if (this.#instancesU32[i] !== this.#lastInstancesU32[i]) {
          instancesDirty = true;
          break;
        }
      }
    }
    if (instancesDirty) {
      const instBytes = pack.streamerCount * DUNE_SALTATION_INSTANCE_BYTES;
      this.#device.queue.writeBuffer(
        this.#storageBuffer,
        0,
        this.#scratch.instances.buffer,
        this.#scratch.instances.byteOffset,
        instBytes,
      );
      for (let i = 0; i < instWords; i++) {
        this.#lastInstancesU32[i] = this.#instancesU32[i] ?? 0;
      }
      this.#lastUploadedInstanceCount = pack.streamerCount;
      uploadedBytes += instBytes;
    }
    this.lastUploadedBytes = uploadedBytes;

    if (canCoalesce && shared) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(this.#pipeline);
      shared.encoder.setBindGroup(0, bindGroup);
      shared.encoder.draw(6, pack.streamerCount, 0, 0);
      this.lastCoalesced = true;
    } else {
      let pass: GPURenderPassEncoder | null = null;
      try {
        this.#color.view = ctx.colorView;
        this.#depth.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(pass, targetW, targetH, ctx.width, ctx.height);
        pass.setPipeline(this.#pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.draw(6, pack.streamerCount, 0, 0);
      } finally {
        try {
          pass?.end();
        } finally {
          this.#color.view = undefined as unknown as GPUTextureView;
          this.#depth.view = undefined as unknown as GPUTextureView;
        }
      }
      this.lastCoalesced = false;
    }

    this.lastDrawCalls = 1;
    this.lastStreamerCount = pack.streamerCount;
  }

  destroy(): void {
    this.#initToken++;
    safeDestroy(this.#uniformBuffer);
    safeDestroy(this.#storageBuffer);
    this.#uniformBuffer = null;
    this.#storageBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#pipeline = null;
    this.#layout = null;
    this.#device = null;
    this.#ring = null;
    this.#usedF16 = false;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedInstanceCount = -1;
    this.#scratch.hasCache = false;
    this.lastDrawCalls = 0;
    this.lastStreamerCount = 0;
    this.lastUploadedBytes = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastProbes = 0;
    this.lastSkipReason = 'uninitialized';
  }
}

const createDuneSaltationPass: RenderPassFactory = () => new DuneSaltationPass();
export default createDuneSaltationPass;
