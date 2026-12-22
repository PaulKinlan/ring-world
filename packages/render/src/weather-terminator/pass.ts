// Auto-discovered Ringworld Shadow-Square Terminator Microclimate render pass
// (`?flags=terminator-weather`, docs/tasks/terminator-microclimate.md, #1106).
//
// Runs at `PASS_ORDER.clouds + 16` (`326`, strictly after `micro-life` `320` & `ecology` `325`, before
// `resolve` `800` / `post` `850`). Uses explicit `texture_depth_2d` reversed-Z reads and
// coalesces into depthless `ctx.sharedColorPass` on TBDR GPUs. Fast-path skips (`0` draw
// calls, `0.000 ms` GPU) whenever outside the terminator penumbra or in vacuum.

import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  PASS_ORDER,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { featureLevelOf } from '../device/device.ts';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  adaptSceneDepthWgsl,
  sceneDepthLayoutEntry,
  sceneDepthView,
} from '../frame/scene-depth.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { composeWgsl, DEPTH_RECONSTRUCT_WGSL } from '../wgsl/index.ts';
import {
  createTerminatorVisualState,
  evaluateTerminatorVisualInto,
  isTerminatorWeatherOnOneillWindow,
  packTerminatorVisualUniforms,
  seedToUnit,
  TERMINATOR_WEATHER_FLAG,
  TERMINATOR_WEATHER_UNIFORM_BYTES,
  TERMINATOR_WEATHER_UNIFORM_FLOATS,
  type TerminatorWeatherVisualOverride,
} from './config.ts';
import terminatorWeatherBodyWgsl from './weather-terminator.wgsl?raw';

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

/** Feature flag gating this pass (`?flags=terminator-weather`). */
export const flag = TERMINATOR_WEATHER_FLAG;

/** Runs after `clouds` (310) / `ecology` (325) and strictly before `resolve` (800). */
export const TERMINATOR_WEATHER_PASS_ORDER = PASS_ORDER.clouds + 16;

/** Builds the composed WGSL source for `TerminatorWeatherPass` with optional hardware `shader-f16`. */
export function buildTerminatorWeatherShaderWgsl(useF16: boolean): string {
  const header = useF16
    ? 'enable f16;\nalias twf16 = f16;\nalias twvec3 = vec3<f16>;'
    : 'alias twf16 = f32;\nalias twvec3 = vec3<f32>;';
  return composeWgsl(
    header,
    FRAME_UNIFORMS_WGSL,
    DEPTH_RECONSTRUCT_WGSL,
    terminatorWeatherBodyWgsl,
  );
}

/** Full composed WGSL source for the terminator microclimate pass (`f32` fallback). */
export const TERMINATOR_WEATHER_SHADER_WGSL = buildTerminatorWeatherShaderWgsl(false);

/** Full composed WGSL source for the terminator microclimate pass (`shader-f16` color shading). */
export const TERMINATOR_WEATHER_SHADER_F16_WGSL = buildTerminatorWeatherShaderWgsl(true);

export interface TerminatorWeatherOptions {
  /** Freezes wind-mist drift to exact 0-byte frames. */
  readonly reducedMotion?: boolean;
}

export class TerminatorWeatherPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'weather-terminator';
  readonly order = TERMINATOR_WEATHER_PASS_ORDER;

  #device: GPUDevice | null = null;
  #initToken = 0;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #seedUnit = 0.375;
  #repairedMask = 0;
  #override: TerminatorWeatherVisualOverride | null = null;
  #reducedMotion = false;
  #usingF16 = false;

  // Pre-allocated scratch buffers (zero per-frame heap allocations).
  readonly #uniforms = new Float32Array(TERMINATOR_WEATHER_UNIFORM_FLOATS);
  readonly #visual = createTerminatorVisualState();
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  /** True when the last frame issued a fullscreen draw (`false` on noon/midnight/vacuum skip). */
  lastDrawn = false;

  /** True when the last frame coalesced into `ctx.sharedColorPass` instead of opening a pass. */
  lastCoalesced = false;

  /** True when the last drawn frame ran on the hardware `shader-f16` pipeline. */
  lastUsedF16 = false;

  constructor(opts: TerminatorWeatherOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'weather-terminator',
      colorAttachments: [this.#colorAttachment],
    };
  }

  /** True when the active pipeline was compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** True when mist advection is frozen to exact 0-byte frames. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Enables or disables WCAG reduced-motion freeze. */
  setReducedMotion(enabled: boolean): void {
    this.#reducedMotion = Boolean(enabled);
  }

  /** Sets optional test/workbench visual overrides (`null` clears). */
  setDebugOverride(override: TerminatorWeatherVisualOverride | null): void {
    this.#override = override;
  }

  /** Updates the repaired artificial lighting segment bitmask (`0` default). */
  setRepairedMask(mask: number): void {
    this.#repairedMask = Number.isFinite(mask) ? mask >>> 0 : 0;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#seedUnit = seedToUnit(ring.seed);

    let paramsBuffer: GPUBuffer | null = null;
    try {
      const useF16 = deviceHasShaderF16(device);
      const module = device.createShaderModule({
        label: useF16 ? 'weather-terminator-f16' : 'weather-terminator',
        code: adaptSceneDepthWgsl(
          useF16 ? TERMINATOR_WEATHER_SHADER_F16_WGSL : TERMINATOR_WEATHER_SHADER_WGSL,
          featureLevelOf(device),
          ['depthTex'],
        ),
      });
      const layout = device.createBindGroupLayout({
        label: 'weather-terminator',
        entries: [
          { binding: 0, visibility: GPU_STAGE_FRAGMENT, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPU_STAGE_FRAGMENT, buffer: { type: 'uniform' } },
          sceneDepthLayoutEntry(device, 2, GPU_STAGE_FRAGMENT),
        ],
      });
      const desc: GPURenderPipelineDescriptor = {
        label: useF16 ? 'weather-terminator-f16' : 'weather-terminator',
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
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
                alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      };
      const pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(desc)
          : device.createRenderPipeline(desc);

      if (this.#initToken !== token) return;

      paramsBuffer = device.createBuffer({
        label: 'weather-terminator-uniforms',
        size: TERMINATOR_WEATHER_UNIFORM_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });

      if (this.#initToken !== token) {
        paramsBuffer.destroy();
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#paramsBuffer = paramsBuffer;
      this.#pipeline = pipeline;
      this.#usingF16 = useF16;
    } catch (err) {
      try {
        paramsBuffer?.destroy();
      } catch {}
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#seedUnit = seedToUnit(ring.seed);
  }

  encode(ctx: FrameContext): void {
    this.lastDrawn = false;
    this.lastCoalesced = false;
    this.lastUsedF16 = false;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring;
    if (!device || !pipeline || !paramsBuffer || !ring) return;

    if (isTerminatorWeatherOnOneillWindow(ring, ctx.view)) {
      return;
    }

    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 0;
    const rawU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const clampedU = Math.min(halfW, Math.max(-halfW, rawU));
    const rawAbsS = absS(ctx.view);
    const camAbsS = Number.isFinite(rawAbsS) ? rawAbsS : 0;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;

    evaluateTerminatorVisualInto(
      ring,
      camAbsS,
      clampedU,
      camH,
      safeTimeS,
      this.#cylinderSources,
      this.#repairedMask,
      this.#visual,
      this.#override,
    );

    if (
      this.#visual.phase === 'none' ||
      (this.#visual.mistDensity <= 1e-4 &&
        this.#visual.dewGlint <= 1e-4 &&
        this.#visual.gustLevel <= 1e-4)
    ) {
      return;
    }

    packTerminatorVisualUniforms(
      this.#uniforms,
      this.#visual,
      camH,
      safeTimeS,
      this.#seedUnit,
      this.#reducedMotion,
    );
    device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms);

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      const layout = this.#layout;
      if (!layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'weather-terminator',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: sceneDepthView(device, ctx.depthView) },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    if (shared && !shared.hasDepth) {
      applySharedColorViewport(
        shared.encoder,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3, 1);
      this.lastDrawn = true;
      this.lastCoalesced = true;
      this.lastUsedF16 = this.#usingF16;
      return;
    }

    let rp: GPURenderPassEncoder | undefined;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(
        rp,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(3, 1);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.lastDrawn = true;
    this.lastUsedF16 = this.#usingF16;
  }

  destroy(): void {
    this.#initToken++;
    try {
      this.#paramsBuffer?.destroy();
    } catch {}
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#usingF16 = false;
    this.lastDrawn = false;
    this.lastCoalesced = false;
    this.lastUsedF16 = false;
    this.#device = null;
  }
}

export function createTerminatorWeatherPass(
  opts: TerminatorWeatherOptions = {},
): TerminatorWeatherPass {
  return new TerminatorWeatherPass(opts);
}

const createTerminatorWeatherPassFactory: RenderPassFactory = () => createTerminatorWeatherPass();
export default createTerminatorWeatherPassFactory;
