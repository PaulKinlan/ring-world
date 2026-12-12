// Auto-discovered Ringworld weather precipitation, wet-surface sheen, and WCAG-safe
// lightning sky pass (`?flags=weather-precip`, docs/tasks/render-weather.md, #1298).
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
  type FlashLimitTarget,
  type HifiFrameContext,
  notifyPostFlashActive,
  READ_ONLY_DEPTH_STENCIL,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { composeWgsl, DEPTH_RECONSTRUCT_WGSL } from '../wgsl/index.ts';
import {
  createWeatherVisualState,
  evaluateWeatherVisualInto,
  packWeatherUniforms,
  weatherSeedUnit,
  wrapWeatherAbsS,
} from './model.ts';
import {
  WEATHER_PASS_ORDER,
  WEATHER_PRECIP_FLAG,
  WEATHER_UNIFORM_BYTES,
  WEATHER_UNIFORM_FLOATS,
  type WeatherDebugOverride,
  type WeatherRenderSample,
} from './types.ts';
import weatherBodyWgsl from './weather.wgsl?raw';

/** Feature flag gating this pass (`?flags=weather-precip`). */
export const flag = WEATHER_PRECIP_FLAG;

/** Hue-preserving HDR luminance ceiling for precipitation & lightning sheen. */
export const WEATHER_HDR_CAP = 1.6;

const WEATHER_F32_ALIASES_WGSL = 'alias wf16 = f32;\nalias wvec3 = vec3<f32>;';
const WEATHER_F16_ALIASES_WGSL = 'enable f16;\nalias wf16 = f16;\nalias wvec3 = vec3<f16>;';

/** Builds the composed WGSL source for `WeatherPass` (`useF16 = true` enables `shader-f16`). */
export function buildWeatherShaderWgsl(useF16: boolean): string {
  return composeWgsl(
    useF16 ? WEATHER_F16_ALIASES_WGSL : WEATHER_F32_ALIASES_WGSL,
    FRAME_UNIFORMS_WGSL,
    DEPTH_RECONSTRUCT_WGSL,
    weatherBodyWgsl,
  );
}

/** Full composed `f32` WGSL source for `WeatherPass`. */
export const WEATHER_SHADER_WGSL = buildWeatherShaderWgsl(false);

/** Full composed `shader-f16` WGSL source for `WeatherPass`. */
export const WEATHER_SHADER_F16_WGSL = buildWeatherShaderWgsl(true);

export { WEATHER_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_STAGE_VERTEX_FRAGMENT = GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const DEFAULT_STAR_RGB: readonly [number, number, number] = [1, 1, 1];

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export interface WeatherPassOptions {
  /** Freeze rain/snow/dust fall & lightning animation for `prefers-reduced-motion: reduce`. */
  readonly reducedMotion?: boolean;
}

export class WeatherPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'weather';
  readonly order = WEATHER_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #baseDesc: GPURenderPipelineDescriptor | null = null;
  readonly #specPipes: Array<GPURenderPipeline | null> = new Array(128).fill(null);
  readonly #specPending: boolean[] = new Array(128).fill(false);
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #seedUnit = 0.5;
  #sampleOverride: WeatherRenderSample | null = null;
  #debugOverride: WeatherDebugOverride | null = null;
  #coupledStorms = false;
  #reducedMotion = false;
  #usingF16 = false;
  #pendingSpecCount = 0;
  readonly #specWaiters = new Set<() => void>();
  #reportedFlash = false;
  #lastFlashTarget: FlashLimitTarget | null = null;

  readonly #uniforms = new Float32Array(WEATHER_UNIFORM_FLOATS);
  readonly #uniformsU32 = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    WEATHER_UNIFORM_FLOATS,
  );
  readonly #lastUploadedUniforms = new Uint32Array(WEATHER_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #visual = createWeatherVisualState();
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  /** True when the last frame issued a fullscreen weather draw. */
  lastDrawn = false;
  /** True when the last frame coalesced into `ctx.sharedColorPass`. */
  lastCoalesced = false;
  /** Bytes uploaded via `queue.writeBuffer` on the most recent `encode()` (`0` on dedup hit/skip). */
  lastUploadedBytes = 0;

  constructor(opts: WeatherPassOptions = {}) {
    this.#reducedMotion = opts.reducedMotion === true;
    this.#passDesc = {
      label: 'weather',
      colorAttachments: [this.#colorAttachment],
    };
  }

  /** Whether the active weather shader compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** True when `prefers-reduced-motion` static precipitation freeze is enabled. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Enables or disables `prefers-reduced-motion` exact 0-byte precipitation freeze. */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = reduced === true;
  }

  /** Number of async specialized pipeline variants currently compiling. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingSpecCount;
  }

  /** Resolves once all in-flight specialized async pipeline compiles settle (or pass is destroyed). */
  waitForPendingPipelines(): Promise<void> {
    if (this.#pendingSpecCount === 0) return Promise.resolve();
    return new Promise((resolve) => {
      this.#specWaiters.add(resolve);
    });
  }

  #notifySpecWaiters(): void {
    if (this.#pendingSpecCount !== 0) return;
    for (const resolve of this.#specWaiters) resolve();
    this.#specWaiters.clear();
  }

  /** Pushes an external `WeatherSample` (e.g. from `@arcward/worldgen` `weatherInto`), or `null` to clear. */
  setWeatherSample(sample: WeatherRenderSample | null): void {
    this.#sampleOverride = sample;
  }

  /** Sets deterministic test/workbench visual overrides (`null` clears). */
  setDebugOverride(override: WeatherDebugOverride | null): void {
    this.#debugOverride = override;
  }

  /** Enables or disables World-Coupled Living Storms mode (`?flags=weather-coupled`). */
  setCoupledStorms(enabled: boolean): void {
    this.#coupledStorms = Boolean(enabled);
  }

  /** True when World-Coupled Living Storms mode is active on this pass. */
  get coupledStorms(): boolean {
    return this.#coupledStorms;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#seedUnit = weatherSeedUnit(ring.seed);

    const layout = device.createBindGroupLayout({
      label: 'weather',
      entries: [
        { binding: 0, visibility: GPU_STAGE_VERTEX_FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPU_STAGE_VERTEX_FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'depth' } },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });

    const buildDesc = (useF16: boolean): GPURenderPipelineDescriptor => {
      const module = device.createShaderModule({
        label: useF16 ? 'weather-f16' : 'weather',
        code: useF16 ? WEATHER_SHADER_F16_WGSL : WEATHER_SHADER_WGSL,
      });
      return {
        label: 'weather',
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
                alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      };
    };

    const wantsF16 =
      typeof device.features?.has === 'function' && device.features.has('shader-f16') === true;
    let usedF16 = wantsF16;
    let desc = buildDesc(wantsF16);
    let pipes: Awaited<ReturnType<typeof createSharedColorPipelines>>;
    try {
      pipes = await createSharedColorPipelines(device, desc, () => token !== this.#initToken);
    } catch (err) {
      if (!wantsF16) throw err;
      if (token !== this.#initToken) return;
      usedF16 = false;
      desc = buildDesc(false);
      pipes = await createSharedColorPipelines(device, desc, () => token !== this.#initToken);
    }
    if (!pipes || token !== this.#initToken) {
      return;
    }

    let paramsBuffer: GPUBuffer | null = null;
    try {
      paramsBuffer = device.createBuffer({
        label: 'weather-uniforms',
        size: WEATHER_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      if (token !== this.#initToken) {
        safeDestroy(paramsBuffer);
        return;
      }
    } catch (err) {
      safeDestroy(paramsBuffer);
      throw err;
    }

    this.#device = device;
    this.#usingF16 = usedF16;
    this.#layout = layout;
    this.#paramsBuffer = paramsBuffer;
    this.#baseDesc = desc;
    this.#pipeline = pipes.depthless;
    this.#readOnlyDepthPipeline = pipes.readOnlyDepth;
    this.#hasUploadedUniforms = false;
    this.lastUploadedBytes = 0;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#seedUnit = weatherSeedUnit(ring.seed);
  }

  #syncPostFlash(ctx: HifiFrameContext | null | undefined, active: boolean): void {
    if (!active && !this.#reportedFlash) return;
    const target = ctx ? notifyPostFlashActive(ctx, active, this) : null;
    if (active) {
      this.#reportedFlash = true;
      if (target) this.#lastFlashTarget = target;
      return;
    }
    if (!target) {
      try {
        this.#lastFlashTarget?.setFlashActive(false);
      } catch {
        // Ignore teardown errors on already-dropped post passes.
      }
    }
    this.#reportedFlash = false;
    this.#lastFlashTarget = null;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawn = false;
    this.lastCoalesced = false;
    this.lastUploadedBytes = 0;
    const hifi = ctx as HifiFrameContext | undefined;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const layout = this.#layout;
    const ring = ctx?.ring ?? this.#ring;
    if (
      !device ||
      !pipeline ||
      !paramsBuffer ||
      !layout ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.depthView
    ) {
      this.#syncPostFlash(hifi, false);
      return;
    }

    const rawW =
      hifi?.targets?.internalWidth !== undefined &&
      Number.isFinite(hifi.targets.internalWidth) &&
      hifi.targets.internalWidth >= 1
        ? hifi.targets.internalWidth
        : ctx.width;
    const rawH =
      hifi?.targets?.internalHeight !== undefined &&
      Number.isFinite(hifi.targets.internalHeight) &&
      hifi.targets.internalHeight >= 1
        ? hifi.targets.internalHeight
        : ctx.height;
    if (!(Number.isFinite(rawW) && rawW > 0) || !(Number.isFinite(rawH) && rawH > 0)) {
      this.#syncPostFlash(hifi, false);
      return;
    }

    const shared = hifi?.sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    const useShared = Boolean(shared?.encoder && sharedPipe);
    if (!useShared && (!ctx.colorView || typeof ctx.encoder?.beginRenderPass !== 'function')) {
      this.#syncPostFlash(hifi, false);
      return;
    }

    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 0;
    const rawU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const clampedU = Math.min(halfW, Math.max(-halfW, rawU));
    const camAbsS = wrapWeatherAbsS(ctx.view.ts0, ctx.view.s, ring.circumferenceM);
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const safeTimeS = this.#reducedMotion ? 0 : Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const yawRad = Number.isFinite(ctx.view.yaw) ? ctx.view.yaw : 0;
    const pitchRad = Number.isFinite(ctx.view.pitch) ? ctx.view.pitch : 0;

    evaluateWeatherVisualInto(
      ring,
      camAbsS,
      clampedU,
      camH,
      safeTimeS,
      yawRad,
      this.#sampleOverride,
      this.#debugOverride,
      this.#visual,
      this.#cylinderSources,
      pitchRad,
      this.#coupledStorms ? 1 : 0,
    );

    const hasCoupledFront =
      this.#visual.coupledStrength > 1e-4 && this.#visual.stormIntensity > 1e-4;
    if (
      this.#visual.precipRate <= 1e-4 &&
      this.#visual.wetSurface <= 1e-4 &&
      this.#visual.lightningFlash <= 1e-4 &&
      !hasCoupledFront
    ) {
      this.#syncPostFlash(hifi, false);
      return;
    }

    packWeatherUniforms(
      this.#uniforms,
      this.#visual,
      camH,
      safeTimeS,
      this.#seedUnit,
      ring.star?.colorRGB ?? DEFAULT_STAR_RGB,
    );
    let uniformsDirty = !this.#hasUploadedUniforms;
    if (!uniformsDirty) {
      for (let i = 0; i < WEATHER_UNIFORM_FLOATS; i++) {
        if (this.#uniformsU32[i] !== this.#lastUploadedUniforms[i]) {
          uniformsDirty = true;
          break;
        }
      }
    }
    if (uniformsDirty) {
      device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms);
      for (let i = 0; i < WEATHER_UNIFORM_FLOATS; i++) {
        this.#lastUploadedUniforms[i] = this.#uniformsU32[i] ?? 0;
      }
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = WEATHER_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'weather',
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

    const rate = this.#uniforms[1] ?? 0;
    const rawKind = this.#uniforms[0] ?? 0;
    const specKind = rate > 1e-4 ? Math.min(3, Math.max(0, Math.round(rawKind))) : 0;
    const hasWet = (this.#uniforms[2] ?? 0) > 1e-4;
    const hasFlash = (this.#uniforms[3] ?? 0) > 1e-4;
    const hasCoupled = (this.#uniforms[20] ?? 0) > 1e-4;
    const isLowQuality = ctx.quality === 'low';

    if (useShared && shared && sharedPipe) {
      const isRoDepth = shared.hasDepth && shared.hasReadOnlyDepth === true;
      const activePipe = this.#pipelineFor(
        device,
        specKind,
        hasWet,
        hasFlash,
        hasCoupled,
        isLowQuality,
        isRoDepth,
        sharedPipe,
      );
      applySharedColorViewport(
        shared.encoder,
        hifi.targets?.internalWidth,
        hifi.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(activePipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3, 1);
      this.lastDrawn = true;
      this.lastCoalesced = true;
      this.#syncPostFlash(hifi, hasFlash);
      return;
    }

    const activePipe = this.#pipelineFor(
      device,
      specKind,
      hasWet,
      hasFlash,
      hasCoupled,
      isLowQuality,
      false,
      pipeline,
    );
    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(
        rp,
        hifi?.targets?.internalWidth,
        hifi?.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      rp.setPipeline(activePipe);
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
    this.#syncPostFlash(hifi, hasFlash && this.lastDrawn);
  }

  #pipelineFor(
    device: GPUDevice,
    kind: number,
    hasWet: boolean,
    hasFlash: boolean,
    hasCoupled: boolean,
    isLowQuality: boolean,
    isReadOnlyDepth: boolean,
    fallback: GPURenderPipeline,
  ): GPURenderPipeline {
    const key =
      (isReadOnlyDepth ? 64 : 0) |
      (isLowQuality ? 32 : 0) |
      (hasCoupled ? 16 : 0) |
      ((kind & 3) << 2) |
      (hasWet ? 2 : 0) |
      (hasFlash ? 1 : 0);
    const cached = this.#specPipes[key];
    if (cached) return cached;
    const baseDesc = this.#baseDesc;
    if (
      !this.#specPending[key] &&
      baseDesc?.fragment &&
      typeof device.createRenderPipelineAsync === 'function'
    ) {
      this.#specPending[key] = true;
      this.#pendingSpecCount++;
      const token = this.#initToken;
      const desc: GPURenderPipelineDescriptor = {
        ...baseDesc,
        label: isReadOnlyDepth ? 'weather (ro-depth)' : 'weather',
        ...(isReadOnlyDepth ? { depthStencil: READ_ONLY_DEPTH_STENCIL } : {}),
        fragment: {
          ...baseDesc.fragment,
          constants: {
            W_USE_SPEC: 1,
            W_KIND: kind,
            W_HAS_WET: hasWet ? 1 : 0,
            W_HAS_FLASH: hasFlash ? 1 : 0,
            W_COUPLED: hasCoupled ? 1 : 0,
            W_LOW_QUALITY: isLowQuality ? 1 : 0,
          },
        },
      };
      device.createRenderPipelineAsync(desc).then(
        (pipe) => {
          if (token === this.#initToken) {
            this.#specPipes[key] = pipe;
            this.#specPending[key] = false;
            this.#pendingSpecCount = Math.max(0, this.#pendingSpecCount - 1);
            this.#notifySpecWaiters();
          }
        },
        () => {
          if (token === this.#initToken) {
            this.#specPending[key] = false;
            this.#pendingSpecCount = Math.max(0, this.#pendingSpecCount - 1);
            this.#notifySpecWaiters();
          }
        },
      );
    }
    return fallback;
  }

  destroy(): void {
    ++this.#initToken;
    this.#syncPostFlash(null, false);
    safeDestroy(this.#paramsBuffer);
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#baseDesc = null;
    this.#specPipes.fill(null);
    this.#specPending.fill(false);
    this.#pendingSpecCount = 0;
    this.#usingF16 = false;
    this.#hasUploadedUniforms = false;
    this.lastUploadedBytes = 0;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#notifySpecWaiters();
  }
}

const createWeatherPass: RenderPassFactory = () => new WeatherPass();
export default createWeatherPass;
