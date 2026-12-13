// The renderer: device, targets, uniforms, passes and one frame of work. The worker entry
// (worker.ts) drives it with requestAnimationFrame; tests and benches call `frame()`.
//
// Per frame, in order: read the view and input snapshots, poll summed GPU time for dynamic
// resolution hooks, resolve internal drawing extent and optional sub-pixel jitter, interpolate
// and predict look, move the floating origin, write the 560-byte frame uniforms (including
// unjittered `prevViewProj`), clear the targets, encode the passes in ascending design-34
// `order` (handing output directly to the pass at `PASS_ORDER.post` when present, falling back
// to M1's `ToneMap` otherwise), run post-tone-map hooks, submit, and swap TAA history when a
// pass at `PASS_ORDER.resolve` ran. Code on this path allocates nothing of its own; the WebGPU
// calls that must return new objects (command encoder, the canvas texture and its view, the
// command buffer) are the only exceptions.
import {
  ART_DIAL_DEFAULTS,
  CRAFT_FLAG,
  type CraftTelemetry,
  createSeasonLook,
  emptyInputState,
  emptyViewState,
  FRAME_UNIFORMS_BYTES,
  frameMetric,
  type InputState,
  MAX_RENDER_SIDEKICKS,
  type OutputRange,
  PASS_ORDER,
  QUALITY_LEVEL_OF,
  QUALITY_PRESET_SETTINGS,
  type Quality,
  type QualityPreset,
  type RenderPass,
  type RingSpec,
  readInput,
  readView,
  renderPhaseMetric,
  resolveOutputRange,
  resolveQualityPreset,
  type SeasonLook,
  type ShaderDebugMode,
  type ShaderDebugProbe,
  SIM_TICK_MS,
  type SidekickRenderState,
  type SidekickRenderUpdate,
  type SnapshotViews,
  sanitizeSeasonLook,
  type ViewState,
} from '@arcward/core';
import { gpuErrorScope, type Hist, nowEpoch, obs } from '@arcward/obs';
import {
  copyCraftTelemetry,
  defaultCraftTelemetry,
  type MutableCraftTelemetry,
} from '../craft/telemetry.ts';
import { createGpu, type Gpu, isDeviceLossError, NoWebGpuError } from '../device/device.ts';
import { GpuTimer, MAX_SEGMENTS } from '../device/gpu-timer.ts';
import {
  alignedBytesPerRow,
  computeCaptureDimensions,
  DEFAULT_CAPTURE_MAX_DIM,
  unpackReadbackRows,
} from './capture.ts';
import { ColorPassCoalescer } from './coalesce.ts';
import { type CoalescedGpuGroups, CoalescedGpuTelemetry } from './coalesce-telemetry.ts';
import {
  beginPostPassContext,
  clearPostOverlayContext,
  encodeFallbackToneMap,
  endPostPassContext,
  type FrameHookPass,
  type FrameHooks,
  findFrameHooks,
  finishPostOverlayFrame,
  hasPostOverlayPass,
  NO_INTERNAL_PIXEL_CAP_FLAG,
  needsHifiTargets,
  prepassCanEncode,
  resolveInternalSize,
  sortPassesInOrder,
  syncPostOverlayContextForPass,
} from './hifi-hooks.ts';
import { HifiTargets } from './hifi-targets.ts';
import {
  createInitialFrameContext,
  type NextGenFrameContext,
  NextGenFramePlumbing,
  type NextGenRendererOptions,
} from './nextgen-hooks.ts';
import { CanvasOutput, type Output, TextureOutput } from './output.ts';
import {
  isPassEnabled,
  type LazyPassEntry,
  type PassEntry,
  type PassMeta,
  type PassModule,
} from './pass-filter.ts';
import { discoverLazyPasses, LazyEcology, lazySlot } from './passes-lazy.ts';
import { SceneTargets } from './targets.ts';
import { type PostToneMapHook, ToneMap } from './tonemap.ts';
import { FrameUniformWriter, type UniformInputs } from './uniforms.ts';
import { emptyOrigin, interpolateView, tickAlpha, updateOrigin } from './view.ts';

/** Device losses recovered per session before giving up (plan section 8). */
export const MAX_RECOVERIES = 3;

/** Backoff delays between device-recreation retries after GPU device loss/TDR (#5315). */
const DEFAULT_RECOVERY_RETRY_DELAYS_MS: readonly number[] = [150, 350, 750];

/**
 * Maximum render passes initialized concurrently in `#initPasses` and `#mountAdditionalPasses` (#5009).
 * Keeps multi-threaded Dawn/Metal shader compilation saturated while bounding peak synchronous
 * main-thread shader-module creation work and compiler memory.
 */
export const PASS_INIT_CONCURRENCY = 8;

export { isDeviceLossError };

const DEFAULT_FRAME_MS = 1000 / 60;
const MAX_FRAME_DELTA_MS = 250;
/**
 * Minimum order of the opaque-to-sky color pass band (`PASS_ORDER.terrain` = 200) coalesced ahead
 * of `PASS_ORDER.sceneCopy` (270) so `HifiSkyPass` (260) and `SkyDelightersPass` (265) can append
 * directly into the open TBDR `(colorView, depthView)` render pass left by the final opaque drawer
 * (`TerrainPass`, `DiggingPass`, `TreesPass`, or `GroundCoverPass`), eliminating an extra full-res
 * `rgba16float` load/store + `depth32float` load before `SceneCopyPass` (#736).
 */
const OPAQUE_SKY_COALESCE_START_ORDER = PASS_ORDER.terrain;

/** What the renderer reads snapshots through: @arcward/transport's SnapshotReader fits. */
export interface SnapshotSource {
  read<S>(fn: (v: SnapshotViews, out: S) => boolean, out: S): boolean;
  sequence(): number;
}

export interface RendererOptions extends NextGenRendererOptions {
  /** Where frames are shown. Leave out to draw into a texture of `size` instead (tests, benches). */
  canvas?: OffscreenCanvas | HTMLCanvasElement;
  /** Drawing size without a canvas, device pixels. Default 640 x 360. */
  size?: { width: number; height: number };
  flags: ReadonlySet<string>;
  quality: Quality;
  /** Optional 4-tier quality preset (`low | medium | high | ultra`, #4603). */
  preset?: QualityPreset;
  /** Default: every `src/*\/pass.ts` found in this package, filtered and loaded lazily by flags. */
  passes?: readonly PassEntry[];
  /** Optional lazy pass descriptors (overrides package glob discovery when `passes` is omitted). */
  lazyPasses?: readonly LazyPassEntry[];
  /** Let the canvas texture be copied (screenshots in tests and benches). Default false. */
  readable?: boolean;
  /**
   * What the canvas should show (docs/design/42-hdr-sky.md). Default `standard`: today's
   * canvas. `extended` is applied before the first frame that has the post pass, and only
   * if the browser keeps it. Ignored without a canvas.
   */
  outputRange?: OutputRange;
  /** For tests: a GPU object other than navigator.gpu. */
  gpu?: GPU;
  view?: SnapshotSource | null;
  input?: SnapshotSource | null;
  /** The device was lost more than MAX_RECOVERIES times, or never came up. */
  onFatal?: (reason: string) => void;
  /** After each device (re)creation. */
  onDevice?: (gpu: Gpu) => void;
  /**
   * After a set of passes is created and installed: on the first ring and again after each
   * device recovery. Lets the page hand passes what they need from outside the renderer,
   * such as the worldgen job pool (issue #148).
   */
  onPasses?: (passes: readonly RenderPass[], ring: RingSpec) => void;
  /** Initial art-dial multipliers `[hazeScale, archBrightness, bloom, grain]`. Defaults to `ART_DIAL_DEFAULTS`. */
  artDials?: readonly [number, number, number, number];
  /** Optional backoff delays (ms) between device-recreation retries after device loss (#5315). */
  recoveryRetryDelaysMs?: readonly number[];
}

export interface RendererStats {
  frames: number;
  recoveries: number;
  rebases: number;
  /** Names of the passes running, in order. */
  passes: string[];
  lastCpuMs: number;
  /** Internal scene drawing resolution in px (equals output when dynamic scaling is inactive). */
  internalWidth: number;
  internalHeight: number;
  /** Final presented output resolution in px. */
  outputWidth: number;
  outputHeight: number;
  /** Downstream passes whose draws coalesced into each host pass's open color render pass (#5746). */
  coalescedGpuPasses?: CoalescedGpuGroups;
}

interface Hists {
  read: Hist;
  uniforms: Hist;
  encode: Hist;
  submit: Hist;
  frame: Hist;
}

interface CraftLookaheadTarget {
  setCraftLookaheadState(state: CraftTelemetry, enabled: boolean): void;
}

interface CraftPassTarget {
  setCraftState(state: CraftTelemetry): void;
}

interface SidekickPassTarget {
  setSidekickState(update: SidekickRenderUpdate): void;
}

interface ShaderDebugPassTarget {
  setMode(mode: ShaderDebugMode): void;
  setSplitX(splitX: number): void;
  requestProbe(normX: number, normY: number): Promise<ShaderDebugProbe | null>;
}

/**
 * Per-frame pass gate exposed structurally by `HullPass` (`#4953`, `#5174`) so `Renderer` can
 * skip passes suppressed outside the ring without eagerly importing the lazy `hull` pass module.
 */
interface FramePassGate {
  readonly outside: boolean;
  setOutside(outside: boolean, passes: readonly RenderPass[]): boolean;
  shouldEncode(pass: Pick<RenderPass, 'name' | 'order'>): boolean;
}

interface FrameGatePass extends RenderPass {
  readonly outside: boolean;
  readonly gate: FramePassGate;
}

interface PassSlot {
  readonly id: string;
  meta: PassMeta | undefined;
  module: PassModule | null;
  readonly load: (() => Promise<PassModule>) | null;
  loadPromise: Promise<PassModule> | null;
}

/**
 * A pass whose behaviour depends on render flags beyond its own creation flag (for example the sky
 * pass under `cylinder-light-sources`). The Renderer calls `setRenderFlags` with the worker's flags
 * once each time the pass is mounted, before its first `encode`.
 */
interface RenderFlagsTarget {
  setRenderFlags(flags: ReadonlySet<string>): void;
}

const takesRenderFlags = (p: RenderPass | undefined): p is RenderPass & RenderFlagsTarget =>
  Boolean(p && typeof (p as Partial<RenderFlagsTarget>).setRenderFlags === 'function');

const takesCraftLookahead = (p: RenderPass): p is RenderPass & CraftLookaheadTarget =>
  typeof (p as Partial<CraftLookaheadTarget>).setCraftLookaheadState === 'function';

const isCraftPass = (p: RenderPass | undefined): p is RenderPass & CraftPassTarget =>
  Boolean(
    p && p.name === 'craft' && typeof (p as Partial<CraftPassTarget>).setCraftState === 'function',
  );

const isSidekickPass = (p: RenderPass | undefined): p is RenderPass & SidekickPassTarget =>
  Boolean(
    p &&
      p.name === 'sidekick' &&
      typeof (p as Partial<SidekickPassTarget>).setSidekickState === 'function',
  );

function isValidSidekickState(state: SidekickRenderState | null | undefined): boolean {
  if (!state || typeof state !== 'object' || !state.sidekick) return false;
  const { pos, look } = state.pose ?? {};
  return (
    !!pos &&
    !!look &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h) &&
    Number.isFinite(look.yaw)
  );
}

const isShaderDebugPass = (p: RenderPass | undefined): p is RenderPass & ShaderDebugPassTarget =>
  Boolean(
    p &&
      typeof (p as Partial<ShaderDebugPassTarget>).setMode === 'function' &&
      typeof (p as Partial<ShaderDebugPassTarget>).setSplitX === 'function' &&
      typeof (p as Partial<ShaderDebugPassTarget>).requestProbe === 'function',
  );

const isFrameGatePass = (p: RenderPass | undefined): p is FrameGatePass => {
  if (!p) return false;
  const candidate = p as Partial<FrameGatePass>;
  return (
    typeof candidate.outside === 'boolean' &&
    typeof candidate.gate === 'object' &&
    candidate.gate !== null &&
    typeof candidate.gate.outside === 'boolean' &&
    typeof candidate.gate.setOutside === 'function' &&
    typeof candidate.gate.shouldEncode === 'function'
  );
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
  readonly view: ViewState = emptyViewState();
  readonly #opts: RendererOptions;
  readonly #ecology: LazyEcology;
  #slots: PassSlot[] | null;
  readonly #mountedSlots = new Map<RenderPass, PassSlot>();
  readonly #droppedSlots = new Set<PassSlot>();
  readonly #targets = new SceneTargets();
  readonly #coalescer = new ColorPassCoalescer();
  readonly #coalesceTelemetry = new CoalescedGpuTelemetry();
  #latestGpuTotalMs = -1;
  readonly #internalSize = new Int32Array(2);
  readonly #jitterScratch = new Float32Array(2);
  #snap: ViewState = emptyViewState();
  /** Read target: promoted to #snap only when the seqlock read succeeds. */
  #stage: ViewState = emptyViewState();
  readonly #input: InputState = emptyInputState();
  readonly #toCamera = new Float64Array(3);
  readonly #artDials: [number, number, number, number] = [...ART_DIAL_DEFAULTS];
  readonly #seasonLook: SeasonLook = createSeasonLook();
  readonly #uniformInputs: UniformInputs = {
    view: this.view,
    ring: null,
    toCamera: this.#toCamera,
    width: 1,
    height: 1,
    outputWidth: 1,
    outputHeight: 1,
    jitterX: 0,
    jitterY: 0,
    frameIndex: 0,
    exposure: 1,
    artDials: this.#artDials,
    season: this.#seasonLook,
    resetHistory: false,
  };
  readonly #commands: GPUCommandBuffer[] = [];
  readonly #hooks: PostToneMapHook[] = [];
  readonly #hist: Hists;
  readonly #nextGen: NextGenFramePlumbing;
  readonly #ctx: NextGenFrameContext;
  #explicitFrameHooks: FrameHooks | null = null;
  #passFrameHooks: FrameHooks | null = null;
  #hifiActive = false;
  readonly #capInternalPixels: boolean;
  #hasResolvePass = false;
  #obsOutW = -1;
  #obsOutH = -1;
  #obsIntW = -1;
  #obsIntH = -1;
  #obsQuality = '';
  #obsCap = true;
  #postPassIndex = -1;
  #frameGatePass: FrameGatePass | null = null;
  #pendingHistoryReset = false;
  #frameSeq = 0;
  #lastFrameNowMs = Number.NaN;
  #gpu: Gpu | null = null;
  #out: Output | null = null;
  #width: number;
  #height: number;
  #format: GPUTextureFormat = 'bgra8unorm';
  /** The range asked for; the canvas follows it at the next frame boundary. */
  #wantedRange: OutputRange = 'standard';
  #capturing = false;
  #uniformBuffer: GPUBuffer | null = null;
  #toneMap: ToneMap | null = null;
  #timer: GpuTimer | null = null;
  #passes: RenderPass[] = [];
  #ring: RingSpec | null = null;
  #quality: Quality;
  #preset: QualityPreset;
  #lastTick = -1;
  #tickArrivalMs = 0;
  #startMs = 0;
  #firstFrameMs = -1;
  #destroyed = false;
  /**
   * The device known to be lost (#5163), set synchronously the moment loss is seen (from
   * `device.lost`, a loss-shaped pass-init rejection, or a loss-shaped uncaptured error) so
   * in-flight pass inits stop, their rejections are not reported per pass, and `frame()` stops
   * encoding/submitting before the async `device.lost` promise or recovery catch up.
   */
  #lostDevice: GPUDevice | null = null;
  #setupGen = 0;
  #recoveryToken = 0;
  #cancelRecoveryWait: (() => void) | null = null;
  #reconcileGen = 0;
  #initPassesInFlight = false;
  #encoding = false;
  #shaderDebugMode: ShaderDebugMode | null = null;
  #shaderDebugSplitX: number | undefined;
  #hasCraftState = false;
  readonly #craftState: MutableCraftTelemetry = defaultCraftTelemetry();
  readonly #sidekickStates = new Map<string, SidekickRenderState>();

  constructor(opts: RendererOptions) {
    this.#opts = opts;
    this.#ecology = new LazyEcology(opts.flags);
    this.#quality = opts.quality;
    this.#preset = resolveQualityPreset(opts.quality, opts.preset);
    this.#wantedRange = resolveOutputRange(opts.outputRange);
    // With a canvas, its own size until the first resize; without, `size`.
    const rawW = opts.size?.width ?? 640;
    const rawH = opts.size?.height ?? 360;
    this.#width = opts.canvas ? 0 : Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 640;
    this.#height = opts.canvas ? 0 : Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 360;
    this.#slots = opts.passes
      ? opts.passes.map((e) => ({
          id: e.id,
          meta: e.module,
          module: e.module,
          load: null,
          loadPromise: null,
        }))
      : (opts.lazyPasses?.map(lazySlot) ?? null);
    this.#hifiActive = opts.flags.has('render-hifi');
    this.#capInternalPixels = !opts.flags.has(NO_INTERNAL_PIXEL_CAP_FLAG);
    if (opts.artDials) this.setArtDials(opts.artDials);
    this.#hist = {
      read: obs.hist(renderPhaseMetric('read')),
      uniforms: obs.hist(renderPhaseMetric('uniforms')),
      encode: obs.hist(renderPhaseMetric('encode')),
      submit: obs.hist(renderPhaseMetric('submit')),
      frame: obs.hist(frameMetric('render')),
    };
    this.#nextGen = new NextGenFramePlumbing(opts);
    this.#ctx = createInitialFrameContext(
      this.view,
      opts.quality,
      this.#passes,
      this.uniforms.artDials,
      DEFAULT_FRAME_MS / 1000,
    );
  }

  /** Accessor for opt-in next-gen Hi-Z, reactive mask, RCAS, and froxel plumbing. */
  get nextGen(): NextGenFramePlumbing {
    return this.#nextGen;
  }
  setHiZOcclusion(enabled: boolean): void {
    this.#nextGen.setHizOcclusion(enabled, this.#passes);
  }
  setReactiveMask(enabled: boolean): void {
    this.#nextGen.setReactiveMask(enabled, this.#passes);
  }
  setRcasSharpness(sharpness: number): void {
    this.#nextGen.setRcasSharpness(sharpness, this.#passes);
  }
  setFroxelVolumetrics(enabled: boolean): void {
    this.#nextGen.setFroxelVolumetrics(enabled, this.#passes);
  }

  /** Creates the device and everything on it. Rejects with NoWebGpuError when there is no WebGPU. */
  async start(): Promise<Gpu> {
    this.#startMs = performance.now();
    return this.#setup();
  }

  get device(): GPUDevice | null {
    return this.#gpu?.device ?? null;
  }

  /** Milliseconds from start() to the end of the first submitted frame, or -1. */
  get firstFrameMs(): number {
    return this.#firstFrameMs;
  }

  /** The format the final output pass writes now (it follows the canvas range). */
  get format(): GPUTextureFormat {
    return this.#out?.format ?? this.#format;
  }

  get ring(): RingSpec | null {
    return this.#ring;
  }

  /** Internal scene target exposure (read-only accessor for workbenches and tests). */
  get sceneTargets(): SceneTargets {
    return this.#targets;
  }

  setSnapshots(view: SnapshotSource | null, input: SnapshotSource | null): void {
    this.#opts.view = view;
    this.#opts.input = input;
  }

  /**
   * Registers explicit jitter / dynamic-resolution hooks (takes precedence over a pass's
   * `frameHooks` property). Pass `null` to defer back to the active pass list.
   */
  setFrameHooks(hooks: FrameHooks | null): void {
    this.#explicitFrameHooks = hooks;
  }

  /** Requests a clean temporal history reset on the next rendered frame. */
  resetHistory(): void {
    this.#pendingHistoryReset = true;
    this.uniforms.resetHistory();
  }

  setRing(ring: RingSpec): void {
    const prev = this.#ring;
    const first = prev === null;
    if (!first && prev !== ring) {
      this.#pendingHistoryReset = true;
      if (
        prev.seed !== ring.seed ||
        prev.circumferenceM !== ring.circumferenceM ||
        prev.ends !== ring.ends
      ) {
        this.#sidekickStates.clear();
      }
    }
    this.#ring = ring;
    if (!this.#gpu) return;
    if (first) {
      void this.#initPasses(this.#setupGen);
      return;
    }
    if (this.#initPassesInFlight) {
      // Initial pass initialization is in flight and will reconcile against the latest #ring.
      return;
    }
    this.#reconcilePassesForRing(ring, false);
  }

  /** Active 4-tier quality preset (`low | medium | high | ultra`). */
  get qualityPreset(): QualityPreset {
    return this.#preset;
  }

  /**
   * Asks for a standard or extended canvas (42-hdr-sky). Takes effect at the start of the
   * next frame, never inside one. Only the final pipeline follows the new format: the post
   * pass keeps one tone map pipeline per output format.
   */
  setOutputRange(range: OutputRange): void {
    this.#wantedRange = resolveOutputRange(range);
  }

  /** The range last asked for. */
  get requestedOutputRange(): OutputRange {
    return this.#wantedRange;
  }

  /** What the output shows now: `extended` only on a canvas whose browser kept it. */
  get outputRange(): OutputRange {
    return this.#out?.effectiveRange ?? 'standard';
  }

  setQuality(q: Quality, preset?: QualityPreset): void {
    this.#quality = q;
    this.#preset = resolveQualityPreset(q, preset);
  }

  /** Current art-dial multipliers `[hazeScale, archBrightness, bloom, grain]`. */
  get artDials(): readonly [number, number, number, number] {
    return this.#artDials;
  }

  /**
   * Updates the frame art-dial multipliers `[hazeScale, archBrightness, bloom, grain]`
   * in place (zero allocation). Pass `null` to restore `ART_DIAL_DEFAULTS`.
   */
  setArtDials(dials: readonly [number, number, number, number] | null): void {
    const src = dials ?? ART_DIAL_DEFAULTS;
    for (let i = 0; i < 4; i++) {
      const v = src[i];
      this.#artDials[i] =
        typeof v === 'number' && Number.isFinite(v) ? v : (ART_DIAL_DEFAULTS[i] as number);
    }
  }

  /** The season look written into the frame uniforms each frame (62). Neutral until set. */
  get seasonLook(): Readonly<SeasonLook> {
    return this.#seasonLook;
  }

  /**
   * Sets the season look at the camera's place (docs/design/62-the-land-through-the-year.md):
   * sanitised (clamped, non-finite fields neutral) and written into `frame.season` /
   * `frame.seasonExtra` from the next frame on. `null` restores the neutral look, today's
   * look. Allocates nothing.
   */
  setSeasonLook(look: Readonly<SeasonLook> | null): void {
    sanitizeSeasonLook(look, this.#seasonLook);
  }

  /**
   * Switches active `?flags=shader-debug*` pass mode and split divider position without
   * rebuilding pipelines or restarting workers (#265).
   */
  setShaderDebug(mode: ShaderDebugMode, splitX?: number): void {
    this.#shaderDebugMode = mode;
    if (splitX !== undefined && Number.isFinite(splitX)) {
      this.#shaderDebugSplitX = splitX;
    }
    this.#applyShaderDebugState();
  }

  /**
   * Updates the active `?flags=craft` pass telemetry snapshot in place without rebuilding passes
   * and preserves it across async pass initialization and GPU device recovery (#331).
   */
  setCraftState(state: CraftTelemetry): void {
    if (this.#destroyed) return;
    copyCraftTelemetry(this.#craftState, state);
    this.#hasCraftState = true;
    this.#applyCraftState();
  }

  /**
   * Routes additive `?flags=sidekick` drone render updates without statically importing `sidekick`,
   * preserving pre-init updates and GPU device recovery seamlessly (#5766).
   */
  setSidekickState(update: SidekickRenderUpdate): void {
    if (this.#destroyed || !update || typeof update !== 'object') return;
    let normalized: SidekickRenderUpdate;
    if (update.state === null) {
      if (typeof update.sidekick === 'string' && update.sidekick.length > 0) {
        this.#sidekickStates.delete(update.sidekick);
        normalized = { state: null, sidekick: update.sidekick };
      } else {
        this.#sidekickStates.clear();
        normalized = { state: null };
      }
    } else if (isValidSidekickState(update.state)) {
      const s = update.state;
      if (
        !this.#sidekickStates.has(s.sidekick) &&
        this.#sidekickStates.size >= MAX_RENDER_SIDEKICKS
      ) {
        const oldestKey = this.#sidekickStates.keys().next().value;
        if (oldestKey !== undefined) this.#sidekickStates.delete(oldestKey);
      }
      this.#sidekickStates.set(s.sidekick, s);
      normalized = { state: s };
    } else {
      return;
    }
    for (let i = 0; i < this.#passes.length; i++) {
      const p = this.#passes[i];
      if (isSidekickPass(p)) {
        p.setSidekickState(normalized);
      }
    }
  }

  /** Requests a 1x1 on-demand depth/normal probe from an active `ShaderDebugPass` (#265). */
  probeShaderDebug(normX: number, normY: number): Promise<ShaderDebugProbe | null> {
    if (this.#destroyed) return Promise.resolve(null);
    for (let i = 0; i < this.#passes.length; i++) {
      const p = this.#passes[i];
      if (isShaderDebugPass(p)) {
        return p.requestProbe(normX, normY);
      }
    }
    return Promise.resolve(null);
  }

  /** Sets the drawing buffer size from CSS pixels and device pixel ratio. */
  resize(width: number, height: number, dpr: number): void {
    if (!Number.isFinite(width) || !Number.isFinite(height) || !Number.isFinite(dpr)) return;
    if (width <= 0 || height <= 0 || dpr <= 0) return;
    const rawMax = this.#gpu?.device.limits.maxTextureDimension2D ?? 8192;
    const max = Number.isFinite(rawMax) && rawMax >= 1 ? Math.floor(rawMax) : 8192;
    const rawW = Math.round(width * dpr);
    const rawH = Math.round(height * dpr);
    this.#width = Math.max(1, Math.min(max, Number.isFinite(rawW) ? rawW : max));
    this.#height = Math.max(1, Math.min(max, Number.isFinite(rawH) ? rawH : max));
    this.#out?.resize(this.#width, this.#height);
  }

  /** Adds a hook that runs on the canvas after the tone map. Returns its remover. */
  addPostToneMapHook(hook: PostToneMapHook): () => void {
    this.#hooks.push(hook);
    return () => {
      const i = this.#hooks.indexOf(hook);
      if (i >= 0) this.#hooks.splice(i, 1);
    };
  }

  /**
   * Renders a single unobstructed frame into a transient off-screen `TextureOutput` matching the
   * active output format (optionally supersampled at `2×`, clamped to `maxDim` and the GPU's
   * `maxTextureDimension2D`), reads tightly packed RGBA8 bytes back, and immediately restores the
   * live output target so steady-state frames carry zero `COPY_SRC` overhead (#251).
   */
  async captureOneShot(opts: { scale?: 1 | 2; maxDim?: number } = {}): Promise<{
    width: number;
    height: number;
    rgba: Uint8Array<ArrayBuffer>;
  }> {
    const gpu = this.#gpu;
    const prevOut = this.#out;
    if (this.#destroyed || !gpu || !prevOut) throw new Error('renderer is not ready');
    if (this.#capturing) throw new Error('frame capture already in progress');
    if (prevOut.width <= 0 || prevOut.height <= 0) throw new Error('renderer output has zero size');
    const device = gpu.device;
    const baseW = prevOut.width;
    const baseH = prevOut.height;
    const target = computeCaptureDimensions(
      baseW,
      baseH,
      opts.scale ?? 1,
      opts.maxDim ?? DEFAULT_CAPTURE_MAX_DIM,
      device.limits.maxTextureDimension2D,
    );
    const resized = target.width !== baseW || target.height !== baseH;
    // Captures are always the standard picture (42, choice H3), whatever the canvas is.
    const captureFormat = prevOut instanceof CanvasOutput ? prevOut.standardFormat : prevOut.format;
    const tempOut = new TextureOutput(device, target.width, target.height, captureFormat);
    let width = 0;
    let height = 0;
    let bytesPerRow = 0;
    let staging: GPUBuffer | null = null;
    let mapped = false;
    this.#capturing = true;
    const bufCopyDst = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
    const bufMapRead = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.MAP_READ : 0x0001;
    const mapRead = typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 0x0001;
    const remove = this.addPostToneMapHook((encoder, _view, texture) => {
      width = texture.width;
      height = texture.height;
      bytesPerRow = alignedBytesPerRow(width);
      staging = device.createBuffer({
        label: 'postcard-readback',
        size: bytesPerRow * height,
        usage: bufCopyDst | bufMapRead,
      });
      encoder.copyTextureToBuffer({ texture }, { buffer: staging, bytesPerRow }, { width, height });
    });
    try {
      try {
        this.#out = tempOut;
        if (resized) this.#pendingHistoryReset = true;
        this.frame(performance.now());
      } finally {
        remove();
        if (this.#out === tempOut) this.#out = prevOut;
        if (resized) this.#pendingHistoryReset = true;
      }
      const buf = staging as GPUBuffer | null;
      if (!buf || width <= 0 || height <= 0) throw new Error('capture frame did not execute');
      await buf.mapAsync(mapRead);
      mapped = true;
      if (this.#destroyed || this.#gpu?.device !== device) {
        throw new Error('renderer destroyed during frame capture');
      }
      const src = new Uint8Array(buf.getMappedRange());
      const rgba = unpackReadbackRows(
        src,
        width,
        height,
        bytesPerRow,
        captureFormat.startsWith('bgra'),
      );
      return { width, height, rgba };
    } finally {
      const buf = staging as GPUBuffer | null;
      if (buf) {
        if (mapped) {
          try {
            buf.unmap();
          } catch {
            // Buffer may already be unmapped or destroyed on device loss.
          }
        }
        try {
          buf.destroy();
        } catch {
          // Ignore cleanup errors on lost device.
        }
      }
      try {
        tempOut.destroy();
      } catch {
        // Ignore cleanup errors on lost device.
      }
      this.#capturing = false;
    }
  }

  /** Renders one frame. `nowMs` is this thread's performance.now() (the rAF time). */
  frame(nowMs: number = performance.now()): void {
    const gpu = this.#gpu;
    const out = this.#out;
    const uniforms = this.#uniformBuffer;
    const toneMap = this.#toneMap;
    const timer = this.#timer;
    if (!gpu || !out || !uniforms || !toneMap || !timer || this.#encoding) return;
    // A lost device turns every command buffer invalid: encode/submit nothing until recovery (#5163).
    if (this.#lostDevice === gpu.device) return;
    // Frame boundary: the one place the canvas may change range. The M1 fallback tone map
    // only knows the standard encoding, so extended waits for (and needs) the post pass.
    if (out instanceof CanvasOutput) {
      const range =
        this.#wantedRange === 'extended' && this.#postPassIndex >= 0 ? 'extended' : 'standard';
      if (out.requestedRange !== range) out.setOutputRange(range);
    }
    const device = gpu.device;
    const h = this.#hist;
    obs.frame();
    const t0 = performance.now();
    const safeNowMs = Number.isFinite(nowMs) ? nowMs : t0;

    const rawDeltaMs = Number.isFinite(this.#lastFrameNowMs)
      ? safeNowMs - this.#lastFrameNowMs
      : DEFAULT_FRAME_MS;
    const rafDeltaMs =
      rawDeltaMs > 0 && rawDeltaMs <= MAX_FRAME_DELTA_MS ? rawDeltaMs : DEFAULT_FRAME_MS;
    this.#lastFrameNowMs = safeNowMs;

    // 1. Snapshots.
    const view = this.#opts.view;
    if (view?.read(readView, this.#stage)) {
      const s = this.#snap;
      this.#snap = this.#stage;
      this.#stage = s;
      if (this.#snap.tick !== this.#lastTick) {
        this.#lastTick = this.#snap.tick;
        this.#tickArrivalMs = safeNowMs;
      }
    }
    const input = this.#opts.input;
    const haveInput = !!input && input.sequence() !== 0 && input.read(readInput, this.#input);
    const t1 = performance.now();

    // 2. Dynamic resolution, jitter, camera, origin, uniforms.
    const ring = this.#ring;
    const qualityLevel = QUALITY_LEVEL_OF[this.#quality];
    const activePreset = this.#preset;
    const tierSettings = QUALITY_PRESET_SETTINGS[activePreset];
    const activeHooks = this.#explicitFrameHooks ?? this.#passFrameHooks;
    activeHooks?.setQualityPreset?.(activePreset);
    const gpuMs = this.#latestGpuTotalMs;
    if (gpuMs >= 0) {
      this.#latestGpuTotalMs = -1;
      activeHooks?.gpuSample?.(gpuMs);
    }

    const outputWidth = Number.isFinite(out.width) && out.width >= 1 ? Math.floor(out.width) : 1;
    const outputHeight =
      Number.isFinite(out.height) && out.height >= 1 ? Math.floor(out.height) : 1;
    const maxDim = device.limits.maxTextureDimension2D;
    resolveInternalSize(
      outputWidth,
      outputHeight,
      qualityLevel,
      ring ? activeHooks : null,
      rafDeltaMs,
      maxDim,
      this.#internalSize,
      this.#capInternalPixels,
      tierSettings,
    );
    const width = this.#internalSize[0] as number;
    const height = this.#internalSize[1] as number;
    if (
      outputWidth !== this.#obsOutW ||
      outputHeight !== this.#obsOutH ||
      width !== this.#obsIntW ||
      height !== this.#obsIntH ||
      qualityLevel !== this.#obsQuality ||
      this.#capInternalPixels !== this.#obsCap
    ) {
      this.#obsOutW = outputWidth;
      this.#obsOutH = outputHeight;
      this.#obsIntW = width;
      this.#obsIntH = height;
      this.#obsQuality = qualityLevel;
      this.#obsCap = this.#capInternalPixels;
      obs.event('render.size', {
        ow: outputWidth,
        oh: outputHeight,
        iw: width,
        ih: height,
        quality: qualityLevel,
        cap: this.#capInternalPixels,
      });
    }

    let jitterX = 0;
    let jitterY = 0;
    if (ring && activeHooks?.jitter && tierSettings.taa) {
      this.#jitterScratch[0] = 0;
      this.#jitterScratch[1] = 0;
      activeHooks.jitter(this.stats.frames, width, height, qualityLevel, this.#jitterScratch);
      const rawJx = this.#jitterScratch[0] as number;
      const rawJy = this.#jitterScratch[1] as number;
      jitterX = Number.isFinite(rawJx) ? rawJx : 0;
      jitterY = Number.isFinite(rawJy) ? rawJy : 0;
    }

    if (ring) {
      // Sim stamps ticks in epoch ms (core view-snapshot.ts); fall back to when this thread
      // first saw the tick if the stamp is missing.
      const epoch = nowEpoch();
      const stamped = Math.abs(epoch - this.#snap.tickTimeMs) < 1000;
      const alpha = stamped
        ? tickAlpha(epoch, this.#snap.tickTimeMs, SIM_TICK_MS)
        : tickAlpha(safeNowMs, this.#tickArrivalMs, SIM_TICK_MS);
      interpolateView(this.#snap, this.#input, haveInput, alpha, ring.circumferenceM, this.view);
      if (updateOrigin(this.origin, this.view, ring.circumferenceM, this.#toCamera)) {
        this.stats.rebases++;
        obs.count('render.rebase', 1);
      }
    } else {
      interpolateView(this.#snap, this.#input, haveInput, 1, 1 << 30, this.view);
      this.#toCamera.fill(0);
    }

    const ui = this.#uniformInputs;
    ui.ring = ring;
    ui.width = width;
    ui.height = height;
    ui.outputWidth = outputWidth;
    ui.outputHeight = outputHeight;
    ui.jitterX = jitterX;
    ui.jitterY = jitterY;
    ui.frameIndex = this.stats.frames;
    ui.cloudShadow = undefined;
    ui.artDials = this.#artDials;
    ui.season = this.#seasonLook;
    ui.resetHistory = this.#pendingHistoryReset;
    let sideChanged = false;
    let activeGate: FramePassGate | null = null;
    const gatePass = this.#frameGatePass;
    if (ring && gatePass) {
      try {
        sideChanged = gatePass.gate.setOutside(gatePass.outside, this.#passes);
        if (sideChanged) {
          this.uniforms.resetHistory();
          ui.resetHistory = true;
        }
        if (gatePass.gate.outside) activeGate = gatePass.gate;
      } catch (e) {
        this.#dropPass(gatePass, e, 'frameGate');
      }
    }
    if (ring) {
      const passes = this.#passes;
      for (let i = 0; i < passes.length; i++) {
        const p = passes[i] as FrameHookPass;
        if (!p.prepareFrameUniforms) continue;
        if (activeGate && !activeGate.shouldEncode(p)) continue;
        try {
          p.prepareFrameUniforms(ring, this.view, this.view.timeS, this.#quality, ui);
        } catch (e) {
          this.#dropPass(p, e, 'prepareFrameUniforms');
          activeGate = this.#frameGatePass?.gate.outside ? this.#frameGatePass.gate : null;
          i--;
        }
      }
    }
    const data = this.uniforms.write(ui);
    const shouldResetHistory = this.#pendingHistoryReset || this.uniforms.teleported;
    this.#pendingHistoryReset = false;
    if (shouldResetHistory && !sideChanged) {
      this.#notifyResetHistory();
    }
    device.queue.writeBuffer(uniforms, 0, data.buffer, data.byteOffset, FRAME_UNIFORMS_BYTES);
    const t2 = performance.now();

    // 3. Encode.
    this.#targets.ensure(device, width, height);
    const targets = this.#targets;
    const ctx = this.#ctx;
    ctx.device = device;
    ctx.colorView = targets.colorView as GPUTextureView;
    ctx.depthView = targets.depthView as GPUTextureView;
    ctx.frameUniforms = uniforms;
    ctx.origin.absS = this.origin.ts0 * 64 + this.origin.s;
    ctx.origin.u = this.origin.u;
    ctx.origin.h = this.origin.h;
    ctx.timeS = this.view.timeS;
    ctx.quality = this.#quality;
    ctx.width = width;
    ctx.height = height;
    ctx.passes = this.#passes;
    ctx.prepassRan = false;
    ctx.frameSeq = ++this.#frameSeq;
    ctx.resolvedHistory = false;
    ctx.dtS = rafDeltaMs / 1000;
    ctx.outputView = undefined;
    ctx.outputTexture = undefined;
    // The output's own format: a capture's texture, or the canvas in its current range.
    ctx.outputFormat = out.format;
    ctx.outputRange = out.effectiveRange;
    ctx.postToneMapHooks = undefined;
    ctx.postToneMapHooksRan = false;
    ctx.artDials = this.uniforms.artDials;
    ctx.preset = activePreset;
    ctx.tierSettings = tierSettings;

    if (this.#hifiActive) {
      this.hifiTargets.ensure(device, qualityLevel, width, height, outputWidth, outputHeight);
      this.hifiTargets.frame.sceneColorTexture = targets.color ?? undefined;
      this.hifiTargets.frame.sceneDepthTexture = targets.depth ?? undefined;
      ctx.targets = this.hifiTargets.frame;
    } else {
      ctx.targets = undefined;
    }

    this.#encoding = true;
    let encoder: GPUCommandEncoder;
    let postEncoded = false;
    let timerResolved = false;
    try {
      encoder = device.createCommandEncoder();
      const passEncoder = timer.begin(encoder);
      const coalescer = this.#coalescer;
      ctx.encoder = coalescer.begin(passEncoder, ctx.colorView, ctx.depthView);
      ctx.sharedColorPass = undefined;
      encoder.beginRenderPass(targets.clear).end();
      const runFallback = (runHooks: boolean): void => {
        encodeFallbackToneMap(
          toneMap,
          passEncoder,
          ctx,
          out.current(),
          out.format === this.#format,
          this.#hooks,
          runHooks,
        );
        postEncoded = true;
      };
      if (ring) {
        ctx.ring = ring;
        const passes = this.#passes;
        if (this.#firstFrameMs >= 0 && !this.#initPassesInFlight) {
          const pending = this.#ecology.frame(ctx, passes, this.#ensureSlots());
          if (pending)
            void this.#mountAdditionalPasses(pending, ring, this.#setupGen, this.#reconcileGen);
        }
        this.#nextGen.prepareFrame(device, passEncoder, ctx, width, height, passes);
        for (let i = 0; i < passes.length; i++) {
          const p = passes[i] as FrameHookPass;
          if (!p.prepareShadows) continue;
          if (activeGate && !activeGate.shouldEncode(p)) continue;
          timer.beginSegment(i);
          try {
            p.prepareShadows(ctx);
          } catch (e) {
            coalescer.abandon();
            timer.abort();
            this.#dropPass(p, e, 'prepareShadows');
            return;
          }
        }
        this.#nextGen.afterPrepareShadows(ctx, passes);
        const postIdx = this.#postPassIndex;
        const hasPostOverlay = hasPostOverlayPass(passes);
        let hidUnpopulatedMotion = false;
        let ranPreComposite = false;
        for (let i = 0; i < passes.length; i++) {
          const p = passes[i] as RenderPass;
          if (activeGate && !activeGate.shouldEncode(p)) continue;
          if (!ranPreComposite && p.order >= PASS_ORDER.water) {
            ranPreComposite = true;
            coalescer.flush();
            coalescer.setEligible(false);
            ctx.sharedColorPass = undefined;
            for (let j = i; j < passes.length; j++) {
              const cp = passes[j] as FrameHookPass;
              if (!cp.preparePreComposite) continue;
              if (activeGate && !activeGate.shouldEncode(cp)) continue;
              timer.beginSegment(j);
              try {
                cp.preparePreComposite(ctx);
              } catch (e) {
                coalescer.abandon();
                timer.abort();
                this.#dropPass(cp, e, 'preparePreComposite');
                return;
              }
            }
          }
          if (
            !hidUnpopulatedMotion &&
            this.#hifiActive &&
            !ctx.prepassRan &&
            ctx.targets &&
            p.order > PASS_ORDER.prepass
          ) {
            ctx.targets.views.motion = undefined;
            hidUnpopulatedMotion = true;
          }
          const coalesceHere =
            (p.order >= OPAQUE_SKY_COALESCE_START_ORDER && p.order < PASS_ORDER.sceneCopy) ||
            (p.order >= PASS_ORDER.water && p.order < PASS_ORDER.resolve);
          if (!coalesceHere) coalescer.flush();
          coalescer.setEligible(coalesceHere);
          ctx.sharedColorPass = coalesceHere ? coalescer.currentSharedPass() : undefined;
          if (i === postIdx) {
            beginPostPassContext(ctx, out.current(), hasPostOverlay, this.#hooks);
          } else {
            if (!postEncoded && postIdx < 0 && p.order > PASS_ORDER.post) {
              timer.beginSegment(passes.length);
              runFallback(p.order >= PASS_ORDER.debug);
            }
            syncPostOverlayContextForPass(ctx, p.order, postEncoded, this.#hooks, passEncoder);
          }
          if (p.order === PASS_ORDER.prepass && prepassCanEncode(ctx)) {
            for (let j = 0; j < passes.length; j++) {
              const pp = passes[j] as FrameHookPass;
              if (pp === p || !pp.preparePrepass) continue;
              if (activeGate && !activeGate.shouldEncode(pp)) continue;
              timer.beginSegment(j);
              try {
                pp.preparePrepass(ctx);
              } catch (e) {
                coalescer.abandon();
                timer.abort();
                this.#dropPass(pp, e, 'preparePrepass');
                return;
              }
            }
            ctx.prepassPreparedSeq = ctx.frameSeq;
          }
          timer.beginSegment(i);
          coalescer.setActivePassName(p.name);
          try {
            if (this.#ecology.allow(p)) p.encode(ctx);
          } catch (e) {
            coalescer.abandon();
            timer.abort();
            this.#dropPass(p, e, 'encode');
            return;
          }
          if (p.order === PASS_ORDER.resolve && this.#hifiActive) {
            ctx.resolvedHistory = true;
          }
          this.#nextGen.afterPass(device, passEncoder, p, ctx, coalescer, passes);
          if (i === postIdx && ctx.outputTexture && ctx.outputView) {
            coalescer.flush();
            endPostPassContext(ctx, hasPostOverlay, this.#hooks, passEncoder);
            postEncoded = true;
          }
        }
        finishPostOverlayFrame(this.#hooks, ctx, passEncoder, postEncoded);
        coalescer.setActivePassName('');
        coalescer.flush();
        this.#coalesceTelemetry.update(coalescer, this.stats.frames, this.stats);
        coalescer.setEligible(false);
        ctx.sharedColorPass = undefined;
        if (!postEncoded) timer.beginSegment(passes.length);
      } else {
        timer.beginSegment(0);
      }
      if (!postEncoded) runFallback(true);
      timer.endSegment();
      timer.resolve(encoder);
      timerResolved = true;
    } finally {
      if (!timerResolved) timer.abort();
      this.#coalescer.abandon();
      ctx.sharedColorPass = undefined;
      clearPostOverlayContext(ctx);
      this.#nextGen.finishFrame(ctx);
      ctx.postToneMapHooks = undefined;
      this.#encoding = false;
    }
    const t3 = performance.now();

    // 4. Submit.
    try {
      this.#commands[0] = encoder.finish();
      device.queue.submit(this.#commands);
    } catch (e) {
      timer.abort();
      throw e;
    }
    timer.afterSubmit();
    if (ctx.resolvedHistory && this.#hifiActive) {
      this.hifiTargets.swapHistory();
    }
    const t4 = performance.now();

    h.read.add(t1 - t0);
    h.uniforms.add(t2 - t1);
    h.encode.add(t3 - t2);
    h.submit.add(t4 - t3);
    h.frame.add(t4 - t0);
    this.stats.lastCpuMs = t4 - t0;
    this.stats.internalWidth = width;
    this.stats.internalHeight = height;
    this.stats.outputWidth = outputWidth;
    this.stats.outputHeight = outputHeight;
    this.stats.frames++;
    if (this.stats.frames === 1 || this.stats.frames % 60 === 0) {
      this.#publishSceneWorkloadGauges();
    }
    if (this.#firstFrameMs < 0) this.#firstFrameMs = t4 - this.#startMs;
  }

  /**
   * Publishes low-frequency zero-alloc scene workload gauges (`render.terrain.drawn`,
   * `render.draws`, `render.triangles`) from mounted passes that expose read-only stats.
   */
  #publishSceneWorkloadGauges(): void {
    const passes = this.#passes;
    let drawnTiles = -1;
    let drawCalls = 0;
    let hasDrawCalls = false;
    let triangles = 0;
    let hasTriangles = false;
    for (let i = 0; i < passes.length; i++) {
      const p = passes[i] as RenderPass & {
        readonly stats?: {
          readonly drawnTiles?: number;
          readonly drawCalls?: number;
          readonly triangles?: number;
        };
        getStats?: () => {
          readonly drawnTiles?: number;
          readonly drawCalls?: number;
          readonly triangles?: number;
        };
      };
      if (!p) continue;
      let s:
        | { readonly drawnTiles?: number; readonly drawCalls?: number; readonly triangles?: number }
        | undefined;
      try {
        s = typeof p.getStats === 'function' ? p.getStats() : p.stats;
      } catch {
        continue;
      }
      if (!s || typeof s !== 'object') continue;
      if (
        p.name === 'terrain' &&
        typeof s.drawnTiles === 'number' &&
        Number.isFinite(s.drawnTiles)
      ) {
        drawnTiles = Math.max(0, Math.round(s.drawnTiles));
      }
      if (typeof s.drawCalls === 'number' && Number.isFinite(s.drawCalls) && s.drawCalls >= 0) {
        drawCalls += Math.round(s.drawCalls);
        hasDrawCalls = true;
      }
      if (typeof s.triangles === 'number' && Number.isFinite(s.triangles) && s.triangles >= 0) {
        triangles += Math.round(s.triangles);
        hasTriangles = true;
      }
    }
    if (drawnTiles >= 0) obs.gauge('render.terrain.drawn', drawnTiles);
    if (hasDrawCalls) obs.gauge('render.draws', drawCalls);
    if (hasTriangles) obs.gauge('render.triangles', triangles);
  }

  /** Releases everything. The renderer cannot be used again. */
  destroy(): void {
    this.#destroyed = true;
    this.#sidekickStates.clear();
    this.#ecology.destroy();
    this.#recoveryToken++;
    this.#cancelRecoveryWait?.();
    const gpu = this.#gpu;
    this.#gpu = null;
    try {
      this.#teardown();
    } finally {
      try {
        gpu?.device.destroy();
      } catch {
        // Ignore secondary device destroy errors during renderer shutdown.
      }
    }
  }

  #notifyResetHistory(): void {
    const passes = this.#passes;
    for (let i = 0; i < passes.length; i++) {
      const p = passes[i] as FrameHookPass | undefined;
      if (p?.resetHistory) {
        this.#guard(p, () => p.resetHistory?.(), 'resetHistory');
      }
    }
  }

  #ensureSlots(): readonly PassSlot[] {
    this.#slots ??= discoverLazyPasses().map(lazySlot);
    return this.#slots;
  }

  #candidateSlots(ring: RingSpec | null): PassSlot[] {
    const all = this.#ensureSlots();
    const flags = this.#ecology.flags;
    return all.filter((s) => s.meta === undefined || isPassEnabled(s.meta, flags, ring));
  }

  #loadSlot(slot: PassSlot): Promise<PassModule> {
    if (slot.module !== null) return Promise.resolve(slot.module);
    if (slot.loadPromise !== null) return slot.loadPromise;
    const loader = slot.load;
    if (!loader) {
      return Promise.reject(new Error(`pass "${slot.id}" has no module or loader`));
    }
    const promise = Promise.resolve()
      .then(() => loader())
      .then((mod) => {
        slot.module = mod;
        slot.meta = mod;
        slot.loadPromise = null;
        return mod;
      });
    // Retain a rejected promise until `#teardown()` so `#setup()` pre-warm and `#initPasses()`
    // share the single load attempt instead of double-fetching a broken chunk; attach a no-op
    // rejection handler so a pre-warm rejection never triggers `unhandledrejection`.
    promise.catch(() => {});
    slot.loadPromise = promise;
    return promise;
  }

  async #setup(): Promise<Gpu> {
    const gen = ++this.#setupGen;
    // Pre-warm only the active pass chunks in parallel with WebGPU device creation so
    // lazy splitting adds zero serial waterfall latency to first frame (#4765).
    for (const slot of this.#candidateSlots(this.#ring)) {
      if (slot.module === null && slot.load !== null) {
        void this.#loadSlot(slot).catch(() => {});
      }
    }
    const gpu = await createGpu(this.#opts.gpu ?? globalThis.navigator?.gpu);
    if (this.#destroyed) {
      gpu.device.destroy();
      throw new Error('renderer destroyed during start');
    }
    const device = gpu.device;
    let out: Output | null = null;
    let uniformBuffer: GPUBuffer | null = null;
    let toneMap: ToneMap | null = null;
    let timer: GpuTimer | null = null;
    try {
      const navGpu = this.#opts.gpu ?? globalThis.navigator?.gpu;
      const canvas = this.#opts.canvas;
      if (canvas) {
        try {
          if (!navGpu) throw new Error('WebGPU is not available');
          out = new CanvasOutput(
            canvas,
            device,
            navGpu.getPreferredCanvasFormat(),
            !!this.#opts.readable,
          );
        } catch (e) {
          throw new NoWebGpuError(e instanceof Error ? e.message : String(e));
        }
        if (this.#width > 0 && this.#height > 0) out.resize(this.#width, this.#height);
      } else {
        out = new TextureOutput(device, this.#width, this.#height);
      }
      const format = out.format;
      const bufUniform = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
      const bufCopyDst = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
      uniformBuffer = device.createBuffer({
        label: 'frame uniforms',
        size: FRAME_UNIFORMS_BYTES,
        usage: bufUniform | bufCopyDst,
      });
      toneMap = gpuErrorScope(
        device,
        'tonemap',
        () => new ToneMap(device, format, uniformBuffer as GPUBuffer),
      );
      timer = new GpuTimer(device, gpu.timestamps, (totalMs) => {
        this.#latestGpuTotalMs = totalMs;
      });
      timer.setSegments(['tonemap']);
      this.#format = format;
      this.#uniformBuffer = uniformBuffer;
      this.#toneMap = toneMap;
      this.#timer = timer;
      this.#latestGpuTotalMs = -1;
      this.#out = out;
      this.#gpu = gpu;
      device.lost.then((info) => this.#markDeviceLost(device, info, 'lost'));
      if (typeof device.addEventListener === 'function') {
        device.addEventListener('uncapturederror', (ev) => {
          const err = (ev as GPUUncapturedErrorEvent)?.error;
          if (!isDeviceLossError(err)) return;
          this.#markDeviceLost(
            device,
            { reason: 'unknown', message: String(err?.message ?? '') } as GPUDeviceLostInfo,
            'uncaptured',
          );
        });
      }
      this.uniforms.resetHistory();
      this.#opts.onDevice?.(gpu);
      if (this.#ring) await this.#initPasses(gen);
      if (this.#destroyed) {
        throw new Error('renderer destroyed during start');
      }
      if (this.#setupGen !== gen && this.#gpu) {
        return this.#gpu;
      }
    } catch (e) {
      if (this.#setupGen === gen) {
        const owned = !this.#destroyed || this.#gpu === gpu;
        if (this.#gpu === gpu) this.#gpu = null;
        if (owned) {
          const activeTimer = this.#timer ?? timer;
          this.#timer = null;
          try {
            activeTimer?.destroy();
          } catch {
            // Ignore cleanup errors during failed setup.
          }
          const activeUniforms = this.#uniformBuffer ?? uniformBuffer;
          this.#uniformBuffer = null;
          try {
            activeUniforms?.destroy();
          } catch {
            // Ignore cleanup errors during failed setup.
          }
          const activeOut = this.#out ?? out;
          this.#out = null;
          try {
            activeOut?.destroy();
          } catch {
            // Ignore cleanup errors during failed setup.
          }
          try {
            this.#teardown();
          } catch {
            // Ignore teardown errors during failed setup.
          }
          try {
            device.destroy();
          } catch {
            // Ignore cleanup errors during failed setup.
          }
        }
      } else if (this.#gpu !== gpu) {
        try {
          device.destroy();
        } catch {
          // Ignore cleanup errors during superseded setup.
        }
      }
      throw e;
    }
    return gpu;
  }

  async #initSinglePass(
    slot: PassSlot,
    device: GPUDevice,
    ring: RingSpec,
    preloaded?: Promise<PassModule>,
    isStale?: () => boolean,
  ): Promise<RenderPass | null> {
    let p: RenderPass | undefined;
    try {
      const mod = slot.module ?? (await (preloaded ?? this.#loadSlot(slot)));
      if (this.#destroyed || isStale?.() || this.#lostDevice === device) return null;
      if (!isPassEnabled(mod, this.#ecology.flags, ring)) return null;
      p = mod.default();
      const pass = p;
      await gpuErrorScope(device, `pass.init.${pass.name}`, () => pass.init(device, ring));
      return pass;
    } catch (err) {
      if (this.#lostDevice === device || isDeviceLossError(err)) {
        // Not this pass's fault: report the loss once (not once per in-flight pass), keep the
        // slot eligible for the recovered device, and let recovery take over (#5163).
        this.#markDeviceLost(
          device,
          {
            reason: 'unknown',
            message: err instanceof Error ? err.message : String(err),
          } as GPUDeviceLostInfo,
          'init',
        );
        try {
          p?.destroy();
        } catch {
          // The device is gone; nothing more to report.
        }
        return null;
      }
      if (!this.#destroyed) this.#droppedSlots.add(slot);
      obs.error(err, { kind: 'render.pass', phase: 'init', pass: p?.name ?? slot.id });
      try {
        p?.destroy();
      } catch {
        // already reported the init failure
      }
      return null;
    }
  }

  #notifyOnPasses(ring: RingSpec): void {
    try {
      this.#opts.onPasses?.(this.#passes.slice(), ring);
    } catch (e) {
      obs.error(e, { kind: 'render.onPasses' });
    }
  }

  #reconcilePassesForRing(ring: RingSpec, forceSync: boolean): void {
    const nextSlots = this.#candidateSlots(ring);
    const nextSet = new Set(nextSlots);
    let changed = false;
    // Copy before iterating: #guard or removal mutates #passes.
    for (const p of this.#passes.slice()) {
      const slot = this.#mountedSlots.get(p);
      if (slot && !nextSet.has(slot)) {
        const idx = this.#passes.indexOf(p);
        if (idx >= 0) this.#passes.splice(idx, 1);
        this.#mountedSlots.delete(p);
        this.#guard(p, () => p.destroy(), 'destroy');
        changed = true;
        continue;
      }
      const beforeDrop = this.#passes.length;
      this.#guard(p, () => p.setRing(ring), 'setRing');
      if (this.#passes.length !== beforeDrop) changed = true;
    }
    const alreadyMounted = new Set(this.#mountedSlots.values());
    const missing = nextSlots.filter((s) => !alreadyMounted.has(s) && !this.#droppedSlots.has(s));
    const reconcileGen = ++this.#reconcileGen;
    if (changed || forceSync) {
      this.#syncSegments();
      this.#notifyOnPasses(ring);
    }
    if (missing.length > 0) {
      void this.#mountAdditionalPasses(missing, ring, this.#setupGen, reconcileGen);
    }
  }

  async #initPassBatch(
    slots: readonly PassSlot[],
    device: GPUDevice,
    ring: RingSpec,
    isStaleBase: () => boolean,
  ): Promise<Array<{ slot: PassSlot; pass: RenderPass }>> {
    // Device loss mid-batch stops every worker at its next slot (#5163).
    const isStale = (): boolean => isStaleBase() || this.#lostDevice === device;
    if (slots.length === 0 || this.#destroyed || isStale()) return [];
    const pendingLoads = new Map<PassSlot, Promise<PassModule>>();
    for (const s of slots) {
      if (s.module === null) {
        const loadPromise = this.#loadSlot(s);
        loadPromise.catch(() => {});
        pendingLoads.set(s, loadPromise);
      }
    }
    const results: Array<{ slot: PassSlot; pass: RenderPass } | null> = new Array(
      slots.length,
    ).fill(null);
    let nextIdx = 0;
    const workerCount = Math.min(PASS_INIT_CONCURRENCY, slots.length);
    const runWorker = async (): Promise<void> => {
      while (true) {
        if (this.#destroyed || isStale()) return;
        const idx = nextIdx++;
        if (idx >= slots.length) return;
        const slot = slots[idx] as PassSlot;
        const pass = await this.#initSinglePass(
          slot,
          device,
          ring,
          pendingLoads.get(slot),
          isStale,
        );
        if (!pass) continue;
        if (this.#destroyed || isStale()) {
          this.#guard(pass, () => pass.destroy(), 'destroy');
          return;
        }
        results[idx] = { slot, pass };
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    const made: Array<{ slot: PassSlot; pass: RenderPass }> = [];
    for (let i = 0; i < results.length; i++) {
      const item = results[i];
      if (item) made.push(item);
    }
    if (this.#destroyed || isStale()) {
      for (const item of made) this.#guard(item.pass, () => item.pass.destroy(), 'destroy');
      return [];
    }
    return made;
  }

  async #mountAdditionalPasses(
    slots: readonly PassSlot[],
    ring: RingSpec,
    setupGen: number,
    reconcileGen: number,
  ): Promise<void> {
    const gpu = this.#gpu;
    const isStale = (): boolean =>
      setupGen !== this.#setupGen || reconcileGen !== this.#reconcileGen || this.#destroyed;
    if (!gpu || isStale()) {
      return;
    }
    const made = await this.#initPassBatch(slots, gpu.device, ring, isStale);
    if (isStale()) {
      for (const item of made) this.#guard(item.pass, () => item.pass.destroy(), 'destroy');
      return;
    }
    const activeRing = this.#ring;
    if (!activeRing || made.length === 0) return;
    const activeSet = new Set(this.#candidateSlots(activeRing));
    const alreadyMounted = new Set(this.#mountedSlots.values());
    let added = false;
    for (const { slot, pass } of made) {
      if (
        !activeSet.has(slot) ||
        (slot.module !== null && !isPassEnabled(slot.module, this.#ecology.flags, activeRing)) ||
        alreadyMounted.has(slot) ||
        this.#droppedSlots.has(slot)
      ) {
        this.#guard(pass, () => pass.destroy(), 'destroy');
        continue;
      }
      this.#passes.push(pass);
      this.#mountedSlots.set(pass, slot);
      alreadyMounted.add(slot);
      if (activeRing !== ring) {
        this.#guard(pass, () => pass.setRing(activeRing), 'setRing');
      }
      if (this.#mountedSlots.has(pass)) added = true;
    }
    if (!added) return;
    sortPassesInOrder(this.#passes);
    this.#applyRenderFlags();
    this.#applyShaderDebugState();
    if (this.#hasCraftState) this.#applyCraftState();
    if (this.#sidekickStates.size > 0) {
      for (let i = 0; i < made.length; i++) {
        const item = made[i];
        if (item && this.#mountedSlots.has(item.pass) && isSidekickPass(item.pass)) {
          this.#syncSidekickStatesToPass(item.pass);
        }
      }
    }
    this.#syncSegments();
    this.#notifyOnPasses(activeRing);
  }

  async #initPasses(gen: number): Promise<void> {
    const gpu = this.#gpu;
    const ring = this.#ring;
    if (!gpu || !ring) return;
    this.#initPassesInFlight = true;
    let made: Array<{ slot: PassSlot; pass: RenderPass }> = [];
    const isStale = (): boolean =>
      gen !== this.#setupGen || this.#destroyed || this.#passes.length > 0;
    try {
      const candidates = this.#candidateSlots(ring);
      made = await this.#initPassBatch(candidates, gpu.device, ring, isStale);
    } finally {
      if (gen === this.#setupGen) {
        this.#initPassesInFlight = false;
      }
    }
    // A device loss or a second setup while we waited: this set is stale.
    if (isStale()) {
      for (const item of made) this.#guard(item.pass, () => item.pass.destroy(), 'destroy');
      return;
    }
    this.#passes.length = 0;
    this.#mountedSlots.clear();
    for (const { slot, pass } of made) {
      this.#passes.push(pass);
      this.#mountedSlots.set(pass, slot);
    }
    sortPassesInOrder(this.#passes);
    // Install first, so a pass that throws in setRing below is removed from the live list.
    this.#applyRenderFlags();
    this.#applyShaderDebugState();
    if (this.#hasCraftState) this.#applyCraftState();
    if (this.#sidekickStates.size > 0) {
      for (let i = 0; i < this.#passes.length; i++) {
        const p = this.#passes[i];
        if (isSidekickPass(p)) {
          this.#syncSidekickStatesToPass(p);
        }
      }
    }
    const activeRing = this.#ring;
    if (activeRing && activeRing !== ring) {
      this.#reconcilePassesForRing(activeRing, true);
      return;
    }
    this.#syncSegments();
    this.#notifyOnPasses(ring);
  }

  #syncSegments(): void {
    const passes = this.#passes;
    const names = passes.map((p) => p.name);
    this.stats.passes = names;
    this.#hifiActive = needsHifiTargets(this.#opts.flags, passes);
    if (!this.#hifiActive) {
      this.hifiTargets.destroy();
    }
    this.#hasResolvePass = false;
    this.#postPassIndex = -1;
    this.#frameGatePass = null;
    for (let i = 0; i < passes.length; i++) {
      const p = passes[i] as RenderPass;
      if (p.order === PASS_ORDER.resolve) this.#hasResolvePass = true;
      if (p.order === PASS_ORDER.post) this.#postPassIndex = i;
      if (isFrameGatePass(p)) this.#frameGatePass = p;
    }
    this.#passFrameHooks = this.#hasResolvePass ? findFrameHooks(passes) : null;
    const segments = this.#postPassIndex >= 0 ? names : [...names, 'tonemap'];
    if (segments.length > MAX_SEGMENTS) obs.event('render.too-many-passes', { n: names.length });
    this.#timer?.setSegments(segments);
    this.#latestGpuTotalMs = -1;
  }

  #applyRenderFlags(): void {
    const flags = this.#opts.flags;
    for (let i = 0; i < this.#passes.length; i++) {
      const p = this.#passes[i];
      if (takesRenderFlags(p)) p.setRenderFlags(flags);
    }
    this.#nextGen.applyToPasses(this.#passes);
  }

  #applyShaderDebugState(): void {
    const mode = this.#shaderDebugMode;
    const splitX = this.#shaderDebugSplitX;
    for (let i = 0; i < this.#passes.length; i++) {
      const p = this.#passes[i];
      if (isShaderDebugPass(p)) {
        if (mode !== null) p.setMode(mode);
        if (splitX !== undefined) p.setSplitX(splitX);
      }
    }
  }

  #applyCraftState(): void {
    const craftEnabled = this.#opts.flags.has(CRAFT_FLAG);
    for (let i = 0; i < this.#passes.length; i++) {
      const p = this.#passes[i];
      if (isCraftPass(p)) {
        p.setCraftState(this.#craftState);
      }
      if (p && takesCraftLookahead(p)) {
        p.setCraftLookaheadState(this.#craftState, craftEnabled);
      }
    }
  }

  #syncSidekickStatesToPass(pass: RenderPass & SidekickPassTarget): void {
    for (const state of this.#sidekickStates.values()) {
      pass.setSidekickState({ state });
    }
  }

  #dropPass(p: RenderPass, err: unknown, phase: string): void {
    const droppedActiveGate =
      this.#frameGatePass !== null && p === this.#frameGatePass && this.#frameGatePass.gate.outside;
    obs.error(err, { kind: 'render.pass', phase, pass: p.name });
    const slot = this.#mountedSlots.get(p);
    if (slot) this.#droppedSlots.add(slot);
    const i = this.#passes.indexOf(p);
    if (i >= 0) this.#passes.splice(i, 1);
    this.#mountedSlots.delete(p);
    this.#guard(p, () => p.destroy(), 'destroy');
    this.#syncSegments();
    if (droppedActiveGate) this.resetHistory();
  }

  #guard(p: RenderPass, fn: () => void, phase: string): void {
    try {
      fn();
    } catch (e) {
      if (phase === 'destroy') obs.error(e, { kind: 'render.pass', phase, pass: p.name });
      else this.#dropPass(p, e, phase);
    }
  }

  #teardown(): void {
    this.#coalescer.abandon();
    this.#coalesceTelemetry.reset(this.stats);
    this.#nextGen.finishFrame(this.#ctx);
    this.#nextGen.teardown();
    this.#ctx.sharedColorPass = undefined;
    this.#ctx.encoder = undefined as unknown as GPUCommandEncoder;
    this.#ctx.colorView = undefined as unknown as GPUTextureView;
    this.#ctx.depthView = undefined as unknown as GPUTextureView;
    this.#ctx.frameUniforms = undefined as unknown as GPUBuffer;
    this.#ctx.device = undefined as unknown as GPUDevice;
    this.#ctx.targets = undefined;
    this.#ctx.outputView = undefined;
    this.#ctx.outputTexture = undefined;
    this.#ctx.postToneMapHooks = undefined;
    this.#reconcileGen++;
    this.#initPassesInFlight = false;
    for (const p of this.#passes) this.#guard(p, () => p.destroy(), 'destroy');
    this.#passes = [];
    this.#mountedSlots.clear();
    this.#droppedSlots.clear();
    if (this.#slots) {
      for (const s of this.#slots) {
        if (s.module === null) s.loadPromise = null;
      }
    }
    this.#ctx.passes = this.#passes;
    this.stats.passes = [];
    this.#passFrameHooks = null;
    this.#hasResolvePass = false;
    this.#postPassIndex = -1;
    this.#frameGatePass = null;
    this.#latestGpuTotalMs = -1;
    this.#obsOutW = -1;
    this.#obsOutH = -1;
    this.#obsIntW = -1;
    this.#obsIntH = -1;
    this.#obsQuality = '';
    const timer = this.#timer;
    this.#timer = null;
    try {
      timer?.destroy();
    } catch {
      // Ignore timer cleanup errors during teardown.
    }
    try {
      this.hifiTargets.destroy();
    } catch {
      // Ignore hifi target cleanup errors during teardown.
    }
    try {
      this.#targets.destroy();
    } catch {
      // Ignore scene target cleanup errors during teardown.
    }
    const uniformBuffer = this.#uniformBuffer;
    this.#uniformBuffer = null;
    try {
      uniformBuffer?.destroy();
    } catch {
      // Ignore uniform buffer cleanup errors during teardown.
    }
    this.#toneMap = null;
    const out = this.#out;
    this.#out = null;
    try {
      out?.destroy();
    } catch {
      // Ignore output cleanup errors during teardown.
    }
    this.uniforms.resetHistory();
  }

  /**
   * Latches `device` as lost and starts recovery exactly once, however many signals report it
   * (`device.lost`, loss-shaped pass-init rejections, loss-shaped uncaptured errors; #5163).
   */
  #markDeviceLost(device: GPUDevice, info: GPUDeviceLostInfo, source: string): void {
    if (this.#lostDevice === device) return;
    this.#lostDevice = device;
    if (source !== 'lost' && !this.#destroyed && this.#gpu?.device === device) {
      obs.event('render.device-loss-detected', { source });
    }
    void this.#onLost(device, info);
  }

  #sleepRecovery(delayMs: number, token: number): Promise<boolean> {
    if (this.#destroyed || this.#recoveryToken !== token) return Promise.resolve(false);
    if (delayMs <= 0) {
      return Promise.resolve(!this.#destroyed && this.#recoveryToken === token);
    }
    return new Promise<boolean>((resolve) => {
      let done = false;
      const finish = (ok: boolean): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (this.#cancelRecoveryWait === cancel) this.#cancelRecoveryWait = null;
        resolve(ok);
      };
      const cancel = (): void => finish(false);
      const timer = setTimeout(
        () => finish(!this.#destroyed && this.#recoveryToken === token),
        delayMs,
      );
      this.#cancelRecoveryWait = cancel;
    });
  }

  async #onLost(device: GPUDevice, info: GPUDeviceLostInfo): Promise<void> {
    if (this.#destroyed || this.#gpu?.device !== device) return;
    const token = ++this.#recoveryToken;
    this.#teardown();
    this.#gpu = null;
    if (this.stats.recoveries >= MAX_RECOVERIES) {
      const reason = `GPU device lost ${this.stats.recoveries + 1} times; last: ${info.reason} ${info.message}`;
      obs.error(reason, { kind: 'render.fatal' });
      this.#opts.onFatal?.(reason);
      return;
    }
    this.stats.recoveries++;
    const t0 = performance.now();
    const retryDelays = this.#opts.recoveryRetryDelaysMs ?? DEFAULT_RECOVERY_RETRY_DELAYS_MS;
    let lastError: unknown;
    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      if (attempt > 0) {
        const ok = await this.#sleepRecovery(retryDelays[attempt - 1] ?? 0, token);
        if (!ok) return;
      }
      if (this.#destroyed || this.#recoveryToken !== token) return;
      try {
        await this.#setup();
        if (this.#destroyed || this.#recoveryToken !== token) return;
        obs.event('gpu.recovered', {
          attempt: this.stats.recoveries,
          retries: attempt,
          reason: info.reason,
          ms: Math.round(performance.now() - t0),
        });
        return;
      } catch (e) {
        lastError = e;
        if (this.#destroyed || this.#recoveryToken !== token) return;
        if (e instanceof NoWebGpuError && /WebGPU is not available/i.test(e.message)) {
          break;
        }
      }
    }
    if (this.#destroyed || this.#recoveryToken !== token) return;
    const reason = formatRecreateFailure(lastError, info);
    obs.error(reason, { kind: 'render.fatal' });
    this.#opts.onFatal?.(reason);
  }
}

function formatRecreateFailure(err: unknown, info: GPUDeviceLostInfo): string {
  if (err instanceof NoWebGpuError && err.message === 'no WebGPU adapter') {
    const detail = info.message ? `: ${info.message}` : '';
    return `GPU device could not be recreated after device loss (${info.reason}${detail}): graphics adapter unavailable`;
  }
  return `GPU device could not be recreated: ${err instanceof Error ? err.message : String(err)}`;
}
