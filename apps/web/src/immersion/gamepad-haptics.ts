// Feature-detected Gamepad `dual-rumble` haptic feedback controller (#4800).
// Delivers subtle tactile pulses on craft boost, landing touchdown, thermal updrafts, and terrain
// digging while strictly honoring Reduced Motion (`prefers-reduced-motion`, `arcward.a11y.v1`,
// `data-aw-reduced-motion`) and live Options toggles (`arcward.options.v1`, Options Drawer).
import { obs } from '@arcward/obs';
import type { UiCraftState } from '@arcward/ui';
import type { App } from '../app.ts';
import { subscribeCraftTelemetry } from '../craft/bridge.ts';
import { subscribeHapticsPreference } from './preferences.ts';

export type HapticCueKind = 'craft-boost' | 'landing-touchdown' | 'thermal-updraft' | 'terrain-dig';

export interface DualRumbleEffectParams {
  readonly startDelay: number;
  readonly duration: number;
  readonly strongMagnitude: number;
  readonly weakMagnitude: number;
}

export interface HapticActuatorLike {
  readonly effects?: readonly string[];
  readonly type?: string;
  playEffect?(type: string, params: DualRumbleEffectParams): Promise<unknown> | unknown;
  reset?(): Promise<unknown> | unknown;
}

export interface HapticGamepadLike {
  readonly connected?: boolean;
  readonly vibrationActuator?: HapticActuatorLike | null;
}

export interface GamepadHapticsNavigatorLike {
  getGamepads?(): ArrayLike<HapticGamepadLike | null> | null;
}

export interface AttachGamepadHapticsOptions {
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly nav?: GamepadHapticsNavigatorLike | null;
  readonly storage?: Pick<Storage, 'getItem'> | null;
  readonly now?: () => number;
  readonly getGamepads?: () => ArrayLike<HapticGamepadLike | null> | null;
  readonly subscribeCraft?: (app: App, fn: (craft: UiCraftState) => void) => () => void;
}

export interface GamepadHapticsController {
  isSupported(): boolean;
  isEnabled(): boolean;
  triggerCue(cue: HapticCueKind, value?: number): boolean;
  reset(): void;
  stop(): void;
}

const RING_THERMALS_EVENT = 'arcward:ring-thermals';
const DIGGING_STATE_EVENT = 'arcward:digging-state';
const DUAL_RUMBLE_EFFECT = 'dual-rumble';
const THERMAL_ENTRY_THRESHOLD_MPS = 0.35;
const THERMAL_EXIT_THRESHOLD_MPS = 0.2;
const THERMAL_ENTRY_MIN_GAP_MS = 400;

export const HAPTIC_CUE_COOLDOWNS_MS: Readonly<Record<HapticCueKind, number>> = Object.freeze({
  'craft-boost': 450,
  'landing-touchdown': 500,
  'thermal-updraft': 1800,
  'terrain-dig': 140,
});

function round3(n: number): number {
  const r = Math.round(n * 1000) / 1000;
  return r === 0 ? 0 : r;
}

function clamp01(n: number, fallback: number): number {
  if (!Number.isFinite(n)) return fallback;
  return round3(Math.max(0, Math.min(1, n)));
}

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return Boolean(raw) && typeof raw === 'object' && !Array.isArray(raw);
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function silenceRejectedPromise(result: unknown): void {
  if (isThenable(result)) {
    Promise.resolve(result).catch(() => {});
  }
}

/** Builds subtle, intensity-bounded `dual-rumble` parameters for a tactile cue. */
export function buildHapticEffectParams(
  cue: HapticCueKind,
  signal?: number,
): DualRumbleEffectParams {
  switch (cue) {
    case 'craft-boost':
      return {
        startDelay: 0,
        duration: 150,
        strongMagnitude: 0.34,
        weakMagnitude: 0.22,
      };
    case 'landing-touchdown': {
      const impact =
        signal !== undefined && Number.isFinite(signal)
          ? Math.max(0.15, Math.min(1, Math.abs(signal) / 28))
          : 0.5;
      return {
        startDelay: 0,
        duration: 180,
        strongMagnitude: clamp01(0.2 + impact * 0.3, 0.35),
        weakMagnitude: clamp01(0.08 + impact * 0.14, 0.15),
      };
    }
    case 'thermal-updraft': {
      const lift =
        signal !== undefined && Number.isFinite(signal)
          ? Math.max(0.2, Math.min(1, (signal - THERMAL_ENTRY_THRESHOLD_MPS) / 4.5 + 0.2))
          : 0.45;
      return {
        startDelay: 0,
        duration: 160,
        strongMagnitude: clamp01(0.05 + lift * 0.09, 0.09),
        weakMagnitude: clamp01(0.16 + lift * 0.2, 0.25),
      };
    }
    case 'terrain-dig':
      return {
        startDelay: 0,
        duration: 95,
        strongMagnitude: 0.3,
        weakMagnitude: 0.42,
      };
  }
}

/** True when a connected Gamepad's actuator exposes `dual-rumble`. */
export function supportsDualRumbleActuator(
  actuator: HapticActuatorLike | null | undefined,
): actuator is HapticActuatorLike {
  if (!actuator || typeof actuator !== 'object') return false;
  if (typeof actuator.playEffect !== 'function') return false;
  if (Array.isArray(actuator.effects) && !actuator.effects.includes(DUAL_RUMBLE_EFFECT)) {
    return false;
  }
  return true;
}

function readSafeGamepads(
  getter: () => ArrayLike<HapticGamepadLike | null> | null,
): HapticGamepadLike[] {
  let raw: ArrayLike<HapticGamepadLike | null> | null = null;
  try {
    raw = getter();
  } catch {
    return [];
  }
  if (!raw || typeof raw.length !== 'number') return [];
  const pads: HapticGamepadLike[] = [];
  const len = Math.max(0, Math.min(16, Math.trunc(raw.length)));
  for (let i = 0; i < len; i += 1) {
    try {
      const p = raw[i];
      if (p && typeof p === 'object' && p.connected !== false) {
        pads.push(p);
      }
    } catch {
      // Ignore torn-down Gamepad proxy slots.
    }
  }
  return pads;
}

/** True when at least one connected gamepad exposes `dual-rumble`. */
export function hasDualRumbleGamepad(
  nav: GamepadHapticsNavigatorLike | null | undefined = typeof navigator !== 'undefined'
    ? (navigator as unknown as GamepadHapticsNavigatorLike)
    : null,
): boolean {
  if (!nav || typeof nav.getGamepads !== 'function') return false;
  const pads = readSafeGamepads(() => nav.getGamepads?.() ?? null);
  return pads.some((pad) => supportsDualRumbleActuator(pad.vibrationActuator));
}

/**
 * Connects connected gamepads (`dual-rumble`) to Arcward craft boost/touchdown, thermal updrafts,
 * and terrain digging while honoring Reduced Motion and Options preferences.
 */
export function attachGamepadHaptics(
  app: App,
  opts: AttachGamepadHapticsOptions = {},
): GamepadHapticsController {
  const safeOpts: AttachGamepadHapticsOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc =
    safeOpts.doc === undefined ? (typeof document !== 'undefined' ? document : null) : safeOpts.doc;
  const win =
    safeOpts.win === undefined ? (typeof window !== 'undefined' ? window : null) : safeOpts.win;
  const nav: GamepadHapticsNavigatorLike | null =
    safeOpts.nav === undefined
      ? typeof navigator !== 'undefined'
        ? (navigator as unknown as GamepadHapticsNavigatorLike)
        : null
      : safeOpts.nav;
  const nowFn = typeof safeOpts.now === 'function' ? safeOpts.now : () => performance.now();
  const getPads =
    typeof safeOpts.getGamepads === 'function'
      ? safeOpts.getGamepads
      : () => (typeof nav?.getGamepads === 'function' ? nav.getGamepads() : null);
  const subCraft =
    typeof safeOpts.subscribeCraft === 'function'
      ? safeOpts.subscribeCraft
      : subscribeCraftTelemetry;

  let stopped = false;
  const lastCueAtMs: Record<HapticCueKind, number> = {
    'craft-boost': Number.NEGATIVE_INFINITY,
    'landing-touchdown': Number.NEGATIVE_INFINITY,
    'thermal-updraft': Number.NEGATIVE_INFINITY,
    'terrain-dig': Number.NEGATIVE_INFINITY,
  };

  let hasCraftSample = false;
  let prevBoostActive = false;
  let prevGrounded = true;
  let prevMounted = false;
  let inThermalUpdraft = false;
  let lastDigEditCount: number | null = null;

  const resetAllActuators = (): void => {
    const pads = readSafeGamepads(getPads);
    for (const pad of pads) {
      const actuator = pad.vibrationActuator;
      if (!actuator || typeof actuator.reset !== 'function') continue;
      try {
        silenceRejectedPromise(actuator.reset());
      } catch {
        // Ignore disconnected/restricted actuator reset errors.
      }
    }
  };

  const prefSub = subscribeHapticsPreference(
    (next) => {
      if (!stopped && !next.enabled) {
        resetAllActuators();
      }
    },
    { doc, win, storage: safeOpts.storage },
  );

  const resetEventTracking = (): void => {
    hasCraftSample = false;
    prevBoostActive = false;
    prevGrounded = true;
    prevMounted = false;
    inThermalUpdraft = false;
    lastDigEditCount = null;
  };

  const triggerCue = (
    cue: HapticCueKind,
    signal?: number,
    minCooldownOverrideMs?: number,
  ): boolean => {
    if (stopped || !prefSub.isEnabled()) return false;
    if (doc?.visibilityState === 'hidden') return false;

    const nowMs = nowFn();
    const cooldown =
      minCooldownOverrideMs !== undefined ? minCooldownOverrideMs : HAPTIC_CUE_COOLDOWNS_MS[cue];
    if (nowMs - lastCueAtMs[cue] < cooldown) return false;

    const pads = readSafeGamepads(getPads);
    if (pads.length === 0) return false;

    const params = buildHapticEffectParams(cue, signal);
    let fired = false;
    for (const pad of pads) {
      const actuator = pad.vibrationActuator;
      if (!supportsDualRumbleActuator(actuator)) continue;
      try {
        silenceRejectedPromise(actuator.playEffect?.(DUAL_RUMBLE_EFFECT, params));
        fired = true;
      } catch {
        // Ignore single-pad errors so sibling pads still work.
      }
    }
    if (fired) {
      lastCueAtMs[cue] = nowMs;
      try {
        obs.count('input.haptics.cue', 1);
      } catch {
        // Isolate obs hub issues from input loop.
      }
    }
    return fired;
  };

  const unsubCraft = subCraft(app, (telemetry) => {
    if (stopped || !isPlainRecord(telemetry)) return;
    const mounted = Boolean(telemetry.mounted);
    const boostActive = Boolean(telemetry.boostActive);
    const grounded = Boolean(telemetry.grounded);

    if (!hasCraftSample) {
      hasCraftSample = true;
      prevMounted = mounted;
      prevBoostActive = boostActive;
      prevGrounded = grounded;
      return;
    }

    if (mounted && boostActive && !prevBoostActive) {
      triggerCue('craft-boost');
    }
    if (!prevGrounded && grounded && (mounted || prevMounted)) {
      triggerCue('landing-touchdown', telemetry.velH);
    }

    prevMounted = mounted;
    prevBoostActive = boostActive;
    prevGrounded = grounded;
  });

  const onThermals = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<unknown> | undefined)?.detail;
    if (!isPlainRecord(detail)) return;
    const active = own(detail, 'active');
    const liftMps = own(detail, 'liftMps');
    if (active === false || typeof liftMps !== 'number' || !Number.isFinite(liftMps)) {
      inThermalUpdraft = false;
      return;
    }
    if (liftMps < THERMAL_EXIT_THRESHOLD_MPS) {
      inThermalUpdraft = false;
      return;
    }
    if (liftMps >= THERMAL_ENTRY_THRESHOLD_MPS) {
      if (!inThermalUpdraft) {
        inThermalUpdraft = true;
        triggerCue('thermal-updraft', liftMps, THERMAL_ENTRY_MIN_GAP_MS);
      } else {
        triggerCue('thermal-updraft', liftMps);
      }
    }
  };

  const onDigging = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<unknown> | undefined)?.detail;
    if (!isPlainRecord(detail)) return;
    const editCount = own(detail, 'editCount');
    if (typeof editCount !== 'number' || !Number.isFinite(editCount) || editCount < 0) return;
    const count = Math.trunc(editCount);
    if (lastDigEditCount === null) {
      lastDigEditCount = count;
      return;
    }
    if (count > lastDigEditCount) {
      lastDigEditCount = count;
      triggerCue('terrain-dig');
      return;
    }
    if (count < lastDigEditCount) {
      lastDigEditCount = count;
    }
  };

  const onVisibilityChange = (): void => {
    if (!stopped && doc?.visibilityState === 'hidden') {
      resetAllActuators();
    }
  };

  let offRing: (() => void) | undefined;
  if (typeof app?.onRingChange === 'function') {
    try {
      offRing = app.onRingChange(() => {
        if (!stopped) resetEventTracking();
      });
    } catch {
      offRing = undefined;
    }
  }

  const removers: Array<() => void> = [];
  const listen = (
    target:
      | {
          addEventListener?: (type: string, fn: EventListener) => void;
          removeEventListener?: (type: string, fn: EventListener) => void;
        }
      | null
      | undefined,
    type: string,
    fn: EventListener,
  ): void => {
    if (!target || typeof target.addEventListener !== 'function') return;
    try {
      target.addEventListener(type, fn);
      removers.push(() => {
        try {
          target.removeEventListener?.(type, fn);
        } catch {
          // Ignore teardown errors on mocked targets.
        }
      });
    } catch {
      // Ignore attach errors on stub docs.
    }
  };

  listen(doc, RING_THERMALS_EVENT, onThermals);
  listen(doc, DIGGING_STATE_EVENT, onDigging);
  listen(doc, 'visibilitychange', onVisibilityChange);

  return {
    isSupported: () =>
      readSafeGamepads(getPads).some((p) => supportsDualRumbleActuator(p.vibrationActuator)),
    isEnabled: () => !stopped && prefSub.isEnabled(),
    triggerCue: (cue, signal) => triggerCue(cue, signal),
    reset: () => {
      if (!stopped) resetAllActuators();
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      resetAllActuators();
      for (const off of removers.splice(0).reverse()) {
        off();
      }
      try {
        unsubCraft();
      } catch {
        // Ignore craft bridge unsubscribe errors.
      }
      try {
        offRing?.();
      } catch {
        // Ignore ring listener teardown errors.
      }
      prefSub.stop();
    },
  };
}
