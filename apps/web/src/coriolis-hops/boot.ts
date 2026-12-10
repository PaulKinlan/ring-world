// Main-thread live Coriolis hop physics bridge & effective-gravity gauge driver
// (`?flags=coriolis-hops`, Refs #173).
// Samples live tangential speed `v_s`, altitude `h`, and active `RingSpec` from `app`,
// evaluates rotating-frame gravity via zero-alloc `evaluateCoriolisGravityInto` and
// cached `compareDirectionalHops` from `@arcward/sim`, and dispatches `CORIOLIS_HOPS_EVENT`
// to the dormant `@arcward/ui` `coriolis-hops` gauge panel.
import { deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  type CoriolisDirectionalComparison,
  type CoriolisHopStepState,
  compareDirectionalHops,
  createCoriolisGravityState,
  createCoriolisHopState,
  evaluateCoriolisGravityInto,
  isValidCoriolisHopRing,
  type MutableCoriolisGravityState,
  stepCoriolisHop,
} from '@arcward/sim';
import {
  CORIOLIS_HOPS_EVENT,
  CORIOLIS_HOPS_READY_EVENT,
  type CoriolisHopDirection,
  type CoriolisHopsHudDetail,
} from '@arcward/ui';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';

/** Default live telemetry sampling cadence in milliseconds (10 Hz). */
export const CORIOLIS_HOPS_SAMPLE_MS = 100;

/** Collision-free capture-phase hotkey code toggling gauge visibility (`Alt+Shift+\`). */
export const CORIOLIS_HOPS_TOGGLE_CODE = 'Backslash';

/** Human-readable label for the visibility toggle shortcut. */
export const CORIOLIS_HOPS_TOGGLE_LABEL = 'Alt+Shift+\\';

/** Collision-free capture-phase hotkey code launching a sample hop preview (`Alt+Shift+-`). */
export const CORIOLIS_HOPS_PREVIEW_CODE = 'Minus';

/** Human-readable label for the sample hop preview shortcut. */
export const CORIOLIS_HOPS_PREVIEW_LABEL = 'Alt+Shift+-';

/** Minimum horizontal speed (m/s) used for the side-by-side anti-spin vs spinward arc preview. */
export const CORIOLIS_HOPS_DEFAULT_PREVIEW_SPEED_MPS = 120;

/** Default vertical launch impulse (m/s) for the side-by-side arc preview. */
export const CORIOLIS_HOPS_DEFAULT_LAUNCH_VH_MPS = 18;

const MIN_POSE_DT_S = 0.02;
const MAX_POSE_DT_S = 2.0;
const TELEPORT_RESET_DIST_M = 500;
const MAX_PREVIEW_STEP_S = 0.1;
const MIN_INTERVAL_MS = 16;
const MAX_INTERVAL_MS = 10_000;

export interface CoriolisHopsController {
  readonly visible: boolean;
  readonly previewActive: boolean;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
  triggerPreviewHop(direction?: 'anti-spin' | 'spinward'): boolean;
  sampleNow(timestampMs?: number): CoriolisHopsHudDetail | null;
  stop(): void;
}

export interface AttachCoriolisHopsOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly intervalMs?: number;
  readonly previewSpeedMps?: number;
  readonly previewLaunchVhMps?: number;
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
export function wrapCoriolisAbsS(pos: Readonly<RingPos> | null | undefined, circM: number): number {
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
export function safeCoriolisDeltaS(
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
  const a = wrapCoriolisAbsS(from, circM);
  const b = wrapCoriolisAbsS(to, circM);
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
 * Guards collision-free `Alt+Shift+\` / `Alt+Shift+-` hotkeys against wrong modifiers,
 * repeats, `defaultPrevented`, IME `229`, editable targets (including Shadow DOM),
 * open modal dialogs, and all Clean View markers.
 */
export function shouldIgnoreCoriolisHotkey(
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
 * Attaches the live rotating-frame Coriolis hop physics bridge and `@arcward/ui` gauge
 * event dispatcher to `app`.
 */
export function attachCoriolisHops(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
  opts: AttachCoriolisHopsOptions = {},
): CoriolisHopsController {
  const safeOpts: AttachCoriolisHopsOptions =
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
      setVisible() {},
      toggleVisible() {},
      triggerPreviewHop() {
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
      : CORIOLIS_HOPS_SAMPLE_MS;
  const defaultPreviewSpeed =
    safeOpts.previewSpeedMps !== undefined &&
    Number.isFinite(safeOpts.previewSpeedMps) &&
    safeOpts.previewSpeedMps > 0
      ? safeOpts.previewSpeedMps
      : CORIOLIS_HOPS_DEFAULT_PREVIEW_SPEED_MPS;
  const previewLaunchVh =
    safeOpts.previewLaunchVhMps !== undefined &&
    Number.isFinite(safeOpts.previewLaunchVhMps) &&
    safeOpts.previewLaunchVhMps > 0
      ? safeOpts.previewLaunchVhMps
      : CORIOLIS_HOPS_DEFAULT_LAUNCH_VH_MPS;

  let stopped = false;
  let visible = safeOpts.initialVisible !== false;
  let rafId: number | null = null;
  let syntheticClockMs = 0;
  let lastSampleMs = -intervalMs;
  let hasLastSampleMs = false;

  const gravityScratch: MutableCoriolisGravityState = createCoriolisGravityState();
  const prevPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let hasPrevPos = false;
  let prevPoseMs = 0;
  let hasPrevPoseMs = false;
  let lastVelSMps = 0;
  let lastVelHMps = 0;

  // Cached side-by-side directional comparison to keep steady-state 10 Hz sampling allocation-free.
  let cachedCompareSpec: RingSpec | null = null;
  let cachedCompareSpeedBucket = -1;
  let cachedCompareAltBucket = Number.NaN;
  let cachedComparison: CoriolisDirectionalComparison | null = null;

  // Interactive sample hop preview state (`Alt+Shift+-`).
  let previewHop: CoriolisHopStepState | null = null;
  let previewDirection: 'anti-spin' | 'spinward' = 'anti-spin';
  let previewExpectedAirtimeS = 1;
  let previewGroundH = 0;
  let previewLastStepMs = 0;

  let lastDetail: CoriolisHopsHudDetail | null = null;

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

  const getCachedComparison = (
    spec: RingSpec,
    pos: Readonly<RingPos>,
    speedMps: number,
  ): CoriolisDirectionalComparison | null => {
    if (!isValidCoriolisHopRing(spec)) return null;
    const clampedSpeed = Math.max(defaultPreviewSpeed, Math.min(20_000, Math.abs(speedMps)));
    const speedBucket = Math.round(clampedSpeed / 10) * 10;
    const altBucket = Math.round(Math.max(0, pos.h) / 50) * 50;
    if (
      cachedComparison &&
      cachedCompareSpec === spec &&
      cachedCompareSpeedBucket === speedBucket &&
      cachedCompareAltBucket === altBucket
    ) {
      return cachedComparison;
    }
    const comparePos: RingPos = {
      ts0: pos.ts0,
      s: pos.s,
      u: pos.u,
      h: Math.max(0, altBucket),
    };
    const next = compareDirectionalHops(spec, speedBucket, previewLaunchVh, comparePos);
    cachedCompareSpec = spec;
    cachedCompareSpeedBucket = speedBucket;
    cachedCompareAltBucket = altBucket;
    cachedComparison = next.valid ? next : null;
    return cachedComparison;
  };

  const dispatchDetail = (detail: CoriolisHopsHudDetail): void => {
    lastDetail = detail;
    if (!doc || typeof CustomEvent !== 'function') return;
    try {
      doc.dispatchEvent(new CustomEvent(CORIOLIS_HOPS_EVENT, { detail }));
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
    cachedCompareSpec = null;
    cachedCompareSpeedBucket = -1;
    cachedCompareAltBucket = Number.NaN;
    cachedComparison = null;
    previewHop = null;
    previewLastStepMs = 0;
  };

  const sampleNow = (timestampMs?: number): CoriolisHopsHudDetail | null => {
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
        const ds = safeCoriolisDeltaS(prevPos, pos, circM);
        const du = pos.u - prevPos.u;
        const dh = pos.h - prevPos.h;
        const horizDistSq = ds * ds + du * du;
        if (
          Number.isFinite(horizDistSq) &&
          horizDistSq <= TELEPORT_RESET_DIST_M * TELEPORT_RESET_DIST_M
        ) {
          lastVelSMps = normZero(ds / dtS);
          lastVelHMps = normZero(dh / dtS);
        } else {
          lastVelSMps = 0;
          lastVelHMps = 0;
        }
      } else if (dtS > MAX_POSE_DT_S || dtS < 0) {
        lastVelSMps = 0;
        lastVelHMps = 0;
      }
    }

    prevPos.ts0 = pos.ts0;
    prevPos.s = pos.s;
    prevPos.u = pos.u;
    prevPos.h = pos.h;
    hasPrevPos = true;
    prevPoseMs = now;
    hasPrevPoseMs = true;

    let evalVelS = lastVelSMps;
    let evalVelH = lastVelHMps;
    let evalHeightM = Math.max(0, pos.h);
    let airborne = false;
    let altitudeM: number | undefined;
    let hopProgress: number | undefined;
    let hopDirection: CoriolisHopDirection = 'neutral';

    if (previewHop) {
      const rawStepS = previewLastStepMs > 0 ? (now - previewLastStepMs) * 0.001 : 0;
      previewLastStepMs = now;
      if (rawStepS > 0 && previewHop.airborne) {
        stepCoriolisHop(
          activeSpec,
          previewHop,
          Math.min(MAX_PREVIEW_STEP_S, rawStepS),
          previewGroundH,
        );
      }
      evalVelS = previewHop.velSMps;
      evalVelH = previewHop.velHMps;
      evalHeightM = Math.max(0, previewHop.pos.h);
      airborne = previewHop.airborne;
      altitudeM = Math.max(0, previewHop.pos.h - previewGroundH);
      hopDirection = previewDirection;
      hopProgress = Math.max(
        0,
        Math.min(1, previewHop.elapsedS / Math.max(0.1, previewExpectedAirtimeS)),
      );
      if (!previewHop.airborne) {
        previewHop = null;
      }
    }

    const gState = evaluateCoriolisGravityInto(
      activeSpec,
      evalVelS,
      evalVelH,
      evalHeightM,
      gravityScratch,
    );
    const nominalG =
      Number.isFinite(activeSpec.gravityG) && activeSpec.gravityG > 0 ? activeSpec.gravityG : 1;
    const comparison = getCachedComparison(activeSpec, pos, evalVelS);

    const detail: CoriolisHopsHudDetail = {
      active: true,
      visible,
      effectiveG: gState.valid ? gState.bankingLoadG : nominalG,
      nominalG,
      gRatio: gState.valid ? gState.gRatio : 1,
      tangentialSpeedMps: evalVelS,
      spinSpeedMps: gState.valid ? gState.vSpinMps : 0,
      spinwardGripFactor: gState.valid ? gState.spinwardGripFactor : 1,
      airborne,
      altitudeM,
      hopProgress,
      hopDirection,
      antiSpinHop: comparison?.antiSpin.valid
        ? {
            apexM: comparison.antiSpin.apexGainM,
            rangeM: comparison.antiSpin.horizontalRangeM,
            flightTimeS: comparison.antiSpin.airtimeS,
          }
        : undefined,
      spinwardHop: comparison?.spinward.valid
        ? {
            apexM: comparison.spinward.apexGainM,
            rangeM: comparison.spinward.horizontalRangeM,
            flightTimeS: comparison.spinward.airtimeS,
          }
        : undefined,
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

  const triggerPreviewHop = (direction: 'anti-spin' | 'spinward' = 'anti-spin'): boolean => {
    if (stopped || !activeSpec || !isValidCoriolisHopRing(activeSpec)) return false;
    const pos = readActivePos();
    const speedMag = Math.max(defaultPreviewSpeed, Math.min(20_000, Math.abs(lastVelSMps)));
    const signedSpeed = direction === 'anti-spin' ? -speedMag : speedMag;
    const groundH = Math.max(0, pos.h);
    const comparison = getCachedComparison(activeSpec, pos, speedMag);
    const matched = direction === 'anti-spin' ? comparison?.antiSpin : comparison?.spinward;

    previewDirection = direction;
    previewGroundH = groundH;
    previewExpectedAirtimeS = matched?.valid && matched.airtimeS > 0.1 ? matched.airtimeS : 4.0;
    previewHop = createCoriolisHopState(
      { ts0: pos.ts0, s: pos.s, u: pos.u, h: groundH },
      signedSpeed,
      0,
      previewLaunchVh,
    );
    previewLastStepMs = hasLastSampleMs ? lastSampleMs : readClockMs();
    visible = true;
    sampleNow(previewLastStepMs);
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
      const cadence = previewHop ? Math.min(intervalMs, 33) : intervalMs;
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
    if (ke.code !== CORIOLIS_HOPS_TOGGLE_CODE && ke.code !== CORIOLIS_HOPS_PREVIEW_CODE) {
      return;
    }
    if (!doc || shouldIgnoreCoriolisHotkey(ke, doc)) return;
    ke.preventDefault();
    if (ke.code === CORIOLIS_HOPS_TOGGLE_CODE) {
      toggleVisible();
    } else {
      triggerPreviewHop('anti-spin');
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

  safeCall(() => doc?.addEventListener(CORIOLIS_HOPS_READY_EVENT, onReady));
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
      return previewHop !== null;
    },
    setVisible,
    toggleVisible,
    triggerPreviewHop,
    sampleNow,
    stop() {
      if (stopped) return;
      stopped = true;
      cancelLoop();
      previewHop = null;
      safeCall(offRingChange);
      safeCall(() => doc?.removeEventListener(CORIOLIS_HOPS_READY_EVENT, onReady));
      safeCall(() => doc?.removeEventListener('visibilitychange', onVisibilityChange));
      safeCall(() => win?.removeEventListener('keydown', onKeyDown, true));
      if (doc && typeof CustomEvent === 'function') {
        safeCall(() =>
          doc.dispatchEvent(
            new CustomEvent(CORIOLIS_HOPS_EVENT, {
              detail: {
                active: false,
                visible: false,
                effectiveG: 1,
                tangentialSpeedMps: 0,
                spinSpeedMps: 0,
              } satisfies CoriolisHopsHudDetail,
            }),
          ),
        );
      }
      cachedCompareSpec = null;
      cachedComparison = null;
      lastDetail = null;
    },
  };
}
