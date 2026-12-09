// Lazy main-thread controller for `?flags=thermal-radar` (Flight Thermal & Weather Radar, Refs #331, #736).
// Polls at 10 Hz via rAF, skips `?benchShot=1`, pauses when `document.hidden`, guards `Shift+T`
// cleanly under `#5106`, and tears down all listeners and DOM on `stop()`.
import type { Feature, RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { heightAt, type RingContext, type WeatherSample } from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import {
  createThermalRadarState,
  nextRadarRangeM,
  type RadarOrientation,
  type RadarRangeM,
  sampleThermalRadar,
  THERMAL_RADAR_DEFAULT_INTERVAL_MS,
  THERMAL_RADAR_EVENT,
  THERMAL_RADAR_RANGES_M,
  THERMAL_RADAR_TOGGLE_KEY,
  type ThermalRadarSnapshot,
} from './model.ts';
import { createThermalRadarUi, type ThermalRadarUiHandle } from './ui.ts';

const DEG_TO_RAD = Math.PI / 180;
const GROUND_CACHE_MOVE_M = 4.0;
const MAX_INTERVAL_MS = 60_000;
const OBS_PING_THROTTLE_MS = 12_000;

export interface ThermalRadarController {
  readonly visible: boolean;
  readonly rangeM: RadarRangeM;
  readonly orientation: RadarOrientation;
  setVisible(visible: boolean): void;
  toggleVisible(): boolean;
  cycleRange(): RadarRangeM;
  toggleOrientation(): RadarOrientation;
  getSnapshot(): ThermalRadarSnapshot | null;
  sampleNow(): ThermalRadarSnapshot | null;
  stop(): void;
}

export interface AttachThermalRadarOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly intervalMs?: number;
  readonly initialRangeM?: RadarRangeM;
  readonly initialOrientation?: RadarOrientation;
  readonly nowMs?: () => number;
  readonly reducedMotion?: boolean;
  readonly forcedColors?: boolean;
  readonly mountUi?: boolean;
  readonly ctxOverride?: RingContext | null;
  readonly featuresOverride?: readonly Feature[] | null;
  readonly groundElevationM?: number;
  readonly sampleWeatherAt?: (
    pos: RingPos,
    timeS: number,
    out: WeatherSample,
  ) => WeatherSample | null;
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    typeof pos === 'object' &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function safeCall(fn: (() => void) | null | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate teardown throws so remaining listeners and DOM clean up.
  }
}

function safeNowMs(clock: () => number): number {
  try {
    const t = clock();
    if (typeof t === 'number' && Number.isFinite(t)) return t;
  } catch {
    // Fall back to monotonic/wall clock if test clock throws.
  }
  return Date.now();
}

export function isBenchShotSearch(search: string | undefined): boolean {
  if (typeof search !== 'string' || !search) return false;
  return new URLSearchParams(search).get('benchShot') === '1';
}

/**
 * Guards `Shift+T` against unshifted `KeyT` (Time/Quick-Jump), IME composition,
 * Shadow DOM `composedPath()[0]`, editable inputs, open dialogs / `[aria-modal="true"]:not([hidden])`,
 * and Clean View (`.aw-clean` / `.aw-ui.aw-clean`).
 */
export function shouldIgnoreThermalRadarHotkey(
  e: KeyboardEvent,
  doc: Document | null | undefined,
): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== THERMAL_RADAR_TOGGLE_KEY) return true;

  const composed = typeof e.composedPath === 'function' ? e.composedPath() : [];
  const primary = composed.length > 0 ? composed[0] : null;
  if (
    isEditableKeyTarget(e.target) ||
    isEditableKeyTarget(primary) ||
    isEditableKeyTarget(doc.activeElement)
  ) {
    return true;
  }

  if (hasOpenModalDialog(doc)) return true;
  try {
    if (doc.querySelector?.('[aria-modal="true"]:not([hidden])') != null) return true;
    if (doc.querySelector?.('.aw-ui.aw-clean') != null) return true;
  } catch {
    return true;
  }
  if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  return false;
}

function watchMediaFlag(
  win: Window | undefined,
  query: string,
  override?: boolean,
): {
  readonly value: boolean;
  readonly subscribe: (onChange: (next: boolean) => void) => () => void;
} {
  if (override !== undefined) {
    return { value: Boolean(override), subscribe: () => () => {} };
  }
  const mq = typeof win?.matchMedia === 'function' ? win.matchMedia(query) : null;
  if (!mq) {
    return { value: false, subscribe: () => () => {} };
  }
  return {
    value: Boolean(mq.matches),
    subscribe(onChange) {
      const handler = (ev: MediaQueryListEvent) => onChange(Boolean(ev.matches));
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', handler);
        return () => mq.removeEventListener('change', handler);
      }
      return () => {};
    },
  };
}

/**
 * Attaches the `?flags=thermal-radar` pilot scope & telemetry bridge to `app`.
 */
export function attachThermalRadar(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'> &
    Partial<Pick<App, 'sim' | 'address'>>,
  opts: AttachThermalRadarOptions = {},
): ThermalRadarController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? doc?.defaultView ?? (typeof window !== 'undefined' ? window : undefined);
  if (!app?.spec || isBenchShotSearch(win?.location?.search)) {
    return {
      get visible() {
        return false;
      },
      get rangeM() {
        return THERMAL_RADAR_RANGES_M[1];
      },
      get orientation() {
        return 'heading-up' as const;
      },
      setVisible() {},
      toggleVisible() {
        return false;
      },
      cycleRange() {
        return THERMAL_RADAR_RANGES_M[1];
      },
      toggleOrientation() {
        return 'heading-up' as const;
      },
      getSnapshot() {
        return null;
      },
      sampleNow() {
        return null;
      },
      stop() {},
    };
  }

  let activeSpec: RingSpec = app.spec;
  const intervalMs =
    opts.intervalMs !== undefined && Number.isFinite(opts.intervalMs) && opts.intervalMs >= 0
      ? Math.min(MAX_INTERVAL_MS, Math.max(20, opts.intervalMs))
      : THERMAL_RADAR_DEFAULT_INTERVAL_MS;
  const nowMs = opts.nowMs ?? (() => Date.now());

  const reducedMotionWatch = watchMediaFlag(
    win,
    '(prefers-reduced-motion: reduce)',
    opts.reducedMotion,
  );
  const forcedColorsWatch = watchMediaFlag(win, '(forced-colors: active)', opts.forcedColors);
  let reducedMotion = reducedMotionWatch.value;
  let forcedColors = forcedColorsWatch.value;

  let stopped = false;
  let visible = true;
  let rangeM: RadarRangeM =
    opts.initialRangeM && THERMAL_RADAR_RANGES_M.includes(opts.initialRangeM)
      ? opts.initialRangeM
      : THERMAL_RADAR_RANGES_M[1];
  let orientation: RadarOrientation =
    opts.initialOrientation === 'spinward-up' ? 'spinward-up' : 'heading-up';

  const state = createThermalRadarState();
  let ui: ThermalRadarUiHandle | null = null;
  let lastSnapshot: ThermalRadarSnapshot | null = null;

  let cachedCtx: RingContext | null = opts.ctxOverride ?? null;
  let ctxFailed = opts.ctxOverride === null;
  let lastGroundPos: RingPos | null = null;
  let cachedGroundM: number | undefined = opts.groundElevationM;

  const initYaw = app.address?.look?.[0];
  let fallbackYawRad = Number.isFinite(initYaw) ? (initYaw as number) * DEG_TO_RAD : 0;
  let fallbackPos: RingPos = { ts0: 0, s: 0, u: 0, h: 12 };
  let simTimeS = 0;
  let hasSimTime = false;
  const baseWallMs = safeNowMs(nowMs);
  let lastStepWallMs = baseWallMs - intervalMs;
  let lastObsWallMs = baseWallMs - OBS_PING_THROTTLE_MS;
  let rafId = 0;

  const tryEnsureCtx = (spec: RingSpec): RingContext | null => {
    if (opts.ctxOverride !== undefined) return opts.ctxOverride;
    if (cachedCtx || ctxFailed) return cachedCtx;
    try {
      cachedCtx = sharedMainRingContext(spec);
    } catch {
      ctxFailed = true;
      cachedCtx = null;
    }
    return cachedCtx;
  };

  const resolveGround = (ctx: RingContext | null, pos: RingPos): number => {
    if (opts.groundElevationM !== undefined && Number.isFinite(opts.groundElevationM)) {
      return Math.max(0, opts.groundElevationM);
    }
    if (!ctx) return Math.max(0, cachedGroundM ?? 0);
    const movedFar =
      !lastGroundPos ||
      Math.hypot(
        pos.u - lastGroundPos.u,
        (pos.ts0 - lastGroundPos.ts0) * 64 + (pos.s - lastGroundPos.s),
      ) > GROUND_CACHE_MOVE_M;
    if (movedFar) {
      lastGroundPos = { ...pos };
      try {
        const raw = heightAt(ctx, pos.ts0, pos.s, pos.u);
        cachedGroundM = Number.isFinite(raw) ? Math.max(0, raw) : 0;
      } catch {
        cachedGroundM = 0;
      }
    }
    return cachedGroundM ?? 0;
  };

  const resolvePose = (): { pos: RingPos; yawRad: number; timeS: number } => {
    const cur = app.readCurrentView?.() ?? null;
    const live = app.readLiveView?.() ?? null;
    const rawPos = live?.pos ?? cur?.pos ?? fallbackPos;
    const pos = isFinitePos(rawPos) ? rawPos : fallbackPos;
    const yawRad =
      live && Array.isArray(live.look) && Number.isFinite(live.look[0])
        ? live.look[0]
        : cur && Array.isArray(cur.look) && Number.isFinite(cur.look[0])
          ? cur.look[0]
          : fallbackYawRad;

    const nowWall = safeNowMs(nowMs);
    const timeS =
      cur && Number.isFinite(cur.timeS)
        ? cur.timeS
        : hasSimTime
          ? simTimeS
          : Math.max(0, (nowWall - baseWallMs) / 1000);
    return { pos, yawRad, timeS };
  };

  const sampleNow = (): ThermalRadarSnapshot | null => {
    if (stopped) return null;
    const { pos, yawRad, timeS } = resolvePose();
    const ctx = tryEnsureCtx(activeSpec);
    const groundElevationM = resolveGround(ctx, pos);

    const snap = sampleThermalRadar(state, {
      spec: activeSpec,
      observerPos: pos,
      yawRad,
      timeS,
      rangeM,
      orientation,
      groundElevationM,
      ctx,
      featuresOverride: opts.featuresOverride,
      sampleWeatherAt: opts.sampleWeatherAt,
    });
    if (!snap) return null;

    lastSnapshot = snap;
    const nowWall = safeNowMs(nowMs);
    const sweepPhaseRad = reducedMotion
      ? undefined
      : ((nowWall - baseWallMs) * 0.0022) % (Math.PI * 2);

    ui?.update(snap, {
      reducedMotion,
      forcedColors,
      sweepPhaseRad,
    });

    if (nowWall - lastObsWallMs >= OBS_PING_THROTTLE_MS) {
      lastObsWallMs = nowWall;
      obs.event('thermal_radar.sample', {
        rangeM,
        thermalCount: snap.thermals.length,
        weatherCount: snap.weatherCells.length,
        liftMps: Math.round(snap.localThermal.liftMps * 10) / 10,
      });
    }

    if (win && typeof win.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      try {
        win.dispatchEvent(new CustomEvent(THERMAL_RADAR_EVENT, { detail: snap }));
      } catch {
        // Ignore synthetic test stub event errors.
      }
    }

    return snap;
  };

  const cycleRange = (): RadarRangeM => {
    if (stopped) return rangeM;
    rangeM = nextRadarRangeM(rangeM);
    obs.event('thermal_radar.range', { rangeM });
    sampleNow();
    return rangeM;
  };

  const toggleOrientation = (): RadarOrientation => {
    if (stopped) return orientation;
    orientation = orientation === 'heading-up' ? 'spinward-up' : 'heading-up';
    sampleNow();
    return orientation;
  };

  if (doc && opts.mountUi !== false) {
    ui = createThermalRadarUi(doc, {
      onToggle(nextVisible) {
        visible = nextVisible;
        obs.event('thermal_radar.toggle', { visible: nextVisible });
      },
      onCycleRange() {
        return cycleRange();
      },
      onToggleOrientation() {
        return toggleOrientation();
      },
    });
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || !doc || e?.code !== THERMAL_RADAR_TOGGLE_KEY) return;
    if (shouldIgnoreThermalRadarHotkey(e, doc)) return;
    e.preventDefault();
    if (ui) {
      visible = ui.toggle();
    } else {
      visible = !visible;
    }
  };

  const scheduleFrame = (): void => {
    if (stopped || rafId !== 0 || typeof win?.requestAnimationFrame !== 'function') return;
    rafId = win.requestAnimationFrame(() => {
      rafId = 0;
      if (stopped) return;
      if (!doc?.hidden) {
        const nowWall = safeNowMs(nowMs);
        if (nowWall - lastStepWallMs >= intervalMs) {
          lastStepWallMs = nowWall;
          sampleNow();
        }
      }
      scheduleFrame();
    });
  };

  const onVisibilityChange = (): void => {
    if (stopped || doc?.hidden) return;
    lastStepWallMs = safeNowMs(nowMs) - intervalMs;
    sampleNow();
  };

  const unsubView = app.sim?.on('view', (msg) => {
    if (stopped || !msg || typeof msg !== 'object') return;
    if (isFinitePos(msg.pos)) fallbackPos = msg.pos;
    if (Array.isArray(msg.look) && Number.isFinite(msg.look[0])) {
      fallbackYawRad = msg.look[0];
    }
    if (Number.isFinite(msg.timeS)) {
      simTimeS = msg.timeS;
      hasSimTime = true;
    }
  });

  const unsubRing = app.onRingChange?.((update: AppRingUpdate) => {
    if (stopped || !update?.spec) return;
    activeSpec = update.spec;
    cachedCtx = opts.ctxOverride ?? null;
    ctxFailed = opts.ctxOverride === null;
    lastGroundPos = null;
    cachedGroundM = opts.groundElevationM;
    if (isFinitePos(update.spawn)) fallbackPos = update.spawn;
    if (Number.isFinite(update.timeS)) {
      simTimeS = update.timeS;
      hasSimTime = true;
    }
    sampleNow();
  });

  const unsubMotion = reducedMotionWatch.subscribe((next) => {
    reducedMotion = next;
    sampleNow();
  });
  const unsubContrast = forcedColorsWatch.subscribe((next) => {
    forcedColors = next;
    sampleNow();
  });

  win?.addEventListener('keydown', onKeyDown);
  doc?.addEventListener('visibilitychange', onVisibilityChange);

  sampleNow();
  scheduleFrame();

  return {
    get visible() {
      return visible;
    },
    get rangeM() {
      return rangeM;
    },
    get orientation() {
      return orientation;
    },
    setVisible(next: boolean) {
      if (stopped) return;
      visible = Boolean(next);
      ui?.setVisible(visible);
    },
    toggleVisible() {
      if (stopped) return false;
      visible = ui ? ui.toggle() : !visible;
      return visible;
    },
    cycleRange,
    toggleOrientation,
    getSnapshot: () => lastSnapshot,
    sampleNow,
    stop() {
      if (stopped) return;
      stopped = true;
      if (rafId !== 0 && typeof win?.cancelAnimationFrame === 'function') {
        safeCall(() => win.cancelAnimationFrame(rafId));
      }
      rafId = 0;
      safeCall(() => win?.removeEventListener('keydown', onKeyDown));
      safeCall(() => doc?.removeEventListener('visibilitychange', onVisibilityChange));
      safeCall(unsubMotion);
      safeCall(unsubContrast);
      safeCall(unsubView);
      safeCall(unsubRing);
      safeCall(() => ui?.destroy());
      ui = null;
    },
  };
}
