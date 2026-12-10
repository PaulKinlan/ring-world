// Lazy-loaded `?flags=chord-arc` controller (Lens 2 #4a):
// Projects real `@arcward/sim` `planChordHop()` ballistic trajectories into the 3D WebGPU
// `ChordArcPass`, syncing live with `?flags=chord-drive` events when active and computing a
// scenic default overhead arch trajectory when enabled standalone.
import { normalisePos, type RingKey, type RingPos, type RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import {
  type ChordHopPlan,
  craftAirThicknessM,
  offsetPosSInPlace,
  planChordHop,
  RIM_MARGIN_M,
} from '@arcward/sim';
import { CHORD_DRIVE_EVENT, type ChordDriveHudDetail } from '@arcward/ui';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  type ChordArcPhase,
  type ChordArcRenderPayload,
  type ChordArcSender,
  createChordArcSender,
} from './render-bridge.ts';

export const CHORD_ARC_TOGGLE_KEY = 'KeyC';
export const CHORD_ARC_POLL_MS = 500;

export interface ChordArcController {
  readonly visible: boolean;
  setVisible(visible: boolean): void;
  syncFromPlan(plan: ChordHopPlan, opts?: { phase?: ChordArcPhase; progressNorm?: number }): void;
  refresh(): void;
  stop(): void;
}

export interface AttachChordArcOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: ChordArcSender | null;
  readonly doc?: Document;
  readonly win?: Window;
  readonly pollMs?: number;
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

function ownProp<T>(obj: Record<string, unknown>, key: string): T | undefined {
  return Object.hasOwn(obj, key) ? (obj[key] as T) : undefined;
}

/** Converts a validated `planChordHop()` trajectory into a renderable 3D `ChordArcRenderPayload`. */
export function planToChordArcPayload(
  spec: RingSpec | null | undefined,
  plan: ChordHopPlan | null | undefined,
  opts: {
    readonly phase?: ChordArcPhase;
    readonly progressNorm?: number;
    readonly launchGroundPos?: RingPos | null;
  } = {},
): ChordArcRenderPayload | null {
  if (
    !spec ||
    typeof spec !== 'object' ||
    Array.isArray(spec) ||
    !plan ||
    typeof plan !== 'object' ||
    Array.isArray(plan) ||
    !plan.valid ||
    !Array.isArray(plan.samples) ||
    plan.samples.length < 2
  ) {
    return null;
  }
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};

  const airTopM = craftAirThicknessM(spec);
  const points: { pos: RingPos; tNorm: number; effectiveG: number }[] = [];

  // Optional ground/craft launch lead-in so the luminous ribbon rises directly from the player.
  if (
    safeOpts.launchGroundPos &&
    typeof safeOpts.launchGroundPos === 'object' &&
    !Array.isArray(safeOpts.launchGroundPos) &&
    Number.isFinite(safeOpts.launchGroundPos.h) &&
    safeOpts.launchGroundPos.h + 25 < plan.launchPos.h
  ) {
    points.push({
      pos: safeOpts.launchGroundPos,
      tNorm: 0,
      effectiveG: 1.0,
    });
  }

  let apexSample = plan.samples[0];
  for (let i = 0; i < plan.samples.length; i++) {
    const s = plan.samples[i];
    if (!s) continue;
    points.push({
      pos: s.pos,
      tNorm: s.tNorm,
      effectiveG: s.effectiveG,
    });
    if (apexSample && s.pos.h > apexSample.pos.h) {
      apexSample = s;
    }
  }

  if (points.length < 2) return null;

  return {
    points,
    apexPos: apexSample?.pos ?? null,
    targetPos: plan.targetPos,
    airTopM,
    apexAltM: plan.apexAltM,
    progressNorm:
      typeof safeOpts.progressNorm === 'number' && Number.isFinite(safeOpts.progressNorm)
        ? Math.max(0, Math.min(1, safeOpts.progressNorm))
        : 0,
    phase: safeOpts.phase ?? 'preview',
    intensity: safeOpts.phase && safeOpts.phase !== 'preview' ? 1.18 : 1.0,
  };
}

/**
 * Computes a deterministic scenic ballistic hop curving from `origin` along the ring arch so
 * `?flags=chord-arc` immediately showcases a 3D trajectory even when launched standalone.
 */
export function buildScenicChordArc(
  spec: RingSpec | null | undefined,
  origin: RingPos | null | undefined,
  yawRad = 0,
): ChordArcRenderPayload | null {
  if (
    !spec ||
    typeof spec !== 'object' ||
    Array.isArray(spec) ||
    !origin ||
    typeof origin !== 'object' ||
    Array.isArray(origin) ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0 ||
    !Number.isFinite(origin.ts0) ||
    !Number.isFinite(origin.s) ||
    !Number.isFinite(origin.u) ||
    !Number.isFinite(origin.h)
  ) {
    return null;
  }
  const maxHopS = Math.min(spec.circumferenceM * 0.14, Math.max(45_000, spec.radiusM * 0.18));
  const hopS = Math.max(12_000, Math.min(maxHopS, 240_000));
  const dirS = Math.cos(Number.isFinite(yawRad) ? yawRad : 0) >= 0 ? 1 : -1;
  const dirU = Math.sin(Number.isFinite(yawRad) ? yawRad : 0);
  const maxAbsU = Math.max(0, spec.widthM * 0.5 - RIM_MARGIN_M - 100);
  const targetU = Math.max(-maxAbsU, Math.min(maxAbsU, origin.u + dirU * hopS * 0.15));

  const target: RingPos = { ts0: origin.ts0, s: origin.s, u: targetU, h: 150 };
  offsetPosSInPlace(origin, dirS * hopS, targetU, 150, spec.circumferenceM, target);
  normalisePos(target, spec.circumferenceM);

  const plan = planChordHop(spec, origin, target);
  if (!plan.valid) return null;
  return planToChordArcPayload(spec, plan, {
    phase: 'preview',
    progressNorm: 0,
    launchGroundPos: origin,
  });
}

function readReducedMotion(win: Window | undefined): boolean {
  try {
    return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

export function shouldIgnoreChordArcKeyEvent(
  e: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
): boolean {
  if (!e || !doc) return true;
  if (e.repeat || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return true;
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) return true;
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
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore non-standard mocks.
  }
  try {
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore non-standard mocks.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (
        doc.querySelector('.aw-ui.aw-clean') != null ||
        doc.querySelector('.aw-clean') != null ||
        doc.querySelector('[aria-modal="true"]:not([hidden])') != null
      ) {
        return true;
      }
    } catch {
      // Ignore selector errors on stub documents.
    }
  }
  return false;
}

function readPoseFromApp(app: App): { pos: RingPos; yaw: number } | null {
  let cur:
    | ReturnType<NonNullable<App['readCurrentView']>>
    | ReturnType<App['readLiveView']>
    | null
    | undefined;
  try {
    cur = app?.readCurrentView?.();
  } catch {
    cur = undefined;
  }
  if (!cur) {
    try {
      cur = app?.readLiveView?.();
    } catch {
      cur = undefined;
    }
  }
  if (cur?.pos) {
    return { pos: cur.pos, yaw: Number.isFinite(cur.look?.[0]) ? cur.look[0] : 0 };
  }
  return null;
}

export function attachChordArc(app: App, opts: AttachChordArcOptions = {}): ChordArcController {
  const safeOpts: AttachChordArcOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const sender: ChordArcSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createChordArcSender(safeOpts.renderPort) : null);

  let stopped = false;
  let visible = true;
  let activeSpec: RingSpec | null = app?.spec ?? null;
  let activeKey: RingKey | null = activeSpec ? safeRingKey(activeSpec) : null;
  let reducedMotion = readReducedMotion(win);
  let chordDriveControlled = false;
  let lastOriginS = Number.NaN;
  let lastOriginU = Number.NaN;

  const isDocHidden = (): boolean => {
    try {
      return Boolean(doc?.hidden);
    } catch {
      return false;
    }
  };

  const sendPayload = (payload: ChordArcRenderPayload | null): void => {
    if (stopped || !sender || !activeKey) return;
    try {
      if (!payload) {
        sender.clear(activeKey);
        return;
      }
      sender.send(activeKey, payload, { active: visible, reducedMotion });
    } catch {
      // Isolate sender failures.
    }
  };

  const refreshScenic = (): void => {
    if (stopped || chordDriveControlled || !activeSpec) return;
    const pose = readPoseFromApp(app);
    if (!pose) return;
    const { pos, yaw } = pose;
    // Avoid spamming redundant recomputes if the camera hasn't moved materially.
    if (
      Number.isFinite(lastOriginS) &&
      Math.abs(pos.s - lastOriginS) < 200 &&
      Math.abs(pos.u - lastOriginU) < 200
    ) {
      return;
    }
    lastOriginS = pos.s;
    lastOriginU = pos.u;
    sendPayload(buildScenicChordArc(activeSpec, pos, yaw));
  };

  const syncFromPlan = (
    plan: ChordHopPlan,
    planOpts?: { phase?: ChordArcPhase; progressNorm?: number },
  ): void => {
    if (stopped || !activeSpec) return;
    const pose = readPoseFromApp(app);
    const launchGroundPos = pose ? pose.pos : null;
    const safePlanOpts =
      planOpts && typeof planOpts === 'object' && !Array.isArray(planOpts) ? planOpts : {};
    sendPayload(
      planToChordArcPayload(activeSpec, plan, {
        ...(safePlanOpts.phase ? { phase: safePlanOpts.phase } : {}),
        ...(safePlanOpts.progressNorm !== undefined
          ? { progressNorm: safePlanOpts.progressNorm }
          : {}),
        launchGroundPos,
      }),
    );
  };

  // Sync live with `?flags=chord-drive` target locks / flight phases when both flags are enabled.
  const onChordDriveEvent = (ev: Event): void => {
    if (stopped || !activeSpec) return;
    const detail = (ev as CustomEvent<Partial<ChordDriveHudDetail>>)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const rec = detail as Record<string, unknown>;
    const active = ownProp<unknown>(rec, 'active');
    const detailVisible = ownProp<unknown>(rec, 'visible');
    const detailPhase = ownProp<unknown>(rec, 'phase');
    if (
      !active ||
      detailVisible === false ||
      detailPhase === 'locked' ||
      detailPhase === 'standby' ||
      detailPhase === 'abort'
    ) {
      if (chordDriveControlled) {
        chordDriveControlled = false;
        lastOriginS = Number.NaN;
        refreshScenic();
      }
      return;
    }

    const pose = readPoseFromApp(app);
    if (!pose) return;
    const origin = pose.pos;
    const rawDistM = ownProp<unknown>(rec, 'distanceM');
    const rawBearingDeg = ownProp<unknown>(rec, 'bearingDeg');
    const rawEtaS = ownProp<unknown>(rec, 'etaS');
    const distM = typeof rawDistM === 'number' && Number.isFinite(rawDistM) ? rawDistM : 0;
    const bearingRad =
      typeof rawBearingDeg === 'number' && Number.isFinite(rawBearingDeg)
        ? (rawBearingDeg * Math.PI) / 180
        : pose.yaw;
    if (distM < 1000) return;

    const maxAbsU = Math.max(0, activeSpec.widthM * 0.5 - RIM_MARGIN_M - 100);
    const targetU = Math.max(-maxAbsU, Math.min(maxAbsU, origin.u + Math.sin(bearingRad) * distM));
    const target: RingPos = { ts0: origin.ts0, s: origin.s, u: targetU, h: 150 };
    offsetPosSInPlace(
      origin,
      Math.cos(bearingRad) * distM,
      targetU,
      150,
      activeSpec.circumferenceM,
      target,
    );
    normalisePos(target, activeSpec.circumferenceM);

    const plan = planChordHop(activeSpec, origin, target);
    if (!plan.valid) return;

    chordDriveControlled = true;
    const phase: ChordArcPhase =
      detailPhase === 'climb'
        ? 'pulse-climb'
        : detailPhase === 'coast'
          ? 'ballistic-coast'
          : detailPhase === 'reentry'
            ? 'reentry-flare'
            : 'preview';
    const progressNorm =
      phase === 'ballistic-coast' &&
      typeof rawEtaS === 'number' &&
      Number.isFinite(rawEtaS) &&
      plan.flightTimeS > 0
        ? Math.max(0, Math.min(1, 1 - rawEtaS / plan.flightTimeS))
        : 0;
    syncFromPlan(plan, { phase, progressNorm });
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || !doc) return;
    if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code !== CHORD_ARC_TOGGLE_KEY) {
      return;
    }
    if (shouldIgnoreChordArcKeyEvent(e, doc)) return;
    e.preventDefault();
    visible = !visible;
    try {
      sender?.setActive(visible);
    } catch {
      // Isolate sender failures.
    }
  };

  const onVisibilityChange = (): void => {
    if (!stopped && !isDocHidden()) {
      refreshScenic();
    }
  };

  let unsubRing: (() => void) | undefined;
  try {
    unsubRing = app?.onRingChange?.((update: AppRingUpdate) => {
      if (stopped || !update?.spec) return;
      activeSpec = update.spec;
      activeKey = safeRingKey(activeSpec);
      chordDriveControlled = false;
      lastOriginS = Number.NaN;
      lastOriginU = Number.NaN;
      try {
        sender?.clear();
      } catch {
        // Isolate sender failures.
      }
      refreshScenic();
    });
  } catch {
    unsubRing = undefined;
  }

  let mediaQuery: MediaQueryList | undefined;
  try {
    mediaQuery = win?.matchMedia?.('(prefers-reduced-motion: reduce)');
  } catch {
    mediaQuery = undefined;
  }
  const onMotionChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    reducedMotion = Boolean(ev?.matches);
    try {
      sender?.setReducedMotion(reducedMotion);
    } catch {
      // Isolate sender failures.
    }
  };
  try {
    mediaQuery?.addEventListener?.('change', onMotionChange);
    doc?.addEventListener?.(CHORD_DRIVE_EVENT, onChordDriveEvent);
    doc?.addEventListener?.('visibilitychange', onVisibilityChange);
    win?.addEventListener?.('keydown', onKeyDown);
  } catch {
    // Isolate non-standard mocks.
  }

  const rawPollMs = safeOpts.pollMs;
  const pollMs =
    typeof rawPollMs === 'number' && Number.isFinite(rawPollMs)
      ? Math.max(100, Math.min(60_000, Math.floor(rawPollMs)))
      : CHORD_ARC_POLL_MS;
  const timer =
    typeof setInterval === 'function'
      ? setInterval(() => {
          if (!stopped && !isDocHidden()) refreshScenic();
        }, pollMs)
      : null;

  // Initial scenic projection once app boot settles.
  refreshScenic();

  return {
    get visible() {
      return visible;
    },
    setVisible(next: boolean) {
      if (stopped) return;
      visible = Boolean(next);
      try {
        sender?.setActive(visible);
      } catch {
        // Isolate sender failures.
      }
    },
    syncFromPlan,
    refresh() {
      if (stopped) return;
      lastOriginS = Number.NaN;
      lastOriginU = Number.NaN;
      refreshScenic();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== null) clearInterval(timer);
      for (const cleanup of [
        () => unsubRing?.(),
        () => mediaQuery?.removeEventListener?.('change', onMotionChange),
        () => doc?.removeEventListener?.(CHORD_DRIVE_EVENT, onChordDriveEvent),
        () => doc?.removeEventListener?.('visibilitychange', onVisibilityChange),
        () => win?.removeEventListener?.('keydown', onKeyDown),
        () => sender?.clear(activeKey ?? undefined),
        () => sender?.close(),
      ]) {
        try {
          cleanup();
        } catch {
          // Isolate teardown failures.
        }
      }
      unsubRing = undefined;
    },
  };
}
