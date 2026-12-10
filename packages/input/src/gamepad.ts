// Gamepad helpers (design 26: standard mapping, dead zones, response curves).
// The Gamepad API is a page API and has no events for changes, so the main thread polls it
// once per frame (capture.ts). These helpers are pure so they can be tested in Node.

/** Codes for gamepad buttons in bindings: 'Pad0'..'Pad31', standard-mapping indexes. */
export const PAD_CODES: readonly string[] = Array.from({ length: 32 }, (_, i) => `Pad${i}`);

/** Standard mapping button indexes, for readable bindings. */
export const PAD = {
  a: 0,
  b: 1,
  x: 2,
  y: 3,
  lb: 4,
  rb: 5,
  lt: 6,
  rt: 7,
  back: 8,
  start: 9,
  leftStick: 10,
  rightStick: 11,
  up: 12,
  down: 13,
  left: 14,
  right: 15,
  home: 16,
} as const;

export function padCode(button: number): string {
  if (typeof button !== 'number' || !Number.isSafeInteger(button) || button < 0) return '';
  return PAD_CODES[button] ?? `Pad${button}`;
}

export interface GamepadOptions {
  /** Poll on requestAnimationFrame while a pad is connected. Default true. */
  autoPoll?: boolean;
  /** Radial dead zone, 0..1. Default 0.15. */
  deadZone?: number;
  /** Right stick at full tilt turns the view this many mouse pixels per second. Default 1200. */
  lookSpeed?: number;
  /** Look response exponent: 1 linear, 2 gives fine aim near the centre. Default 2. */
  lookCurve?: number;
  /** Toggle latched sprint on L3 (`PAD.leftStick`) click instead of requiring continuous hold. Default true. */
  sprintToggle?: boolean;
  /** Analog activation threshold (`0..1`) for L2/R2 triggers (`PAD.lt`/`PAD.rt`). Default 0.35. */
  triggerThreshold?: number;
  /** Source of pads; tests and tools replace it. Default navigator.getGamepads. */
  getGamepads?: () => ArrayLike<Gamepad | null>;
}

/**
 * Radial dead zone with rescaling, then a response curve on the magnitude. Writes into
 * `out` (no allocation). Inside the dead zone gives 0; full tilt gives magnitude 1.
 */
export function shapeStick(
  x: number,
  y: number,
  deadZone: number,
  exponent: number,
  out: { x: number; y: number },
): void {
  if (!out || typeof out !== 'object') return;
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(deadZone) ||
    !Number.isFinite(exponent) ||
    deadZone >= 1 ||
    exponent <= 0
  ) {
    out.x = 0;
    out.y = 0;
    return;
  }
  const dz = Math.max(0, deadZone);
  const m = Math.hypot(x, y);
  if (m <= dz || m === 0 || !Number.isFinite(m)) {
    out.x = 0;
    out.y = 0;
    return;
  }
  const t = Math.min(1, (m - dz) / (1 - dz));
  const mag = exponent === 1 ? t : t ** exponent;
  if (!Number.isFinite(mag) || mag <= 0) {
    out.x = 0;
    out.y = 0;
    return;
  }
  // Divide by `m` first so the unit vector stays in [-1, 1] and subnormal magnitudes
  // with `exponent < 1` never overflow `mag / m` to Infinity (which would yield 0 * Inf = NaN).
  const ox = (x / m) * mag;
  const oy = (y / m) * mag;
  out.x = ox === 0 ? 0 : ox;
  out.y = oy === 0 ? 0 : oy;
}
