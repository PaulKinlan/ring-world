// Device orientation maths (task input-device-orientation, design 43, idea W2).
// The browser reports a phone's attitude as three angles (alpha, beta, gamma: Z, then X',
// then Y'', in degrees). This turns them into the rotation of the *screen* in the world,
// corrected for portrait or landscape, and reads a heading and a pitch from it.
//
// Frames. World: +x east, +y north, +z up (the frame the angles are defined in; "north" is
// wherever the browser's alpha = 0 points, which the look source never relies on).
// Screen: +x to the right of the picture, +y to its top, -z into the screen, which is the
// way the player looks. No allocation: every function writes into `out`.

/** A rotation as [x, y, z, w]. */
export type Quat = [number, number, number, number];
/** A direction as [x, y, z]. */
export type Vec3 = [number, number, number];

const DEG = Math.PI / 180;
const TWO_PI = Math.PI * 2;

/** Above this |forward.z| the heading starts to come from the top of the screen instead. */
const POLE_BLEND_START = 0.9;
/** Above this |forward.z| (about 84 degrees) the heading comes only from the top of the screen. */
const POLE_BLEND_END = 0.995;

/** Wraps an angle into (-pi, pi]. */
export function wrapPi(a: number): number {
  if (!Number.isFinite(a)) return 0;
  let r = (a + Math.PI) % TWO_PI;
  if (r <= 0) r += TWO_PI;
  return r - Math.PI;
}

function mul(a: Quat, bx: number, by: number, bz: number, bw: number): void {
  const [ax, ay, az, aw] = a;
  a[0] = aw * bx + ax * bw + ay * bz - az * by;
  a[1] = aw * by - ax * bz + ay * bw + az * bx;
  a[2] = aw * bz + ax * by - ay * bx + az * bw;
  a[3] = aw * bw - ax * bx - ay * by - az * bz;
}

/**
 * The screen's rotation in the world from a `deviceorientation` reading.
 * `alpha`, `beta`, `gamma` are the event's angles in degrees; `screenAngle` is
 * `screen.orientation.angle` (0, 90, 180 or 270). Returns `out`, or `null` when an angle is
 * missing or not finite (desktop Chrome sends one event of nulls).
 */
export function orientationToQuat(
  alpha: number | null | undefined,
  beta: number | null | undefined,
  gamma: number | null | undefined,
  screenAngle: number | null | undefined,
  out: Quat = [0, 0, 0, 1],
): Quat | null {
  if (
    typeof alpha !== 'number' ||
    typeof beta !== 'number' ||
    typeof gamma !== 'number' ||
    !Number.isFinite(alpha) ||
    !Number.isFinite(beta) ||
    !Number.isFinite(gamma)
  ) {
    return null;
  }
  const screen = typeof screenAngle === 'number' && Number.isFinite(screenAngle) ? screenAngle : 0;
  const a = alpha * DEG * 0.5;
  const b = beta * DEG * 0.5;
  const g = gamma * DEG * 0.5;
  // The picture is turned against the device by the screen angle: its top is the device's
  // (sin s, cos s, 0), so the screen frame is the device frame turned by -s about z.
  const s = -screen * DEG * 0.5;
  out[0] = 0;
  out[1] = 0;
  out[2] = Math.sin(a);
  out[3] = Math.cos(a);
  mul(out, Math.sin(b), 0, 0, Math.cos(b));
  mul(out, 0, Math.sin(g), 0, Math.cos(g));
  mul(out, 0, 0, Math.sin(s), Math.cos(s));
  return out;
}

/** Where the player looks: the screen's -z axis in the world. */
export function quatForward(q: Readonly<Quat>, out: Vec3 = [0, 0, 0]): Vec3 {
  const [x, y, z, w] = q;
  out[0] = -2 * (x * z + w * y);
  out[1] = -2 * (y * z - w * x);
  out[2] = -(1 - 2 * (x * x + y * y));
  return out;
}

/** The top of the picture: the screen's +y axis in the world. */
export function quatUp(q: Readonly<Quat>, out: Vec3 = [0, 0, 0]): Vec3 {
  const [x, y, z, w] = q;
  out[0] = 2 * (x * y - w * z);
  out[1] = 1 - 2 * (x * x + z * z);
  out[2] = 2 * (y * z + w * x);
  return out;
}

export interface Attitude {
  /** Radians clockwise from world north seen from above, in (-pi, pi]: grows turning right. */
  heading: number;
  /** Radians above the horizon, -pi/2..pi/2. */
  pitch: number;
}

const fwd: Vec3 = [0, 0, 0];
const up: Vec3 = [0, 0, 0];

/**
 * Heading and pitch of the view. The heading comes from where the player looks; near
 * straight up or down (phone flat on a table, or held overhead), where that direction has
 * no heading, it comes from the top of the picture instead, blended in between, so both
 * positions are stable and a phone laid flat still turns the view when it is spun.
 */
export function quatAttitude(
  q: Readonly<Quat>,
  out: Attitude = { heading: 0, pitch: 0 },
): Attitude {
  quatForward(q, fwd);
  quatUp(q, up);
  const fz = Math.min(1, Math.max(-1, fwd[2]));
  out.pitch = Math.asin(fz);
  const fh = Math.hypot(fwd[0], fwd[1]);
  const uh = Math.hypot(up[0], up[1]);
  let t = (Math.abs(fz) - POLE_BLEND_START) / (POLE_BLEND_END - POLE_BLEND_START);
  t = t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
  if (uh < 1e-9) t = 0;
  if (fh < 1e-9) t = uh < 1e-9 ? 0 : 1;
  // Looking down, the top of the picture points ahead; looking up, it points behind.
  const sign = fz > 0 ? -1 : 1;
  let hx = 0;
  let hy = 0;
  if (t < 1 && fh >= 1e-9) {
    hx += ((1 - t) * fwd[0]) / fh;
    hy += ((1 - t) * fwd[1]) / fh;
  }
  if (t > 0) {
    hx += (t * sign * up[0]) / uh;
    hy += (t * sign * up[1]) / uh;
  }
  if (Math.hypot(hx, hy) < 1e-9) {
    // The two disagree exactly (picture upside down mid-blend): trust the look direction.
    hx = fh >= 1e-9 ? fwd[0] : sign * up[0];
    hy = fh >= 1e-9 ? fwd[1] : sign * up[1];
  }
  out.heading = Math.atan2(hx, hy);
  return out;
}

/** Angle in radians between two rotations (0..pi). */
export function quatAngle(a: Readonly<Quat>, b: Readonly<Quat>): number {
  const d = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return 2 * Math.acos(Math.min(d, 1));
}

/** Moves `a` the fraction `t` of the way to `b` (shortest way round), normalised, in place. */
export function quatApproach(a: Quat, b: Readonly<Quat>, t: number): Quat {
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const s = dot < 0 ? -1 : 1;
  const k = Math.max(0, Math.min(t, 1));
  const x = a[0] + (s * b[0] - a[0]) * k;
  const y = a[1] + (s * b[1] - a[1]) * k;
  const z = a[2] + (s * b[2] - a[2]) * k;
  const w = a[3] + (s * b[3] - a[3]) * k;
  const n = Math.hypot(x, y, z, w);
  if (!(n > 1e-12)) {
    a[0] = b[0];
    a[1] = b[1];
    a[2] = b[2];
    a[3] = b[3];
    return a;
  }
  a[0] = x / n;
  a[1] = y / n;
  a[2] = z / n;
  a[3] = w / n;
  return a;
}
