// Auto-discovered Great Ring Orbiting Shadow-Square Eclipse Curtain, Tether Filaments
// & Rim Twilight Glow pass (`?flags=shadow-squares`).
// Runs at order 264 (after SkyPass/HifiSkyPass 260, ArchOpticsPass 262 & GalacticBandPass 263;
// before SkyDelightersPass 265 & SceneCopy 270), using hardware early-Z `depthCompare: 'equal'`
// on reversed-Z sky (0.0), premultiplied-alpha compositing, conditional `shader-f16` with pure-`f32`
// fallback, direct `ctx.sharedColorPass` coalescing, and zero per-frame heap allocations.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  computeShadowSquaresStateInto,
  createShadowSquaresState,
  packShadowSquaresUniforms,
  safeCameraAbsS,
  shouldSkipShadowSquares,
} from './math.ts';
import shadowSquaresBodyWgsl from './shadow-squares.wgsl?raw';
import {
  SHADOW_SQUARES_FLAG,
  SHADOW_SQUARES_PASS_ORDER,
  SHADOW_SQUARES_UNIFORM_BYTES,
  SHADOW_SQUARES_UNIFORM_FLOATS,
  type ShadowSquaresDebugOverride,
  type ShadowSquaresOptions,
  type ShadowSquaresStats,
} from './types.ts';

/** Feature flag gating this pass (`?flags=shadow-squares`). */
export const flag = SHADOW_SQUARES_FLAG;

// Numeric WebGPU bitflag fallbacks so Node/SSR unit tests run without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;

/** Builds the complete WGSL shader module, optionally enabling hardware `shader-f16`. */
export function buildShadowSquaresShaderWgsl(useF16 = false): string {
  const body = useF16
    ? shadowSquaresBodyWgsl
        .replace('alias sf16 = f32;', 'alias sf16 = f16;')
        .replace('alias svec3 = vec3<f32>;', 'alias svec3 = vec3<f16>;')
    : shadowSquaresBodyWgsl;
  const full = composeWgsl(FRAME_UNIFORMS_WGSL, body);
  return useF16 ? `enable f16;\n${full}` : full;
}

/** Full composed `f32` WGSL source for `ShadowSquaresPass`. */
export const SHADOW_SQUARES_SHADER_WGSL = buildShadowSquaresShaderWgsl(false);

/** Full composed `shader-f16` WGSL source for `ShadowSquaresPass`. */
export const SHADOW_SQUARES_SHADER_F16_WGSL = buildShadowSquaresShaderWgsl(true);

export { SHADOW_SQUARES_PASS_ORDER };

const SKY_DEPTH_STENCIL: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: false,
  depthCompare: 'equal',
};

const PREMULTIPLIED_BLEND: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
};

function pickRenderExtent(internal: number | undefined, fallback: number): number {
  if (typeof internal === 'number' && Number.isFinite(internal) && internal > 0) return internal;
  return Number.isFinite(fallback) && fallback > 0 ? fallback : 0;
}

function clampGain(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(2, Math.max(0, value));
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore secondary GPU teardown errors (e.g., lost device).
  }
}

export class ShadowSquaresPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'shadow-squares';
  readonly order = SHADOW_SQUARES_PASS_ORDER;

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #ring: RingSpec | null = null;
  #useF16 = false;

  #enabled = true;
  #reducedMotion = false;
  #underground = false;
  #surfaceHeightM: number | null = null;
  #enclosure = 0;
  #intensity = 1;
  #wireGlintGain = 1;
  #twilightGain = 1;
  #explicitTimeS: number | null = null;
  #debugOverride: ShadowSquaresDebugOverride | null = null;

  readonly #uniforms = new Float32Array(SHADOW_SQUARES_UNIFORM_FLOATS);
  readonly #lastUploadedUniforms = new Float32Array(SHADOW_SQUARES_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #scratchLight = createLightSample();
  readonly #scratchState = createShadowSquaresState();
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

  /** True when the last frame issued a fullscreen shadow-squares draw. */
  lastDrawn = false;
  /** True when the last frame coalesced into `ctx.sharedColorPass`. */
  lastCoalesced = false;
  /** Uniform bytes uploaded to the GPU on the last `encode()` (`0` on steady-state dedup). */
  lastUploadedBytes = 0;
  /** True when the active pipeline uses `shader-f16`. */
  lastUsedF16 = false;
  /** Last evaluated eclipse coverage fraction `[0, 1]`. */
  lastEclipseAmount = 0;
  /** Last evaluated eclipse penumbra / diamond-ring factor `[0, 1]`. */
  lastPenumbra = 0;

  constructor(opts: ShadowSquaresOptions = {}) {
    this.#enabled = opts.enabled !== false;
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#intensity = clampGain(opts.intensity, 1);
    this.#wireGlintGain = clampGain(opts.wireGlintGain, 1);
    this.#twilightGain = clampGain(opts.twilightGain, 1);
    this.#passDesc = {
      label: 'shadow-squares',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setReducedMotion(enabled: boolean): void {
    this.#reducedMotion = Boolean(enabled);
  }

  get useF16(): boolean {
    return this.#useF16;
  }

  setUnderground(underground: boolean): void {
    this.#underground = Boolean(underground);
  }

  setCaveContext(surfaceHeightM: number | null, enclosure = 0): void {
    this.#surfaceHeightM =
      surfaceHeightM !== null && Number.isFinite(surfaceHeightM) ? surfaceHeightM : null;
    this.#enclosure = Number.isFinite(enclosure) ? Math.min(1, Math.max(0, enclosure)) : 0;
  }

  setIntensity(intensity: number): void {
    this.#intensity = clampGain(intensity, 1);
  }

  setWireGlintGain(gain: number): void {
    this.#wireGlintGain = clampGain(gain, 1);
  }

  setTwilightGain(gain: number): void {
    this.#twilightGain = clampGain(gain, 1);
  }

  setAnimationTime(timeS: number | null): void {
    if (timeS !== null && !Number.isFinite(timeS)) return;
    this.#explicitTimeS = timeS;
  }

  setDebugOverride(override: ShadowSquaresDebugOverride | null): void {
    this.#debugOverride = override;
  }

  getStats(): ShadowSquaresStats {
    return {
      enabled: this.#enabled,
      useF16: this.#useF16,
      lastUsedF16: this.lastUsedF16,
      lastDrawn: this.lastDrawn,
      lastCoalesced: this.lastCoalesced,
      lastUploadedBytes: this.lastUploadedBytes,
      lastEclipseAmount: this.lastEclipseAmount,
      lastPenumbra: this.lastPenumbra,
    };
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    this.#destroyed = false;
    const token = ++this.#initToken;
    this.#ring = ring;

    const useF16 = Boolean(device.features?.has('shader-f16'));
    let paramsBuffer: GPUBuffer | null = null;
    let layout: GPUBindGroupLayout;
    let pipeline: GPURenderPipeline;

    try {
      const module = device.createShaderModule({
        label: useF16 ? 'shadow-squares-f16' : 'shadow-squares-f32',
        code: useF16 ? SHADOW_SQUARES_SHADER_F16_WGSL : SHADOW_SQUARES_SHADER_WGSL,
      });
      const stageVF =
        typeof GPUShaderStage !== 'undefined'
          ? GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT
          : SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT;
      layout = device.createBindGroupLayout({
        label: 'shadow-squares',
        entries: [
          {
            binding: 0,
            visibility: stageVF,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: stageVF,
            buffer: { type: 'uniform' },
          },
        ],
      });
      const desc: GPURenderPipelineDescriptor = {
        label: 'shadow-squares',
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: { module, entryPoint: 'vs' },
        fragment: {
          module,
          entryPoint: 'fs',
          targets: [
            {
              format: SCENE_COLOR_FORMAT,
              blend: PREMULTIPLIED_BLEND,
            },
          ],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: SKY_DEPTH_STENCIL,
      };
      pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(desc)
          : device.createRenderPipeline(desc);

      if (token !== this.#initToken || this.#destroyed) {
        return;
      }

      const uniformUsage =
        typeof GPUBufferUsage !== 'undefined'
          ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
          : BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST;
      paramsBuffer = device.createBuffer({
        label: 'shadow-squares-uniforms',
        size: SHADOW_SQUARES_UNIFORM_BYTES,
        usage: uniformUsage,
      });
    } catch (err) {
      safeDestroy(paramsBuffer);
      throw err;
    }

    if (token !== this.#initToken || this.#destroyed) {
      safeDestroy(paramsBuffer);
      return;
    }

    this.#device = device;
    this.#layout = layout;
    this.#paramsBuffer = paramsBuffer;
    this.#pipeline = pipeline;
    this.#useF16 = useF16;
    this.lastUsedF16 = useF16;
    this.#hasUploadedUniforms = false;
  }

  setRing(ring: RingSpec): void {
    if (!ring || typeof ring !== 'object') return;
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawn = false;
    this.lastCoalesced = false;
    this.lastUploadedBytes = 0;
    this.lastEclipseAmount = 0;
    this.lastPenumbra = 0;
    if (this.#destroyed) return;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring ?? ctx?.ring;
    if (
      !device ||
      !pipeline ||
      !layout ||
      !paramsBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms
    ) {
      return;
    }

    const widthPx = pickRenderExtent(ctx.targets?.internalWidth, ctx.width);
    const heightPx = pickRenderExtent(ctx.targets?.internalHeight, ctx.height);
    if (widthPx <= 0 || heightPx <= 0) {
      return;
    }

    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const override = this.#debugOverride;
    if (
      shouldSkipShadowSquares(
        ring,
        this.#enabled,
        camH,
        this.#underground,
        this.#surfaceHeightM,
        this.#enclosure,
        this.#intensity,
        override,
      )
    ) {
      return;
    }

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const useShared = Boolean(shared?.hasDepth && shared.encoder);
    if (!useShared && (!ctx.encoder || !ctx.colorView || !ctx.depthView)) {
      return;
    }

    const rawTimeS =
      override?.timeS !== undefined
        ? override.timeS
        : this.#explicitTimeS !== null
          ? this.#explicitTimeS
          : ctx.timeS;
    const safeTimeS = Number.isFinite(rawTimeS) ? rawTimeS : 0;
    const lightTimeS = this.#reducedMotion ? 0 : safeTimeS;

    const camAbsS = safeCameraAbsS(ring, ctx.view);
    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 1;
    const rawU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camUClamped = Math.min(halfW, Math.max(-halfW, rawU));
    frameLightAtInto(
      ring,
      camAbsS,
      camUClamped,
      lightTimeS,
      this.#scratchLight,
      this.#cylinderSources,
    );

    const state = computeShadowSquaresStateInto(
      this.#scratchState,
      ring,
      ctx.view,
      this.#scratchLight,
      safeTimeS,
      ctx.view.fovRad,
      widthPx,
      heightPx,
      this.#reducedMotion,
      this.#intensity,
      this.#wireGlintGain,
      this.#twilightGain,
      override,
    );
    this.lastEclipseAmount = state.eclipseAmt;
    this.lastPenumbra = state.penumbra;

    packShadowSquaresUniforms(this.#uniforms, state);
    let uniformsChanged = !this.#hasUploadedUniforms;
    if (!uniformsChanged) {
      for (let i = 0; i < SHADOW_SQUARES_UNIFORM_FLOATS; i++) {
        if (this.#uniforms[i] !== this.#lastUploadedUniforms[i]) {
          uniformsChanged = true;
          break;
        }
      }
    }
    if (uniformsChanged) {
      device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms);
      this.#lastUploadedUniforms.set(this.#uniforms);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = SHADOW_SQUARES_UNIFORM_BYTES;
    }

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'shadow-squares',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    if (useShared && shared) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(6, 1);
      this.lastDrawn = true;
      this.lastCoalesced = true;
      return;
    }

    try {
      this.#colorAttachment.view = ctx.colorView;
      this.#depthAttachment.view = ctx.depthView;
      let rp: GPURenderPassEncoder | null = null;
      try {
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
      } finally {
        rp?.end();
      }
    } finally {
      this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    }
  }

  destroy(): void {
    ++this.#initToken;
    this.#destroyed = true;
    safeDestroy(this.#paramsBuffer);
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#useF16 = false;
    this.lastUsedF16 = false;
    this.lastUploadedBytes = 0;
    this.#hasUploadedUniforms = false;
  }
}

export function createShadowSquaresPass(opts: ShadowSquaresOptions = {}): ShadowSquaresPass {
  return new ShadowSquaresPass(opts);
}

const factory: RenderPassFactory = () => createShadowSquaresPass();
export default factory;
