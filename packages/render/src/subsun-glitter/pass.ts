// Auto-discovered M3 High-Altitude Ice-Cloud Subsun & Plate-Crystal Mirror Pillar pass
// (`?flags=subsun-glitter`, verified-unused order 315 = PASS_ORDER.clouds + 5).
// Coalesces cleanly into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via
// `createSharedColorPipelines`/`resolveSharedColorPipeline`, 5-arg `applySharedColorViewport`,
// dual `shader-f16` + `f32` fallback, fast downward-hemisphere / subsun cone / Option B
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
  createSharedColorPipelines,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { composeWgsl } from '../wgsl/index.ts';
import { packSubsunGlitterInto } from './model.ts';
import subsunGlitterBodyWgsl from './subsun-glitter.wgsl?raw';
import {
  createSubsunGlitterPackResult,
  createSubsunGlitterScratch,
  resolveSubsunGlitterHabitatMode,
  SUBSUN_GLITTER_FLAG,
  SUBSUN_GLITTER_HDR_CAP,
  SUBSUN_GLITTER_PASS_ORDER,
  SUBSUN_GLITTER_UNIFORM_BYTES,
  SUBSUN_GLITTER_UNIFORM_FLOATS,
  type SubsunGlitterDebugOverride,
  type SubsunGlitterPassStats,
  type SubsunGlitterSkipReason,
} from './types.ts';

/** Feature flag gating M3 high-altitude ice-cloud subsun & mirror pillar (`?flags=subsun-glitter`). */
export const flag = SUBSUN_GLITTER_FLAG;
export { SUBSUN_GLITTER_HDR_CAP, SUBSUN_GLITTER_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;

const SG_F32_ALIASES = 'alias sgf16 = f32;\nalias sgvec3 = vec3<f32>;';
const SG_F16_ALIASES = 'enable f16;\nalias sgf16 = f16;\nalias sgvec3 = vec3<f16>;';

/** Composes WGSL for `SubsunGlitterPass` (`shader-f16` packed lighting or `f32` fallback). */
export function buildSubsunGlitterShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? SG_F16_ALIASES : SG_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    subsunGlitterBodyWgsl,
  );
}

/** Full composed WGSL sources (`f32` fallback and `shader-f16` path exported for static/unit checks). */
export const SUBSUN_GLITTER_SHADER_WGSL = buildSubsunGlitterShaderWgsl(false);
export const SUBSUN_GLITTER_SHADER_F16_WGSL = buildSubsunGlitterShaderWgsl(true);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export interface SubsunGlitterPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
}

export class SubsunGlitterPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'subsun-glitter';
  readonly order = SUBSUN_GLITTER_PASS_ORDER;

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
  #override: SubsunGlitterDebugOverride | null = null;
  #usingF16 = false;

  readonly #scratch = createSubsunGlitterScratch();
  readonly #packResult = createSubsunGlitterPackResult();
  readonly #uniforms = new Float32Array(SUBSUN_GLITTER_UNIFORM_FLOATS);
  readonly #uniformU32: Uint32Array;
  readonly #lastUniformU32 = new Uint32Array(SUBSUN_GLITTER_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  readonly #stats: SubsunGlitterPassStats = {
    drawCalls: 0,
    habitatMode: 'open-ring',
    bandPairs: 0,
    strength: 0,
    subsunDot: -1,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
    usingF16: false,
    lastUploadedBytes: 0,
  };

  constructor(options: SubsunGlitterPassOptions = {}) {
    this.#active = options.active ?? true;
    this.#reducedMotion = options.reducedMotion ?? false;
    this.#uniformU32 = new Uint32Array(
      this.#uniforms.buffer,
      this.#uniforms.byteOffset,
      SUBSUN_GLITTER_UNIFORM_FLOATS,
    );
    this.#passDesc = {
      label: 'subsun-glitter.standalone',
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

  setDebugOverride(override: SubsunGlitterDebugOverride | null): void {
    this.#override = override;
  }

  getStats(): Readonly<SubsunGlitterPassStats> {
    return this.#stats;
  }

  getLastUniforms(): Float32Array {
    return this.#uniforms;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;
    this.#destroyResources();
    this.#device = device;

    let uniformBuffer: GPUBuffer | null = null;
    try {
      const wantsF16 = device.features?.has('shader-f16') === true;
      const layout = device.createBindGroupLayout({
        label: 'subsun-glitter.bgl',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: GPU_STAGE_FRAGMENT,
            texture: { sampleType: 'depth' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({
        label: 'subsun-glitter.layout',
        bindGroupLayouts: [layout],
      });

      const compileVariant = async (useF16: boolean) => {
        const module = device.createShaderModule({
          label: useF16 ? 'subsun-glitter-f16' : 'subsun-glitter-f32',
          code: buildSubsunGlitterShaderWgsl(useF16),
        });
        const baseDesc: GPURenderPipelineDescriptor = {
          label: 'subsun-glitter.pipeline',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vsMain' },
          fragment: {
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
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
        };
        return createSharedColorPipelines(
          device,
          baseDesc,
          () => this.#initToken !== token || this.#destroyed,
        );
      };

      let usingF16 = wantsF16;
      let pipelines: Awaited<ReturnType<typeof createSharedColorPipelines>>;
      try {
        pipelines = await compileVariant(wantsF16);
      } catch (err) {
        if (!wantsF16) throw err;
        usingF16 = false;
        pipelines = await compileVariant(false);
      }
      if (!pipelines || this.#initToken !== token || this.#destroyed) {
        return;
      }

      uniformBuffer = device.createBuffer({
        label: 'subsun-glitter.uniforms',
        size: SUBSUN_GLITTER_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });

      if (this.#initToken !== token || this.#destroyed) {
        safeDestroy(uniformBuffer);
        return;
      }

      this.#layout = layout;
      this.#pipeline = pipelines.depthless;
      this.#readOnlyDepthPipeline = pipelines.readOnlyDepth;
      this.#uniformBuffer = uniformBuffer;
      this.#usingF16 = usingF16;
      this.#hasUploadedUniforms = false;
      this.#stats.usingF16 = usingF16;
      this.#stats.lastUploadedBytes = 0;
      this.#stats.lastSkipReason = 'ok';
    } catch (err) {
      safeDestroy(uniformBuffer);
      if (this.#initToken === token) {
        this.destroy();
      }
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring && typeof ring === 'object' ? ring : null;
  }

  encode(baseCtx: FrameContext): void {
    const ctx = baseCtx as HifiFrameContext;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuf = this.#uniformBuffer;
    const shared = ctx?.sharedColorPass;
    const sharedPipe = pipeline
      ? resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline)
      : null;
    const ring = ctx?.ring ?? this.#ring;
    if (
      this.#destroyed ||
      !device ||
      !pipeline ||
      !uniformBuf ||
      !this.#layout ||
      !ring ||
      !ctx?.view ||
      !ctx.depthView ||
      !ctx.frameUniforms ||
      (!sharedPipe && (!ctx.colorView || typeof ctx.encoder?.beginRenderPass !== 'function'))
    ) {
      this.#recordSkip('uninitialized', resolveSubsunGlitterHabitatMode(ring), 0, -1);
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
    const packed = packSubsunGlitterInto(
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
      this.#recordSkip(packed.skipReason, packed.habitatMode, packed.bandPairs, packed.subsunDot);
      return;
    }

    let uploadedBytes = 0;
    let uniformsChanged = !this.#hasUploadedUniforms;
    if (!uniformsChanged) {
      for (let i = 0; i < SUBSUN_GLITTER_UNIFORM_FLOATS; i++) {
        if (this.#uniformU32[i] !== this.#lastUniformU32[i]) {
          uniformsChanged = true;
          break;
        }
      }
    }
    if (uniformsChanged) {
      device.queue.writeBuffer(
        uniformBuf,
        0,
        this.#uniforms.buffer,
        this.#uniforms.byteOffset,
        SUBSUN_GLITTER_UNIFORM_BYTES,
      );
      this.#lastUniformU32.set(this.#uniformU32);
      this.#hasUploadedUniforms = true;
      uploadedBytes = SUBSUN_GLITTER_UNIFORM_BYTES;
    }
    this.#stats.lastUploadedBytes = uploadedBytes;

    if (
      !this.#bindGroup ||
      this.#boundFrameBuffer !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'subsun-glitter.bg',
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

    if (shared && sharedPipe) {
      applySharedColorViewport(
        shared.encoder,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3, 1);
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
      pass.draw(3, 1);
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
    this.#stats.subsunDot = -1;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = 'uninitialized';
    this.#stats.usingF16 = false;
    this.#stats.lastUploadedBytes = 0;
    this.#hasUploadedUniforms = false;
  }

  #recordDraw(
    packed: {
      habitatMode: SubsunGlitterPassStats['habitatMode'];
      bandPairs: number;
      strength: number;
      subsunDot: number;
    },
    coalesced: boolean,
  ): void {
    this.#stats.drawCalls = 1;
    this.#stats.habitatMode = packed.habitatMode;
    this.#stats.bandPairs = packed.bandPairs;
    this.#stats.strength = packed.strength;
    this.#stats.subsunDot = packed.subsunDot;
    this.#stats.lastCoalesced = coalesced;
    this.#stats.lastSkipReason = 'ok';
    this.#stats.usingF16 = this.#usingF16;
  }

  #recordSkip(
    reason: SubsunGlitterSkipReason,
    habitatMode: SubsunGlitterPassStats['habitatMode'],
    bandPairs: number,
    subsunDot: number,
  ): void {
    this.#stats.drawCalls = 0;
    this.#stats.habitatMode = habitatMode;
    this.#stats.bandPairs = bandPairs;
    this.#stats.strength = 0;
    this.#stats.subsunDot = subsunDot;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = reason;
    this.#stats.lastUploadedBytes = 0;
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
  }
}

export function createSubsunGlitterPass(opts: SubsunGlitterPassOptions = {}): SubsunGlitterPass {
  return new SubsunGlitterPass(opts);
}

const factory: RenderPassFactory = () => createSubsunGlitterPass();
export default factory;
