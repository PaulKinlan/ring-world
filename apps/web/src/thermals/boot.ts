// Main-thread deterministic thermal variometer sampler & KeyL HUD bridge
// (`?flags=ring-thermals`, docs/tasks/sim-ring-thermals.md, Refs #173).
// Evaluates @arcward/sim's thermal field at 10 Hz using cached @arcward/worldgen RingContext
// columns, derives aloft climb/airspeed from consecutive poses (zero @arcward/core changes),
// and dispatches RING_THERMALS_EVENT to the dormant @arcward/ui variometer pill.
import { deltaPosS, type Feature, type RingPos, type RingSpec } from '@arcward/core';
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
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function safeObsEvent(name: string, detail: Record<string, unknown>): void {
  try {
    obs.event(name, detail);
  } catch {
    // Isolate telemetry errors cleanly from variometer lifecycle.
  }
}

/**
 * Guards `KeyL` against open modal dialogs, editable typing controls, modifier/repeat keys,
 * and clean-view mode (`.aw-clean`), matching `docs/tasks/sim-ring-thermals.md`.
 */
export function shouldIgnoreThermalsHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (e.defaultPrevented || e.repeat) return true;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return true;
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) return true;
  if (hasOpenModalDialog(doc)) return true;
  if (
    doc.documentElement?.classList?.contains('aw-clean') ||
    (typeof doc.querySelector === 'function' && doc.querySelector('.aw-ui.aw-clean') !== null)
  ) {
    return true;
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
  let activeSpec: RingSpec | undefined = app.spec;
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

  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const intervalMs =
    typeof opts.intervalMs === 'number' && Number.isFinite(opts.intervalMs) && opts.intervalMs > 0
      ? Math.min(2_147_483_647, Math.max(20, opts.intervalMs))
      : THERMALS_SAMPLE_MS;
  const tuning = opts.tuning ?? DEFAULT_THERMAL_TUNING;
  const nowMs = opts.nowMs ?? (() => performance.now());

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
  let simTimeS: number | null = null;
  let repairedMask = 0;
  let lastSource: ThermalSourceKind = 'none';
  let lastDetail: RingThermalsHudDetail | null = null;
  let progressiveColsPending = Boolean(opts.progressiveInit && opts.featuresOverride === undefined);
  let progressiveGen = 0;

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
    if (!opts.progressiveInit || opts.featuresOverride !== undefined || !activeSpec) {
      progressiveColsPending = false;
      return;
    }
    progressiveColsPending = true;
    const gen = ++progressiveGen;
    const targetSpec = activeSpec;
    void (async () => {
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
          try {
            featuresNear(ctx, footPos, Math.min(warmRadiusM, tuning.spireQueryRadiusM));
          } catch {
            break;
          }
        }
      }
      await yieldAnimationFrame();
      if (stopped || gen !== progressiveGen || activeSpec !== targetSpec) return;
      progressiveColsPending = false;
      hasLastColPos = false;
      sampleNow();
    })().catch(() => {
      if (gen === progressiveGen) progressiveColsPending = false;
    });
  };

  const resetForRing = (nextSpec: RingSpec | undefined, nextTimeS?: number): void => {
    activeSpec = nextSpec;
    cachedCtx = null;
    ctxFailed = false;
    columns.length = 0;
    hasLastColPos = false;
    hasLastGround = false;
    cachedSurfaceH = 0;
    hasPrevPos = false;
    prevSampleMs = 0;
    simTimeS = nextTimeS !== undefined && Number.isFinite(nextTimeS) ? nextTimeS : null;
    repairedMask = 0;
    lastSource = 'none';
    lastDetail = null;
  };

  const dispatchDetail = (detail: RingThermalsHudDetail): void => {
    lastDetail = detail;
    if (!doc) return;
    try {
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(RING_THERMALS_EVENT, { detail }));
      } else {
        doc.dispatchEvent({ type: RING_THERMALS_EVENT, detail } as unknown as Event);
      }
    } catch {
      // Ignore host DOM listener exceptions cleanly.
    }
  };

  const sampleNow = (): RingThermalsHudDetail | null => {
    if (stopped || !activeSpec) return null;
    const spec = activeSpec;
    if (!Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) return null;

    let live: ReturnType<typeof app.readLiveView> | null = null;
    let cur: ReturnType<NonNullable<typeof app.readCurrentView>> | null = null;
    try {
      live = app.readLiveView();
      cur = app.readCurrentView?.() ?? null;
    } catch {
      return null;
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
        effectiveG: spec.gravityG,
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
        Math.hypot(deltaPosS(lastColPos, pos, spec.circumferenceM), pos.u - lastColPos.u) >
          tuning.spireRefreshDistM);
    if (needsCols) {
      const ctxForCols = opts.featuresOverride !== undefined ? null : tryEnsureCtx(spec);
      try {
        collectThermalColumns(
          spec,
          ctxForCols,
          samplePos,
          tuning.spireQueryRadiusM,
          columns,
          tuning,
          opts.featuresOverride,
        );
      } catch {
        columns.length = 0;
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
      Math.hypot(deltaPosS(lastGroundPos, pos, spec.circumferenceM), pos.u - lastGroundPos.u) >
        GROUND_CACHE_DIST_M;
    if (needsGround) {
      let rawGroundH = 0;
      try {
        if (opts.getGroundHeightM) {
          rawGroundH = opts.getGroundHeightM(spec, pos);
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
    let tMs = 0;
    try {
      tMs = nowMs();
    } catch {
      tMs = Number.NaN;
    }
    let climbMps = 0;
    let airspeedMps = 0;
    if (hasPrevPos && prevSampleMs > 0 && Number.isFinite(tMs) && tMs >= prevSampleMs) {
      const dtS = (tMs - prevSampleMs) * 0.001;
      if (dtS >= MIN_POSE_DT_S && dtS <= MAX_POSE_DT_S) {
        const ds = deltaPosS(prevPos, pos, spec.circumferenceM);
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
    if (Number.isFinite(tMs) && tMs > 0) prevSampleMs = tMs;

    // Emit low-frequency source-entry telemetry only on transitions (zero coordinates).
    if (sampleScratch.dominantSource !== lastSource) {
      lastSource = sampleScratch.dominantSource;
      if (sampleScratch.dominantSource !== 'none') {
        safeObsEvent('thermals.source.enter', {
          source: sampleScratch.dominantSource,
          phase: sampleScratch.terminatorPhase,
        });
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
        : spec.gravityG,
    };
    dispatchDetail(detail);
    return detail;
  };

  const setVisible = (next: boolean): void => {
    if (stopped || visible === next) return;
    visible = next;
    safeObsEvent('thermals.hud.toggle', { visible });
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
    if (stopped || !m || typeof m !== 'object' || !Number.isFinite(m.timeS)) return;
    simTimeS = m.timeS;
  });

  const offRepairs = app.sim?.on('artificialRepairs', (m) => {
    if (stopped || !m || typeof m !== 'object' || !Number.isFinite(m.repairedMask)) return;
    repairedMask = m.repairedMask >>> 0;
  });

  const offRingChange = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped || !next) return;
    resetForRing(next.spec, next.timeS);
    if (!next.spec) {
      dispatchDetail({
        active: false,
        visible: false,
        liftMps: 0,
        source: 'none',
        terminatorPhase: 'none',
        gliding: false,
        airspeedMps: 0,
        effectiveG: 1,
      });
      return;
    }
    startProgressiveWarm();
    sampleNow();
  });

  doc?.addEventListener(RING_THERMALS_READY_EVENT, onReady);
  win?.addEventListener('keydown', onKeyDown);

  // Sample once immediately and then at 10 Hz.
  startProgressiveWarm();
  sampleNow();
  const timer = setInterval(() => {
    if (!stopped) sampleNow();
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
      clearInterval(timer);
      offView?.();
      offRepairs?.();
      offRingChange?.();
      doc?.removeEventListener(RING_THERMALS_READY_EVENT, onReady);
      win?.removeEventListener('keydown', onKeyDown);
      if (doc) {
        try {
          const inactiveDetail: RingThermalsHudDetail = {
            active: false,
            visible: false,
            liftMps: 0,
            source: 'none',
            terminatorPhase: 'none',
          };
          if (typeof CustomEvent === 'function') {
            doc.dispatchEvent(new CustomEvent(RING_THERMALS_EVENT, { detail: inactiveDetail }));
          } else {
            doc.dispatchEvent({
              type: RING_THERMALS_EVENT,
              detail: inactiveDetail,
            } as unknown as Event);
          }
        } catch {
          // Ignore host DOM listener exceptions during teardown.
        }
      }
      cachedCtx = null;
      columns.length = 0;
      lastDetail = null;
    },
  };
}
