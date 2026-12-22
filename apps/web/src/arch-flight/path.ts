// The camera path of an arch flight (design 80): from where the player stands, over the inside
// of the ring, down to a place they pointed at overhead, then a look back up at the start.
//
// The path is worked out once, as keyframes for the sim's `followPath`. Height follows a
// logarithmic curve, so every doubling of altitude takes about the same time whether the ring
// is 6 km or 300 million km across, and the ground speed is proportional to height, so the land
// always seems to pass at the same rate. The camera keeps looking at the destination.
import {
  floorMod,
  fromAbsS,
  LOOK_PITCH_LIMIT_RAD,
  type PathKeyframe,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';

/** Seconds from the ground to the top of the arc. */
const CLIMB_S = 9;
/** Seconds spent at the top. */
const CRUISE_S = 2;
/** Seconds from the top to the ground: slower than the climb, so the land has time to load. */
const DESCENT_S = 12;
/** Seconds standing at the new place before the camera turns back. */
const SETTLE_S = 1.8;
/** Shortest and longest turn to face the start. */
const LOOK_BACK_MIN_S = 2.5;
const LOOK_BACK_MAX_S = 7;
/** Seconds between keyframes: the sim draws straight lines between them. */
const KEYFRAME_S = 0.1;

/** The flight never goes higher than this part of the radius, so it never meets the star. */
const MAX_TOP_FRACTION = 0.42;
/** Clearance kept below a ring of shadow plates, as a part of the gap between ring and plates. */
const PLATE_GAP_FRACTION = 0.8;
/** Height at the top of a short hop, as a part of its length. */
const HOP_TOP_FRACTION = 0.2;
/** Look slightly down on landing, so the new ground fills the lower half of the view. */
const LANDING_PITCH_RAD = -0.06;
/**
 * Added to every height before the logarithm: the last tens of metres pass like a landing, not
 * like the last steps of an endless zoom.
 */
const NEAR_GROUND_M = 25;
/** The camera levels off over this last part of the descent. */
const LEVEL_OFF_S = 3.5;
/** The first seconds, in which a view that is not quite on the target is brought on to it. */
const AIM_S = 3;
const TURN_RATE_RAD_S = 0.55;

export type Look = [number, number];
type Vec3 = readonly [number, number, number];

export interface ArchFlightPath {
  readonly keyframes: PathKeyframe[];
  /** When the player's feet reach the ground, seconds from the start. */
  readonly landS: number;
  /** When the camera has finished turning to the start, seconds from the start. */
  readonly endS: number;
  readonly landing: { readonly pos: RingPos; readonly look: Look };
  /** The look that puts the place the flight began in the middle of the screen. */
  readonly lookBack: Look;
  /** Greatest height above the ground, metres. */
  readonly topM: number;
}

/** Distance round the ring in [0, C), without the rounding of a large `ts0 * 64`. */
export function absS(pos: Pick<RingPos, 'ts0' | 's'>, circumferenceM: number): number {
  const tiles = circumferenceM / TILE_BASE_M;
  return floorMod(floorMod(pos.ts0, tiles) * TILE_BASE_M + pos.s, circumferenceM);
}

/** Angle round the ring from `a` to `b` the short way, in (-pi, pi]. */
export function angleBetween(a: RingPos, b: RingPos, circumferenceM: number): number {
  const half = circumferenceM / 2;
  const d = floorMod(absS(b, circumferenceM) - absS(a, circumferenceM) + half, circumferenceM);
  return ((d - half) / circumferenceM) * 2 * Math.PI;
}

/** Straight line from `from` to `to` in the local (spinward, across, up) frame at `from`, metres. */
export function directionTo(spec: RingSpec, from: RingPos, to: RingPos): Vec3 {
  const phi = angleBetween(from, to, spec.circumferenceM);
  const rTo = spec.radiusM - to.h;
  // 1 - cos(phi) written with a sine, which keeps its digits when phi is tiny.
  const half = Math.sin(phi / 2);
  return [rTo * Math.sin(phi), to.u - from.u, to.h - from.h + 2 * rTo * half * half];
}

/** Yaw and pitch for a direction. `yawIfUpright` is kept when it points straight up or down. */
export function lookAlong(dir: Vec3, yawIfUpright = 0): Look {
  const flat = Math.hypot(dir[0], dir[1]);
  const len = Math.hypot(flat, dir[2]);
  if (!(len > 0)) return [yawIfUpright, 0];
  const yaw = flat > len * 1e-6 ? Math.atan2(dir[1], dir[0]) : yawIfUpright;
  const pitch = Math.atan2(dir[2], flat);
  return [yaw, Math.max(-LOOK_PITCH_LIMIT_RAD, Math.min(LOOK_PITCH_LIMIT_RAD, pitch))];
}

/** 0 to 1 with no jump in speed or acceleration at either end. */
export function ease(x: number): number {
  const t = Math.min(1, Math.max(0, x));
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function wrapAngle(a: number): number {
  return floorMod(a + Math.PI, 2 * Math.PI) - Math.PI;
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function mixLook(a: Look, b: Look, t: number): Look {
  return [wrapAngle(a[0] + wrapAngle(b[0] - a[0]) * t), mix(a[1], b[1], t)];
}

/** Height of the top of the arc above the ground, metres. */
export function topOfFlightM(spec: RingSpec, from: RingPos, to: RingPos): number {
  const R = spec.radiusM;
  const phi = angleBetween(from, to, spec.circumferenceM);
  const [x, y, z] = directionTo(spec, from, to);
  const sagitta = R * (1 - Math.cos(phi / 2));
  let cap = R * MAX_TOP_FRACTION;
  if (spec.light.kind === 'squares') {
    cap = Math.min(cap, (R - spec.light.plates.plateRadiusM) * PLATE_GAP_FRACTION);
  }
  return Math.min(cap, Math.max(sagitta, Math.hypot(x, y, z) * HOP_TOP_FRACTION));
}

/**
 * Plans the flight. `from` and `to` are eye positions; `groundFromM` and `groundToM` are the
 * heights of the ground under them.
 */
export function planArchFlight(
  spec: RingSpec,
  from: RingPos,
  fromLook: Look,
  to: RingPos,
  groundFromM: number,
  groundToM: number,
): ArchFlightPath {
  const C = spec.circumferenceM;
  const phi = angleBetween(from, to, C);
  const startS = absS(from, C);
  const altFrom = Math.max(1, from.h - groundFromM);
  const altTo = Math.max(1, to.h - groundToM);
  const topM = Math.max(topOfFlightM(spec, from, to), altFrom * 1.5);
  const landS = CLIMB_S + CRUISE_S + DESCENT_S;
  const steps = Math.round(landS / KEYFRAME_S);

  // Height first; the way along is then shared out in proportion to height.
  const alt = new Float64Array(steps + 1);
  const along = new Float64Array(steps + 1);
  const lnTop = Math.log(topM + NEAR_GROUND_M);
  for (let i = 0; i <= steps; i++) {
    const t = i * KEYFRAME_S;
    const climbing = t < CLIMB_S + CRUISE_S / 2;
    const e = climbing ? ease(t / CLIMB_S) : ease((landS - t) / DESCENT_S);
    const low = climbing ? altFrom : altTo;
    alt[i] = Math.exp(mix(Math.log(low + NEAR_GROUND_M), lnTop, e)) - NEAR_GROUND_M;
    // Measured from the standing height, so the feet leave the ground before they move along.
    const here = alt[i] as number;
    const above = Math.max(0, here - low);
    const prev = i > 0 ? Math.max(0, (alt[i - 1] as number) - low) : 0;
    along[i] = i > 0 ? (along[i - 1] as number) + (above + prev) / 2 : 0;
  }
  const total = along[steps] as number;

  const posAt = (i: number): RingPos => {
    if (i === 0) return { ...from };
    if (i === steps) return { ...to };
    const f = (along[i] as number) / total;
    return fromAbsS(
      floorMod(startS + (phi / (2 * Math.PI)) * f * C, C),
      C,
      mix(from.u, to.u, f),
      mix(groundFromM, groundToM, f) + (alt[i] as number),
    );
  };

  const keyframes: PathKeyframe[] = [];
  let yaw = fromLook[0];
  let landLook: Look = [yaw, LANDING_PITCH_RAD];
  for (let i = 0; i <= steps; i++) {
    const t = i * KEYFRAME_S;
    const pos = posAt(i);
    const left = landS - t;
    let aim: Look;
    if (left > LEVEL_OFF_S) {
      aim = lookAlong(directionTo(spec, pos, to), yaw);
      yaw = aim[0];
      landLook = [yaw, LANDING_PITCH_RAD];
      aim = mixLook([fromLook[0], fromLook[1]], aim, ease(t / AIM_S));
    } else {
      const target = lookAlong(directionTo(spec, pos, to), yaw);
      aim = [yaw, mix(target[1], LANDING_PITCH_RAD, ease(1 - left / LEVEL_OFF_S))];
      if (i === steps) aim = landLook;
    }
    keyframes.push({ atS: t, pos, look: aim });
  }

  const lookBack = lookAlong(directionTo(spec, to, from), landLook[0]);
  const turn = Math.hypot(wrapAngle(lookBack[0] - landLook[0]), lookBack[1] - landLook[1]);
  const turnS = Math.min(LOOK_BACK_MAX_S, Math.max(LOOK_BACK_MIN_S, turn / TURN_RATE_RAD_S));
  const turnAtS = landS + SETTLE_S;
  const turnSteps = Math.round(turnS / KEYFRAME_S);
  for (let i = 0; i <= turnSteps; i++) {
    keyframes.push({
      atS: turnAtS + (turnS * i) / turnSteps,
      pos: { ...to },
      look: mixLook(landLook, lookBack, ease(i / turnSteps)),
    });
  }
  return {
    keyframes,
    landS,
    endS: turnAtS + turnS,
    landing: { pos: { ...to }, look: landLook },
    lookBack,
    topM,
  };
}

/** How far behind or ahead of the page's clock the sim may be on the path. */
const LATE_S = 1.5;
const EARLY_S = 0.5;
/** Room for the ground placement at the end, and for steps between keyframes. */
const OFF_PATH_M = 500;

/** Whether a position could belong to the flight, `t` seconds in. Height is not looked at. */
export function isOnPath(spec: RingSpec, path: ArchFlightPath, pos: RingPos, t: number): boolean {
  const C = spec.circumferenceM;
  const last = path.keyframes.at(-1)?.atS ?? 0;
  const from = Math.min(t - LATE_S, last);
  let first: RingPos | undefined;
  let minS = Number.POSITIVE_INFINITY;
  let maxS = Number.NEGATIVE_INFINITY;
  let minU = Number.POSITIVE_INFINITY;
  let maxU = Number.NEGATIVE_INFINITY;
  for (const k of path.keyframes) {
    if (k.atS < from || k.atS > t + EARLY_S) continue;
    // Measured by way of one keyframe, so the stretch stays whole on the far side of the ring.
    first ??= k.pos;
    const s = (angleBetween(pos, first, C) + angleBetween(first, k.pos, C)) * spec.radiusM;
    const u = k.pos.u - pos.u;
    minS = Math.min(minS, s);
    maxS = Math.max(maxS, s);
    minU = Math.min(minU, u);
    maxU = Math.max(maxU, u);
  }
  return minS <= OFF_PATH_M && maxS >= -OFF_PATH_M && minU <= OFF_PATH_M && maxU >= -OFF_PATH_M;
}
