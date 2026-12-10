// Runtime controller & #5106 collision-free hotkey bridge for `?flags=thermal-radar` (Refs #2330).
// Streams @arcward/sim thermal columns & lifts onto a 2D SVG polar/chord sweep radar,
// handles visibilitychange pause/resume, Clean View/modal/editable/IME guards, and ring swaps.
import type { Feature, RingPos, RingSpec } from '@arcward/core';
import { dhypot } from '@arcward/detmath';
import { obs } from '@arcward/obs';
import {
  createThermalSample,
  DEFAULT_THERMAL_TUNING,
  EYE_HEIGHT_M,
  type ThermalColumn,
  type ThermalSample,
  type ThermalTuning,
} from '@arcward/sim';
import { heightAt, type RingContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import {
  clampRadarRangeM,
  computeThermalRadarSnapshot,
  DEFAULT_RADAR_RANGE_M,
  isFiniteRadarPos,
  isValidRadarRingSpec,
  nextRadarFilterKind,
  nextRadarRangeM,
  safeRadarDeltaS,
  THERMAL_RADAR_HOTKEY_CODE,
  type ThermalRadarSnapshot,
  type ThermalRadarSweepFilter,
  type ThermalRadarSweepMode,
} from './model.ts';
import { createThermalRadarUi, type ThermalRadarUiHandle } from './ui.ts';

const GROUND_CACHE_DIST_M = 1.0;
const RADAR_SYNC_INTERVAL_MS = 100;
const SWEEP_DEG_PER_S = 72;

export interface AttachThermalRadarOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly container?: Element | null;
  readonly initialOpen?: boolean;
  readonly initialRangeM?: number;
  readonly initialFilter?: ThermalRadarSweepFilter;
  readonly initialSweepMode?: ThermalRadarSweepMode;
  readonly tuning?: Readonly<ThermalTuning>;
  /** Test seam overriding terrain ground height lookup. */
  readonly getGroundHeightM?: (spec: RingSpec, pos: RingPos) => number;
  /** Test seam overriding notable features passed into `collectThermalColumns`. */
  readonly featuresOverride?: readonly Feature[] | null;
}

export interface ThermalRadarController {
  readonly open: boolean;
  readonly rangeM: number;
  readonly filterKind: ThermalRadarSweepFilter;
  readonly lastSnapshot: ThermalRadarSnapshot | null;
  setOpen(open: boolean): void;
  toggleOpen(): void;
  setRangeM(rangeM: number): void;
  cycleRange(): void;
  setFilterKind(filter: ThermalRadarSweepFilter): void;
  cycleFilter(): void;
  sampleNow(sweepDeg?: number): ThermalRadarSnapshot | null;
  stop(): void;
}

export function hasCleanModeActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard document mocks.
  }
  try {
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard document mocks.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean, .aw-clean') !== null) return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function hasBlockingModal(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (hasOpenModalDialog(doc)) return true;
  } catch {
    // Ignore selector errors on synthetic documents.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') !== null) return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Collision-free hotkey guard for `Alt+Shift+.` (`Period`), rejecting repeat, IME 229,
 * editable targets / Shadow DOM `composedPath()`, open modals, and Clean View `.aw-clean`.
 */
export function shouldIgnoreThermalRadarHotkey(
  e:
    | (Pick<
        KeyboardEvent,
        | 'defaultPrevented'
        | 'repeat'
        | 'isComposing'
        | 'keyCode'
        | 'altKey'
        | 'shiftKey'
        | 'ctrlKey'
        | 'metaKey'
        | 'code'
        | 'target'
      > & { composedPath?: () => readonly EventTarget[] })
    | null
    | undefined,
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : undefined,
): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat) return true;
  if (e.isComposing || e.keyCode === 229) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code !== THERMAL_RADAR_HOTKEY_CODE) {
    return true;
  }
  if (hasCleanModeActive(doc) || hasBlockingModal(doc)) return true;

  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i++) {
          if (isEditableKeyTarget(path[i] as EventTarget | null | undefined)) return true;
        }
      }
    } catch {
      // Ignore synthetic composedPath errors.
    }
  }
  if (isEditableKeyTarget(e.target)) return true;
  if (isEditableKeyTarget((doc as { activeElement?: EventTarget | null }).activeElement)) {
    return true;
  }
  return false;
}

function safeHorizontalDist(a: RingPos, b: RingPos, circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return Number.POSITIVE_INFINITY;
  }
  const ds = safeRadarDeltaS(a, b, circumferenceM);
  const du = b.u - a.u;
  return Number.isFinite(ds) && Number.isFinite(du) ? dhypot(ds, du) : Number.POSITIVE_INFINITY;
}

function isReducedMotion(win: Window | null | undefined): boolean {
  if (!win || typeof win.matchMedia !== 'function') return false;
  try {
    return Boolean(win.matchMedia('(prefers-reduced-motion: reduce)')?.matches);
  } catch {
    return false;
  }
}

export function attachThermalRadar(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'> &
    Partial<Pick<App, 'sim'>>,
  opts: AttachThermalRadarOptions = {},
): ThermalRadarController {
  const safeOpts: AttachThermalRadarOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const tuning = safeOpts.tuning ?? DEFAULT_THERMAL_TUNING;

  let stopped = false;
  let openState = safeOpts.initialOpen !== false;
  let rangeM = clampRadarRangeM(safeOpts.initialRangeM ?? DEFAULT_RADAR_RANGE_M);
  let filterKind: ThermalRadarSweepFilter = safeOpts.initialFilter ?? 'all';
  const sweepMode: ThermalRadarSweepMode = safeOpts.initialSweepMode ?? 'heading-up';

  let activeSpec: RingSpec | undefined = isValidRadarRingSpec(app?.spec) ? app.spec : undefined;
  let cachedCtx: RingContext | null = null;
  let ctxFailed = false;
  const columns: ThermalColumn[] = [];
  const lastColPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let hasLastColPos = false;
  let lastColRangeM = rangeM;

  const lastGroundPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let hasLastGround = false;
  let cachedSurfaceH = 0;

  const samplePos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  const sampleScratch: ThermalSample = createThermalSample();
  let simTimeS: number | null = null;
  let repairedMask = 0;
  let lastSnapshot: ThermalRadarSnapshot | null = null;

  let rafId = 0;
  let lastSyncMs = -1000;
  let sweepDeg = 0;
  let ui: ThermalRadarUiHandle | null = null;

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

  const resetForRing = (nextSpec: RingSpec | undefined, nextTimeS?: number): void => {
    activeSpec = isValidRadarRingSpec(nextSpec) ? nextSpec : undefined;
    cachedCtx = null;
    ctxFailed = false;
    columns.length = 0;
    hasLastColPos = false;
    hasLastGround = false;
    cachedSurfaceH = 0;
    simTimeS = nextTimeS !== undefined && Number.isFinite(nextTimeS) ? nextTimeS : null;
    repairedMask = 0;
  };

  const sampleNow = (overrideSweepDeg?: number): ThermalRadarSnapshot | null => {
    if (stopped) return null;
    const spec = activeSpec;
    let live: ReturnType<App['readLiveView']> | null | undefined;
    let cur: ReturnType<NonNullable<App['readCurrentView']>> | null | undefined;
    try {
      live = app?.readLiveView?.();
    } catch {
      live = null;
    }
    try {
      cur = app?.readCurrentView?.() ?? null;
    } catch {
      cur = null;
    }

    const pos = live?.pos ?? cur?.pos ?? null;
    const look = live?.look ?? cur?.look;
    const yawRad = look && typeof look[0] === 'number' && Number.isFinite(look[0]) ? look[0] : 0;
    const mode = cur?.mode ?? 'walk';
    const timeS = simTimeS !== null ? simTimeS : cur && Number.isFinite(cur.timeS) ? cur.timeS : 0;

    let needCollect = false;
    let aglM = 0;

    if (isValidRadarRingSpec(spec) && isFiniteRadarPos(pos)) {
      samplePos.ts0 = pos.ts0;
      samplePos.s = pos.s;
      samplePos.u = pos.u;
      samplePos.h = mode === 'walk' ? pos.h - EYE_HEIGHT_M : pos.h;

      const refreshDistM = Math.min(tuning.spireRefreshDistM, rangeM * 0.25);
      needCollect =
        !hasLastColPos ||
        lastColRangeM !== rangeM ||
        safeHorizontalDist(lastColPos, pos, spec.circumferenceM) > refreshDistM;

      if (needCollect) {
        lastColPos.ts0 = pos.ts0;
        lastColPos.s = pos.s;
        lastColPos.u = pos.u;
        lastColPos.h = pos.h;
        hasLastColPos = true;
        lastColRangeM = rangeM;
      }

      const needsGround =
        !hasLastGround ||
        safeHorizontalDist(lastGroundPos, pos, spec.circumferenceM) > GROUND_CACHE_DIST_M;
      if (needsGround) {
        let rawGroundH = 0;
        try {
          if (safeOpts.getGroundHeightM) {
            rawGroundH = safeOpts.getGroundHeightM(spec, pos);
          } else {
            const ctx = tryEnsureCtx(spec);
            rawGroundH = ctx ? heightAt(ctx, pos.ts0, pos.s, pos.u) : 0;
          }
        } catch {
          rawGroundH = 0;
        }
        cachedSurfaceH = Number.isFinite(rawGroundH) ? Math.max(0, rawGroundH) : 0;
        lastGroundPos.ts0 = pos.ts0;
        lastGroundPos.s = pos.s;
        lastGroundPos.u = pos.u;
        lastGroundPos.h = pos.h;
        hasLastGround = true;
      }
      aglM = Math.max(0, samplePos.h - cachedSurfaceH);
    }

    const ctxForCols =
      needCollect && safeOpts.featuresOverride === undefined && spec ? tryEnsureCtx(spec) : null;

    const snapshot = computeThermalRadarSnapshot({
      spec,
      pos: isFiniteRadarPos(pos) ? samplePos : null,
      yawRad,
      aglM,
      timeS,
      ctx: ctxForCols,
      columns,
      collectColumns: needCollect,
      sampleScratch,
      rangeM,
      filterKind,
      sweepMode,
      repairedMask,
      tuning,
      featuresOverride: safeOpts.featuresOverride,
    });

    lastSnapshot = snapshot;
    const drawSweepDeg =
      overrideSweepDeg !== undefined && Number.isFinite(overrideSweepDeg)
        ? overrideSweepDeg
        : isReducedMotion(win)
          ? 30
          : sweepDeg;
    ui?.update(snapshot, drawSweepDeg);
    return snapshot;
  };

  const cancelRaf = (): void => {
    if (rafId && win && typeof win.cancelAnimationFrame === 'function') {
      try {
        win.cancelAnimationFrame(rafId);
      } catch {
        // Ignore stub cancel errors.
      }
      rafId = 0;
    }
  };

  const scheduleTick = (): void => {
    if (stopped || !openState || !win || typeof win.requestAnimationFrame !== 'function') return;
    try {
      if (doc?.visibilityState === 'hidden' || doc?.hidden) return;
    } catch {
      // Ignore stub doc visibility checks.
    }
    if (rafId !== 0) return;
    rafId = win.requestAnimationFrame((nowMs) => {
      rafId = 0;
      if (stopped || !openState) return;
      const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
      if (!isReducedMotion(win)) {
        sweepDeg = (safeNow * 0.001 * SWEEP_DEG_PER_S) % 360;
      }
      if (lastSyncMs < 0 || safeNow - lastSyncMs >= RADAR_SYNC_INTERVAL_MS) {
        lastSyncMs = safeNow;
        sampleNow(sweepDeg);
      }
      scheduleTick();
    });
  };

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    const clean = Boolean(next);
    if (openState === clean) return;
    openState = clean;
    ui?.setOpen(clean);
    try {
      obs.event('hud.thermal_radar.toggle', { open: clean });
    } catch {
      // Ignore telemetry failures.
    }
    if (clean) {
      lastSyncMs = -1000;
      sampleNow();
      scheduleTick();
    } else {
      cancelRaf();
    }
  };

  const toggleOpen = (): void => setOpen(!openState);

  const setRangeM = (next: number): void => {
    if (stopped) return;
    const clamped = clampRadarRangeM(next);
    if (clamped === rangeM) return;
    rangeM = clamped;
    hasLastColPos = false;
    sampleNow();
  };

  const cycleRange = (): void => setRangeM(nextRadarRangeM(rangeM));

  const setFilterKind = (next: ThermalRadarSweepFilter): void => {
    if (stopped || filterKind === next) return;
    filterKind = next;
    sampleNow();
  };

  const cycleFilter = (): void => setFilterKind(nextRadarFilterKind(filterKind));

  if (doc && typeof doc.createElement === 'function') {
    ui = createThermalRadarUi({
      doc,
      container: safeOpts.container,
      initialRangeM: rangeM,
      initialFilter: filterKind,
      initialSweepMode: sweepMode,
      onToggle(nextOpen) {
        if (stopped || openState === nextOpen) return;
        openState = nextOpen;
        try {
          obs.event('hud.thermal_radar.toggle', { open: nextOpen });
        } catch {
          // Ignore telemetry failures.
        }
        if (nextOpen) {
          lastSyncMs = -1000;
          sampleNow();
          scheduleTick();
        } else {
          cancelRaf();
        }
      },
      onCycleRange: cycleRange,
      onCycleFilter: cycleFilter,
    });
    ui.setOpen(openState);
  }

  const onKeydown = (ev: KeyboardEvent): void => {
    if (stopped) return;
    if (
      (ev.code === 'Escape' || ev.key === 'Escape') &&
      openState &&
      !ev.defaultPrevented &&
      !ev.repeat &&
      !ev.isComposing &&
      ev.keyCode !== 229 &&
      !ev.altKey &&
      !ev.shiftKey &&
      !ev.ctrlKey &&
      !ev.metaKey &&
      !hasCleanModeActive(doc) &&
      !hasBlockingModal(doc) &&
      ui?.containsFocus()
    ) {
      ev.preventDefault?.();
      setOpen(false);
      return;
    }
    if (shouldIgnoreThermalRadarHotkey(ev, doc)) return;
    ev.preventDefault?.();
    toggleOpen();
  };
  try {
    win?.addEventListener?.('keydown', onKeydown);
  } catch {
    // Ignore stub window errors.
  }

  const onVisibilityChange = (): void => {
    if (stopped) return;
    let hidden = false;
    try {
      hidden = doc?.visibilityState === 'hidden' || Boolean(doc?.hidden);
    } catch {
      hidden = false;
    }
    if (hidden) {
      cancelRaf();
      return;
    }
    if (openState) {
      lastSyncMs = -1000;
      sampleNow();
      scheduleTick();
    }
  };
  try {
    doc?.addEventListener?.('visibilitychange', onVisibilityChange);
  } catch {
    // Ignore stub document errors.
  }

  const unsubView =
    app?.sim?.on?.('view', (m) => {
      if (stopped || !Number.isFinite(m.timeS)) return;
      simTimeS = m.timeS;
    }) ?? null;

  const unsubRepairs =
    app?.sim?.on?.('artificialRepairs', (m) => {
      if (stopped) return;
      repairedMask = m.repairedMask >>> 0;
    }) ?? null;

  const unsubRing =
    app?.onRingChange?.((next) => {
      if (stopped) return;
      resetForRing(next?.spec, next?.timeS);
      lastSyncMs = -1000;
      sampleNow();
    }) ?? null;

  sampleNow();
  scheduleTick();

  return {
    get open() {
      return openState;
    },
    get rangeM() {
      return rangeM;
    },
    get filterKind() {
      return filterKind;
    },
    get lastSnapshot() {
      return lastSnapshot;
    },
    setOpen,
    toggleOpen,
    setRangeM,
    cycleRange,
    setFilterKind,
    cycleFilter,
    sampleNow,
    stop() {
      if (stopped) return;
      stopped = true;
      openState = false;
      cancelRaf();
      unsubView?.();
      unsubRepairs?.();
      unsubRing?.();
      try {
        win?.removeEventListener?.('keydown', onKeydown);
      } catch {
        // Ignore stub window teardown errors.
      }
      try {
        doc?.removeEventListener?.('visibilitychange', onVisibilityChange);
      } catch {
        // Ignore stub doc teardown errors.
      }
      ui?.destroy();
      ui = null;
    },
  };
}
