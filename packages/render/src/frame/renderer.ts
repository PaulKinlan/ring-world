// The renderer: device, targets, uniforms, passes and one frame of work. The worker entry
// (worker.ts) drives it with requestAnimationFrame; tests and benches call `frame()`.
import {
  ART_DIAL_DEFAULTS,
  type CraftTelemetry,
  emptyViewState,
  type OutputRange,
  type Quality,
  type QualityPreset,
  type RenderPass,
  type RingSpec,
  resolveOutputRange,
  resolveQualityPreset,
  type SeasonLook,
  type ShaderDebugMode,
  type ShaderDebugProbe,
  type SidekickRenderUpdate,
  sanitizeSeasonLook,
} from '@arcward/core';
import { copyCraftTelemetry } from '../craft/telemetry.ts';
import { type Gpu, isDeviceLossError } from '../device/device.ts';
import type { FrameHooks } from './hifi-hooks.ts';
import { HifiTargets } from './hifi-targets.ts';
import type { NextGenFramePlumbing } from './nextgen-hooks.ts';
import { probeShaderDebugInPasses } from './pass-targets.ts';
import { runRendererCaptureOneShot } from './renderer-capture.ts';
import {
  destroyRendererAsync,
  destroyRendererSync,
  markRendererDeviceLost,
  setupRendererGpu,
} from './renderer-device.ts';
import { executeRendererFrame } from './renderer-frame.ts';
import {
  applyRendererCraftState,
  applyRendererShaderDebug,
  reconcileRendererPassesForRing,
  resetRendererHistory,
  startInitRendererPasses,
} from './renderer-passes.ts';
import {
  createRendererState,
  MAX_RECOVERIES,
  PASS_INIT_CONCURRENCY,
  type RendererOptions,
  type RendererState,
  type RendererStats,
  type SnapshotSource,
} from './renderer-shared.ts';
import type { SceneTargets } from './targets.ts';
import type { PostToneMapHook } from './tonemap.ts';
import { FrameUniformWriter } from './uniforms.ts';
import { emptyOrigin } from './view.ts';

export {
  isDeviceLossError,
  MAX_RECOVERIES,
  PASS_INIT_CONCURRENCY,
  type RendererOptions,
  type RendererStats,
  type SnapshotSource,
};

export class Renderer {
  readonly stats: RendererStats = {
    frames: 0,
    recoveries: 0,
    rebases: 0,
    passes: [],
    lastCpuMs: 0,
    internalWidth: 0,
    internalHeight: 0,
    outputWidth: 0,
    outputHeight: 0,
    coalescedGpuPasses: {},
  };
  readonly uniforms = new FrameUniformWriter();
  readonly origin = emptyOrigin();
  /** Shared M1.5 render targets (allocated only when `render-hifi` or an M1.5 pass is active). */
  readonly hifiTargets = new HifiTargets();
  /** Last known good camera, after interpolation and look prediction. */
  readonly view = emptyViewState();
  readonly #state: RendererState;
  readonly #markLost = (device: GPUDevice, info: GPUDeviceLostInfo, source: string): void =>
    markRendererDeviceLost(this.#state, device, info, source);

  constructor(opts: RendererOptions) {
    this.#state = createRendererState(
      opts,
      this.stats,
      this.uniforms,
      this.origin,
      this.hifiTargets,
      this.view,
    );
    if (opts.artDials) this.setArtDials(opts.artDials);
  }

  /** Accessor for opt-in next-gen Hi-Z, reactive mask, RCAS, and froxel plumbing. */
  get nextGen(): NextGenFramePlumbing {
    return this.#state.nextGen;
  }
  setHiZOcclusion(enabled: boolean): void {
    this.#state.nextGen.setHizOcclusion(enabled, this.#state.passes);
  }
  setReactiveMask(enabled: boolean): void {
    this.#state.nextGen.setReactiveMask(enabled, this.#state.passes);
  }
  setRcasSharpness(sharpness: number): void {
    this.#state.nextGen.setRcasSharpness(sharpness, this.#state.passes);
  }
  setFroxelVolumetrics(enabled: boolean): void {
    this.#state.nextGen.setFroxelVolumetrics(enabled, this.#state.passes);
  }

  /** Waits until any in-flight Stage-1/Stage-2 pass mounting settles cleanly (#6353). */
  whenPassesSettled(): Promise<void> {
    return this.#state.bootStages.waitUntilSettled(() => this.#state.initPassesPromise);
  }

  /** Creates the device and everything on it. Rejects with NoWebGpuError when there is no WebGPU. */
  async start(): Promise<Gpu> {
    this.#state.startMs = performance.now();
    return setupRendererGpu(this.#state);
  }

  get device(): GPUDevice | null {
    return this.#state.gpu?.device ?? null;
  }

  /** Milliseconds from start() to the end of the first submitted frame, or -1. */
  get firstFrameMs(): number {
    return this.#state.firstFrameMs;
  }

  /** The format the final output pass writes now (it follows the canvas range). */
  get format(): GPUTextureFormat {
    return this.#state.out?.format ?? this.#state.format;
  }

  get ring(): RingSpec | null {
    return this.#state.ring;
  }

  /** Internal scene target exposure (read-only accessor for workbenches and tests). */
  get sceneTargets(): SceneTargets {
    return this.#state.targets;
  }

  setSnapshots(view: SnapshotSource | null, input: SnapshotSource | null): void {
    this.#state.opts.view = view;
    this.#state.opts.input = input;
  }

  /**
   * Registers explicit jitter / dynamic-resolution hooks (takes precedence over a pass's
   * `frameHooks` property). Pass `null` to defer back to the active pass list.
   */
  setFrameHooks(hooks: FrameHooks | null): void {
    this.#state.explicitFrameHooks = hooks;
  }

  /** Requests a clean temporal history reset on the next rendered frame. */
  resetHistory(): void {
    resetRendererHistory(this.#state);
  }

  setRing(ring: RingSpec): void {
    const first = this.#state.ring === null;
    if (!first && this.#state.ring !== ring) {
      this.#state.pendingHistoryReset = true;
    }
    this.#state.sidekick.syncRing(ring);
    this.#state.ring = ring;
    if (!this.#state.gpu) return;
    if (first) {
      void startInitRendererPasses(this.#state, this.#state.setupGen, this.#markLost);
      return;
    }
    if (this.#state.initPassesInFlight) {
      return;
    }
    reconcileRendererPassesForRing(this.#state, ring, false, this.#markLost);
  }

  /** Active 4-tier quality preset (`low | medium | high | ultra`). */
  get qualityPreset(): QualityPreset {
    return this.#state.preset;
  }

  /**
   * Asks for a standard or extended canvas (42-hdr-sky). Takes effect at the start of the
   * next frame, never inside one. Only the final pipeline follows the new format: the post
   * pass keeps one tone map pipeline per output format.
   */
  setOutputRange(range: OutputRange): void {
    this.#state.wantedRange = resolveOutputRange(range);
  }

  /** The range last asked for. */
  get requestedOutputRange(): OutputRange {
    return this.#state.wantedRange;
  }

  /** What the output shows now: `extended` only on a canvas whose browser kept it. */
  get outputRange(): OutputRange {
    return this.#state.out?.effectiveRange ?? 'standard';
  }

  setQuality(q: Quality, preset?: QualityPreset): void {
    this.#state.quality = q;
    this.#state.preset = resolveQualityPreset(q, preset);
  }

  /** Current art-dial multipliers `[hazeScale, archBrightness, bloom, grain]`. */
  get artDials(): readonly [number, number, number, number] {
    return this.#state.artDials;
  }

  /**
   * Updates the frame art-dial multipliers `[hazeScale, archBrightness, bloom, grain]`
   * in place (zero allocation). Pass `null` to restore `ART_DIAL_DEFAULTS`.
   */
  setArtDials(dials: readonly [number, number, number, number] | null): void {
    const src = dials ?? ART_DIAL_DEFAULTS;
    for (let i = 0; i < 4; i++) {
      const v = src[i];
      this.#state.artDials[i] =
        typeof v === 'number' && Number.isFinite(v) ? v : (ART_DIAL_DEFAULTS[i] as number);
    }
  }

  /** The season look written into the frame uniforms each frame (62). Neutral until set. */
  get seasonLook(): Readonly<SeasonLook> {
    return this.#state.seasonLook;
  }

  /** Sets the season look at the camera's place (62). Allocates nothing. */
  setSeasonLook(look: Readonly<SeasonLook> | null): void {
    sanitizeSeasonLook(look, this.#state.seasonLook);
  }

  /**
   * Switches active `?flags=shader-debug*` pass mode and split divider position without
   * rebuilding pipelines or restarting workers (#265).
   */
  setShaderDebug(mode: ShaderDebugMode, splitX?: number): void {
    this.#state.shaderDebugMode = mode;
    if (splitX !== undefined && Number.isFinite(splitX)) {
      this.#state.shaderDebugSplitX = splitX;
    }
    applyRendererShaderDebug(this.#state);
  }

  /** Updates active craft telemetry in place and preserves it across async init/recovery (#331, #6321). */
  setCraftState(state: CraftTelemetry): void {
    if (this.#state.destroyed) return;
    copyCraftTelemetry(this.#state.craftState, state);
    this.#state.hasCraftState = true;
    if (
      this.#state.ecology.activateCraft(state, !this.#state.initPassesInFlight) &&
      this.#state.ring &&
      this.#state.gpu
    ) {
      reconcileRendererPassesForRing(this.#state, this.#state.ring, false, this.#markLost);
    }
    applyRendererCraftState(this.#state);
  }

  /**
   * Routes additive `?flags=sidekick` drone render updates without statically importing `sidekick`,
   * preserving pre-init updates and GPU device recovery seamlessly (#5766).
   */
  setSidekickState(update: SidekickRenderUpdate): void {
    if (!this.#state.destroyed) this.#state.sidekick.update(update, this.#state.passes);
  }

  /** Requests a 1x1 on-demand depth/normal probe from an active `ShaderDebugPass` (#265). */
  probeShaderDebug(normX: number, normY: number): Promise<ShaderDebugProbe | null> {
    return this.#state.destroyed
      ? Promise.resolve(null)
      : probeShaderDebugInPasses(this.#state.passes, normX, normY);
  }

  /** Sets the drawing buffer size from CSS pixels and device pixel ratio. */
  resize(width: number, height: number, dpr: number): void {
    if (this.#state.destroyed) return;
    if (!Number.isFinite(width) || !Number.isFinite(height) || !Number.isFinite(dpr)) return;
    if (width <= 0 || height <= 0 || dpr <= 0) return;
    const rawMax = this.#state.gpu?.device.limits.maxTextureDimension2D ?? 8192;
    const max = Number.isFinite(rawMax) && rawMax >= 1 ? Math.floor(rawMax) : 8192;
    const rawW = Math.round(width * dpr);
    const rawH = Math.round(height * dpr);
    const nextW = Math.max(1, Math.min(max, Number.isFinite(rawW) ? rawW : max));
    const nextH = Math.max(1, Math.min(max, Number.isFinite(rawH) ? rawH : max));
    const out = this.#state.out;
    const sameOut = !out || (out.width === nextW && out.height === nextH);
    if (nextW === this.#state.width && nextH === this.#state.height && sameOut) return;
    this.#state.width = nextW;
    this.#state.height = nextH;
    out?.resize(nextW, nextH);
  }

  /** Adds a hook that runs on the canvas after the tone map. Returns its remover. */
  addPostToneMapHook(hook: PostToneMapHook): () => void {
    this.#state.hooks.push(hook);
    return () => {
      const i = this.#state.hooks.indexOf(hook);
      if (i >= 0) this.#state.hooks.splice(i, 1);
    };
  }

  /** Renders a single unobstructed capture frame into a transient offscreen `TextureOutput`. */
  async captureOneShot(
    opts: { scale?: 1 | 2; maxDim?: number } = {},
    guard?: (passes: readonly RenderPass[]) => () => void,
  ): Promise<{ width: number; height: number; rgba: Uint8Array<ArrayBuffer> }> {
    return runRendererCaptureOneShot(
      this.#state,
      opts,
      guard,
      () => this.whenPassesSettled(),
      (hook) => this.addPostToneMapHook(hook),
      (nowMs) => this.frame(nowMs),
    );
  }

  /** Renders one frame. `nowMs` is this thread's performance.now() (the rAF time). */
  frame(nowMs: number = performance.now()): void {
    executeRendererFrame(this.#state, nowMs, this.#markLost);
  }

  /** Releases everything. The renderer cannot be used again. */
  destroy(): void {
    destroyRendererSync(this.#state);
  }

  /** Releases everything and waits boundedly for pending setup and `device.lost` teardown (#5942). */
  async destroyAsync(): Promise<void> {
    await destroyRendererAsync(this.#state);
  }
}
