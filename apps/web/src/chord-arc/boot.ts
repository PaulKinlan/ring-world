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

function safeRingKey(spec: RingSpec): RingKey | null {
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

/** Converts a validated `planChordHop()` trajectory into a renderable 3D `ChordArcRenderPayload`. */
export function planToChordArcPayload(
  spec: RingSpec,
  plan: ChordHopPlan,
  opts: {
    readonly phase?: ChordArcPhase;
    readonly progressNorm?: number;
    readonly launchGroundPos?: RingPos | null;
  } = {},
): ChordArcRenderPayload | null {
  if (!plan.valid || plan.samples.length < 2) return null;

  const airTopM = craftAirThicknessM(spec);
  const points: { pos: RingPos; tNorm: number; effectiveG: number }[] = [];

  // Optional ground/craft launch lead-in so the luminous ribbon rises directly from the player.
  if (
    opts.launchGroundPos &&
    Number.isFinite(opts.launchGroundPos.h) &&
    opts.launchGroundPos.h + 25 < plan.launchPos.h
  ) {
    points.push({
      pos: opts.launchGroundPos,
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
    progressNorm: opts.progressNorm ?? 0,
    phase: opts.phase ?? 'preview',
    intensity: opts.phase && opts.phase !== 'preview' ? 1.18 : 1.0,
  };
}

/**
 * Computes a deterministic scenic ballistic hop curving from `origin` along the ring arch so
 * `?flags=chord-arc` immediately showcases a 3D trajectory even when launched standalone.
 */
export function buildScenicChordArc(
  spec: RingSpec,
  origin: RingPos,
  yawRad = 0,
): ChordArcRenderPayload | null {
  if (!spec || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) return null;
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

export function shouldIgnoreChordArcKeyEvent(e: KeyboardEvent, doc: Document): boolean {
  if (e.repeat || e.isComposing) return true;
  if (isEditableKeyTarget(e.target)) return true;
  if (hasOpenModalDialog(doc)) return true;
  return false;
}

function readPoseFromApp(app: App): { pos: RingPos; yaw: number } | null {
  const cur = app.readCurrentView?.() ?? app.readLiveView?.();
  if (cur?.pos) {
    return { pos: cur.pos, yaw: cur.look?.[0] ?? 0 };
  }
  return null;
}

export function attachChordArc(app: App, opts: AttachChordArcOptions = {}): ChordArcController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const sender: ChordArcSender | null =
    opts.renderSender ?? (opts.renderPort ? createChordArcSender(opts.renderPort) : null);

  let stopped = false;
  let visible = true;
  let activeSpec: RingSpec | null = app.spec ?? null;
  let activeKey: RingKey | null = activeSpec ? safeRingKey(activeSpec) : null;
  let reducedMotion = readReducedMotion(win);
  let chordDriveControlled = false;
  let lastOriginS = Number.NaN;
  let lastOriginU = Number.NaN;

  const sendPayload = (payload: ChordArcRenderPayload | null): void => {
    if (stopped || !sender || !activeKey) return;
    if (!payload) {
      sender.clear(activeKey);
      return;
    }
    sender.send(activeKey, payload, { active: visible, reducedMotion });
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
    sendPayload(
      planToChordArcPayload(activeSpec, plan, {
        ...(planOpts?.phase ? { phase: planOpts.phase } : {}),
        ...(planOpts?.progressNorm !== undefined ? { progressNorm: planOpts.progressNorm } : {}),
        launchGroundPos,
      }),
    );
  };

  // Sync live with `?flags=chord-drive` target locks / flight phases when both flags are enabled.
  const onChordDriveEvent = (ev: Event): void => {
    if (stopped || !activeSpec) return;
    const detail = (ev as CustomEvent<Partial<ChordDriveHudDetail>>).detail;
    if (!detail || typeof detail !== 'object') return;
    if (
      !detail.active ||
      detail.visible === false ||
      detail.phase === 'locked' ||
      detail.phase === 'standby' ||
      detail.phase === 'abort'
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
    const distM = Number.isFinite(detail.distanceM) ? (detail.distanceM ?? 0) : 0;
    const bearingRad = Number.isFinite(detail.bearingDeg)
      ? ((detail.bearingDeg ?? 0) * Math.PI) / 180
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
      detail.phase === 'climb'
        ? 'pulse-climb'
        : detail.phase === 'coast'
          ? 'ballistic-coast'
          : detail.phase === 'reentry'
            ? 'reentry-flare'
            : 'preview';
    const progressNorm =
      phase === 'ballistic-coast' && Number.isFinite(detail.etaS) && plan.flightTimeS > 0
        ? Math.max(0, Math.min(1, 1 - (detail.etaS ?? 0) / plan.flightTimeS))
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
    sender?.setActive(visible);
  };

  const unsubRing = app.onRingChange?.((update: AppRingUpdate) => {
    if (stopped) return;
    activeSpec = update.spec;
    activeKey = safeRingKey(activeSpec);
    chordDriveControlled = false;
    lastOriginS = Number.NaN;
    lastOriginU = Number.NaN;
    sender?.clear();
    refreshScenic();
  });

  const mediaQuery = win?.matchMedia?.('(prefers-reduced-motion: reduce)');
  const onMotionChange = (ev: MediaQueryListEvent): void => {
    reducedMotion = Boolean(ev.matches);
    sender?.setReducedMotion(reducedMotion);
  };
  mediaQuery?.addEventListener?.('change', onMotionChange);
  doc?.addEventListener(CHORD_DRIVE_EVENT, onChordDriveEvent);
  win?.addEventListener('keydown', onKeyDown);

  const pollMs = Math.max(100, opts.pollMs ?? CHORD_ARC_POLL_MS);
  const timer =
    typeof setInterval === 'function' ? setInterval(() => refreshScenic(), pollMs) : null;

  // Initial scenic projection once app boot settles.
  refreshScenic();

  return {
    get visible() {
      return visible;
    },
    setVisible(next: boolean) {
      visible = Boolean(next);
      sender?.setActive(visible);
    },
    syncFromPlan,
    refresh() {
      lastOriginS = Number.NaN;
      lastOriginU = Number.NaN;
      refreshScenic();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== null) clearInterval(timer);
      unsubRing?.();
      mediaQuery?.removeEventListener?.('change', onMotionChange);
      doc?.removeEventListener(CHORD_DRIVE_EVENT, onChordDriveEvent);
      win?.removeEventListener('keydown', onKeyDown);
      sender?.clear(activeKey ?? undefined);
      sender?.close();
    },
  };
}
