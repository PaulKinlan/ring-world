// Lazy-loaded `?flags=boost-overdrive` flight maneuver & overdrive HUD controller (Refs #2829, #2834).
// Steps `@arcward/sim`'s zero-alloc `stepCraftManeuversInto` on live craft flight telemetry,
// binds guarded `Q`/`E` (barrel-roll evade), `R` (Split-S reversal), and `B` (overdrive pulse),
// and dispatches `FLIGHT_OVERDRIVE_EVENT` to drive `@arcward/ui`'s `FlightOverdrivePanel` HUD.
import { obs } from '@arcward/obs';
import {
  type CraftManeuverState,
  type CraftManeuverStepOutput,
  createCraftManeuverState,
  createManeuverStepOutput,
  resetCraftManeuverState,
  stepCraftManeuversInto,
} from '@arcward/sim';
import {
  FLIGHT_OVERDRIVE_EVENT,
  FLIGHT_OVERDRIVE_READY_EVENT,
  type FlightOverdriveCraftTier,
  type FlightOverdriveHudDetail,
  type UiCraftState,
} from '@arcward/ui';
import type { App } from '../app.ts';
import { readLatestCraftTelemetry, subscribeCraftTelemetry } from '../craft/bridge.ts';
import {
  hasOpenModalDialog,
  isCleanViewActive,
  isEditableKeyTarget,
  type KeyboardEventLike,
  type KeyboardGuardDocumentLike,
} from '../keyboard-guards.ts';

export type BoostOverdriveHotkeyAction = 'roll-left' | 'roll-right' | 'split-s' | 'boost-pulse';

export interface BoostOverdriveController {
  readonly state: CraftManeuverState;
  readonly latestStep: CraftManeuverStepOutput;
  readonly latestHudDetail: FlightOverdriveHudDetail;
  triggerPulse(): void;
  triggerBarrelRoll(dir: -1 | 1): void;
  triggerSplitS(): void;
  refreshNow(): void;
  stop(): void;
}

export interface AttachBoostOverdriveOptions {
  readonly doc?: Document;
  readonly win?: Window;
}

const DEFAULT_DT_S = 1 / 60;
const MAX_FRAME_DT_S = 0.25;

const DORMANT_HUD_DETAIL: FlightOverdriveHudDetail = {
  active: false,
  visible: false,
  tier: 'ship',
  speedMps: 0,
  machRatio: 0,
  overdriveTier: 0,
  heat: 0,
  energy: 1,
  overheated: false,
  ventProgress: 0,
  boostEffective: false,
  shockPulse: 0,
  activeManeuver: 'none',
  gLoad: 1,
  evadeActive: false,
  canyonSkimming: false,
  comboMultiplier: 1,
  comboScore: 0,
  bestScore: 0,
  comboTimerFrac: 0,
  lastComboEvent: null,
  reducedMotion: false,
};

function cleanZero(n: number): number {
  return n === 0 ? 0 : n;
}

function isFlightCraft(
  telemetry: UiCraftState | undefined,
): telemetry is UiCraftState & { readonly tier: FlightOverdriveCraftTier; readonly mounted: true } {
  return Boolean(
    telemetry?.mounted && (telemetry.tier === 'flycycle' || telemetry.tier === 'ship'),
  );
}

/**
 * Classifies and strictly guards boost-overdrive maneuver hotkeys (`Q`/`E` barrel-roll evade,
 * `R` Split-S reversal, `B` boost overdrive pulse) using shared `keyboard-guards.ts`.
 */
export function resolveBoostOverdriveHotkey(
  ev: KeyboardEventLike | null | undefined,
  doc: KeyboardGuardDocumentLike | null | undefined,
): BoostOverdriveHotkeyAction | null {
  if (!ev || typeof ev !== 'object') return null;
  if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return null;
  if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return null;
  if (isCleanViewActive(doc)) return null;
  if (hasOpenModalDialog(doc)) return null;
  if (isEditableKeyTarget(ev, doc)) return null;

  switch (ev.code) {
    case 'KeyQ':
      return 'roll-left';
    case 'KeyE':
      return 'roll-right';
    case 'KeyR':
      return 'split-s';
    case 'KeyB':
      return 'boost-pulse';
    default:
      return null;
  }
}

function dispatchOverdriveDetail(
  doc: Document | undefined,
  detail: FlightOverdriveHudDetail,
): void {
  if (!doc || typeof doc.dispatchEvent !== 'function') return;
  try {
    doc.dispatchEvent(new CustomEvent(FLIGHT_OVERDRIVE_EVENT, { detail }));
  } catch {
    // Isolate HUD host dispatch exceptions so simulation stepping remains resilient.
  }
}

export function attachBoostOverdrive(
  app: App,
  opts: AttachBoostOverdriveOptions = {},
): BoostOverdriveController {
  const safeOpts: AttachBoostOverdriveOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? globalThis.document;
  const win = safeOpts.win ?? globalThis.window;

  const state = createCraftManeuverState('ship');
  const stepOut = createManeuverStepOutput();
  let stopped = false;
  let reducedMotion = false;
  let prevViewTimeS = Number.NaN;
  let pendingPulse = false;
  let pendingBarrelDir: -1 | 0 | 1 = 0;
  let pendingSplitS = false;
  let lastCraft: UiCraftState | undefined;
  let lastOverdriveTier = 0;
  let latestDetail: FlightOverdriveHudDetail = DORMANT_HUD_DETAIL;
  let mql: MediaQueryList | null = null;
  let unsubCraft: (() => void) | undefined;
  let unsubRing: (() => void) | undefined;

  if (typeof win?.matchMedia === 'function') {
    try {
      mql = win.matchMedia('(prefers-reduced-motion: reduce)');
      reducedMotion = Boolean(mql.matches);
    } catch {
      mql = null;
    }
  }

  const computeDtS = (): number => {
    let viewTime: number | undefined;
    try {
      viewTime = app?.readCurrentView?.()?.timeS;
    } catch {
      viewTime = undefined;
    }
    if (typeof viewTime === 'number' && Number.isFinite(viewTime)) {
      const dt = Number.isFinite(prevViewTimeS) ? viewTime - prevViewTimeS : DEFAULT_DT_S;
      prevViewTimeS = viewTime;
      if (dt > 0 && dt <= MAX_FRAME_DT_S) {
        return dt;
      }
    }
    return DEFAULT_DT_S;
  };

  const buildActiveDetail = (
    tier: FlightOverdriveCraftTier,
    speedMps: number,
    effectiveReduced: boolean,
  ): FlightOverdriveHudDetail => {
    const maxDur = state.combo.comboMaxDurationS > 0 ? state.combo.comboMaxDurationS : 1;
    const comboTimerFrac =
      state.combo.comboTimerS > 0 ? Math.min(1, state.combo.comboTimerS / maxDur) : 0;
    return {
      active: true,
      visible: true,
      tier,
      speedMps: cleanZero(speedMps),
      machRatio: stepOut.machRatio,
      overdriveTier: stepOut.overdriveTier,
      heat: state.overdrive.heat,
      energy: state.overdrive.energy,
      overheated: stepOut.overheated,
      ventProgress: state.overdrive.ventProgress,
      boostEffective: stepOut.boostEffective,
      shockPulse: stepOut.shockPulse,
      activeManeuver: state.aerobatic.activeKind,
      gLoad: stepOut.gLoad,
      evadeActive: stepOut.evadeActive,
      canyonSkimming: state.combo.canyonSkimming,
      comboMultiplier: stepOut.comboMultiplier,
      comboScore: stepOut.comboScore,
      bestScore: state.combo.bestScore,
      comboTimerFrac,
      lastComboEvent: stepOut.comboEvent ?? state.combo.lastEventKind,
      reducedMotion: effectiveReduced,
    };
  };

  const stepAndEmit = (telemetry: UiCraftState | undefined, overrideDtS?: number): void => {
    if (stopped) return;
    if (!isFlightCraft(telemetry)) {
      pendingPulse = false;
      pendingBarrelDir = 0;
      pendingSplitS = false;
      lastOverdriveTier = 0;
      const dormant = { ...DORMANT_HUD_DETAIL, reducedMotion };
      if (latestDetail.active || latestDetail.visible) {
        latestDetail = dormant;
        dispatchOverdriveDetail(doc, latestDetail);
      } else {
        latestDetail = dormant;
      }
      return;
    }

    if (state.tier !== telemetry.tier) {
      state.tier = telemetry.tier;
      resetCraftManeuverState(state, { preserveBest: true });
    }

    let view: ReturnType<NonNullable<App['readCurrentView']>> | null | undefined;
    try {
      view = app?.readCurrentView?.();
    } catch {
      view = undefined;
    }
    const speedMps =
      typeof telemetry.speedMps === 'number' && Number.isFinite(telemetry.speedMps)
        ? Math.max(0, telemetry.speedMps)
        : 0;
    const altAglM = Number.isFinite(telemetry.altAglM) ? Math.max(0, telemetry.altAglM) : 0;
    const altitudeM =
      typeof view?.pos?.h === 'number' && Number.isFinite(view.pos.h)
        ? Math.max(0, view.pos.h)
        : altAglM;
    const airDensity = Number.isFinite(telemetry.airDensity)
      ? Math.max(0, telemetry.airDensity)
      : 1;
    const effectiveReduced = reducedMotion || Boolean(telemetry.reducedMotion);

    const pulsePressed = pendingPulse;
    const barrelDir = pendingBarrelDir;
    const splitSPressed = pendingSplitS;
    pendingPulse = false;
    pendingBarrelDir = 0;
    pendingSplitS = false;

    const dtS =
      typeof overrideDtS === 'number' && Number.isFinite(overrideDtS) && overrideDtS >= 0
        ? Math.min(MAX_FRAME_DT_S, overrideDtS)
        : computeDtS();
    stepCraftManeuversInto(
      state,
      {
        boostHeld: Boolean(telemetry.boostActive),
        speedMps,
        altitudeM,
        altAglM,
        airDensity,
        reducedMotion: effectiveReduced,
        ...(pulsePressed ? { boostPulsePressed: true } : {}),
        ...(barrelDir !== 0 ? { barrelRollDir: barrelDir } : {}),
        ...(splitSPressed ? { splitSPressed: true } : {}),
      },
      dtS,
      stepOut,
    );

    if (stepOut.sonicBoomTriggered) {
      try {
        obs.event('sim.maneuver.sonic_boom', {
          tier: telemetry.tier,
          machRatio: Number(stepOut.machRatio.toFixed(2)),
        });
      } catch {
        // Isolate telemetry failures.
      }
    }
    if (stepOut.overdriveTier !== lastOverdriveTier) {
      lastOverdriveTier = stepOut.overdriveTier;
      try {
        obs.event('sim.maneuver.overdrive_tier', {
          tier: telemetry.tier,
          overdriveTier: stepOut.overdriveTier,
        });
      } catch {
        // Isolate telemetry failures.
      }
    }

    latestDetail = buildActiveDetail(telemetry.tier, speedMps, effectiveReduced);
    dispatchOverdriveDetail(doc, latestDetail);
  };

  const onReady = (): void => {
    if (stopped) return;
    if (latestDetail.active) {
      dispatchOverdriveDetail(doc, latestDetail);
    }
  };
  try {
    doc?.addEventListener?.(FLIGHT_OVERDRIVE_READY_EVENT, onReady);
  } catch {
    // Isolate host DOM listener failures.
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped) return;
    if (!isFlightCraft(lastCraft)) return;
    const action = resolveBoostOverdriveHotkey(e, doc);
    if (!action) return;
    e.preventDefault();
    if (action === 'roll-left') {
      pendingBarrelDir = -1;
    } else if (action === 'roll-right') {
      pendingBarrelDir = 1;
    } else if (action === 'split-s') {
      pendingSplitS = true;
    } else if (action === 'boost-pulse') {
      pendingPulse = true;
    }
    stepAndEmit(lastCraft, DEFAULT_DT_S);
  };
  try {
    win?.addEventListener?.('keydown', onKeyDown);
  } catch {
    // Isolate host window listener failures.
  }

  const onReducedMotionChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    reducedMotion = Boolean(ev?.matches);
    if (isFlightCraft(lastCraft)) {
      stepAndEmit(lastCraft, 0);
    }
  };
  try {
    mql?.addEventListener?.('change', onReducedMotionChange);
  } catch {
    // Isolate media query listener failures.
  }

  try {
    unsubCraft = subscribeCraftTelemetry(app, (telemetry) => {
      if (stopped) return;
      lastCraft = telemetry;
      stepAndEmit(telemetry);
    });
  } catch {
    unsubCraft = undefined;
  }

  if (!lastCraft) {
    try {
      lastCraft = readLatestCraftTelemetry(app);
    } catch {
      lastCraft = undefined;
    }
    if (lastCraft) stepAndEmit(lastCraft, 0);
  }

  try {
    unsubRing = app?.onRingChange?.(() => {
      if (stopped) return;
      prevViewTimeS = Number.NaN;
      lastCraft = undefined;
      resetCraftManeuverState(state, { preserveBest: true });
      stepAndEmit(undefined, 0);
    });
  } catch {
    unsubRing = undefined;
  }

  return {
    get state() {
      return state;
    },
    get latestStep() {
      return stepOut;
    },
    get latestHudDetail() {
      return latestDetail;
    },
    triggerPulse() {
      if (stopped || !isFlightCraft(lastCraft)) return;
      pendingPulse = true;
      stepAndEmit(lastCraft, DEFAULT_DT_S);
    },
    triggerBarrelRoll(dir: -1 | 1) {
      if (stopped || !isFlightCraft(lastCraft)) return;
      pendingBarrelDir = dir === -1 ? -1 : 1;
      stepAndEmit(lastCraft, DEFAULT_DT_S);
    },
    triggerSplitS() {
      if (stopped || !isFlightCraft(lastCraft)) return;
      pendingSplitS = true;
      stepAndEmit(lastCraft, DEFAULT_DT_S);
    },
    refreshNow() {
      if (stopped) return;
      try {
        lastCraft = readLatestCraftTelemetry(app) ?? lastCraft;
      } catch {
        // Keep lastCraft on read failure.
      }
      stepAndEmit(lastCraft, 0);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      for (const cleanup of [
        () => unsubCraft?.(),
        () => unsubRing?.(),
        () => doc?.removeEventListener?.(FLIGHT_OVERDRIVE_READY_EVENT, onReady),
        () => win?.removeEventListener?.('keydown', onKeyDown),
        () => mql?.removeEventListener?.('change', onReducedMotionChange),
      ]) {
        try {
          cleanup();
        } catch {
          // Isolate teardown failures.
        }
      }
      unsubCraft = undefined;
      unsubRing = undefined;
      latestDetail = { ...DORMANT_HUD_DETAIL, reducedMotion };
      dispatchOverdriveDetail(doc, latestDetail);
    },
  };
}
