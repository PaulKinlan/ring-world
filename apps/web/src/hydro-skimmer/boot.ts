// Main-thread live River Hydro-Skimmer & Rim-Cascade Launch bridge (`?flags=hydro-skimmer`,
// Refs #173 Mechanic #5).
// Samples live velocity, rim proximity, and active `RingSpec` from `app`, evaluates zero-alloc
// `evaluateHydroSkimmerInto` + `stepHydroSkimmer` + cached `solveRiverSkimRun` from `@arcward/sim`,
// dispatches `HYDRO_SKIMMER_EVENT` to the dormant `@arcward/ui` `hydro-skimmer` panel, and
// optionally plays short procedural `@arcward/audio` `HydroSkimmerSynth` cues when audio is active.
import { deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  createHydroSkimmerState,
  createHydroSkimmerTelemetry,
  evaluateHydroSkimmerInto,
  type HydroSkimmerStepState,
  isValidHydroSkimmerRing,
  type MutableHydroSkimmerTelemetry,
  type RiverChannelInput,
  type RiverSkimRunResult,
  solveRiverSkimRun,
  stepHydroSkimmer,
} from '@arcward/sim';
import {
  HYDRO_SKIMMER_EVENT,
  HYDRO_SKIMMER_READY_EVENT,
  type HydroSkimmerHudDetail,
  type HydroSkimmerHudDirection,
  type HydroSkimmerHudRegime,
} from '@arcward/ui';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';

/** Default live telemetry sampling cadence in milliseconds (10 Hz). */
export const HYDRO_SKIMMER_SAMPLE_MS = 100;

/** Collision-free capture-phase hotkey code toggling hydro-skimmer HUD visibility (`Alt+Shift+Home`). */
export const HYDRO_SKIMMER_TOGGLE_CODE = 'Home';

/** Human-readable label for the visibility toggle shortcut. */
export const HYDRO_SKIMMER_TOGGLE_LABEL = 'Alt+Shift+Home';

/** Collision-free capture-phase hotkey code launching a river-skim + cascade launch preview (`Alt+Shift+/`). */
export const HYDRO_SKIMMER_PREVIEW_CODE = 'Slash';

/** Human-readable label for the sample skim + cascade launch preview shortcut. */
export const HYDRO_SKIMMER_PREVIEW_LABEL = 'Alt+Shift+/';

/** Default continental river downstream current assist speed (m/s). */
export const HYDRO_SKIMMER_DEFAULT_CURRENT_MPS = 4.2;

/** Default propulsion thrust (N) for the sample river-skim + rim-cascade launch preview. */
export const HYDRO_SKIMMER_DEFAULT_PREVIEW_THRUST_N = 2200;

/** Horizontal displacement threshold (m) treated as a teleport reset rather than real velocity. */
export const HYDRO_SKIMMER_TELEPORT_RESET_DIST_M = 500;

const MIN_POSE_DT_S = 0.02;
const MAX_POSE_DT_S = 2.0;
const MAX_PREVIEW_STEP_S = 0.25;
const MAX_PREVIEW_DURATION_S = 14.0;
const MIN_INTERVAL_MS = 16;
const MAX_INTERVAL_MS = 10_000;
const STANDARD_G_MPS2 = 9.80665;
const AUDIO_QUANTUM_FRAMES = 128;
const MAX_CUE_DURATION_S = 0.32;

export interface HydroSkimmerAudioCueSample {
  readonly speedMps: number;
  readonly waterContact: number;
  readonly gRatio: number;
  readonly cavitationMargin: number;
  readonly cascadeProximity: number;
  readonly bankPan: number;
  readonly reducedMotion?: boolean;
}

export interface HydroSkimmerController {
  readonly visible: boolean;
  readonly previewActive: boolean;
  readonly lastRunSummary: RiverSkimRunResult | null;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
  triggerPreviewSkim(): boolean;
  sampleNow(timestampMs?: number): HydroSkimmerHudDetail | null;
  stop(): void;
}

export interface AttachHydroSkimmerOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly intervalMs?: number;
  readonly previewThrustN?: number;
  /** Optional active Web Audio context for procedural hydrofoil / cascade cues. */
  readonly audioContext?: AudioContext | null;
  /** Explicit audio cue enablement (defaults to `true` only when `audioContext` is supplied). */
  readonly enableAudio?: boolean;
  /**
   * Whether the gauge starts visible. Defaults to `true`; core default boots pass `false` so the
   * gauge stays hidden until its toggle/preview hotkey (Flag Graduation Wave 7).
   */
  readonly initialVisible?: boolean;
  /** Optional monotonic clock seam in ms for deterministic unit testing. */
  readonly nowMs?: () => number;
}

function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(v, hi));
}

function isFinitePos(pos: Readonly<RingPos> | null | undefined): pos is RingPos {
  return (
    !!pos &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/** Overflow-safe modular `absS` in `[0, circM)` (finite at `ts0 = 1e308`, `-0 -> 0`). */
export function wrapHydroSkimmerAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circM: number,
): number {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return 0;
  if (!Number.isFinite(circM) || circM <= 0) return 0;
  const rawTs0 = Number.isFinite(pos.ts0) ? Math.trunc(pos.ts0) : 0;
  const rawS = Number.isFinite(pos.s) ? pos.s : 0;
  const tilesPerRing = circM / TILE_BASE_M;
  const tilePart = Number.isInteger(tilesPerRing)
    ? floorMod(rawTs0, tilesPerRing) * TILE_BASE_M
    : floorMod(rawTs0, circM) * TILE_BASE_M;
  const tileWrapped = Number.isFinite(tilePart) ? floorMod(tilePart, circM) : 0;
  const sWrapped = Number.isFinite(rawS) ? floorMod(rawS, circM) : 0;
  const sum = tileWrapped + sWrapped;
  const wrapped = Number.isFinite(sum) ? floorMod(sum, circM) : floorMod(tileWrapped, circM);
  return normZero(wrapped);
}

/** Overflow-safe shortest signed `s` displacement across a ring (`ts0 = 1e308` & `s = 0` safe). */
export function safeHydroSkimmerDeltaS(
  from: Readonly<RingPos> | null | undefined,
  to: Readonly<RingPos> | null | undefined,
  circM: number,
): number {
  if (!isFinitePos(from) || !isFinitePos(to)) return 0;
  if (!Number.isFinite(circM) || circM <= 0) return 0;
  if (
    Math.abs(from.ts0) <= 1e11 &&
    Math.abs(to.ts0) <= 1e11 &&
    Math.abs(from.s) <= circM * 4 &&
    Math.abs(to.s) <= circM * 4
  ) {
    const fast = deltaPosS(from, to, circM);
    if (Number.isFinite(fast)) return normZero(fast);
  }
  const a = wrapHydroSkimmerAbsS(from, circM);
  const b = wrapHydroSkimmerAbsS(to, circM);
  let d = floorMod(b - a, circM);
  if (d > circM * 0.5) d -= circM;
  return normZero(d);
}

function safeCall(fn: (() => void) | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate teardown errors so remaining cleanup always runs.
  }
}

/**
 * Derives deterministic local continental river channel parameters (current assist, gentle bed
 * slope, channel curvature, and rim-cascade mist-thermal updraft near the rim walls) into `out`.
 */
export function deriveLocalRiverChannelInto(
  spec: Readonly<RingSpec>,
  pos: Readonly<RingPos>,
  out: {
    currentSpeedMps: number;
    flowDirS: number;
    flowDirU: number;
    slopeGrade: number;
    channelWidthM: number;
    bendCurvatureInvM: number;
    cascadeUpdraftMps: number;
    cascadeMistDensity: number;
  },
): RiverChannelInput {
  const halfWidth = Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM * 0.5 : 1000;
  const rimFrac = clamp(Math.abs(pos.u) / Math.max(1, halfWidth), 0, 1);
  const nearCascade = rimFrac >= 0.76;
  const cascadeBlend = nearCascade ? clamp((rimFrac - 0.76) / 0.24, 0, 1) : 0;

  out.currentSpeedMps = normZero(HYDRO_SKIMMER_DEFAULT_CURRENT_MPS + cascadeBlend * 1.1);
  out.flowDirS = -1;
  out.flowDirU = 0;
  out.slopeGrade = 0.002 + cascadeBlend * 0.0015;
  out.channelWidthM = 180;
  out.bendCurvatureInvM = pos.u >= 0 ? 0.0008 : -0.0008;
  out.cascadeUpdraftMps = nearCascade ? normZero(3.4 + cascadeBlend * 2.1) : 0;
  out.cascadeMistDensity = nearCascade ? normZero(0.65 + cascadeBlend * 0.3) : 0;
  return out;
}

/**
 * Guards collision-free `Alt+Shift+Home` / `Alt+Shift+/` hotkeys against wrong modifiers,
 * repeats, `defaultPrevented`, IME `229`, editable targets (including Shadow DOM),
 * open modal dialogs, and all Clean View markers.
 */
export function shouldIgnoreHydroSkimmerHotkey(
  e: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) {
    return true;
  }
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i++) {
          if (isEditableKeyTarget(path[i])) return true;
        }
      }
    } catch {
      // Ignore throwing composedPath on stub events.
    }
  }
  try {
    if (hasOpenModalDialog(doc)) return true;
  } catch {
    // Ignore selector errors on stub documents.
  }
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard mocks.
  }
  try {
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard mocks.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (
        doc.querySelector('[aria-modal="true"]:not([hidden])') !== null ||
        doc.querySelector('.aw-ui.aw-clean') !== null ||
        doc.querySelector('.aw-clean') !== null
      ) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Lazily loads `@arcward/audio` `HydroSkimmerSynth` and renders a short click-free stereo cue
 * buffer onto an already-running `AudioContext` (returning the active `AudioBufferSourceNode`
 * for teardown tracking, or `null` when unavailable/suspended).
 */
export async function playHydroSkimmerAudioCue(
  ctx: AudioContext | null | undefined,
  sample: Readonly<HydroSkimmerAudioCueSample>,
  durationS = 0.24,
  isCancelled?: () => boolean,
): Promise<AudioBufferSourceNode | null> {
  if (ctx?.state !== 'running' || isCancelled?.()) return null;
  if (typeof ctx.createBuffer !== 'function' || typeof ctx.createBufferSource !== 'function') {
    return null;
  }
  const sampleRate =
    Number.isFinite(ctx.sampleRate) && ctx.sampleRate >= 8_000 && ctx.sampleRate <= 384_000
      ? ctx.sampleRate
      : 48_000;
  const clampedDur = clamp(durationS, 0.04, MAX_CUE_DURATION_S);
  const totalFrames = Math.max(
    AUDIO_QUANTUM_FRAMES,
    Math.ceil((sampleRate * clampedDur) / AUDIO_QUANTUM_FRAMES) * AUDIO_QUANTUM_FRAMES,
  );

  let HydroSkimmerSynthCtor: typeof import('./audio-shim.ts').HydroSkimmerSynth;
  try {
    const mod = await import('./audio-shim.ts');
    HydroSkimmerSynthCtor = mod.HydroSkimmerSynth;
  } catch {
    return null;
  }
  if (isCancelled?.() || ctx.state !== 'running') return null;

  try {
    const synth = new HydroSkimmerSynthCtor(sampleRate, {
      speedMps: sample.speedMps,
      waterContact: sample.waterContact,
      gRatio: sample.gRatio,
      cavitationMargin: sample.cavitationMargin,
      cascadeProximity: sample.cascadeProximity,
      bankPan: sample.bankPan,
      airDensity: 1,
      gain: 0.45,
      reducedMotion: Boolean(sample.reducedMotion),
    });
    const buffer = ctx.createBuffer(2, totalFrames, sampleRate);
    const chL = buffer.getChannelData(0);
    const chR = buffer.getChannelData(1);
    const blockL = new Float32Array(AUDIO_QUANTUM_FRAMES);
    const blockR = new Float32Array(AUDIO_QUANTUM_FRAMES);
    const fadeInFrames = Math.max(1, Math.min(totalFrames >> 2, Math.round(sampleRate * 0.012)));
    const fadeOutFrames = Math.max(1, Math.min(totalFrames >> 1, Math.round(sampleRate * 0.045)));

    for (let offset = 0; offset < totalFrames; offset += AUDIO_QUANTUM_FRAMES) {
      synth.processBlock(blockL, blockR);
      const count = Math.min(AUDIO_QUANTUM_FRAMES, totalFrames - offset);
      for (let i = 0; i < count; i++) {
        const idx = offset + i;
        let env = 1;
        if (idx < fadeInFrames) {
          env = idx / fadeInFrames;
        } else if (idx >= totalFrames - fadeOutFrames) {
          env = (totalFrames - 1 - idx) / fadeOutFrames;
        }
        chL[idx] = (blockL[i] ?? 0) * env;
        chR[idx] = (blockR[i] ?? 0) * env;
      }
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    src.start();
    return src;
  } catch {
    return null;
  }
}

/**
 * Attaches the live river hydro-skimmer physics bridge, rim-cascade launch preview,
 * optional procedural foil audio cue driver, and `@arcward/ui` event dispatcher to `app`.
 */
export function attachHydroSkimmer(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
  opts: AttachHydroSkimmerOptions = {},
): HydroSkimmerController {
  const safeOpts: AttachHydroSkimmerOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  let activeSpec: RingSpec | undefined =
    app?.spec && typeof app.spec === 'object' && !Array.isArray(app.spec) ? app.spec : undefined;

  if (!activeSpec) {
    return {
      get visible() {
        return false;
      },
      get previewActive() {
        return false;
      },
      get lastRunSummary() {
        return null;
      },
      setVisible() {},
      toggleVisible() {},
      triggerPreviewSkim() {
        return false;
      },
      sampleNow() {
        return null;
      },
      stop() {},
    };
  }

  const doc = safeOpts.doc ?? globalThis.document;
  const win = safeOpts.win ?? globalThis.window;
  const intervalMs =
    safeOpts.intervalMs !== undefined && Number.isFinite(safeOpts.intervalMs)
      ? Math.max(MIN_INTERVAL_MS, Math.min(MAX_INTERVAL_MS, safeOpts.intervalMs))
      : HYDRO_SKIMMER_SAMPLE_MS;
  const previewThrustN =
    safeOpts.previewThrustN !== undefined &&
    Number.isFinite(safeOpts.previewThrustN) &&
    safeOpts.previewThrustN > 0
      ? clamp(safeOpts.previewThrustN, 300, 10_000)
      : HYDRO_SKIMMER_DEFAULT_PREVIEW_THRUST_N;
  const audioCtx = safeOpts.audioContext ?? null;
  const audioEnabled = safeOpts.enableAudio ?? audioCtx !== null;

  let stopped = false;
  let visible = safeOpts.initialVisible !== false;
  let rafId: number | null = null;
  let syntheticClockMs = 0;
  let lastSampleMs = -intervalMs;
  let hasLastSampleMs = false;

  const telemetryScratch: MutableHydroSkimmerTelemetry = createHydroSkimmerTelemetry();
  const channelScratch = {
    currentSpeedMps: HYDRO_SKIMMER_DEFAULT_CURRENT_MPS,
    flowDirS: -1,
    flowDirU: 0,
    slopeGrade: 0.002,
    channelWidthM: 180,
    bendCurvatureInvM: 0,
    cascadeUpdraftMps: 0,
    cascadeMistDensity: 0,
  };
  const previewChannel: RiverChannelInput = {
    currentSpeedMps: 4.5,
    flowDirS: -1,
    flowDirU: 0,
    slopeGrade: 0.0025,
    channelWidthM: 160,
    bendCurvatureInvM: 0.0006,
    cascadeUpdraftMps: 5.2,
    cascadeMistDensity: 0.85,
  };

  const prevPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let hasPrevPos = false;
  let prevPoseMs = 0;
  let hasPrevPoseMs = false;
  let lastVelSMps = 0;
  let lastVelUMps = 0;

  // Cached solved river-skim run summary per (spec, nearCascade) for allocation-free 10 Hz ticks.
  let cachedRunSpec: RingSpec | null = null;
  let cachedRunCascade = false;
  let cachedRunSummary: RiverSkimRunResult | null = null;

  // Interactive sample river-skim + rim-cascade glider handoff preview (`Alt+Shift+/`).
  let previewState: HydroSkimmerStepState | null = null;
  let previewLastStepMs = 0;
  let previewPlayedHandoffCue = false;

  // Track any active procedural audio cue nodes for clean teardown on `stop()`.
  const activeAudioNodes = new Set<AudioBufferSourceNode>();
  let lastDetail: HydroSkimmerHudDetail | null = null;

  const readClockMs = (frameTs?: number): number => {
    if (frameTs !== undefined && Number.isFinite(frameTs)) {
      return frameTs;
    }
    if (typeof safeOpts.nowMs === 'function') {
      try {
        const t = safeOpts.nowMs();
        if (Number.isFinite(t)) return t;
      } catch {
        // Fall through to synthetic monotonic step.
      }
    }
    syntheticClockMs += intervalMs;
    return syntheticClockMs;
  };

  const isDocHidden = (): boolean => {
    try {
      return Boolean(doc?.hidden);
    } catch {
      return false;
    }
  };

  const isReducedMotion = (): boolean => {
    try {
      return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    } catch {
      return false;
    }
  };

  const readActivePos = (): RingPos => {
    try {
      const live = app.readLiveView?.();
      if (live && isFinitePos(live.pos)) return live.pos;
    } catch {
      // Fallback to readCurrentView.
    }
    try {
      const cur = app.readCurrentView?.();
      if (cur && isFinitePos(cur.pos)) return cur.pos;
    } catch {
      // Fallback to datum origin.
    }
    return { ts0: 0, s: 0, u: 0, h: 0 };
  };

  const getCachedRunSummary = (
    spec: RingSpec,
    pos: Readonly<RingPos>,
    channel: RiverChannelInput,
  ): RiverSkimRunResult | null => {
    if (!isValidHydroSkimmerRing(spec)) return null;
    const nearCascade = (channel.cascadeUpdraftMps ?? 0) > 0;
    if (cachedRunSummary && cachedRunSpec === spec && cachedRunCascade === nearCascade) {
      return cachedRunSummary;
    }
    const solved = solveRiverSkimRun(spec, {
      startPos: pos,
      channel,
      initialSpeedMps: 6.0,
      thrustN: previewThrustN,
      rideMode: 'downstream',
      durationS: 20,
      stepS: 0.5,
      recordSamples: 0,
    });
    cachedRunSpec = spec;
    cachedRunCascade = nearCascade;
    cachedRunSummary = solved.valid ? solved : null;
    return cachedRunSummary;
  };

  const triggerAudioCue = (sample: HydroSkimmerAudioCueSample): void => {
    if (stopped || !audioEnabled || !audioCtx || audioCtx.state !== 'running') return;
    void playHydroSkimmerAudioCue(
      audioCtx,
      { ...sample, reducedMotion: isReducedMotion() },
      0.24,
      () => stopped,
    ).then((node) => {
      if (!node) return;
      if (stopped) {
        safeCall(() => node.stop());
        safeCall(() => node.disconnect());
        return;
      }
      activeAudioNodes.add(node);
      try {
        node.onended = () => {
          activeAudioNodes.delete(node);
          safeCall(() => node.disconnect());
        };
      } catch {
        // Ignore read-only stub onended properties.
      }
    });
  };

  const dispatchDetail = (detail: HydroSkimmerHudDetail): void => {
    lastDetail = detail;
    if (!doc || typeof CustomEvent !== 'function') return;
    try {
      doc.dispatchEvent(new CustomEvent(HYDRO_SKIMMER_EVENT, { detail }));
    } catch {
      // Isolate host listener exceptions.
    }
  };

  const resetForRing = (nextSpec: RingSpec): void => {
    activeSpec = nextSpec;
    hasPrevPos = false;
    hasPrevPoseMs = false;
    lastVelSMps = 0;
    lastVelUMps = 0;
    cachedRunSpec = null;
    cachedRunCascade = false;
    cachedRunSummary = null;
    previewState = null;
    previewLastStepMs = 0;
    previewPlayedHandoffCue = false;
  };

  const sampleNow = (timestampMs?: number): HydroSkimmerHudDetail | null => {
    if (stopped || !activeSpec) return null;
    const now = readClockMs(timestampMs);
    lastSampleMs = now;
    hasLastSampleMs = true;

    const pos = readActivePos();
    const circM =
      Number.isFinite(activeSpec.circumferenceM) && activeSpec.circumferenceM > 0
        ? activeSpec.circumferenceM
        : 0;

    if (hasPrevPos && hasPrevPoseMs && circM > 0) {
      const dtS = (now - prevPoseMs) * 0.001;
      if (dtS >= MIN_POSE_DT_S && dtS <= MAX_POSE_DT_S) {
        const ds = safeHydroSkimmerDeltaS(prevPos, pos, circM);
        const du = pos.u - prevPos.u;
        const horizDistSq = ds * ds + du * du;
        if (
          Number.isFinite(horizDistSq) &&
          horizDistSq <= HYDRO_SKIMMER_TELEPORT_RESET_DIST_M * HYDRO_SKIMMER_TELEPORT_RESET_DIST_M
        ) {
          lastVelSMps = normZero(ds / dtS);
          lastVelUMps = normZero(du / dtS);
        } else {
          lastVelSMps = 0;
          lastVelUMps = 0;
        }
      } else if (dtS > MAX_POSE_DT_S || dtS < 0) {
        lastVelSMps = 0;
        lastVelUMps = 0;
      }
    }

    prevPos.ts0 = pos.ts0;
    prevPos.s = pos.s;
    prevPos.u = pos.u;
    prevPos.h = pos.h;
    hasPrevPos = true;
    prevPoseMs = now;
    hasPrevPoseMs = true;

    let activeChannel: RiverChannelInput;
    let tel: MutableHydroSkimmerTelemetry;

    if (previewState?.valid) {
      activeChannel = previewChannel;
      const rawStepS = previewLastStepMs > 0 ? (now - previewLastStepMs) * 0.001 : 0;
      previewLastStepMs = now;
      if (rawStepS > 0) {
        stepHydroSkimmer(
          activeSpec,
          previewState,
          previewChannel,
          Math.min(MAX_PREVIEW_STEP_S, rawStepS),
          previewThrustN,
          { rideMode: 'downstream', scratch: telemetryScratch },
        );
        tel = telemetryScratch;
      } else {
        evaluateHydroSkimmerInto(
          activeSpec,
          previewState.velSMps,
          previewState.velUMps,
          Math.max(0, previewState.pos.h),
          previewChannel,
          undefined,
          telemetryScratch,
        );
        tel = telemetryScratch;
      }
      if (tel.valid && tel.gliderHandoffReady && !tel.cavitating && !previewPlayedHandoffCue) {
        previewPlayedHandoffCue = true;
        triggerAudioCue({
          speedMps: tel.waterRelativeSpeedMps,
          waterContact: 1,
          gRatio: tel.gRatio,
          cavitationMargin: clamp(1 - tel.cavitationRatio, 0, 1),
          cascadeProximity: 0.9,
          bankPan: clamp(tel.bankAngleRatio * 0.4, -1, 1),
        });
      }
      if (previewState.timeS >= MAX_PREVIEW_DURATION_S) {
        previewState = null;
      }
    } else {
      activeChannel = deriveLocalRiverChannelInto(activeSpec, pos, channelScratch);
      evaluateHydroSkimmerInto(
        activeSpec,
        lastVelSMps,
        lastVelUMps,
        Math.max(0, pos.h),
        activeChannel,
        undefined,
        telemetryScratch,
      );
      tel = telemetryScratch;
    }

    getCachedRunSummary(activeSpec, pos, activeChannel);

    const regime: HydroSkimmerHudRegime = tel.valid
      ? tel.cavitating
        ? 'cavitating'
        : tel.regime
      : 'displacement';
    const direction: HydroSkimmerHudDirection =
      tel.valid && Math.abs(tel.velSMps) > 0.25
        ? tel.velSMps < 0
          ? 'anti-spin'
          : 'spinward'
        : 'neutral';
    const foilFrac = tel.valid ? clamp(tel.foilFraction, 0, 1) : 0;
    const rideHeightM = tel.valid
      ? normZero(clamp(foilFrac * 0.92 + tel.planingBlend * 0.14, 0, 1.2))
      : 0;
    const waveHeightM = normZero(
      clamp(0.22 + (activeChannel.cascadeMistDensity ?? 0) * 0.14, 0.12, 0.6),
    );

    const detail: HydroSkimmerHudDetail = {
      active: true,
      visible,
      regime,
      groundSpeedMps: tel.valid ? tel.groundSpeedMps : 0,
      waterRelativeSpeedMps: tel.valid ? tel.waterRelativeSpeedMps : 0,
      currentSpeedMps: tel.valid ? tel.currentSpeedMps : activeChannel.currentSpeedMps,
      foilTakeoffSpeedMps: tel.valid ? tel.foilTakeoffSpeedMps : 8.6,
      cavitationSpeedMps: tel.valid ? tel.cavitationSpeedMps : 38,
      foilFraction: foilFrac,
      foilDragDropRatio: tel.valid ? tel.foilDragDropRatio : 1,
      rideHeightM,
      waveHeightM,
      gRatio: tel.valid ? tel.gRatio : 1,
      coriolisBankG: tel.valid ? normZero(tel.coriolisLateralAccelMps2 / STANDARD_G_MPS2) : 0,
      coriolisLateralAccelMps2: tel.valid ? tel.coriolisLateralAccelMps2 : 0,
      cavitating: tel.valid ? tel.cavitating : false,
      cascadeUpdraftMps: activeChannel.cascadeUpdraftMps ?? 0,
      gliderHandoffReady: tel.valid ? !tel.cavitating && tel.gliderHandoffReady : false,
      direction,
    };

    dispatchDetail(detail);
    return detail;
  };

  const setVisible = (next: boolean): void => {
    if (stopped) return;
    const clean = Boolean(next);
    if (clean === visible && lastDetail) return;
    visible = clean;
    if (lastDetail) {
      dispatchDetail({ ...lastDetail, visible });
    } else {
      sampleNow();
    }
  };

  const toggleVisible = (): void => {
    setVisible(!visible);
  };

  const triggerPreviewSkim = (): boolean => {
    if (stopped || !activeSpec || !isValidHydroSkimmerRing(activeSpec)) return false;
    const pos = readActivePos();
    const startSpeed = Math.max(6.0, Math.min(20, Math.hypot(lastVelSMps, lastVelUMps)));
    previewState = createHydroSkimmerState(
      activeSpec,
      { ts0: pos.ts0, s: pos.s, u: pos.u, h: Math.max(0, pos.h) },
      startSpeed,
      previewChannel,
      'downstream',
    );
    previewLastStepMs = hasLastSampleMs ? lastSampleMs : readClockMs();
    previewPlayedHandoffCue = false;
    visible = true;
    const detail = sampleNow(previewLastStepMs);
    if (detail) {
      triggerAudioCue({
        speedMps: detail.waterRelativeSpeedMps ?? startSpeed,
        waterContact: 1,
        gRatio: detail.gRatio ?? 1,
        cavitationMargin: 0.85,
        cascadeProximity: 0.55,
        bankPan: -0.15,
      });
    }
    return true;
  };

  const cancelLoop = (): void => {
    if (rafId === null) return;
    const id = rafId;
    rafId = null;
    if (win && typeof win.cancelAnimationFrame === 'function') {
      safeCall(() => win.cancelAnimationFrame(id));
    }
  };

  const scheduleLoop = (): void => {
    if (stopped || rafId !== null || isDocHidden()) return;
    if (!win || typeof win.requestAnimationFrame !== 'function') return;
    rafId = win.requestAnimationFrame((frameTs) => {
      rafId = null;
      if (stopped || isDocHidden()) return;
      const cadence = previewState ? Math.min(intervalMs, 33) : intervalMs;
      if (!hasLastSampleMs || frameTs - lastSampleMs >= cadence) {
        sampleNow(frameTs);
      }
      scheduleLoop();
    });
  };

  const onReady = (): void => {
    if (stopped) return;
    if (lastDetail) {
      dispatchDetail(lastDetail);
    } else {
      sampleNow();
    }
  };

  const onKeyDown = (ev: Event): void => {
    if (stopped) return;
    const ke = ev as KeyboardEvent;
    if (ke.code !== HYDRO_SKIMMER_TOGGLE_CODE && ke.code !== HYDRO_SKIMMER_PREVIEW_CODE) {
      return;
    }
    if (!doc || shouldIgnoreHydroSkimmerHotkey(ke, doc)) return;
    ke.preventDefault();
    if (ke.code === HYDRO_SKIMMER_TOGGLE_CODE) {
      toggleVisible();
    } else {
      triggerPreviewSkim();
    }
  };

  const onVisibilityChange = (): void => {
    if (stopped) return;
    if (isDocHidden()) {
      cancelLoop();
    } else {
      sampleNow();
      scheduleLoop();
    }
  };

  const offRingChange = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped || !next?.spec) return;
    resetForRing(next.spec);
    sampleNow();
  });

  safeCall(() => doc?.addEventListener(HYDRO_SKIMMER_READY_EVENT, onReady));
  safeCall(() => doc?.addEventListener('visibilitychange', onVisibilityChange));
  safeCall(() => win?.addEventListener('keydown', onKeyDown, true));

  // Initial synchronous sample + rAF loop (paused automatically while document is hidden).
  sampleNow();
  scheduleLoop();

  return {
    get visible() {
      return visible;
    },
    get previewActive() {
      return previewState !== null;
    },
    get lastRunSummary() {
      return cachedRunSummary;
    },
    setVisible,
    toggleVisible,
    triggerPreviewSkim,
    sampleNow,
    stop() {
      if (stopped) return;
      stopped = true;
      cancelLoop();
      previewState = null;
      for (const node of activeAudioNodes) {
        safeCall(() => node.stop());
        safeCall(() => node.disconnect());
      }
      activeAudioNodes.clear();
      safeCall(offRingChange);
      safeCall(() => doc?.removeEventListener(HYDRO_SKIMMER_READY_EVENT, onReady));
      safeCall(() => doc?.removeEventListener('visibilitychange', onVisibilityChange));
      safeCall(() => win?.removeEventListener('keydown', onKeyDown, true));
      if (doc && typeof CustomEvent === 'function') {
        safeCall(() =>
          doc.dispatchEvent(
            new CustomEvent(HYDRO_SKIMMER_EVENT, {
              detail: {
                active: false,
                visible: false,
                groundSpeedMps: 0,
                waterRelativeSpeedMps: 0,
                currentSpeedMps: 0,
              } satisfies HydroSkimmerHudDetail,
            }),
          ),
        );
      }
      cachedRunSpec = null;
      cachedRunSummary = null;
      lastDetail = null;
    },
  };
}
