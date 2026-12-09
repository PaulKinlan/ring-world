// Lazy main-thread runtime for `?flags=sky-patrol` (Refs #736):
// Drives deterministic soaring ring-sky flocks and distant Kzinti-inspired sky-patrol traffic,
// bridges @arcward/sim thermal updrafts and @arcward/light sun-glint vectors into a lightweight
// SVG sky silhouette layer and `#5106`-compliant telemetry HUD (`Shift+Y`), and cleans up cleanly.
import type { Feature, RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { featuresNear, heightAt, type RingContext } from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { createSkyPatrolOverlay, type SkyPatrolOverlayHandle } from './overlay.ts';
import { createSkyPatrolSimState, cycleSkyPatrolFocus, stepSkyPatrol } from './simulation.ts';
import {
  SKY_PATROL_DEFAULT_STEP_MS,
  SKY_PATROL_EVENT,
  SKY_PATROL_TOGGLE_KEY,
  type SkyPatrolController,
  type SkyPatrolFlyerSample,
  type SkyPatrolObserverPose,
  type SkyPatrolSnapshot,
} from './types.ts';

const DEG_TO_RAD = Math.PI / 180;
const FEATURE_QUERY_RADIUS_M = 1_200;
const FEATURE_REQUERY_MOVE_M = 450;
const OBS_SIGHTING_THROTTLE_MS = 10_000;
const MAX_INTERVAL_MS = 60_000;

export interface AttachSkyPatrolOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly intervalMs?: number;
  readonly nowMs?: () => number;
  readonly reducedMotion?: boolean;
  readonly mountOverlay?: boolean;
  readonly featuresOverride?: readonly Feature[] | null;
  readonly groundElevationM?: number;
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
 * Guards `Shift+Y` cleanly against unshifted `KeyY` (physical artifacts), IME composition,
 * Shadow DOM editable controls, open modal `<dialog>` / `[aria-modal="true"]`, and Clean View.
 */
export function shouldIgnoreSkyPatrolHotkey(
  e: KeyboardEvent,
  doc: Document | null | undefined,
): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== SKY_PATROL_TOGGLE_KEY) return true;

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
    if (doc.querySelector?.('.aw-ui[hidden]') != null) return true;
  } catch {
    return true;
  }
  if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  return false;
}

function readReducedMotion(
  win: Window | undefined,
  override?: boolean,
): {
  value: boolean;
  subscribe: (onChange: (next: boolean) => void) => () => void;
} {
  if (override !== undefined) {
    return { value: Boolean(override), subscribe: () => () => {} };
  }
  const mq =
    typeof win?.matchMedia === 'function'
      ? win.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
  if (!mq) {
    return { value: false, subscribe: () => () => {} };
  }
  return {
    value: Boolean(mq.matches),
    subscribe(onChange) {
      const handler = (ev: MediaQueryListEvent) => {
        onChange(Boolean(ev.matches));
      };
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', handler);
        return () => mq.removeEventListener('change', handler);
      }
      return () => {};
    },
  };
}

/**
 * Attaches the `?flags=sky-patrol` soaring fauna + Kzinti sky-patrol tracker,
 * SVG sky silhouette & sun-glint arc overlay, and `#5106`-compliant `Shift+Y` HUD to `app`.
 */
export function attachSkyPatrol(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'> &
    Partial<Pick<App, 'sim' | 'address'>>,
  opts: AttachSkyPatrolOptions = {},
): SkyPatrolController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? doc?.defaultView ?? (typeof window !== 'undefined' ? window : undefined);
  if (!app?.spec || isBenchShotSearch(win?.location?.search)) {
    return {
      get visible() {
        return false;
      },
      setVisible() {},
      toggleVisible() {
        return false;
      },
      cycleSighting() {
        return null;
      },
      getSnapshot() {
        return null;
      },
      stepNow() {
        return null;
      },
      stop() {},
    };
  }

  let activeSpec: RingSpec = app.spec;
  const intervalMs =
    opts.intervalMs !== undefined && Number.isFinite(opts.intervalMs) && opts.intervalMs >= 0
      ? Math.min(MAX_INTERVAL_MS, Math.max(16, opts.intervalMs))
      : SKY_PATROL_DEFAULT_STEP_MS;
  const nowMs = opts.nowMs ?? (() => Date.now());

  const motion = readReducedMotion(win, opts.reducedMotion);
  let reducedMotion = motion.value;
  let stopped = false;
  let visible = true;
  let overlay: SkyPatrolOverlayHandle | null = null;
  const simState = createSkyPatrolSimState();
  let lastSnapshot: SkyPatrolSnapshot | null = null;

  let cachedCtx: RingContext | null = null;
  let ctxFailed = false;
  let cachedFeatures: readonly Feature[] | null = opts.featuresOverride ?? null;
  let lastFeaturePos: RingPos | null = null;
  let cachedGroundM: number | undefined = opts.groundElevationM;

  const initYaw = app.address?.look?.[0];
  const initPitch = app.address?.look?.[1];
  let fallbackYawRad = Number.isFinite(initYaw) ? (initYaw as number) * DEG_TO_RAD : 0;
  let fallbackPitchRad = Number.isFinite(initPitch) ? (initPitch as number) * DEG_TO_RAD : 0;
  let fallbackPos: RingPos = { ts0: 0, s: 0, u: 0, h: 12 };
  let simTimeS = 0;
  let hasSimTime = false;
  const baseWallMs = safeNowMs(nowMs);
  let lastStepWallMs = baseWallMs - intervalMs;
  let lastObsWallMs = baseWallMs - OBS_SIGHTING_THROTTLE_MS;
  let lastObsFlyerId: string | null = null;
  let rafId = 0;

  const tryEnsureCtx = (spec: RingSpec): RingContext | null => {
    if (cachedCtx || ctxFailed) return cachedCtx;
    try {
      cachedCtx = sharedMainRingContext(spec);
    } catch {
      ctxFailed = true;
      cachedCtx = null;
    }
    return cachedCtx;
  };

  const refreshWorldgenContext = (pos: RingPos): void => {
    if (opts.featuresOverride !== undefined) {
      cachedFeatures = opts.featuresOverride;
      return;
    }
    const ctx = tryEnsureCtx(activeSpec);
    if (!ctx) return;
    const movedFar =
      !lastFeaturePos ||
      Math.hypot(
        pos.u - lastFeaturePos.u,
        (pos.ts0 - lastFeaturePos.ts0) * 64 + (pos.s - lastFeaturePos.s),
      ) > FEATURE_REQUERY_MOVE_M;
    if (movedFar) {
      lastFeaturePos = { ...pos };
      try {
        cachedFeatures = featuresNear(ctx, pos, FEATURE_QUERY_RADIUS_M);
      } catch {
        cachedFeatures = null;
      }
      if (opts.groundElevationM === undefined) {
        try {
          const h = heightAt(ctx, pos.ts0, pos.s, pos.u);
          if (Number.isFinite(h)) cachedGroundM = h;
        } catch {
          // Keep fallback ground elevation.
        }
      }
    }
  };

  const resolveObserverPose = (): { observer: SkyPatrolObserverPose; timeS: number } => {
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
    const pitchRad =
      live && Array.isArray(live.look) && Number.isFinite(live.look[1])
        ? live.look[1]
        : cur && Array.isArray(cur.look) && Number.isFinite(cur.look[1])
          ? cur.look[1]
          : fallbackPitchRad;

    const nowWall = safeNowMs(nowMs);
    let timeS: number;
    if (cur && Number.isFinite(cur.timeS)) {
      timeS = cur.timeS;
    } else if (hasSimTime) {
      timeS = simTimeS;
    } else {
      timeS = Math.max(0, (nowWall - baseWallMs) / 1000);
    }
    return {
      observer: { pos, yawRad, pitchRad },
      timeS,
    };
  };

  const dispatchEvent = (snap: SkyPatrolSnapshot): void => {
    if (!win || typeof win.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') {
      return;
    }
    try {
      win.dispatchEvent(new CustomEvent(SKY_PATROL_EVENT, { detail: snap }));
    } catch {
      // Ignore synthetic event errors in minimal test stubs.
    }
  };

  const stepNow = (): SkyPatrolSnapshot | null => {
    if (stopped) return null;
    const { observer, timeS } = resolveObserverPose();
    refreshWorldgenContext(observer.pos);

    const snap = stepSkyPatrol(simState, {
      spec: activeSpec,
      observer,
      timeS,
      reducedMotion,
      features: cachedFeatures,
      groundElevationM: cachedGroundM,
    });
    if (!snap) return null;

    lastSnapshot = snap;
    if (overlay) {
      const widthPx = win?.innerWidth || doc?.documentElement?.clientWidth || 0;
      const heightPx = win?.innerHeight || doc?.documentElement?.clientHeight || 0;
      overlay.update(snap, observer, activeSpec, widthPx, heightPx);
    }

    const lead = snap.telemetry.leadSighting;
    const nowWall = safeNowMs(nowMs);
    if (
      lead &&
      (lead.id !== lastObsFlyerId || nowWall - lastObsWallMs >= OBS_SIGHTING_THROTTLE_MS)
    ) {
      lastObsFlyerId = lead.id;
      lastObsWallMs = nowWall;
      obs.event('sky_patrol.sighting', {
        id: lead.id,
        kind: lead.kind,
        archetype: lead.archetype,
        distanceM: Math.round(lead.distanceM),
        glintCount: snap.telemetry.glintCount,
      });
    }

    dispatchEvent(snap);
    return snap;
  };

  const cycleSighting = (): SkyPatrolFlyerSample | null => {
    if (stopped) return null;
    const target = cycleSkyPatrolFocus(simState);
    stepNow();
    return target;
  };

  if (doc && opts.mountOverlay !== false) {
    overlay = createSkyPatrolOverlay(doc, {
      onToggle(nextVisible) {
        visible = nextVisible;
        obs.event('sky_patrol.toggle', { visible: nextVisible });
      },
      onCycle() {
        cycleSighting();
      },
    });
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || !doc || e?.code !== SKY_PATROL_TOGGLE_KEY) return;
    if (shouldIgnoreSkyPatrolHotkey(e, doc)) return;
    e.preventDefault();
    if (overlay) {
      visible = overlay.toggle();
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
          stepNow();
        }
      }
      scheduleFrame();
    });
  };

  const onVisibilityChange = (): void => {
    if (stopped || doc?.hidden) return;
    lastStepWallMs = safeNowMs(nowMs) - intervalMs;
    stepNow();
  };

  const unsubView = app.sim?.on('view', (msg) => {
    if (stopped || !msg || typeof msg !== 'object') return;
    if (isFinitePos(msg.pos)) fallbackPos = msg.pos;
    if (Array.isArray(msg.look)) {
      if (Number.isFinite(msg.look[0])) fallbackYawRad = msg.look[0];
      if (Number.isFinite(msg.look[1])) fallbackPitchRad = msg.look[1];
    }
    if (Number.isFinite(msg.timeS)) {
      simTimeS = msg.timeS;
      hasSimTime = true;
    }
  });

  const unsubRing = app.onRingChange?.((update: AppRingUpdate) => {
    if (stopped || !update?.spec) return;
    activeSpec = update.spec;
    cachedCtx = null;
    ctxFailed = false;
    cachedFeatures = opts.featuresOverride ?? null;
    lastFeaturePos = null;
    cachedGroundM = opts.groundElevationM;
    if (isFinitePos(update.spawn)) fallbackPos = update.spawn;
    if (Number.isFinite(update.timeS)) {
      simTimeS = update.timeS;
      hasSimTime = true;
    }
    stepNow();
  });

  const unsubMotion = motion.subscribe((next) => {
    reducedMotion = next;
    stepNow();
  });

  win?.addEventListener('keydown', onKeyDown);
  doc?.addEventListener('visibilitychange', onVisibilityChange);

  stepNow();
  scheduleFrame();

  return {
    get visible() {
      return visible;
    },
    setVisible(next: boolean) {
      if (stopped) return;
      visible = Boolean(next);
      overlay?.setVisible(visible);
    },
    toggleVisible() {
      if (stopped) return false;
      visible = overlay ? overlay.toggle() : !visible;
      return visible;
    },
    cycleSighting,
    getSnapshot: () => lastSnapshot,
    stepNow,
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
      safeCall(unsubView);
      safeCall(unsubRing);
      safeCall(() => overlay?.destroy());
      overlay = null;
    },
  };
}
