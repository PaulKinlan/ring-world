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
import { heightAt, type RingContext, ringContext } from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';

/** Default variometer sampling period (10 Hz). */
export const THERMALS_SAMPLE_MS = 100;
/** Collision-free hotkey toggling variometer HUD visibility without disabling physics. */
export const THERMALS_HUD_TOGGLE_KEY = 'KeyL';

const EYE_HEIGHT_M = 1.65;
const ALOFT_AGL_THRESHOLD_M = 3.0;
const GLIDE_MIN_SPEED_MPS = 6.0;
const MIN_POSE_DT_S = 0.02;
const MAX_POSE_DT_S = 2.0;
const TELEPORT_RESET_DIST_M = 500;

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
    doc.querySelector?.('.aw-ui.aw-clean') !== null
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
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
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
  const intervalMs = Math.max(20, opts.intervalMs ?? THERMALS_SAMPLE_MS);
  const tuning = opts.tuning ?? DEFAULT_THERMAL_TUNING;
  const nowMs = opts.nowMs ?? (() => performance.now());

  let stopped = false;
  let visible = true;
  let cachedCtx: RingContext | null = null;
  const columns: ThermalColumn[] = [];
  let lastColPos: RingPos | null = null;
  const sampleScratch: ThermalSample = createThermalSample();

  let prevPos: RingPos | null = null;
  let prevSampleMs = 0;
  let lastSource: ThermalSourceKind = 'none';
  let lastDetail: RingThermalsHudDetail | null = null;

  const ensureCtx = (spec: RingSpec): RingContext => {
    if (!cachedCtx) {
      cachedCtx = ringContext(spec);
    }
    return cachedCtx;
  };

  const resetForRing = (nextSpec: RingSpec): void => {
    activeSpec = nextSpec;
    cachedCtx = null;
    columns.length = 0;
    lastColPos = null;
    prevPos = null;
    prevSampleMs = 0;
    lastSource = 'none';
  };

  const dispatchDetail = (detail: RingThermalsHudDetail): void => {
    lastDetail = detail;
    if (!doc || typeof CustomEvent !== 'function') return;
    doc.dispatchEvent(new CustomEvent(RING_THERMALS_EVENT, { detail }));
  };

  const sampleNow = (): RingThermalsHudDetail | null => {
    if (stopped || !activeSpec) return null;
    const spec = activeSpec;

    const live = app.readLiveView();
    const cur = app.readCurrentView?.() ?? null;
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

    const timeS = cur && Number.isFinite(cur.timeS) ? cur.timeS : 0;
    const mode = cur?.mode ?? 'walk';

    // Refresh cached thermal columns on first sample or after moving > spireRefreshDistM.
    const needsCols =
      !lastColPos ||
      Math.hypot(deltaPosS(lastColPos, pos, spec.circumferenceM), pos.u - lastColPos.u) >
        tuning.spireRefreshDistM;
    if (needsCols) {
      const ctxForCols = opts.featuresOverride !== undefined ? null : ensureCtx(spec);
      collectThermalColumns(
        spec,
        ctxForCols,
        pos,
        tuning.spireQueryRadiusM,
        columns,
        tuning,
        opts.featuresOverride,
      );
      lastColPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
    }

    const groundH = opts.getGroundHeightM
      ? opts.getGroundHeightM(spec, pos)
      : heightAt(ensureCtx(spec), pos.ts0, pos.s, pos.u);
    const safeGroundH = Number.isFinite(groundH) ? groundH : 0;
    const aglM = Math.max(0, pos.h - EYE_HEIGHT_M - safeGroundH);

    evaluateThermalField(spec, pos, aglM, timeS, columns, 0, sampleScratch, tuning);

    // Derive climb rate (dh/dt) and horizontal speed from consecutive poses without core changes.
    const tMs = nowMs();
    let climbMps = 0;
    let airspeedMps = 0;
    if (prevPos && prevSampleMs > 0) {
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
    prevPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
    prevSampleMs = tMs;

    // Emit low-frequency source-entry telemetry only on transitions (zero coordinates).
    if (sampleScratch.dominantSource !== lastSource) {
      lastSource = sampleScratch.dominantSource;
      if (sampleScratch.dominantSource !== 'none') {
        obs.event('thermals.source.enter', {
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
    obs.event('thermals.hud.toggle', { visible });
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

  const offRingChange = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped) return;
    resetForRing(next.spec);
    sampleNow();
  });

  doc?.addEventListener(RING_THERMALS_READY_EVENT, onReady);
  win?.addEventListener('keydown', onKeyDown);

  // Sample once immediately and then at 10 Hz.
  sampleNow();
  const timer = setInterval(() => {
    sampleNow();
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
      clearInterval(timer);
      offRingChange?.();
      doc?.removeEventListener(RING_THERMALS_READY_EVENT, onReady);
      win?.removeEventListener('keydown', onKeyDown);
      if (doc && typeof CustomEvent === 'function') {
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
        );
      }
      cachedCtx = null;
      columns.length = 0;
      lastDetail = null;
    },
  };
}
