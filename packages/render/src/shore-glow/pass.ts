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
import { createLightSample, lightAtInto } from '@arcward/light';
import {
  applySharedColorViewport,
  createSharedColorPipelines,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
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

/** Feature flag gating this pass (`?flags=shore-glow`). */
export const flag = SHORE_GLOW_FLAG;

const SHORE_GLOW_F32_ALIASES =
  'alias sf16 = f32;\nalias svec2 = vec2<f32>;\nalias svec3 = vec3<f32>;';
const SHORE_GLOW_F16_ALIASES =
  'alias sf16 = f16;\nalias svec2 = vec2<f16>;\nalias svec3 = vec3<f16>;';

/** Full composed WGSL source (pure-`f32` default) for `ShoreGlowPass`. */
export const SHORE_GLOW_SHADER_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  DEPTH_RECONSTRUCT_WGSL,
  shoreGlowBodyWgsl,
);

/** Builds the shore-glow shader WGSL, enabling `shader-f16` when supported by the GPU device. */
export function buildShoreGlowShaderWgsl(useF16: boolean): string {
  if (!useF16) return SHORE_GLOW_SHADER_WGSL;
  return `enable f16;\n${SHORE_GLOW_SHADER_WGSL.replace(SHORE_GLOW_F32_ALIASES, SHORE_GLOW_F16_ALIASES)}`;
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device cleanup errors during teardown.
  }
}

export { SHORE_GLOW_PASS_ORDER };

export class ShoreGlowPass implements RenderPass {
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
  #destroyed = false;

  readonly #uniforms = new Float32Array(SHORE_GLOW_UNIFORM_FLOATS);
  readonly #scratchLight = createLightSample();
  readonly #accentRGB: [number, number, number] = [0.06, 0.88, 0.96];
  readonly #uniformInput = {
    camAbsS: 0,
    camU: 0,
    camH: 0,
    animTimeS: 0,
    nightStrength: 0,
    accentRGB: [0.06, 0.88, 0.96] as [number, number, number],
    windS: 2.0,
    windU: 0.5,
    radiusM: 100_000,
    seedUnit: 0.5,
    reducedMotion: false,
  };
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
  /** Last CPU encode duration in milliseconds. */
  lastEncodeCpuMs = 0;

  constructor(opts: ShoreGlowOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#uniformInput.accentRGB = this.#accentRGB;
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
    this.#destroyed = false;
    this.#ring = ring;
    this.#seedUnit = shoreGlowSeedUnit(ring.seed);
    shoreGlowHueAccent(this.#seedUnit, this.#accentRGB);

    let paramsBuffer: GPUBuffer | null = null;
    try {
      const useF16 = device.features?.has('shader-f16') ?? false;
      const module = device.createShaderModule({
        label: 'shore-glow',
        code: buildShoreGlowShaderWgsl(useF16),
      });
      const layout = device.createBindGroupLayout({
        label: 'shore-glow',
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        ],
      });
      const desc: GPURenderPipelineDescriptor = {
        label: 'shore-glow',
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

      const pipes = await createSharedColorPipelines(
        device,
        desc,
        () => token !== this.#initToken || this.#destroyed,
      );
      if (!pipes || token !== this.#initToken || this.#destroyed) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'shore-glow-uniforms',
        size: SHORE_GLOW_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      this.#device = device;
      this.#layout = layout;
      this.#paramsBuffer = paramsBuffer;
      this.#pipeline = pipes.depthless;
      this.#readOnlyDepthPipeline = pipes.readOnlyDepth;
    } catch (err) {
      safeDestroy(paramsBuffer);
      if (this.#initToken === token) {
        this.destroy();
      }
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#seedUnit = shoreGlowSeedUnit(ring.seed);
    shoreGlowHueAccent(this.#seedUnit, this.#accentRGB);
  }

  encode(ctx: FrameContext): void {
    const t0 = performance.now();
    this.lastDrawn = false;
    this.lastCoalesced = false;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring ?? ctx.ring;
    if (this.#destroyed || !device || !pipeline || !paramsBuffer || !ring) {
      this.lastEncodeCpuMs = performance.now() - t0;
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
    lightAtInto(ring, camAbsS, camU, lightTimeS, this.#scratchLight);
    const sunVis = Number.isFinite(this.#scratchLight.sunVisible)
      ? this.#scratchLight.sunVisible
      : 1;
    const skyLight = Number.isFinite(this.#scratchLight.skyLight) ? this.#scratchLight.skyLight : 1;

    const override = this.#debugOverride;
    if (shouldSkipShoreGlow(ring, sunVis, camH, override)) {
      this.lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    const nightStrength =
      override?.nightStrength !== undefined && Number.isFinite(override.nightStrength)
        ? override.nightStrength
        : computeShoreGlowNightStrength(sunVis, skyLight);
    if (nightStrength <= 1e-4) {
      this.lastEncodeCpuMs = performance.now() - t0;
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

    const uIn = this.#uniformInput;
    uIn.camAbsS = camAbsS;
    uIn.camU = camU;
    uIn.camH = camH;
    uIn.animTimeS = animTimeS;
    uIn.nightStrength = nightStrength;
    uIn.windS = rawWindS !== undefined && Number.isFinite(rawWindS) ? rawWindS : 2.0;
    uIn.windU = rawWindU !== undefined && Number.isFinite(rawWindU) ? rawWindU : 0.5;
    uIn.radiusM = ring.radiusM;
    uIn.seedUnit = seedUnit;
    uIn.reducedMotion = this.#reducedMotion;
    packShoreGlowUniforms(this.#uniforms, uIn);
    device.queue.writeBuffer(
      paramsBuffer,
      0,
      this.#uniforms.buffer,
      this.#uniforms.byteOffset,
      SHORE_GLOW_UNIFORM_BYTES,
    );

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      const layout = this.#layout;
      if (!layout) {
        this.lastEncodeCpuMs = performance.now() - t0;
        return;
      }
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

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (shared && sharedPipe) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3, 1);
      this.lastDrawn = true;
      this.lastCoalesced = true;
      this.lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(3, 1);
      this.lastDrawn = true;
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.lastEncodeCpuMs = performance.now() - t0;
  }

  destroy(): void {
    ++this.#initToken;
    this.#destroyed = true;
    safeDestroy(this.#paramsBuffer);
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
  }
}

export function createShoreGlowPass(opts: ShoreGlowOptions = {}): ShoreGlowPass {
  return new ShoreGlowPass(opts);
}

const factory: RenderPassFactory = () => createShoreGlowPass();
export default factory;
