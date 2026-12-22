// Shared constants, public interfaces, internal state container, gate guard, and recovery helpers.
import {
  ART_DIAL_DEFAULTS,
  createSeasonLook,
  emptyInputState,
  emptyViewState,
  frameMetric,
  type InputState,
  type OutputRange,
  PASS_ORDER,
  type Quality,
  type QualityPreset,
  type RenderPass,
  type RingSpec,
  renderPhaseMetric,
  resolveOutputRange,
  resolveQualityPreset,
  type SeasonLook,
  type ShaderDebugMode,
  type SnapshotViews,
  type ViewState,
} from '@arcward/core';
import { type Hist, obs } from '@arcward/obs';
import { compatDepthCopyEntry } from '../compat-level/list.ts';
import { defaultCraftTelemetry, type MutableCraftTelemetry } from '../craft/telemetry.ts';
import { type Gpu, NoWebGpuError } from '../device/device.ts';
import type { FeatureLevel } from '../device/feature-level.ts';
import type { GpuTimer } from '../device/gpu-timer.ts';
import { type PassSlot, Stage2BootScheduler } from './boot-stages.ts';
import { ColorPassCoalescer } from './coalesce.ts';
import { type CoalescedGpuGroups, CoalescedGpuTelemetry } from './coalesce-telemetry.ts';
import { type FrameHooks, NO_INTERNAL_PIXEL_CAP_FLAG } from './hifi-hooks.ts';
import type { HifiTargets } from './hifi-targets.ts';
import {
  createInitialFrameContext,
  type NextGenFrameContext,
  NextGenFramePlumbing,
  type NextGenRendererOptions,
} from './nextgen-hooks.ts';
import type { Output } from './output.ts';
import type { LazyPassEntry, PassEntry } from './pass-filter.ts';
import { SidekickStateRouter } from './pass-targets.ts';
import { LazyEcology, lazySlot } from './passes-lazy.ts';
import { SceneTargets } from './targets.ts';
import type { PostToneMapHook, ToneMap } from './tonemap.ts';
import type { FrameUniformWriter, UniformInputs } from './uniforms.ts';
import type { emptyOrigin } from './view.ts';

type OriginState = ReturnType<typeof emptyOrigin>;

/** Device losses recovered per session before giving up (plan section 8). */
export const MAX_RECOVERIES = 3;

/** Backoff delays between device-recreation retries after GPU device loss/TDR (#5315). */
export const DEFAULT_RECOVERY_RETRY_DELAYS_MS: readonly number[] = [150, 350, 750];

/**
 * Maximum render passes initialized concurrently in `#initPasses` and `#mountAdditionalPasses` (#5009).
 * Keeps multi-threaded Dawn/Metal shader compilation saturated while bounding peak synchronous
 * main-thread shader-module creation work and compiler memory.
 */
export const PASS_INIT_CONCURRENCY = 8;

export const DEFAULT_FRAME_MS = 1000 / 60;
export const MAX_FRAME_DELTA_MS = 250;
export const OPAQUE_SKY_COALESCE_START_ORDER = PASS_ORDER.terrain;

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
  /** Split initial pass init into Frame-1 core vs async Stage 2 (defaults to `!passes`). */
  twoStageBoot?: boolean;
  /** Let the canvas texture be copied (screenshots in tests and benches). Default false. */
  readable?: boolean;
  /** What the canvas should show (docs/design/42-hdr-sky.md). Default `standard`. Ignored without a canvas. */
  outputRange?: OutputRange;
  /** For tests: a GPU object other than navigator.gpu. */
  gpu?: GPU;
  /**
   * Default `core`. `compatibility` makes the device in WebGPU compatibility mode and runs
   * the compatibility level's cut-down pass list (`compat-level/`, #7359), in one boot stage.
   */
  featureLevel?: FeatureLevel;
  view?: SnapshotSource | null;
  input?: SnapshotSource | null;
  /** The device was lost more than MAX_RECOVERIES times, or never came up. */
  onFatal?: (reason: string) => void;
  /** After each device (re)creation. */
  onDevice?: (gpu: Gpu) => void;
  /** After a set of passes is created and installed: on the first ring and again after each device recovery. */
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

export interface FramePassGate {
  readonly outside: boolean;
  setOutside(outside: boolean, passes: readonly RenderPass[]): boolean;
  shouldEncode(pass: Pick<RenderPass, 'name' | 'order'>): boolean;
}

interface FrameGatePass extends RenderPass {
  readonly outside: boolean;
  readonly gate: FramePassGate;
}

/** Type guard identifying passes exposing a `FramePassGate`. */
export const isFrameGatePass = (p: RenderPass | undefined): p is FrameGatePass => {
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

export interface RendererState {
  readonly opts: RendererOptions;
  readonly stats: RendererStats;
  readonly uniforms: FrameUniformWriter;
  readonly origin: OriginState;
  readonly hifiTargets: HifiTargets;
  readonly view: ViewState;
  readonly ecology: LazyEcology;
  slots: PassSlot[] | null;
  readonly mountedSlots: Map<RenderPass, PassSlot>;
  readonly droppedSlots: Set<PassSlot>;
  readonly targets: SceneTargets;
  readonly coalescer: ColorPassCoalescer;
  readonly coalesceTelemetry: CoalescedGpuTelemetry;
  latestGpuTotalMs: number;
  readonly internalSize: Int32Array;
  readonly jitterScratch: Float32Array;
  snap: ViewState;
  stage: ViewState;
  readonly input: InputState;
  readonly toCamera: Float64Array;
  readonly artDials: [number, number, number, number];
  readonly seasonLook: SeasonLook;
  readonly uniformInputs: UniformInputs;
  readonly commands: GPUCommandBuffer[];
  readonly hooks: PostToneMapHook[];
  readonly hist: Hists;
  readonly nextGen: NextGenFramePlumbing;
  readonly ctx: NextGenFrameContext;
  explicitFrameHooks: FrameHooks | null;
  passFrameHooks: FrameHooks | null;
  hifiActive: boolean;
  readonly capInternalPixels: boolean;
  hasResolvePass: boolean;
  obsOutW: number;
  obsOutH: number;
  obsIntW: number;
  obsIntH: number;
  obsQuality: string;
  obsCap: boolean;
  postPassIndex: number;
  frameGatePass: FrameGatePass | null;
  pendingHistoryReset: boolean;
  frameSeq: number;
  lastFrameNowMs: number;
  gpu: Gpu | null;
  out: Output | null;
  width: number;
  height: number;
  format: GPUTextureFormat;
  wantedRange: OutputRange;
  capturing: boolean;
  uniformBuffer: GPUBuffer | null;
  toneMap: ToneMap | null;
  timer: GpuTimer | null;
  passes: RenderPass[];
  ring: RingSpec | null;
  quality: Quality;
  preset: QualityPreset;
  lastTick: number;
  tickArrivalMs: number;
  startMs: number;
  firstFrameMs: number;
  destroyed: boolean;
  lostDevice: GPUDevice | null;
  firstDeviceLoss: string | null;
  setupGen: number;
  setupPromise: Promise<unknown> | null;
  readonly pendingDeviceLost: Array<Promise<void>>;
  recoveryToken: number;
  cancelRecoveryWait: (() => void) | null;
  reconcileGen: number;
  initPassesInFlight: boolean;
  initPassesPromise: Promise<void> | null;
  readonly twoStageBoot: boolean;
  readonly bootStages: Stage2BootScheduler;
  encoding: boolean;
  shaderDebugMode: ShaderDebugMode | null;
  shaderDebugSplitX: number | undefined;
  hasCraftState: boolean;
  readonly craftState: MutableCraftTelemetry;
  cameraRollRad: number;
  readonly sidekick: SidekickStateRouter;
}

/** Allocates long-lived CPU containers, scratch typed arrays, histograms, and boot state. */
export function createRendererState(
  opts: RendererOptions,
  stats: RendererStats,
  uniforms: FrameUniformWriter,
  origin: OriginState,
  hifiTargets: HifiTargets,
  view: ViewState,
): RendererState {
  const twoStageBoot =
    opts.featureLevel === 'compatibility' ? false : (opts.twoStageBoot ?? !opts.passes);
  const rawW = opts.size?.width ?? 640;
  const rawH = opts.size?.height ?? 360;
  const artDials: [number, number, number, number] = [...ART_DIAL_DEFAULTS];
  const seasonLook = createSeasonLook();
  const toCamera = new Float64Array(3);
  const passes: RenderPass[] = [];
  const quality = opts.quality;
  return {
    opts,
    stats,
    uniforms,
    origin,
    hifiTargets,
    view,
    ecology: new LazyEcology(opts.flags, undefined, !opts.passes),
    slots: opts.passes
      ? opts.passes.map((e) => ({
          id: e.id,
          meta: e.module,
          module: e.module,
          load: null,
          loadPromise: null,
        }))
      : opts.lazyPasses
        ? [
            ...opts.lazyPasses.map(lazySlot),
            ...(opts.featureLevel === 'compatibility' ? [lazySlot(compatDepthCopyEntry())] : []),
          ]
        : null,
    mountedSlots: new Map<RenderPass, PassSlot>(),
    droppedSlots: new Set<PassSlot>(),
    targets: new SceneTargets(),
    coalescer: new ColorPassCoalescer(),
    coalesceTelemetry: new CoalescedGpuTelemetry(),
    latestGpuTotalMs: -1,
    internalSize: new Int32Array(2),
    jitterScratch: new Float32Array(2),
    snap: emptyViewState(),
    stage: emptyViewState(),
    input: emptyInputState(),
    toCamera,
    artDials,
    seasonLook,
    uniformInputs: {
      view,
      ring: null,
      toCamera,
      width: 1,
      height: 1,
      outputWidth: 1,
      outputHeight: 1,
      jitterX: 0,
      jitterY: 0,
      frameIndex: 0,
      exposure: 1,
      artDials,
      season: seasonLook,
      rollRad: 0,
      resetHistory: false,
    },
    commands: [],
    hooks: [],
    hist: {
      read: obs.hist(renderPhaseMetric('read')),
      uniforms: obs.hist(renderPhaseMetric('uniforms')),
      encode: obs.hist(renderPhaseMetric('encode')),
      submit: obs.hist(renderPhaseMetric('submit')),
      frame: obs.hist(frameMetric('render')),
    },
    nextGen: new NextGenFramePlumbing(opts),
    ctx: createInitialFrameContext(
      view,
      quality,
      passes,
      uniforms.artDials,
      DEFAULT_FRAME_MS / 1000,
    ),
    explicitFrameHooks: null,
    passFrameHooks: null,
    hifiActive: opts.flags.has('render-hifi'),
    capInternalPixels: !opts.flags.has(NO_INTERNAL_PIXEL_CAP_FLAG),
    hasResolvePass: false,
    obsOutW: -1,
    obsOutH: -1,
    obsIntW: -1,
    obsIntH: -1,
    obsQuality: '',
    obsCap: true,
    postPassIndex: -1,
    frameGatePass: null,
    pendingHistoryReset: false,
    frameSeq: 0,
    lastFrameNowMs: Number.NaN,
    gpu: null,
    out: null,
    width: opts.canvas ? 0 : Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 640,
    height: opts.canvas ? 0 : Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 360,
    format: 'bgra8unorm',
    wantedRange: resolveOutputRange(opts.outputRange),
    capturing: false,
    uniformBuffer: null,
    toneMap: null,
    timer: null,
    passes,
    ring: null,
    quality,
    preset: resolveQualityPreset(quality, opts.preset),
    lastTick: -1,
    tickArrivalMs: 0,
    startMs: 0,
    firstFrameMs: -1,
    destroyed: false,
    lostDevice: null,
    firstDeviceLoss: null,
    setupGen: 0,
    setupPromise: null,
    pendingDeviceLost: [],
    recoveryToken: 0,
    cancelRecoveryWait: null,
    reconcileGen: 0,
    initPassesInFlight: false,
    initPassesPromise: null,
    twoStageBoot,
    bootStages: new Stage2BootScheduler(),
    encoding: false,
    shaderDebugMode: null,
    shaderDebugSplitX: undefined,
    hasCraftState: false,
    craftState: defaultCraftTelemetry(),
    cameraRollRad: 0,
    sidekick: new SidekickStateRouter(),
  };
}

/** Formats fatal device-loss recreation error messages consistently for `onFatal`. */
export function formatRecreateFailure(err: unknown, info: GPUDeviceLostInfo): string {
  if (err instanceof NoWebGpuError && err.message === 'no WebGPU adapter') {
    const detail = info.message ? `: ${info.message}` : '';
    return `GPU device could not be recreated after device loss (${info.reason}${detail}): graphics adapter unavailable`;
  }
  return `GPU device could not be recreated: ${err instanceof Error ? err.message : String(err)}`;
}
