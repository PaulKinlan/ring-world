// Stick readings to flight actions (task input-flight-stick, design 47). Pure and
// allocation-free when given an `out`, so it can run every frame.
import type { StickAxis, StickProfile, StickSnapshot, StickThrottle } from './profile.ts';

/** What the stick is asking for this frame. */
export interface StickActions {
  /** -1 (left) .. 1 (right). 0 inside the dead zone. */
  roll: number;
  /** -1 (nose down, stick pushed forward) .. 1 (nose up, stick pulled back). */
  pitch: number;
  /** -1 (left) .. 1 (right), from the twist grip or rudder. */
  yaw: number;
  /** 0 (lever fully back) .. 1 (fully forward). Stays where the lever is. */
  throttle: number;
  /** False when the device has no throttle (or it is not reporting): ignore `throttle`. */
  hasThrottle: boolean;
  boost: boolean;
  ascend: boolean;
  descend: boolean;
  /** The hat switch: -1 left, 1 right. */
  hatX: number;
  /** The hat switch: -1 down (towards the player), 1 up (away). */
  hatY: number;
}

export function emptyStickActions(): StickActions {
  return {
    roll: 0,
    pitch: 0,
    yaw: 0,
    throttle: 0,
    hasThrottle: false,
    boost: false,
    ascend: false,
    descend: false,
    hatX: 0,
    hatY: 0,
  };
}

function clear(out: StickActions): StickActions {
  out.roll = 0;
  out.pitch = 0;
  out.yaw = 0;
  out.throttle = 0;
  out.hasThrottle = false;
  out.boost = false;
  out.ascend = false;
  out.descend = false;
  out.hatX = 0;
  out.hatY = 0;
  return out;
}

const readAxis = (axes: ArrayLike<number> | undefined, i: number): number => {
  const v = axes?.[i];
  return typeof v === 'number' && Number.isFinite(v) ? v : Number.NaN;
};

/** A sprung axis: dead zone around the centre, rescaled so full travel is still 1, then the curve. */
export function shapeStickAxis(value: number, map: StickAxis): number {
  if (!Number.isFinite(value)) return 0;
  const dz = map.deadZone >= 0 && map.deadZone < 1 ? map.deadZone : 0;
  const m = Math.min(1, Math.abs(value));
  if (m <= dz) return 0;
  const t = (m - dz) / (1 - dz);
  const shaped = map.curve > 0 && map.curve !== 1 ? t ** map.curve : t;
  const signed = value < 0 ? -shaped : shaped;
  return map.invert ? -signed : signed;
}

/** The throttle lever as 0..1: absolute, no centre, a little slack at each end. */
export function shapeThrottle(value: number, map: StickThrottle): number {
  if (!Number.isFinite(value)) return 0;
  // Most levers read -1 fully forward.
  const raw = (1 - Math.min(1, Math.max(-1, value))) / 2;
  const t = map.invert ? 1 - raw : raw;
  const ez = map.endZone >= 0 && map.endZone < 0.5 ? map.endZone : 0;
  if (t <= ez) return 0;
  if (t >= 1 - ez) return 1;
  return (t - ez) / (1 - 2 * ez);
}

function anyPressed(
  buttons: StickSnapshot['buttons'] | undefined,
  list: readonly number[],
): boolean {
  if (!buttons) return false;
  for (let i = 0; i < list.length; i++) {
    const b = buttons[list[i] as number];
    if (b && (b.pressed === true || (typeof b.value === 'number' && b.value > 0.5))) return true;
  }
  return false;
}

/**
 * Chrome reports a hat switch as one axis: eight positions from -1 (up) clockwise in
 * steps of 2/7, and a value above 1 (about 1.29) when it is centred.
 */
export function readHat(value: number, out: { hatX: number; hatY: number }): void {
  out.hatX = 0;
  out.hatY = 0;
  if (!Number.isFinite(value) || value > 1.05 || value < -1.05) return;
  const pos = Math.round((value + 1) * 3.5) & 7; // 0 up, 2 right, 4 down, 6 left
  if (pos >= 1 && pos <= 3) out.hatX = 1;
  else if (pos >= 5) out.hatX = -1;
  if (pos === 7 || pos <= 1) out.hatY = 1;
  else if (pos >= 3 && pos <= 5) out.hatY = -1;
}

/**
 * Maps one device's current readings to flight actions through its profile. Missing or
 * non-finite axes read as centred (and as "no throttle"), never as NaN. Hat up and down
 * also count as ascend and descend. Writes into `out` when given.
 */
export function stickToActions(
  gamepad: StickSnapshot | null | undefined,
  profile: StickProfile,
  out: StickActions = emptyStickActions(),
): StickActions {
  clear(out);
  if (!gamepad || !profile) return out;
  let axes: ArrayLike<number> | undefined;
  let buttons: StickSnapshot['buttons'] | undefined;
  try {
    if (gamepad.connected === false) return out;
    axes = gamepad.axes;
    buttons = gamepad.buttons;
  } catch {
    return out;
  }
  if (profile.roll) out.roll = shapeStickAxis(readAxis(axes, profile.roll.axis), profile.roll);
  if (profile.pitch) out.pitch = shapeStickAxis(readAxis(axes, profile.pitch.axis), profile.pitch);
  if (profile.yaw) out.yaw = shapeStickAxis(readAxis(axes, profile.yaw.axis), profile.yaw);
  if (profile.throttle) {
    const raw = readAxis(axes, profile.throttle.axis);
    if (Number.isFinite(raw)) {
      out.throttle = shapeThrottle(raw, profile.throttle);
      out.hasThrottle = true;
    }
  }
  if (profile.hatAxis !== null) readHat(readAxis(axes, profile.hatAxis), out);
  out.boost = anyPressed(buttons, profile.boost);
  out.ascend = anyPressed(buttons, profile.ascend) || out.hatY > 0;
  out.descend = anyPressed(buttons, profile.descend) || out.hatY < 0;
  return out;
}

const clamp1 = (v: number): number => Math.min(1, Math.max(-1, v));

/**
 * Adds a second device's actions into `into`: a separate stick and throttle fly as one.
 * Sprung axes add (clamped), the throttle is the furthest-forward lever, buttons are "or".
 */
export function mergeStickActions(into: StickActions, more: Readonly<StickActions>): StickActions {
  into.roll = clamp1(into.roll + more.roll);
  into.pitch = clamp1(into.pitch + more.pitch);
  into.yaw = clamp1(into.yaw + more.yaw);
  if (more.hasThrottle) {
    into.throttle = into.hasThrottle ? Math.max(into.throttle, more.throttle) : more.throttle;
    into.hasThrottle = true;
  }
  into.boost ||= more.boost;
  into.ascend ||= more.ascend;
  into.descend ||= more.descend;
  if (into.hatX === 0) into.hatX = more.hatX;
  if (into.hatY === 0) into.hatY = more.hatY;
  return into;
}
