// Auto-discovered M3 High-Altitude Pilot's Glory & Anti-Solar Cloud-Top Fogbow pass
// (`?flags=cloud-glories`, verified-unused order 314 = PASS_ORDER.clouds + 4).
// Coalesces cleanly into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via
// `createSharedColorPipelines`/`resolveSharedColorPipeline`, 5-arg `applySharedColorViewport`,
// dual `shader-f16` + `f32` fallback, fast downward-hemisphere / anti-solar cone / Option B
// Land-Strip moisture early-outs before depth load, reversed-Z terrain/cloud-deck depth gate
// (`sceneDepth > 1e-6`, never open sky), strict 0-draw skips, zero per-frame allocations,
// and exact 0-byte `reducedMotion` freeze.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import {
  applySharedColorViewport,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { composeWgsl } from '../wgsl/index.ts';
import cloudGloriesBodyWgsl from './cloud-glories.wgsl?raw';
import { packCloudGloriesInto } from './model.ts';
import {
  CLOUD_GLORIES_FLAG,
  CLOUD_GLORIES_HDR_CAP,
  CLOUD_GLORIES_PASS_ORDER,
  CLOUD_GLORIES_UNIFORM_BYTES,
  CLOUD_GLORIES_UNIFORM_FLOATS,
  type CloudGloriesDebugOverride,
  type CloudGloriesPassStats,
  type CloudGloriesSkipReason,
  createCloudGloriesPackResult,
  createCloudGloriesScratch,
  resolveCloudGloriesHabitatMode,
} from './types.ts';

/** Feature flag gating M3 high-altitude Pilot's Glory & cloud-top fogbow (`?flags=cloud-glories`). */
export const flag = CLOUD_GLORIES_FLAG;
export { CLOUD_GLORIES_HDR_CAP, CLOUD_GLORIES_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;

const CG_F32_ALIASES = 'alias cgf16 = f32;\nalias cgvec3 = vec3<f32>;';
const CG_F16_ALIASES = 'enable f16;\nalias cgf16 = f16;\nalias cgvec3 = vec3<f16>;';

/** Composes WGSL for `CloudGloriesPass` (`shader-f16` packed lighting or `f32` fallback). */
export function buildCloudGloriesShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? CG_F16_ALIASES : CG_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    cloudGloriesBodyWgsl,
  );
}

/** Full composed WGSL sources (`f32` fallback and `shader-f16` path exported for static/unit checks). */
export const CLOUD_GLORIES_SHADER_WGSL = buildCloudGloriesShaderWgsl(false);
export const CLOUD_GLORIES_SHADER_F16_WGSL = buildCloudGloriesShaderWgsl(true);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

async function compilePipeline(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> {
  if (typeof device.createRenderPipelineAsync === 'function') {
    return device.createRenderPipelineAsync(desc);
  }
  return device.createRenderPipeline(desc);
}

export interface CloudGloriesPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
}

export class CloudGloriesPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'cloud-glories';
  readonly order = CLOUD_GLORIES_PASS_ORDER;

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameBuffer: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;

  #active: boolean;
  #reducedMotion: boolean;
  #override: CloudGloriesDebugOverride | null = null;
  #usingF16 = false;

  readonly #scratch = createCloudGloriesScratch();
  readonly #packResult = createCloudGloriesPackResult();
  readonly #uniforms = new Float32Array(CLOUD_GLORIES_UNIFORM_FLOATS);
  readonly #uniformU32 = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    CLOUD_GLORIES_UNIFORM_FLOATS,
  );
  readonly #lastUniformU32 = new Uint32Array(CLOUD_GLORIES_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  /** Uniform bytes uploaded via `writeBuffer` on the last frame (`0` on skip or steady-state dedup). */
  lastUploadedBytes = 0;

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  readonly #stats: CloudGloriesPassStats = {
    drawCalls: 0,
    habitatMode: 'open-ring',
    bandPairs: 0,
    strength: 0,
    antiSolarDot: -1,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
    usingF16: false,
  };

  constructor(options: CloudGloriesPassOptions = {}) {
    this.#active = options.active ?? true;
    this.#reducedMotion = options.reducedMotion ?? false;
    this.#passDesc = {
      label: 'cloud-glories.standalone',
      colorAttachments: [this.#colorAttachment],
    };
  }

  get active(): boolean {
    return this.#active;
  }

  setActive(active: boolean): void {
    this.#active = !!active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = !!reduced;
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setDebugOverride(override: CloudGloriesDebugOverride | null): void {
    this.#override = override;
  }

  getStats(): Readonly<CloudGloriesPassStats> {
    return this.#stats;
  }

  getLastUniforms(): Float32Array {
    return this.#uniforms;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;
    this.#destroyResources();
    this.#device = device;
  }

  /** Lazily pre-compiles GPU pipelines asynchronously (no-op if already compiled or destroyed). */
  warmupGpu(): Promise<void> {
    if (this.#destroyed || !this.#device || this.#pipeline !== null) {
      return Promise.resolve();
    }
    return this.#compileGpuResources(this.#device, this.#initToken);
  }

  #createPipelineSetup(device: GPUDevice) {
    const vf = GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT;
    const layout = device.createBindGroupLayout({
      label: 'cloud-glories.bgl',
      entries: [
        { binding: 0, visibility: vf, buffer: { type: 'uniform' } },
        { binding: 1, visibility: vf, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'depth' } },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({
      label: 'cloud-glories.layout',
      bindGroupLayouts: [layout],
    });
    const makeDescs = (enableF16: boolean) => {
      const module = device.createShaderModule({
        label: enableF16 ? 'cloud-glories-f16' : 'cloud-glories-f32',
        code: buildCloudGloriesShaderWgsl(enableF16),
      });
      const fragment: GPUFragmentState = {
        module,
        entryPoint: 'fsMain',
        targets: [
          {
            format: SCENE_COLOR_FORMAT,
            blend: {
              color: { operation: 'add', srcFactor: 'one', dstFactor: 'one' },
              alpha: { operation: 'add', srcFactor: 'zero', dstFactor: 'one' },
            },
          },
        ],
      };
      const baseDesc: GPURenderPipelineDescriptor = {
        label: 'cloud-glories.pipeline',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vsMain' },
        fragment,
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      };
      const roDesc: GPURenderPipelineDescriptor = {
        ...baseDesc,
        label: 'cloud-glories.ro-depth',
        vertex: { module, entryPoint: 'vsMain', constants: { CG_EARLY_Z: 1 } },
        fragment: { ...fragment, constants: { CG_EARLY_Z: 1 } },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'less',
        },
      };
      return { baseDesc, roDesc };
    };
    return { layout, makeDescs };
  }

  #commitGpuResources(
    device: GPUDevice,
    layout: GPUBindGroupLayout,
    built: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline },
    useF16: boolean,
    isStale?: () => boolean,
  ): boolean {
    if (isStale?.()) return false;
    const uniformBuffer = device.createBuffer({
      label: 'cloud-glories.uniforms',
      size: CLOUD_GLORIES_UNIFORM_BYTES,
      usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
    });
    if (isStale?.()) {
      safeDestroy(uniformBuffer);
      return false;
    }
    this.#layout = layout;
    this.#pipeline = built.depthless;
    this.#readOnlyDepthPipeline = built.readOnlyDepth;
    this.#uniformBuffer = uniformBuffer;
    this.#hasUploadedUniforms = false;
    this.lastUploadedBytes = 0;
    this.#usingF16 = useF16;
    this.#stats.usingF16 = useF16;
    this.#stats.lastSkipReason = 'ok';
    return true;
  }

  async #compileGpuResources(device: GPUDevice, token: number): Promise<void> {
    const isStale = () => token !== this.#initToken || this.#destroyed || this.#pipeline !== null;
    const wantsF16 = device.features?.has('shader-f16') === true;
    const { layout, makeDescs } = this.#createPipelineSetup(device);
    const createPipe = async (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> => {
      if (typeof device.createRenderPipelineAsync === 'function') {
        try {
          return await compilePipeline(device, desc);
        } catch (asyncErr) {
          if (!isStale() && typeof device.createRenderPipeline === 'function') {
            return device.createRenderPipeline(desc);
          }
          throw asyncErr;
        }
      }
      return device.createRenderPipeline(desc);
    };
    const buildPipelines = async (enableF16: boolean) => {
      const { baseDesc, roDesc } = makeDescs(enableF16);
      const depthless = await createPipe(baseDesc);
      if (isStale()) return null;
      const readOnlyDepth = await createPipe(roDesc);
      return isStale() ? null : { depthless, readOnlyDepth };
    };
    let useF16 = wantsF16;
    let built: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null;
    try {
      built = await buildPipelines(useF16);
    } catch (err) {
      if (!useF16 || isStale()) throw err;
      useF16 = false;
      built = await buildPipelines(false);
    }
    if (built) this.#commitGpuResources(device, layout, built, useF16, isStale);
  }

  #compileGpuResourcesSync(device: GPUDevice): boolean {
    if (this.#pipeline && this.#uniformBuffer && this.#layout) return true;
    if (typeof device.createRenderPipeline !== 'function') {
      void this.warmupGpu().catch(() => {});
      return false;
    }
    try {
      const wantsF16 = device.features?.has('shader-f16') === true;
      const { layout, makeDescs } = this.#createPipelineSetup(device);
      const buildSync = (enableF16: boolean) => {
        const { baseDesc, roDesc } = makeDescs(enableF16);
        return {
          depthless: device.createRenderPipeline(baseDesc),
          readOnlyDepth: device.createRenderPipeline(roDesc),
        };
      };
      let useF16 = wantsF16;
      let built: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline };
      try {
        built = buildSync(useF16);
      } catch {
        if (!useF16) return false;
        useF16 = false;
        built = buildSync(false);
      }
      return this.#commitGpuResources(device, layout, built, useF16);
    } catch {
      return false;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(baseCtx: FrameContext): void {
    this.lastUploadedBytes = 0;
    const ctx = baseCtx as HifiFrameContext;
    const device = this.#device;
    const ring = ctx?.ring ?? this.#ring;
    const shared = ctx?.sharedColorPass;
    const hasCoalescedTarget = Boolean(
      shared?.encoder && (!shared.hasDepth || shared.hasReadOnlyDepth),
    );
    const hasStandalone = Boolean(
      ctx?.colorView && typeof ctx?.encoder?.beginRenderPass === 'function',
    );
    if (
      this.#destroyed ||
      !device ||
      !ring ||
      !ctx?.view ||
      !ctx.depthView ||
      !ctx.frameUniforms ||
      (!hasCoalescedTarget && !hasStandalone)
    ) {
      this.#recordSkip('uninitialized', resolveCloudGloriesHabitatMode(ring), 0, -1);
      return;
    }

    const targets = ctx.targets;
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
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;

    const timeS = Number.isFinite(ctx.timeS) ? ctx.timeS : ctx.view.timeS;
    const packed = packCloudGloriesInto(
      ring,
      ctx.view,
      timeS,
      w,
      h,
      this.#active,
      this.#reducedMotion,
      this.#override,
      this.#scratch,
      this.#packResult,
      this.#uniforms,
      this.#cylinderSources,
    );
    if (!packed.active) {
      this.#recordSkip(
        packed.skipReason,
        packed.habitatMode,
        packed.bandPairs,
        packed.antiSolarDot,
      );
      return;
    }

    if (!this.#pipeline && !this.#compileGpuResourcesSync(device)) {
      this.#recordSkip('uninitialized', packed.habitatMode, packed.bandPairs, packed.antiSolarDot);
      return;
    }
    const pipeline = this.#pipeline;
    const uniformBuf = this.#uniformBuffer;
    const sharedPipe = pipeline
      ? resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline)
      : null;
    const canCoalesce = Boolean(shared?.encoder && sharedPipe);
    if (!pipeline || !uniformBuf || !this.#layout || (!canCoalesce && !hasStandalone)) {
      this.#recordSkip('uninitialized', packed.habitatMode, packed.bandPairs, packed.antiSolarDot);
      return;
    }

    let dirty = !this.#hasUploadedUniforms;
    if (!dirty) {
      for (let i = 0; i < CLOUD_GLORIES_UNIFORM_FLOATS; i++) {
        if (this.#uniformU32[i] !== this.#lastUniformU32[i]) {
          dirty = true;
          break;
        }
      }
    }
    if (dirty) {
      device.queue.writeBuffer(
        uniformBuf,
        0,
        this.#uniforms.buffer,
        this.#uniforms.byteOffset,
        CLOUD_GLORIES_UNIFORM_BYTES,
      );
      this.#lastUniformU32.set(this.#uniformU32);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = CLOUD_GLORIES_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameBuffer !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'cloud-glories.bg',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuf } },
          { binding: 2, resource: ctx.depthView },
        ],
      });
      this.#boundFrameBuffer = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
    }

    if (canCoalesce && shared && sharedPipe) {
      applySharedColorViewport(
        shared.encoder,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(6, 1);
      this.#recordDraw(packed, true);
      return;
    }

    let pass: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      pass = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(
        pass,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.draw(6, 1);
    } finally {
      try {
        pass?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }

    this.#recordDraw(packed, false);
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#destroyResources();
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#ring = null;
    this.#usingF16 = false;
    this.#stats.drawCalls = 0;
    this.#stats.habitatMode = 'open-ring';
    this.#stats.bandPairs = 0;
    this.#stats.strength = 0;
    this.#stats.antiSolarDot = -1;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = 'uninitialized';
    this.#stats.usingF16 = false;
  }

  #recordDraw(
    packed: {
      habitatMode: CloudGloriesPassStats['habitatMode'];
      bandPairs: number;
      strength: number;
      antiSolarDot: number;
    },
    coalesced: boolean,
  ): void {
    this.#stats.drawCalls = 1;
    this.#stats.habitatMode = packed.habitatMode;
    this.#stats.bandPairs = packed.bandPairs;
    this.#stats.strength = packed.strength;
    this.#stats.antiSolarDot = packed.antiSolarDot;
    this.#stats.lastCoalesced = coalesced;
    this.#stats.lastSkipReason = 'ok';
    this.#stats.usingF16 = this.#usingF16;
  }

  #recordSkip(
    reason: CloudGloriesSkipReason,
    habitatMode: CloudGloriesPassStats['habitatMode'],
    bandPairs: number,
    antiSolarDot: number,
  ): void {
    this.#stats.drawCalls = 0;
    this.#stats.habitatMode = habitatMode;
    this.#stats.bandPairs = bandPairs;
    this.#stats.strength = 0;
    this.#stats.antiSolarDot = antiSolarDot;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = reason;
  }

  #destroyResources(): void {
    safeDestroy(this.#uniformBuffer);
    this.#uniformBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameBuffer = null;
    this.#boundDepthView = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#hasUploadedUniforms = false;
    this.lastUploadedBytes = 0;
  }
}

export function createCloudGloriesPass(opts: CloudGloriesPassOptions = {}): CloudGloriesPass {
  return new CloudGloriesPass(opts);
}

const factory: RenderPassFactory = () => createCloudGloriesPass();
export default factory;
