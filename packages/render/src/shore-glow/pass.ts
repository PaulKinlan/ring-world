// Auto-discovered Nocturnal Bioluminescent Shoreline Surf & Shallow-Lagoon Glow pass (`?flags=shore-glow`).
// Runs at order 290 (strictly after WaterPass 280 and before AtmospherePass 300), coalescing
// directly into `ctx.sharedColorPass` with additive blending, zero extra textures, and zero
// per-frame heap allocations.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import {
  applySharedColorViewport,
  createSharedColorPipelines,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { composeWgsl, DEPTH_RECONSTRUCT_WGSL } from '../wgsl/index.ts';
import {
  computeShoreGlowNightStrength,
  packShoreGlowUniforms,
  shoreGlowHueAccent,
  shoreGlowSeedUnit,
  shouldSkipShoreGlow,
} from './model.ts';
import shoreGlowBodyWgsl from './shore-glow.wgsl?raw';
import {
  SHORE_GLOW_FLAG,
  SHORE_GLOW_PASS_ORDER,
  SHORE_GLOW_UNIFORM_BYTES,
  SHORE_GLOW_UNIFORM_FLOATS,
  type ShoreGlowDebugOverride,
  type ShoreGlowOptions,
} from './types.ts';

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_BUF_COPY_DST = 0x8;
const GPU_BUF_UNIFORM = 0x40;

function deviceHasShaderF16(device: GPUDevice | null | undefined): boolean {
  try {
    return Boolean(device?.features?.has?.('shader-f16'));
  } catch {
    return false;
  }
}

/** Feature flag gating this pass (`?flags=shore-glow`). */
export const flag = SHORE_GLOW_FLAG;

/** Builds the composed WGSL source for `ShoreGlowPass` with optional hardware `shader-f16`. */
export function buildShoreGlowShaderWgsl(useF16: boolean): string {
  const header = useF16
    ? 'enable f16;\nalias sgf16 = f16;\nalias sgvec3 = vec3<f16>;'
    : 'alias sgf16 = f32;\nalias sgvec3 = vec3<f32>;';
  return composeWgsl(header, FRAME_UNIFORMS_WGSL, DEPTH_RECONSTRUCT_WGSL, shoreGlowBodyWgsl);
}

/** Full composed WGSL source for `ShoreGlowPass` (`f32` fallback). */
export const SHORE_GLOW_SHADER_WGSL = buildShoreGlowShaderWgsl(false);

/** Full composed WGSL source for `ShoreGlowPass` (`shader-f16` color shading). */
export const SHORE_GLOW_SHADER_F16_WGSL = buildShoreGlowShaderWgsl(true);

export { SHORE_GLOW_PASS_ORDER };

export class ShoreGlowPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'shore-glow';
  readonly order = SHORE_GLOW_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #seedUnit = 0.5;
  #reducedMotion = false;
  #explicitTimeS: number | null = null;
  #debugOverride: ShoreGlowDebugOverride | null = null;
  #usingF16 = false;

  readonly #uniforms = new Float32Array(SHORE_GLOW_UNIFORM_FLOATS);
  readonly #scratchLight = createLightSample();
  readonly #accentRGB: [number, number, number] = [0.06, 0.88, 0.96];
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  /** True when the last frame issued a fullscreen shoreline glow draw. */
  lastDrawn = false;
  /** True when the last frame coalesced into `ctx.sharedColorPass`. */
  lastCoalesced = false;
  /** True when the last drawn frame ran on the hardware `shader-f16` pipeline. */
  lastUsedF16 = false;

  /** True when the active pipeline was compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  constructor(opts: ShoreGlowOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'shore-glow',
      colorAttachments: [this.#colorAttachment],
    };
  }

  setReducedMotion(enabled: boolean): void {
    this.#reducedMotion = Boolean(enabled);
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setAnimationTime(timeS: number | null): void {
    if (timeS !== null && !Number.isFinite(timeS)) return;
    this.#explicitTimeS = timeS;
  }

  setDebugOverride(override: ShoreGlowDebugOverride | null): void {
    this.#debugOverride = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#seedUnit = shoreGlowSeedUnit(ring.seed);
    shoreGlowHueAccent(this.#seedUnit, this.#accentRGB);

    const useF16 = deviceHasShaderF16(device);
    const module = device.createShaderModule({
      label: useF16 ? 'shore-glow-f16' : 'shore-glow',
      code: useF16 ? SHORE_GLOW_SHADER_F16_WGSL : SHORE_GLOW_SHADER_WGSL,
    });
    const layout = device.createBindGroupLayout({
      label: 'shore-glow',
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
        { binding: 2, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'depth' } },
      ],
    });
    const desc: GPURenderPipelineDescriptor = {
      label: useF16 ? 'shore-glow-f16' : 'shore-glow',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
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
    };

    const pipes = await createSharedColorPipelines(device, desc, () => token !== this.#initToken);
    if (!pipes) {
      return;
    }

    const paramsBuffer = device.createBuffer({
      label: 'shore-glow-uniforms',
      size: SHORE_GLOW_UNIFORM_BYTES,
      usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
    });

    this.#device = device;
    this.#layout = layout;
    this.#paramsBuffer = paramsBuffer;
    this.#pipeline = pipes.depthless;
    this.#readOnlyDepthPipeline = pipes.readOnlyDepth;
    this.#usingF16 = useF16;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#seedUnit = shoreGlowSeedUnit(ring.seed);
    shoreGlowHueAccent(this.#seedUnit, this.#accentRGB);
  }

  encode(ctx: FrameContext): void {
    this.lastDrawn = false;
    this.lastCoalesced = false;
    this.lastUsedF16 = false;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    if (
      !device ||
      !pipeline ||
      !paramsBuffer ||
      !ctx?.view ||
      !ctx.colorView ||
      !ctx.depthView ||
      !ctx.frameUniforms ||
      !ctx.encoder
    ) {
      return;
    }
    const ring = this.#ring ?? ctx.ring;
    if (!ring) {
      return;
    }

    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : Number.NaN;
    const rawAbsS = absS(ctx.view);
    const camAbsS =
      Number.isFinite(rawAbsS) && Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0
        ? floorMod(rawAbsS, ring.circumferenceM)
        : 0;
    const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const lightTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    frameLightAtInto(ring, camAbsS, camU, lightTimeS, this.#scratchLight, this.#cylinderSources);
    const sunVis = Number.isFinite(this.#scratchLight.sunVisible)
      ? this.#scratchLight.sunVisible
      : 1;
    const skyLight = Number.isFinite(this.#scratchLight.skyLight) ? this.#scratchLight.skyLight : 1;

    const override = this.#debugOverride;
    if (shouldSkipShoreGlow(ring, sunVis, camH, override, ctx.view)) {
      return;
    }

    const nightStrength =
      override?.nightStrength !== undefined && Number.isFinite(override.nightStrength)
        ? override.nightStrength
        : computeShoreGlowNightStrength(sunVis, skyLight);
    if (nightStrength <= 1e-4) {
      return;
    }

    const seedUnit =
      override?.hueShift !== undefined && Number.isFinite(override.hueShift)
        ? floorMod(override.hueShift, 1)
        : this.#seedUnit;
    shoreGlowHueAccent(seedUnit, this.#accentRGB);

    const rawAnimTimeS =
      override?.timeS ??
      this.#explicitTimeS ??
      (ctx as FrameContext & { waterTimeS?: number }).waterTimeS ??
      ctx.timeS;
    const animTimeS = Number.isFinite(rawAnimTimeS) ? rawAnimTimeS : 0;
    const rawWindS = (ctx as FrameContext & { windS?: number }).windS;
    const rawWindU = (ctx as FrameContext & { windU?: number }).windU;

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    const canCoalesce = Boolean(shared?.encoder && sharedPipe);
    const canStandalone = typeof ctx.encoder.beginRenderPass === 'function';
    const layout = this.#layout;
    if (!layout || (!canCoalesce && !canStandalone)) {
      return;
    }

    packShoreGlowUniforms(this.#uniforms, {
      camAbsS,
      camU,
      camH,
      animTimeS,
      nightStrength,
      accentRGB: this.#accentRGB,
      windS: rawWindS !== undefined && Number.isFinite(rawWindS) ? rawWindS : 2.0,
      windU: rawWindU !== undefined && Number.isFinite(rawWindU) ? rawWindU : 0.5,
      radiusM: ring.radiusM,
      seedUnit,
      reducedMotion: this.#reducedMotion,
    });
    device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms);

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'shore-glow',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: ctx.depthView },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
    }

    if (canCoalesce && shared && sharedPipe) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(6, 1);
      this.lastDrawn = true;
      this.lastCoalesced = true;
      this.lastUsedF16 = this.#usingF16;
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(
        rp,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(6, 1);
      this.lastDrawn = true;
      this.lastUsedF16 = this.#usingF16;
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
  }

  destroy(): void {
    ++this.#initToken;
    this.#paramsBuffer?.destroy();
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#usingF16 = false;
    this.lastUsedF16 = false;
    this.#device = null;
  }
}

export function createShoreGlowPass(opts: ShoreGlowOptions = {}): ShoreGlowPass {
  return new ShoreGlowPass(opts);
}

const factory: RenderPassFactory = () => createShoreGlowPass();
export default factory;
