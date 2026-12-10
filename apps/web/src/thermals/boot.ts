// Main-thread deterministic thermal variometer sampler & KeyL HUD bridge
// (`?flags=ring-thermals`, docs/tasks/sim-ring-thermals.md, Refs #173).
// Evaluates @arcward/sim's thermal field at 10 Hz using cached @arcward/worldgen RingContext
// columns, derives aloft climb/airspeed from consecutive poses (zero @arcward/core changes),
// and dispatches RING_THERMALS_EVENT to the dormant @arcward/ui variometer pill.
import {
  deltaPosS,
  type Feature,
  floorMod,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  collectThermalColumns,
  createThermalSample,
  DEFAULT_THERMAL_TUNING,
  EYE_HEIGHT_M,
  evaluateThermalField,
  type ThermalColumn,
  type ThermalSample,
  type ThermalSourceKind,
  type ThermalTuning,
} from '@arcward/sim';
import {
  RING_THERMALS_EVENT,
  RING_THERMALS_READY_EVENT,
  type RingThermalsHudDetail,
} from '@arcward/ui';
import { featuresNear, heightAt, type RingContext } from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { yieldAnimationFrame } from '../skeleton/frame-yield.ts';

/** Default variometer sampling period (10 Hz). */
export const THERMALS_SAMPLE_MS = 100;
/** Collision-free hotkey toggling variometer HUD visibility without disabling physics. */
export const THERMALS_HUD_TOGGLE_KEY = 'KeyL';

const ALOFT_AGL_THRESHOLD_M = 3.0;
const GLIDE_MIN_SPEED_MPS = 6.0;
const MIN_POSE_DT_S = 0.02;
const MAX_POSE_DT_S = 2.0;
const TELEPORT_RESET_DIST_M = 500;
const GROUND_CACHE_DIST_M = 1.0;
const MAX_INTERVAL_MS = 60_000;

export interface RingThermalsController {
  readonly visible: boolean;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
  sampleNow(): RingThermalsHudDetail | null;
  stop(): void;
}

export interface AttachRingThermalsOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly intervalMs?: number;
  readonly tuning?: Readonly<ThermalTuning>;
  /** Test seam overriding terrain ground height lookup (avoids full RingContext setup in unit tests). */
  readonly getGroundHeightM?: (spec: RingSpec, pos: RingPos) => number;
  /** Test seam overriding notable features passed into `collectThermalColumns`. */
  readonly featuresOverride?: readonly Feature[] | null;
  /** Test seam overriding wall-clock timestamp in milliseconds for `dh/dt` & speed derivation. */
  readonly nowMs?: () => number;
  /** Defers cold `featuresNear` column scans incrementally across animation frames to avoid >50 ms startup LoAFs. */
  readonly progressiveInit?: boolean;
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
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

function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

/** Overflow-safe modular `absS` in `[0, circM)` (finite at `ts0 = 1e305`, `s = 1e308`, `-0 -> 0`). */
export function wrapThermalsAbsS(pos: Readonly<RingPos> | null | undefined, circM: number): number {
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

/** Overflow-safe shortest signed `s` delta across a ring (finite at `ts0 = 1e305`, `s = 1e308`). */
export function safeThermalsDeltaS(
  from: Readonly<RingPos> | null | undefined,
  to: Readonly<RingPos> | null | undefined,
  circM: number,
): number {
  if (!isFinitePos(from as RingPos) || !isFinitePos(to as RingPos)) return 0;
  if (!Number.isFinite(circM) || circM <= 0) return 0;
  const f = from as RingPos;
  const t = to as RingPos;
  if (
    Math.abs(f.ts0) <= 1e11 &&
    Math.abs(t.ts0) <= 1e11 &&
    Math.abs(f.s) <= circM * 4 &&
    Math.abs(t.s) <= circM * 4
  ) {
    const fast = deltaPosS(f, t, circM);
    if (Number.isFinite(fast)) return normZero(fast);
  }
  const a = wrapThermalsAbsS(f, circM);
  const b = wrapThermalsAbsS(t, circM);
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

function safeNowMs(clock: () => number): number | null {
  try {
    const t = clock();
    return Number.isFinite(t) ? t : null;
  } catch {
    return null;
  }
}

function safeHorizontalDist(a: RingPos, b: RingPos, circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return Number.POSITIVE_INFINITY;
  }
  const ds = safeThermalsDeltaS(a, b, circumferenceM);
  const du = b.u - a.u;
  return Number.isFinite(ds) && Number.isFinite(du) ? Math.hypot(ds, du) : Number.POSITIVE_INFINITY;
}

function safeGravityG(spec: RingSpec): number {
  return Number.isFinite(spec.gravityG) && spec.gravityG > 0 ? spec.gravityG : 1;
}

/**
 * Guards `KeyL` against open modal dialogs, editable typing controls, modifier/repeat keys,
 * and clean-view mode (`.aw-clean`), matching `docs/tasks/sim-ring-thermals.md`.
 */
export function shouldIgnoreThermalsHotkey(
  e: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return true;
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
      // Ignore throwing composedPath on non-standard mocks.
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
 * Attaches the main-thread 10 Hz deterministic thermal variometer sampler and guarded `KeyL`
 * HUD toggle to `app`.
 */
export function attachRingThermals(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'> &
    Partial<Pick<App, 'sim'>>,
  opts: AttachRingThermalsOptions = {},
): RingThermalsController {
  const safeOpts: AttachRingThermalsOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  let activeSpec: RingSpec | undefined =
    app?.spec && typeof app.spec === 'object' && !Array.isArray(app.spec) ? app.spec : undefined;
  if (!activeSpec) {
    return {
      get visible() {
        return false;
      },
      setVisible() {},
      toggleVisible() {},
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
      ? Math.max(20, Math.min(MAX_INTERVAL_MS, safeOpts.intervalMs))
      : THERMALS_SAMPLE_MS;
  const tuning = safeOpts.tuning ?? DEFAULT_THERMAL_TUNING;
  const nowMs = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : () => performance.now();

  let stopped = false;
  let visible = true;
  let cachedCtx: RingContext | null = null;
  let ctxFailed = false;
  const columns: ThermalColumn[] = [];
  const lastColPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let hasLastColPos = false;
  const lastGroundPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let hasLastGround = false;
  let cachedSurfaceH = 0;
  const samplePos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  const sampleScratch: ThermalSample = createThermalSample();

  const prevPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let hasPrevPos = false;
  let prevSampleMs = 0;
  let hasPrevSampleMs = false;
  let simTimeS: number | null = null;
  let repairedMask = 0;
  let lastSource: ThermalSourceKind = 'none';
  let lastDetail: RingThermalsHudDetail | null = null;
  let progressiveColsPending = Boolean(
    safeOpts.progressiveInit && safeOpts.featuresOverride === undefined,
  );
  let progressiveGen = 0;

  const isDocHidden = (): boolean => {
    try {
      return Boolean(doc?.hidden);
    } catch {
      return false;
    }
  };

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

  const startProgressiveWarm = (): void => {
    if (!safeOpts.progressiveInit || safeOpts.featuresOverride !== undefined || !activeSpec) {
      progressiveColsPending = false;
      return;
    }
    progressiveColsPending = true;
    const gen = ++progressiveGen;
    const targetSpec = activeSpec;
    void (async () => {
      try {
        for (const warmRadiusM of [450, 950]) {
          await yieldAnimationFrame();
          if (stopped || gen !== progressiveGen || activeSpec !== targetSpec) return;
          const ctx = tryEnsureCtx(targetSpec);
          if (!ctx) break;
          const live = app.readLiveView();
          const cur = app.readCurrentView?.() ?? null;
          const pos = live?.pos ?? cur?.pos ?? null;
          if (isFinitePos(pos)) {
            const mode = cur?.mode ?? 'walk';
            const footPos: RingPos = {
              ts0: pos.ts0,
              s: pos.s,
              u: pos.u,
              h: mode === 'walk' ? pos.h - EYE_HEIGHT_M : pos.h,
            };
            featuresNear(ctx, footPos, Math.min(warmRadiusM, tuning.spireQueryRadiusM));
          }
        }
        await yieldAnimationFrame();
        if (stopped || gen !== progressiveGen || activeSpec !== targetSpec) return;
        progressiveColsPending = false;
        hasLastColPos = false;
        sampleNow();
      } catch {
        if (!stopped && gen === progressiveGen && activeSpec === targetSpec) {
          progressiveColsPending = false;
        }
      }
    })();
  };

  const resetForRing = (nextSpec: RingSpec, nextTimeS?: number): void => {
    activeSpec = nextSpec;
    cachedCtx = null;
    ctxFailed = false;
    columns.length = 0;
    hasLastColPos = false;
    hasLastGround = false;
    cachedSurfaceH = 0;
    hasPrevPos = false;
    prevSampleMs = 0;
    hasPrevSampleMs = false;
    simTimeS = nextTimeS !== undefined && Number.isFinite(nextTimeS) ? nextTimeS : null;
    repairedMask = 0;
    lastSource = 'none';
  };

  const dispatchDetail = (detail: RingThermalsHudDetail): void => {
    lastDetail = detail;
    if (!doc || typeof CustomEvent !== 'function') return;
    safeCall(() => doc.dispatchEvent(new CustomEvent(RING_THERMALS_EVENT, { detail })));
  };

  const sampleNow = (): RingThermalsHudDetail | null => {
    if (stopped || !activeSpec) return null;
    const spec = activeSpec;

    let live: ReturnType<App['readLiveView']> | null | undefined;
    let cur: ReturnType<NonNullable<App['readCurrentView']>> | null | undefined;
    try {
      live = app.readLiveView?.();
    } catch {
      live = null;
    }
    try {
      cur = app.readCurrentView?.() ?? null;
    } catch {
      cur = null;
    }
    const pos = live?.pos ?? cur?.pos ?? null;
    if (!isFinitePos(pos)) {
      const idle: RingThermalsHudDetail = {
        active: true,
        visible,
        liftMps: 0,
        source: 'none',
        terminatorPhase: 'none',
        gliding: false,
        airspeedMps: 0,
        effectiveG: safeGravityG(spec),
      };
      dispatchDetail(idle);
      return idle;
    }

    const timeS = simTimeS !== null ? simTimeS : cur && Number.isFinite(cur.timeS) ? cur.timeS : 0;
    const mode = cur?.mode ?? 'walk';

    // Align sample altitude with `packages/sim/src/thermals/system.ts` (foot height in walk, camera in fly).
    samplePos.ts0 = pos.ts0;
    samplePos.s = pos.s;
    samplePos.u = pos.u;
    samplePos.h = mode === 'walk' ? pos.h - EYE_HEIGHT_M : pos.h;

    // Refresh cached thermal columns on first sample or after moving > spireRefreshDistM.
    const needsCols =
      !progressiveColsPending &&
      (!hasLastColPos ||
        safeHorizontalDist(lastColPos, pos, spec.circumferenceM) > tuning.spireRefreshDistM);
    if (needsCols) {
      const ctxForCols = safeOpts.featuresOverride !== undefined ? null : tryEnsureCtx(spec);
      try {
        collectThermalColumns(
          spec,
          ctxForCols,
          samplePos,
          tuning.spireQueryRadiusM,
          columns,
          tuning,
          safeOpts.featuresOverride,
        );
      } catch {
        // Isolate thermal column query errors.
      }
      lastColPos.ts0 = pos.ts0;
      lastColPos.s = pos.s;
      lastColPos.u = pos.u;
      lastColPos.h = pos.h;
      hasLastColPos = true;
    }

    // Cache ground surface height across tiny (< 1 m) movement to avoid 10 Hz main-thread terrain noise.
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
      // Clamp underwater seabed (< 0) to sea surface (0 m) so AGL over oceans stays physical.
      cachedSurfaceH = Number.isFinite(rawGroundH) ? Math.max(0, rawGroundH) : 0;
      lastGroundPos.ts0 = pos.ts0;
      lastGroundPos.s = pos.s;
      lastGroundPos.u = pos.u;
      lastGroundPos.h = pos.h;
      hasLastGround = true;
    }
    const aglM = Math.max(0, samplePos.h - cachedSurfaceH);

    evaluateThermalField(
      spec,
      samplePos,
      aglM,
      timeS,
      columns,
      repairedMask,
      sampleScratch,
      tuning,
    );

    // Derive climb rate (dh/dt) and horizontal speed from consecutive poses without core changes.
    const tMs = safeNowMs(nowMs);
    let climbMps = 0;
    let airspeedMps = 0;
    if (
      hasPrevPos &&
      hasPrevSampleMs &&
      tMs !== null &&
      Number.isFinite(spec.circumferenceM) &&
      spec.circumferenceM > 0
    ) {
      const dtS = (tMs - prevSampleMs) * 0.001;
      if (dtS >= MIN_POSE_DT_S && dtS <= MAX_POSE_DT_S) {
        const ds = safeThermalsDeltaS(prevPos, pos, spec.circumferenceM);
        const du = pos.u - prevPos.u;
        const dh = pos.h - prevPos.h;
        const dist = Math.hypot(ds, du, dh);
        if (Number.isFinite(dist) && dist < TELEPORT_RESET_DIST_M) {
          climbMps = dh / dtS;
          airspeedMps = Math.hypot(ds, du) / dtS;
        }
      }
    }
    prevPos.ts0 = pos.ts0;
    prevPos.s = pos.s;
    prevPos.u = pos.u;
    prevPos.h = pos.h;
    hasPrevPos = true;
    if (tMs !== null) {
      prevSampleMs = tMs;
      hasPrevSampleMs = true;
    } else {
      hasPrevSampleMs = false;
    }

    // Emit low-frequency source-entry telemetry only on transitions (zero coordinates).
    if (sampleScratch.dominantSource !== lastSource) {
      lastSource = sampleScratch.dominantSource;
      if (sampleScratch.dominantSource !== 'none') {
        safeCall(() =>
          obs.event('thermals.source.enter', {
            source: sampleScratch.dominantSource,
            phase: sampleScratch.terminatorPhase,
          }),
        );
      }
    }

    const gliding =
      mode === 'walk' &&
      aglM >= ALOFT_AGL_THRESHOLD_M &&
      sampleScratch.airDensity > 0 &&
      airspeedMps >= GLIDE_MIN_SPEED_MPS;
    const reportedLiftMps =
      sampleScratch.dominantSource !== 'none'
        ? sampleScratch.liftMps
        : gliding
          ? climbMps
          : sampleScratch.liftMps;

    const detail: RingThermalsHudDetail = {
      active: true,
      visible,
      liftMps: Number.isFinite(reportedLiftMps) ? reportedLiftMps : 0,
      source: sampleScratch.dominantSource,
      terminatorPhase: sampleScratch.terminatorPhase,
      gliding,
      airspeedMps: Number.isFinite(airspeedMps) ? airspeedMps : 0,
      effectiveG: Number.isFinite(sampleScratch.effectiveG)
        ? sampleScratch.effectiveG
        : safeGravityG(spec),
    };
    dispatchDetail(detail);
    return detail;
  };

  const setVisible = (next: boolean): void => {
    if (stopped || visible === next) return;
    visible = next;
    safeCall(() => obs.event('thermals.hud.toggle', { visible }));
    if (lastDetail) {
      dispatchDetail({ ...lastDetail, visible });
    } else {
      sampleNow();
    }
  };

  const toggleVisible = (): void => {
    setVisible(!visible);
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
    if (ke.code !== THERMALS_HUD_TOGGLE_KEY) return;
    if (!doc || shouldIgnoreThermalsHotkey(ke, doc)) return;
    ke.preventDefault();
    toggleVisible();
  };

  const offView = app.sim?.on('view', (m) => {
    if (stopped || !Number.isFinite(m.timeS)) return;
    simTimeS = m.timeS;
  });

  const offRepairs = app.sim?.on('artificialRepairs', (m) => {
    if (stopped) return;
    repairedMask = m.repairedMask >>> 0;
  });

  const offRingChange = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped || !next?.spec) return;
    resetForRing(next.spec, next.timeS);
    startProgressiveWarm();
    sampleNow();
  });

  const onVisibilityChange = (): void => {
    if (!stopped && !isDocHidden()) {
      sampleNow();
    }
  };

  safeCall(() => doc?.addEventListener(RING_THERMALS_READY_EVENT, onReady));
  safeCall(() => doc?.addEventListener('visibilitychange', onVisibilityChange));
  safeCall(() => win?.addEventListener('keydown', onKeyDown));

  // Sample once immediately and then at 10 Hz (paused while document is hidden).
  startProgressiveWarm();
  sampleNow();
  const timer = setInterval(() => {
    if (!stopped && !isDocHidden()) {
      sampleNow();
    }
  }, intervalMs);

  return {
    get visible() {
      return visible;
    },
    setVisible,
    toggleVisible,
    sampleNow,
    stop() {
      if (stopped) return;
      stopped = true;
      progressiveGen++;
      progressiveColsPending = false;
      safeCall(() => clearInterval(timer));
      safeCall(offView);
      safeCall(offRepairs);
      safeCall(offRingChange);
      safeCall(() => doc?.removeEventListener(RING_THERMALS_READY_EVENT, onReady));
      safeCall(() => doc?.removeEventListener('visibilitychange', onVisibilityChange));
      safeCall(() => win?.removeEventListener('keydown', onKeyDown));
      if (doc && typeof CustomEvent === 'function') {
        safeCall(() =>
          doc.dispatchEvent(
            new CustomEvent(RING_THERMALS_EVENT, {
              detail: {
                active: false,
                visible: false,
                liftMps: 0,
                source: 'none',
                terminatorPhase: 'none',
              } satisfies RingThermalsHudDetail,
            }),
          ),
        );
      }
      cachedCtx = null;
      columns.length = 0;
      lastDetail = null;
    },
  };
}
