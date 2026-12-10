// Main-thread live Rim-Wall Vacuum Sky-Track & Spill-Mountain Ascender telemetry bridge
// (`?flags=rim-ascender`, Refs #173 Mechanic #3).
// Samples live altitude `h`, lateral rim position `u`, speed, and active `RingSpec` from `app`,
// evaluates barometric density & funicular climb via zero-alloc `evaluateRimAtmosphereInto` and
// `evaluateRimClimbInto`, caches `solveRimSkyTrackLaunch` by speed/altitude bucket, steps live
// 3-phase ascent -> vacuum cruise -> re-entry previews via `stepRimReentry`, and dispatches
// `RIM_ASCENDER_EVENT` to the dormant `@arcward/ui` `rim-ascender` panel.
import { deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  createRimAtmosphereState,
  createRimClimbState,
  createRimReentryStepState,
  evaluateRimAtmosphereInto,
  evaluateRimClimbInto,
  exactAscenderHypot2,
  isValidRimAscenderRing,
  type MutableRimAtmosphereState,
  type MutableRimClimbState,
  RIM_ASCENDER_DEFAULT_CLIMB_SPEED_MPS,
  RIM_ASCENDER_DEFAULT_DRAG_AREA_M2,
  RIM_ASCENDER_DEFAULT_MAX_COMFORT_G,
  RIM_ASCENDER_STANDARD_G_MPS2,
  type RimReentryStepState,
  type RimSkyTrackLaunchResult,
  type RimWallSide,
  type SkyTrackDirection,
  solveRimSkyTrackLaunch,
  stepRimReentry,
} from '@arcward/sim';
import {
  RIM_ASCENDER_EVENT,
  RIM_ASCENDER_READY_EVENT,
  type RimAscenderHudDetail,
  type RimAscenderPhase,
} from '@arcward/ui';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';

/** Default live telemetry sampling cadence in milliseconds (10 Hz). */
export const RIM_ASCENDER_SAMPLE_MS = 100;

/** Collision-free capture-phase hotkey code toggling telemetry visibility (`Alt+Shift+'`). */
export const RIM_ASCENDER_TOGGLE_CODE = 'Quote';

/** Human-readable label for the visibility toggle shortcut. */
export const RIM_ASCENDER_TOGGLE_LABEL = "Alt+Shift+'";

/** Collision-free capture-phase hotkey code launching a 3-phase rim-ascender preview (`Alt+Shift+\``). */
export const RIM_ASCENDER_PREVIEW_CODE = 'Backquote';

/** Human-readable label for the 3-phase preview shortcut. */
export const RIM_ASCENDER_PREVIEW_LABEL = 'Alt+Shift+`';

/** Default tangential sky-track cruise speed (m/s) for vacuum comparison & preview. */
export const RIM_ASCENDER_DEFAULT_PREVIEW_CRUISE_MPS = 1_200;

/** Default circumferential arc distance (m) for sky-track energy savings comparison. */
export const RIM_ASCENDER_DEFAULT_PREVIEW_ARC_M = 250_000;

const MIN_POSE_DT_S = 0.02;
const MAX_POSE_DT_S = 2.0;
const TELEPORT_RESET_DIST_M = 500;
const MAX_PREVIEW_STEP_S = 0.1;
const MIN_INTERVAL_MS = 16;
const MAX_INTERVAL_MS = 10_000;

const PREVIEW_CLIMB_WALL_S = 2.4;
const PREVIEW_CRUISE_WALL_S = 1.8;
const PREVIEW_REENTRY_TIME_SCALE = 25;
const PREVIEW_MAX_REENTRY_SIM_STEP_S = 2.0;
const PREVIEW_MAX_REENTRY_WALL_S = 12.0;

export interface RimAscenderController {
  readonly visible: boolean;
  readonly previewActive: boolean;
  readonly previewPhase: RimAscenderPhase | null;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
  triggerPreviewTrip(direction?: SkyTrackDirection, rimSide?: RimWallSide): boolean;
  sampleNow(timestampMs?: number): RimAscenderHudDetail | null;
  stop(): void;
}

export interface AttachRimAscenderOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly intervalMs?: number;
  readonly previewCruiseSpeedMps?: number;
  readonly previewArcDistanceM?: number;
  /**
   * Whether the gauge starts visible. Defaults to `true`; core default boots pass `false` so the
   * gauge stays hidden until its toggle/preview hotkey (Flag Graduation Wave 7).
   */
  readonly initialVisible?: boolean;
  /** Optional monotonic clock seam in ms for deterministic unit testing. */
  readonly nowMs?: () => number;
}

interface PreviewTripState {
  phase: RimAscenderPhase;
  rimSide: RimWallSide;
  direction: SkyTrackDirection;
  crestAltitudeM: number;
  cruiseSpeedMps: number;
  phaseElapsedS: number;
  lastStepMs: number;
  reentryState: RimReentryStepState | null;
  reentryStartAltM: number;
}

function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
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
export function wrapRimAscenderAbsS(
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
export function safeRimAscenderDeltaS(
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
  const a = wrapRimAscenderAbsS(from, circM);
  const b = wrapRimAscenderAbsS(to, circM);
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
 * Guards collision-free `Alt+Shift+'` / `Alt+Shift+\`` hotkeys against wrong modifiers,
 * repeats, `defaultPrevented`, IME `229`, editable targets (including Shadow DOM `composedPath`),
 * open modal dialogs, and all Clean View markers.
 */
export function shouldIgnoreRimAscenderHotkey(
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
 * Attaches the live rim-wall barometric atmosphere, funicular climb, vacuum sky-track, and
 * re-entry preview bridge to `app`, driving the dormant `@arcward/ui` `rim-ascender` panel.
 */
export function attachRimAscender(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
  opts: AttachRimAscenderOptions = {},
): RimAscenderController {
  const safeOpts: AttachRimAscenderOptions =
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
      get previewPhase() {
        return null;
      },
      setVisible() {},
      toggleVisible() {},
      triggerPreviewTrip() {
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
      : RIM_ASCENDER_SAMPLE_MS;
  const defaultCruiseSpeed =
    safeOpts.previewCruiseSpeedMps !== undefined &&
    Number.isFinite(safeOpts.previewCruiseSpeedMps) &&
    safeOpts.previewCruiseSpeedMps > 0
      ? safeOpts.previewCruiseSpeedMps
      : RIM_ASCENDER_DEFAULT_PREVIEW_CRUISE_MPS;
  const defaultArcDistance =
    safeOpts.previewArcDistanceM !== undefined &&
    Number.isFinite(safeOpts.previewArcDistanceM) &&
    safeOpts.previewArcDistanceM > 0
      ? safeOpts.previewArcDistanceM
      : RIM_ASCENDER_DEFAULT_PREVIEW_ARC_M;

  let stopped = false;
  let visible = safeOpts.initialVisible !== false;
  let rafId: number | null = null;
  let syntheticClockMs = 0;
  let lastSampleMs = -intervalMs;
  let hasLastSampleMs = false;

  const atmosScratch: MutableRimAtmosphereState = createRimAtmosphereState();
  const climbScratch: MutableRimClimbState = createRimClimbState();
  const climbInputScratch = {
    altitudeM: 0,
    climbSpeedMps: 0,
    climbAccelMps2: 0,
    trackSinTheta: 1,
    rimSide: 'north' as RimWallSide,
  };
  const prevPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let hasPrevPos = false;
  let prevPoseMs = 0;
  let hasPrevPoseMs = false;
  let lastVelSMps = 0;
  let lastVelHMps = 0;
  let lastSpeedMagMps = 0;

  // Bucket-cached sky-track launch comparison to keep steady-state 10 Hz sampling allocation-free.
  let cachedLaunchSpec: RingSpec | null = null;
  let cachedLaunchSide: RimWallSide | null = null;
  let cachedLaunchDir: SkyTrackDirection | null = null;
  let cachedLaunchSpeedBucket = -1;
  let cachedLaunchAltBucket = -1;
  let cachedLaunch: RimSkyTrackLaunchResult | null = null;

  // Interactive 3-phase climb -> vacuum sky-track cruise -> re-entry preview (`Alt+Shift+\``).
  let preview: PreviewTripState | null = null;
  let lastDetail: RimAscenderHudDetail | null = null;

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

  const getCachedSkyTrackLaunch = (
    spec: RingSpec,
    rimSide: RimWallSide,
    direction: SkyTrackDirection,
    cruiseSpeedMps: number,
    launchAltM: number,
  ): RimSkyTrackLaunchResult | null => {
    if (!isValidRimAscenderRing(spec)) return null;
    const clampedSpeed = Math.max(defaultCruiseSpeed, Math.min(20_000, Math.abs(cruiseSpeedMps)));
    const speedBucket = Math.round(clampedSpeed / 50) * 50;
    const clampedAlt = Math.max(0, Math.min(spec.rimWallHeightM, launchAltM));
    const altBucket = Math.round(clampedAlt / 500) * 500;
    if (
      cachedLaunch &&
      cachedLaunchSpec === spec &&
      cachedLaunchSide === rimSide &&
      cachedLaunchDir === direction &&
      cachedLaunchSpeedBucket === speedBucket &&
      cachedLaunchAltBucket === altBucket
    ) {
      return cachedLaunch;
    }
    const arcDistM = Math.max(10_000, Math.min(defaultArcDistance, spec.circumferenceM * 0.25));
    const next = solveRimSkyTrackLaunch(spec, {
      rimSide,
      direction,
      launchAltitudeM: Math.max(0, Math.min(spec.rimWallHeightM, altBucket)),
      cruiseSpeedMps: speedBucket,
      targetArcDistanceM: arcDistM,
      maxLaunchG: RIM_ASCENDER_DEFAULT_MAX_COMFORT_G,
    });
    cachedLaunchSpec = spec;
    cachedLaunchSide = rimSide;
    cachedLaunchDir = direction;
    cachedLaunchSpeedBucket = speedBucket;
    cachedLaunchAltBucket = altBucket;
    cachedLaunch = next.valid ? next : null;
    return cachedLaunch;
  };

  const dispatchDetail = (detail: RimAscenderHudDetail): void => {
    lastDetail = detail;
    if (!doc || typeof CustomEvent !== 'function') return;
    try {
      doc.dispatchEvent(new CustomEvent(RIM_ASCENDER_EVENT, { detail }));
    } catch {
      // Isolate host listener exceptions.
    }
  };

  const resetForRing = (nextSpec: RingSpec): void => {
    activeSpec = nextSpec;
    hasPrevPos = false;
    hasPrevPoseMs = false;
    lastVelSMps = 0;
    lastVelHMps = 0;
    lastSpeedMagMps = 0;
    cachedLaunchSpec = null;
    cachedLaunchSide = null;
    cachedLaunchDir = null;
    cachedLaunchSpeedBucket = -1;
    cachedLaunchAltBucket = -1;
    cachedLaunch = null;
    preview = null;
  };

  const advancePreview = (spec: RingSpec, now: number): void => {
    if (!preview) return;
    const rawDtS = preview.lastStepMs > 0 ? (now - preview.lastStepMs) * 0.001 : 0;
    preview.lastStepMs = now;
    const wallDtS = rawDtS > 0 ? Math.min(MAX_PREVIEW_STEP_S, rawDtS) : 0;
    if (wallDtS <= 0) return;

    preview.phaseElapsedS += wallDtS;

    if (preview.phase === 'climb') {
      if (preview.phaseElapsedS >= PREVIEW_CLIMB_WALL_S) {
        preview.phase = 'vacuum-cruise';
        preview.phaseElapsedS = 0;
      }
      return;
    }

    if (preview.phase === 'vacuum-cruise') {
      if (preview.phaseElapsedS >= PREVIEW_CRUISE_WALL_S) {
        const startAltM = preview.crestAltitudeM;
        const reentryState = createRimReentryStepState(spec, {
          rimSide: preview.rimSide,
          direction: preview.direction,
          startAltitudeM: startAltM,
          targetAltitudeM: 0,
          entrySpeedMps: preview.cruiseSpeedMps,
          maxComfortG: RIM_ASCENDER_DEFAULT_MAX_COMFORT_G,
        });
        if (reentryState.valid && reentryState.active) {
          preview.phase = 'reentry';
          preview.phaseElapsedS = 0;
          preview.reentryState = reentryState;
          preview.reentryStartAltM = Math.max(1, startAltM);
        } else {
          preview = null;
        }
      }
      return;
    }

    // Phase 3: controlled re-entry stepped incrementally with `stepRimReentry`.
    const rs = preview.reentryState;
    if (!rs?.valid || !rs.active || preview.phaseElapsedS >= PREVIEW_MAX_REENTRY_WALL_S) {
      preview = null;
      return;
    }
    let remainingSimS = wallDtS * PREVIEW_REENTRY_TIME_SCALE;
    let subSteps = 0;
    while (remainingSimS > 1e-6 && rs.active && subSteps < 16) {
      const dtStep = Math.min(PREVIEW_MAX_REENTRY_SIM_STEP_S, remainingSimS);
      stepRimReentry(spec, rs, dtStep, {
        rimSide: preview.rimSide,
        direction: preview.direction,
        targetAltitudeM: 0,
        maxComfortG: RIM_ASCENDER_DEFAULT_MAX_COMFORT_G,
      });
      remainingSimS -= dtStep;
      subSteps += 1;
    }
    if (!rs.active) {
      preview = null;
    }
  };

  const sampleNow = (timestampMs?: number): RimAscenderHudDetail | null => {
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
        const ds = safeRimAscenderDeltaS(prevPos, pos, circM);
        const du = pos.u - prevPos.u;
        const dh = pos.h - prevPos.h;
        const horizDistSq = ds * ds + du * du;
        if (
          Number.isFinite(horizDistSq) &&
          horizDistSq <= TELEPORT_RESET_DIST_M * TELEPORT_RESET_DIST_M &&
          Math.abs(dh) <= TELEPORT_RESET_DIST_M
        ) {
          lastVelSMps = normZero(ds / dtS);
          lastVelHMps = normZero(dh / dtS);
          const horizSpeed = exactAscenderHypot2(ds / dtS, du / dtS);
          lastSpeedMagMps = Number.isFinite(horizSpeed)
            ? normZero(exactAscenderHypot2(horizSpeed, lastVelHMps))
            : 0;
        } else {
          lastVelSMps = 0;
          lastVelHMps = 0;
          lastSpeedMagMps = 0;
        }
      } else if (dtS > MAX_POSE_DT_S || dtS < 0) {
        lastVelSMps = 0;
        lastVelHMps = 0;
        lastSpeedMagMps = 0;
      }
    }

    prevPos.ts0 = pos.ts0;
    prevPos.s = pos.s;
    prevPos.u = pos.u;
    prevPos.h = pos.h;
    hasPrevPos = true;
    prevPoseMs = now;
    hasPrevPoseMs = true;

    if (preview) {
      advancePreview(activeSpec, now);
    }

    const rimWallHeightM =
      Number.isFinite(activeSpec.rimWallHeightM) && activeSpec.rimWallHeightM >= 0
        ? activeSpec.rimWallHeightM
        : 0;

    let evalAltM = Math.max(0, pos.h);
    let evalClimbSpeedMps = lastVelHMps;
    let evalSkyTrackSpeedMps = Math.abs(lastVelSMps);
    let evalSpeedMagMps = lastSpeedMagMps;
    let evalRimSide: RimWallSide = pos.u < 0 ? 'south' : 'north';
    let evalDirection: SkyTrackDirection = lastVelSMps > 0 ? 'spinward' : 'anti-spin';
    let phase: RimAscenderPhase = 'climb';
    let explicitComfortG: number | undefined;
    let tripProgress: number | undefined;

    if (preview) {
      evalRimSide = preview.rimSide;
      evalDirection = preview.direction;
      phase = preview.phase;
      if (preview.phase === 'climb') {
        const frac = Math.max(0, Math.min(1, preview.phaseElapsedS / PREVIEW_CLIMB_WALL_S));
        evalAltM = preview.crestAltitudeM * frac;
        evalClimbSpeedMps = RIM_ASCENDER_DEFAULT_CLIMB_SPEED_MPS;
        evalSkyTrackSpeedMps = 0;
        evalSpeedMagMps = RIM_ASCENDER_DEFAULT_CLIMB_SPEED_MPS;
        tripProgress = frac * 0.35;
      } else if (preview.phase === 'vacuum-cruise') {
        const frac = Math.max(0, Math.min(1, preview.phaseElapsedS / PREVIEW_CRUISE_WALL_S));
        evalAltM = preview.crestAltitudeM;
        evalClimbSpeedMps = 0;
        evalSkyTrackSpeedMps = preview.cruiseSpeedMps;
        evalSpeedMagMps = preview.cruiseSpeedMps;
        tripProgress = 0.35 + frac * 0.3;
      } else if (preview.reentryState) {
        const rs = preview.reentryState;
        evalAltM = Math.max(0, rs.altitudeM);
        evalClimbSpeedMps = -Math.abs(rs.descentSpeedMps);
        evalSkyTrackSpeedMps = Math.max(0, rs.speedMps);
        evalSpeedMagMps = exactAscenderHypot2(rs.speedMps, rs.descentSpeedMps);
        explicitComfortG = rs.feltGLoad;
        const descentFrac = Math.max(0, Math.min(1, 1 - evalAltM / preview.reentryStartAltM));
        tripProgress = 0.65 + descentFrac * 0.35;
      }
    }

    const atmos = evaluateRimAtmosphereInto(
      activeSpec,
      evalAltM,
      evalSpeedMagMps,
      RIM_ASCENDER_DEFAULT_DRAG_AREA_M2,
      atmosScratch,
    );

    climbInputScratch.altitudeM = evalAltM;
    climbInputScratch.climbSpeedMps = Math.abs(evalClimbSpeedMps);
    climbInputScratch.climbAccelMps2 = 0;
    climbInputScratch.trackSinTheta = 1;
    climbInputScratch.rimSide = evalRimSide;
    const climb = evaluateRimClimbInto(activeSpec, climbInputScratch, climbScratch);

    if (!preview) {
      if (atmos.valid && atmos.inVacuum) {
        phase = 'vacuum-cruise';
      } else if (evalClimbSpeedMps < -2) {
        phase = 'reentry';
      } else {
        phase = 'climb';
      }
    }

    const launchAltM = rimWallHeightM > 0 ? rimWallHeightM : evalAltM;
    const launch = getCachedSkyTrackLaunch(
      activeSpec,
      evalRimSide,
      evalDirection,
      preview ? preview.cruiseSpeedMps : Math.max(defaultCruiseSpeed, evalSkyTrackSpeedMps),
      launchAltM,
    );

    const nominalG =
      Number.isFinite(activeSpec.gravityG) && activeSpec.gravityG > 0 ? activeSpec.gravityG : 1;
    const comfortG =
      explicitComfortG !== undefined && Number.isFinite(explicitComfortG)
        ? explicitComfortG
        : climb.valid
          ? climb.feltGLoad
          : nominalG;
    const coriolisGuidewayG = climb.valid
      ? normZero(Math.abs(climb.coriolisLateralAccelMps2) / RIM_ASCENDER_STANDARD_G_MPS2)
      : 0;
    const vacuumSavingsPercent =
      launch && Number.isFinite(launch.energySavingsFraction)
        ? normZero(Math.max(0, Math.min(100, launch.energySavingsFraction * 100)))
        : undefined;
    const energySavingsRatio =
      launch &&
      Number.isFinite(launch.aeroDragReductionFactor) &&
      launch.aeroDragReductionFactor >= 1
        ? launch.aeroDragReductionFactor
        : undefined;

    const detail: RimAscenderHudDetail = {
      active: true,
      visible,
      phase,
      altitudeM: normZero(evalAltM),
      rimWallHeightM: normZero(rimWallHeightM),
      cabinPressurizationAltitudeM: atmos.valid
        ? normZero(atmos.cabinPressurizationAltitudeM)
        : undefined,
      vacuumEntryAltitudeM: atmos.valid ? normZero(atmos.vacuumEntryAltitudeM) : undefined,
      densityRatio: atmos.valid ? normZero(atmos.earthRelativeDensity) : 0,
      requiresPressurization: atmos.valid ? atmos.requiresPressurization : false,
      inVacuum: atmos.valid ? atmos.inVacuum : false,
      climbSpeedMps: normZero(evalClimbSpeedMps),
      skyTrackSpeedMps: normZero(evalSkyTrackSpeedMps),
      comfortG: normZero(comfortG),
      maxComfortG: RIM_ASCENDER_DEFAULT_MAX_COMFORT_G,
      coriolisGuidewayG,
      vacuumSavingsPercent,
      energySavingsRatio,
      rimSide: evalRimSide,
      direction: evalDirection,
      tripProgress,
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

  const triggerPreviewTrip = (
    direction: SkyTrackDirection = 'anti-spin',
    rimSide?: RimWallSide,
  ): boolean => {
    if (stopped || !activeSpec || !isValidRimAscenderRing(activeSpec)) return false;
    const pos = readActivePos();
    const resolvedSide: RimWallSide = rimSide ?? (pos.u < 0 ? 'south' : 'north');
    const crestAltitudeM = Math.max(
      1_000,
      Math.min(
        Number.isFinite(activeSpec.rimWallHeightM) && activeSpec.rimWallHeightM > 0
          ? activeSpec.rimWallHeightM
          : 60_000,
        80_000,
      ),
    );
    const cruiseSpeedMps = Math.max(defaultCruiseSpeed, Math.min(20_000, Math.abs(lastVelSMps)));
    const now = hasLastSampleMs ? lastSampleMs : readClockMs();
    preview = {
      phase: 'climb',
      rimSide: resolvedSide,
      direction,
      crestAltitudeM,
      cruiseSpeedMps,
      phaseElapsedS: 0,
      lastStepMs: now,
      reentryState: null,
      reentryStartAltM: crestAltitudeM,
    };
    visible = true;
    sampleNow(now);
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
      const cadence = preview ? Math.min(intervalMs, 33) : intervalMs;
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
    if (ke.code !== RIM_ASCENDER_TOGGLE_CODE && ke.code !== RIM_ASCENDER_PREVIEW_CODE) {
      return;
    }
    if (!doc || shouldIgnoreRimAscenderHotkey(ke, doc)) return;
    ke.preventDefault();
    if (ke.code === RIM_ASCENDER_TOGGLE_CODE) {
      toggleVisible();
    } else {
      triggerPreviewTrip('anti-spin');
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

  safeCall(() => doc?.addEventListener(RIM_ASCENDER_READY_EVENT, onReady));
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
      return preview !== null;
    },
    get previewPhase() {
      return preview ? preview.phase : null;
    },
    setVisible,
    toggleVisible,
    triggerPreviewTrip,
    sampleNow,
    stop() {
      if (stopped) return;
      stopped = true;
      cancelLoop();
      preview = null;
      safeCall(offRingChange);
      safeCall(() => doc?.removeEventListener(RIM_ASCENDER_READY_EVENT, onReady));
      safeCall(() => doc?.removeEventListener('visibilitychange', onVisibilityChange));
      safeCall(() => win?.removeEventListener('keydown', onKeyDown, true));
      if (doc && typeof CustomEvent === 'function') {
        safeCall(() =>
          doc.dispatchEvent(
            new CustomEvent(RIM_ASCENDER_EVENT, {
              detail: {
                active: false,
                visible: false,
                altitudeM: 0,
                densityRatio: 1,
              } satisfies RimAscenderHudDetail,
            }),
          ),
        );
      }
      cachedLaunchSpec = null;
      cachedLaunchSide = null;
      cachedLaunchDir = null;
      cachedLaunch = null;
      lastDetail = null;
    },
  };
}
