// Device orientation as a look source (task input-device-orientation, design 43).
// Listens to `deviceorientation` on the main thread (the only place the events exist) and
// reports look movement in the same units every other look source uses: pixels of
// `lookAccum`, right and down positive (`LOOK_RAD_PER_PX` radians each). So the sim sees one
// more source of look movement and nothing else changes, and a drag adds on top.
//
// Heading is relative: only the change since `start()` is reported, so the view does not
// jump when the player taps, and an unreliable compass shows as a slow turn at worst.
// Pitch ends up absolute (hold the phone level, see the horizon): the difference at
// `start()` is eased away over `pitchSettleMs` instead of applied at once.
import { LOOK_PITCH_LIMIT_RAD, LOOK_RAD_PER_PX } from '@arcward/core';
import {
  type Attitude,
  orientationToQuat,
  type Quat,
  quatApproach,
  quatAttitude,
  wrapPi,
} from './quat.ts';

/** Smoothing time constant while the phone is held still, ms: takes out hand shake. */
export const ORIENTATION_SMOOTH_STILL_MS = 80;
/** Smoothing time constant while the phone is turning, ms: the lag that can be felt. */
export const ORIENTATION_SMOOTH_MOVING_MS = 15;
/** Turn rate, degrees per second, at and above which the moving time constant applies. */
export const ORIENTATION_MOVING_DEG_PER_S = 40;
/** Time constant, ms, of the turn-rate estimate that picks between the two above. */
export const ORIENTATION_RATE_SMOOTH_MS = 50;
/** Time constant, ms, for easing the pitch difference at `start()` away. */
export const ORIENTATION_PITCH_SETTLE_MS = 300;

/** The parts of a `deviceorientation` event the source reads. */
export interface OrientationReading {
  readonly alpha?: number | null;
  readonly beta?: number | null;
  readonly gamma?: number | null;
  readonly timeStamp?: number;
}

/** Something that fires `deviceorientation`: the window. */
export interface OrientationTarget {
  addEventListener(type: 'deviceorientation', listener: (e: OrientationReading) => void): void;
  removeEventListener(type: 'deviceorientation', listener: (e: OrientationReading) => void): void;
}

export interface OrientationSmoothing {
  /** Time constant while still, ms. Default `ORIENTATION_SMOOTH_STILL_MS`. */
  stillMs?: number;
  /** Time constant while turning, ms. Default `ORIENTATION_SMOOTH_MOVING_MS`. */
  movingMs?: number;
  /** Turn rate where `movingMs` is reached, degrees per second. Default 40. */
  movingDegPerS?: number;
}

export interface OrientationLookOptions {
  /** Where `deviceorientation` events arrive: the window. */
  target: OrientationTarget;
  /**
   * Look movement in `lookAccum` pixels: `dx` > 0 turns right, `dy` > 0 looks down.
   * Pass it to `InputHandle.addLook`.
   */
  onLook: (dx: number, dy: number, timeMs: number) => void;
  /** `screen.orientation.angle` in degrees. Default: reads it from the global `screen`. */
  screenAngle?: () => number;
  /** Radians of look per pixel. Default `LOOK_RAD_PER_PX`, which the sim and render use. */
  radPerPx?: number;
  /** The sim's pitch limit, radians. Default `LOOK_PITCH_LIMIT_RAD`. */
  pitchLimit?: number;
  /** Smoothing, or false for none (tests, the workbench's raw view). */
  smoothing?: OrientationSmoothing | false;
  /** Time constant for easing the starting pitch difference away, ms. 0: at once. */
  pitchSettleMs?: number;
  /** Clock for events without a usable `timeStamp`. Default `performance.now`. */
  now?: () => number;
}

export interface OrientationLook {
  /**
   * Begins following the phone. `currentYaw` and `currentPitch` are the camera's look in
   * radians right now (yaw grows turning right, pitch up). Nothing moves until the phone
   * does; then the yaw follows the phone's turn from here and the pitch settles onto the
   * phone's own tilt. Without `currentPitch` the pitch is relative too.
   */
  start(currentYaw?: number, currentPitch?: number): void;
  /**
   * Makes the way the phone points now the heading the view had at `start()`, and drops
   * any pitch offset: undoes drift and anything a drag added. Pass the camera's current
   * look when it is known; without it only the phone's own turn since `start()` is undone.
   */
  recentre(currentYaw?: number, currentPitch?: number): void;
  /** Stops listening. `start()` may be called again. */
  stop(): void;
  /** True between `start()` and `stop()`. */
  readonly active: boolean;
  /** The smoothed attitude last read (heading and pitch, radians), or null before any. */
  attitude(): Readonly<Attitude> | null;
}

function defaultScreenAngle(): number {
  try {
    const scr = (globalThis as { screen?: { orientation?: { angle?: unknown } } }).screen;
    const a = scr?.orientation?.angle;
    if (typeof a === 'number' && Number.isFinite(a)) return a;
    // Safari before 16.4 has only the old `window.orientation` (90 and -90 swapped sense).
    const legacy = (globalThis as { orientation?: unknown }).orientation;
    if (typeof legacy === 'number' && Number.isFinite(legacy)) return (360 - legacy) % 360;
  } catch {
    // Restricted contexts: portrait.
  }
  return 0;
}

/** A gap this long (page hidden, sensor asleep) is not smoothed across: catch up at once. */
const RATE_RESET_MS = 500;
/** Look changes below this many radians are rounding, not movement. */
const EPSILON_RAD = 1e-9;

const positiveOr = (v: number | undefined, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;

/** True when a `deviceorientation` event carries a real reading (not desktop's nulls). */
export function isOrientationReading(e: OrientationReading | null | undefined): boolean {
  return (
    !!e &&
    typeof e.alpha === 'number' &&
    typeof e.beta === 'number' &&
    typeof e.gamma === 'number' &&
    Number.isFinite(e.alpha) &&
    Number.isFinite(e.beta) &&
    Number.isFinite(e.gamma)
  );
}

/**
 * Calls `onAvailable` once, when the first real orientation reading arrives. Desktop
 * browsers send no event or one event of nulls, so there it never fires. Returns a
 * function that stops waiting.
 */
export function watchOrientationAvailable(
  target: OrientationTarget,
  onAvailable: () => void,
): () => void {
  let done = false;
  const off = (): void => {
    if (done) return;
    done = true;
    try {
      target.removeEventListener('deviceorientation', listener);
    } catch {
      // Nothing more to do.
    }
  };
  const listener = (e: OrientationReading): void => {
    if (done || !isOrientationReading(e)) return;
    off();
    onAvailable();
  };
  try {
    target.addEventListener('deviceorientation', listener);
  } catch {
    done = true;
  }
  return off;
}

export function createOrientationLook(opts: OrientationLookOptions): OrientationLook {
  if (!opts || typeof opts !== 'object' || typeof opts.onLook !== 'function') {
    throw new TypeError('createOrientationLook: onLook must be a function');
  }
  const target = opts.target;
  if (!target || typeof target.addEventListener !== 'function') {
    throw new TypeError('createOrientationLook: target must fire deviceorientation events');
  }
  const onLook = opts.onLook;
  const screenAngle =
    typeof opts.screenAngle === 'function' ? opts.screenAngle : defaultScreenAngle;
  const radPerPx = positiveOr(opts.radPerPx, LOOK_RAD_PER_PX);
  const pitchLimit = Math.min(Math.PI / 2, positiveOr(opts.pitchLimit, LOOK_PITCH_LIMIT_RAD));
  const smooth = opts.smoothing === false ? null : (opts.smoothing ?? {});
  const stillMs = positiveOr(smooth?.stillMs, ORIENTATION_SMOOTH_STILL_MS);
  const movingMs = Math.min(stillMs, positiveOr(smooth?.movingMs, ORIENTATION_SMOOTH_MOVING_MS));
  const movingRadPerMs =
    (positiveOr(smooth?.movingDegPerS, ORIENTATION_MOVING_DEG_PER_S) * Math.PI) / 180 / 1000;
  const pitchSettleMs =
    typeof opts.pitchSettleMs === 'number' && Number.isFinite(opts.pitchSettleMs)
      ? Math.max(0, opts.pitchSettleMs)
      : ORIENTATION_PITCH_SETTLE_MS;
  const now =
    typeof opts.now === 'function'
      ? opts.now
      : () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  let active = false;
  let listening = false;
  /** False until the first reading after `start()`. */
  let primed = false;
  const raw: Quat = [0, 0, 0, 1];
  const prevRaw: Quat = [0, 0, 0, 1];
  const smoothed: Quat = [0, 0, 0, 1];
  const att: Attitude = { heading: 0, pitch: 0 };
  let hasAttitude = false;
  let lastT = 0;
  /** Low-passed angular velocity, rad/ms, world frame: shake averages out, a turn does not. */
  let rateX = 0;
  let rateY = 0;
  let rateZ = 0;
  let lastHeading = 0;
  /** The pitch last reported: the phone's pitch plus what is left of the starting offset. */
  let lastPitchOut = 0;
  /** Camera pitch minus phone pitch still to be eased away. */
  let pitchOffset = 0;
  let startYaw = 0;
  let startPitch: number | undefined;
  /** `startYaw` plus every yaw change reported: the camera's yaw if nothing else turned it. */
  let modelYaw = 0;

  const clampPitch = (p: number): number => Math.min(pitchLimit, Math.max(-pitchLimit, p));
  const finiteOr = (v: number | undefined): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) ? v : undefined;

  function emit(dYaw: number, dPitch: number, t: number): void {
    if (Math.abs(dYaw) < EPSILON_RAD && Math.abs(dPitch) < EPSILON_RAD) return;
    modelYaw = wrapPi(modelYaw + dYaw);
    try {
      // Pixels: right is +x; the browser's y grows downward, so looking up is -y.
      onLook(dYaw / radPerPx, -dPitch / radPerPx, t);
    } catch {
      // A throwing consumer must not stop the next reading.
    }
  }

  function onReading(e: OrientationReading): void {
    if (!active) return;
    let angle = 0;
    try {
      angle = screenAngle();
    } catch {
      angle = 0;
    }
    if (!orientationToQuat(e?.alpha, e?.beta, e?.gamma, angle, raw)) return;
    const stamp = e.timeStamp;
    const t = typeof stamp === 'number' && Number.isFinite(stamp) && stamp > 0 ? stamp : now();

    if (!primed) {
      primed = true;
      smoothed[0] = raw[0];
      smoothed[1] = raw[1];
      smoothed[2] = raw[2];
      smoothed[3] = raw[3];
      quatAttitude(smoothed, att);
      hasAttitude = true;
      lastHeading = att.heading;
      const phonePitch = clampPitch(att.pitch);
      pitchOffset = startPitch === undefined ? 0 : clampPitch(startPitch) - phonePitch;
      if (Math.abs(pitchOffset) < 1e-5) pitchOffset = 0;
      rateX = 0;
      rateY = 0;
      rateZ = 0;
      lastPitchOut = phonePitch + pitchOffset;
    } else {
      const dt = Math.max(0, t - lastT);
      if (smooth) {
        // Fast when turning, slow when still: the time constant falls from `stillMs` to
        // `movingMs` as the turn rate rises to `movingDegPerS`.
        if (dt > 0) {
          // raw * conj(prevRaw): the small rotation since the last reading, as a vector.
          const [ax, ay, az, aw] = raw;
          const [bx, by, bz, bw] = prevRaw;
          let w = aw * bw + ax * bx + ay * by + az * bz;
          const sgn = w < 0 ? -1 : 1;
          w *= sgn;
          const scale = (2 * sgn) / dt;
          const vx = (-aw * bx + ax * bw - ay * bz + az * by) * scale;
          const vy = (-aw * by + ax * bz + ay * bw - az * bx) * scale;
          const vz = (-aw * bz - ax * by + ay * bx + az * bw) * scale;
          const a = dt > RATE_RESET_MS ? 1 : 1 - Math.exp(-dt / ORIENTATION_RATE_SMOOTH_MS);
          rateX += (vx - rateX) * a;
          rateY += (vy - rateY) * a;
          rateZ += (vz - rateZ) * a;
          const k = Math.min(1, Math.hypot(rateX, rateY, rateZ) / movingRadPerMs);
          const tau = stillMs + (movingMs - stillMs) * k;
          quatApproach(smoothed, raw, dt > RATE_RESET_MS ? 1 : 1 - Math.exp(-dt / tau));
        }
      } else {
        quatApproach(smoothed, raw, 1);
      }
      quatAttitude(smoothed, att);
      const dYaw = wrapPi(att.heading - lastHeading);
      lastHeading = att.heading;
      if (pitchOffset !== 0) {
        pitchOffset = pitchSettleMs > 0 ? pitchOffset * Math.exp(-dt / pitchSettleMs) : 0;
        if (Math.abs(pitchOffset) < 1e-5) pitchOffset = 0;
      }
      const pitchOut = clampPitch(clampPitch(att.pitch) + pitchOffset);
      const dPitch = pitchOut - lastPitchOut;
      lastPitchOut = pitchOut;
      emit(dYaw, dPitch, t);
    }
    prevRaw[0] = raw[0];
    prevRaw[1] = raw[1];
    prevRaw[2] = raw[2];
    prevRaw[3] = raw[3];
    lastT = t;
  }

  const listener = onReading;

  return {
    start(currentYaw?: number, currentPitch?: number): void {
      startYaw = wrapPi(finiteOr(currentYaw) ?? 0);
      startPitch = finiteOr(currentPitch);
      modelYaw = startYaw;
      primed = false;
      pitchOffset = 0;
      active = true;
      if (!listening) {
        target.addEventListener('deviceorientation', listener);
        listening = true;
      }
    },
    recentre(currentYaw?: number, currentPitch?: number): void {
      if (!active || !primed) return;
      const yawNow = finiteOr(currentYaw) ?? modelYaw;
      const dYaw = wrapPi(startYaw - yawNow);
      const phonePitch = clampPitch(att.pitch);
      const pitchNow = finiteOr(currentPitch);
      const dPitch = pitchNow === undefined ? phonePitch - lastPitchOut : phonePitch - pitchNow;
      pitchOffset = 0;
      lastPitchOut = phonePitch;
      // The model follows the camera: whatever it was, it is at the start heading now.
      modelYaw = wrapPi(startYaw - dYaw);
      emit(dYaw, dPitch, now());
    },
    stop(): void {
      active = false;
      primed = false;
      if (listening) {
        listening = false;
        try {
          target.removeEventListener('deviceorientation', listener);
        } catch {
          // Nothing more to do.
        }
      }
    },
    get active(): boolean {
      return active;
    },
    attitude(): Readonly<Attitude> | null {
      return hasAttitude ? att : null;
    },
  };
}
