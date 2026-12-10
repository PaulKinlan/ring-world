// Smooth Catmull-Rom / cubic-Hermite wrap-safe camera flyover director for `?flags=scenic-tour`.
// Supports instant player takeover, discrete reduced-motion viewpoint stepping, and wrap-safe ring arcs.
import { deltaPosS, floorMod, normalisePos, type RingPos, type RingSpec } from '@arcward/core';
import {
  CYLINDER_MAX_H_FRAC,
  computeScenicLegMetrics,
  type ScenicAltitudeProfile,
  type ScenicTourRoute,
  type ScenicTourStop,
  wrapScenicAbsS,
} from './routes.ts';

export type ScenicTourPhase = 'dwell' | 'transit';
export type ScenicTourPauseReason = 'manual' | 'player-takeover' | 'shared-world' | 'closed';
export type ScenicTourPace = 'calm' | 'scenic' | 'brisk';

export const SCENIC_TOUR_PACES: readonly ScenicTourPace[] = Object.freeze([
  'calm',
  'scenic',
  'brisk',
]);

export const SCENIC_TOUR_PACE_MULTIPLIERS: Readonly<Record<ScenicTourPace, number>> = Object.freeze(
  {
    calm: 0.6,
    scenic: 1.0,
    brisk: 1.75,
  },
);

export const SCENIC_TOUR_PACE_LABELS: Readonly<Record<ScenicTourPace, string>> = Object.freeze({
  calm: 'Calm',
  scenic: 'Scenic',
  brisk: 'Brisk',
});

export interface ScenicTourPose {
  readonly pos: RingPos;
  readonly look: readonly [number, number];
}

export interface ScenicTourSnapshot {
  readonly playing: boolean;
  readonly pauseReason: ScenicTourPauseReason | null;
  readonly pace: ScenicTourPace;
  readonly altitudeProfile: ScenicAltitudeProfile;
  readonly stopIndex: number;
  readonly stopCount: number;
  readonly currentStop: ScenicTourStop;
  readonly nextStop: ScenicTourStop;
  readonly phase: ScenicTourPhase;
  /** Progress in `[0, 1]` through the current dwell or transit leg. */
  readonly legProgress: number;
  /** Wrap-safe 3D leg distance in metres from `currentStop` to `nextStop`. */
  readonly legDistanceM: number;
  /** Estimated seconds remaining to arrive at `nextStop` at the active pace. */
  readonly legEtaS: number;
  readonly reducedMotion: boolean;
  readonly pose: ScenicTourPose;
}

export interface SetRouteOptions {
  readonly preserveProgress?: boolean;
}

export interface ScenicTourDirector {
  play(): boolean;
  pause(reason?: ScenicTourPauseReason): void;
  togglePlay(): boolean;
  next(): ScenicTourPose;
  prev(): ScenicTourPose;
  goTo(index: number): ScenicTourPose;
  setPace(pace: ScenicTourPace): void;
  setReducedMotion(reduced: boolean): void;
  setRoute(route: ScenicTourRoute, spec: RingSpec, opts?: SetRouteOptions): void;
  step(dtS: number): ScenicTourPose;
  snapshot(): ScenicTourSnapshot;
}

function wrapAngleRad(a: number): number {
  const twoPi = Math.PI * 2;
  let r = (a + Math.PI) % twoPi;
  if (r < 0) r += twoPi;
  return r - Math.PI;
}

function lerpAngleRad(a: number, b: number, t: number): number {
  return wrapAngleRad(a + wrapAngleRad(b - a) * t);
}

function smoothEase(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/** Standard centripetal-like Catmull-Rom cubic evaluation over 4 scalar control values. */
function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

export interface TourInterpolationBounds {
  readonly maxAbsU?: number;
  readonly maxH?: number;
}

/**
 * Evaluates a wrap-safe smooth spline pose between `stops[i]` and `stops[(i + 1) % n]` at `rawT` in `[0, 1]`.
 * Uses `deltaPosS` around `p1` so ring circumference wraps across `s = 0` stay C1 continuous,
 * and clamps Catmull-Rom overshoot cleanly within optional cylinder interior bounds (`maxAbsU`, `maxH`).
 */
function safeScenicDeltaS(a: RingPos, b: RingPos, circ: number): number {
  try {
    const ds = deltaPosS(a, b, circ);
    if (Number.isFinite(ds)) return ds;
  } catch {
    // Fall back to overflow-safe modular difference.
  }
  if (!Number.isFinite(circ) || circ <= 0) return 0;
  const sa = wrapScenicAbsS(a, circ);
  const sb = wrapScenicAbsS(b, circ);
  let d = floorMod(sb - sa, circ);
  if (d > circ * 0.5) d -= circ;
  return d === 0 ? 0 : d;
}

function normalizeScenicPace(raw: unknown): ScenicTourPace {
  return raw === 'calm' || raw === 'scenic' || raw === 'brisk' ? raw : 'scenic';
}

export function interpolateTourPose(
  stops: readonly ScenicTourStop[],
  index: number,
  rawT: number,
  circumferenceM: number,
  bounds?: TourInterpolationBounds,
): ScenicTourPose {
  const n = Array.isArray(stops) ? stops.length : 0;
  if (n === 0) {
    return { pos: { ts0: 0, s: 0, u: 0, h: 0 }, look: [0, 0] };
  }
  const safeIndex = Number.isFinite(index) ? Math.floor(index) : 0;
  const safeC = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 1_000_000;
  const i1 = ((safeIndex % n) + n) % n;
  const i0 = (i1 - 1 + n) % n;
  const i2 = (i1 + 1) % n;
  const i3 = (i1 + 2) % n;

  const s0 = stops[i0] as ScenicTourStop;
  const s1 = stops[i1] as ScenicTourStop;
  const s2 = stops[i2] as ScenicTourStop;
  const s3 = stops[i3] as ScenicTourStop;

  const t = smoothEase(Number.isFinite(rawT) ? rawT : 0);

  // Express all 4 control positions relative to `s1` along the shortest signed circumference arc.
  const ds0 = safeScenicDeltaS(s1.pos, s0.pos, safeC);
  const ds1 = 0;
  const ds2 = safeScenicDeltaS(s1.pos, s2.pos, safeC);
  const ds3 = ds2 + safeScenicDeltaS(s2.pos, s3.pos, safeC);

  const ds = catmullRom(ds0, ds1, ds2, ds3, t);
  let u = catmullRom(s0.pos.u, s1.pos.u, s2.pos.u, s3.pos.u, t);
  if (bounds?.maxAbsU !== undefined && Number.isFinite(bounds.maxAbsU) && bounds.maxAbsU > 0) {
    u = Math.max(-bounds.maxAbsU, Math.min(bounds.maxAbsU, u));
  }
  let h = Math.max(
    Math.min(s1.pos.h, s2.pos.h) - 10,
    catmullRom(s0.pos.h, s1.pos.h, s2.pos.h, s3.pos.h, t),
  );
  if (bounds?.maxH !== undefined && Number.isFinite(bounds.maxH) && bounds.maxH > 0) {
    h = Math.min(bounds.maxH, h);
  }

  const pos = normalisePos(
    {
      ts0: Number.isFinite(s1.pos.ts0) ? s1.pos.ts0 : 0,
      s: (Number.isFinite(s1.pos.s) ? s1.pos.s : 0) + (Number.isFinite(ds) ? ds : 0),
      u: Number.isFinite(u) ? u : 0,
      h: Number.isFinite(h) ? h : 0,
    },
    safeC,
  );

  const yaw = lerpAngleRad(s1.look[0], s2.look[0], t);
  const pitch = s1.look[1] + (s2.look[1] - s1.look[1]) * t;

  return {
    pos,
    look: [
      Number.isFinite(yaw) ? yaw : 0,
      Math.max(-1.45, Math.min(1.45, Number.isFinite(pitch) ? pitch : 0)),
    ],
  };
}

export function createScenicTourDirector(
  initialRoute: ScenicTourRoute,
  initialSpec: RingSpec,
  opts: { readonly reducedMotion?: boolean; readonly pace?: ScenicTourPace } = {},
): ScenicTourDirector {
  const safeOpts: { readonly reducedMotion?: boolean; readonly pace?: ScenicTourPace } =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  let route = initialRoute;
  let spec = initialSpec;
  let playing = false;
  let pauseReason: ScenicTourPauseReason | null = 'manual';
  let pace: ScenicTourPace = normalizeScenicPace(safeOpts.pace);
  let stopIndex = 0;
  let phase: ScenicTourPhase = 'dwell';
  let phaseElapsedS = 0;
  let reducedMotion = Boolean(safeOpts.reducedMotion);

  function stopAt(idx: number): ScenicTourStop {
    const n = Math.max(1, route.stops.length);
    const safeIdx = Number.isFinite(idx) ? Math.floor(idx) : 0;
    return route.stops[((safeIdx % n) + n) % n] as ScenicTourStop;
  }

  let currentPose: ScenicTourPose = {
    pos: { ...stopAt(0).pos },
    look: [stopAt(0).look[0], stopAt(0).look[1]],
  };

  function snapToStop(idx: number): ScenicTourPose {
    const n = Math.max(1, route.stops.length);
    const safeIdx = Number.isFinite(idx) ? Math.floor(idx) : 0;
    stopIndex = ((safeIdx % n) + n) % n;
    phase = 'dwell';
    phaseElapsedS = 0;
    const st = stopAt(stopIndex);
    currentPose = {
      pos: { ...st.pos },
      look: [st.look[0], st.look[1]],
    };
    return currentPose;
  }

  return {
    play(): boolean {
      if (route.stops.length === 0) return false;
      playing = true;
      pauseReason = null;
      return true;
    },

    pause(reason: ScenicTourPauseReason = 'manual'): void {
      playing = false;
      pauseReason = reason;
    },

    togglePlay(): boolean {
      if (playing) {
        playing = false;
        pauseReason = 'manual';
        return false;
      }
      if (route.stops.length === 0) return false;
      playing = true;
      pauseReason = null;
      return true;
    },

    next(): ScenicTourPose {
      return snapToStop(stopIndex + 1);
    },

    prev(): ScenicTourPose {
      return snapToStop(stopIndex - 1);
    },

    goTo(index: number): ScenicTourPose {
      return snapToStop(index);
    },

    setPace(nextPace: ScenicTourPace): void {
      if (nextPace === 'calm' || nextPace === 'scenic' || nextPace === 'brisk') {
        pace = nextPace;
      }
    },

    setReducedMotion(reduced: boolean): void {
      reducedMotion = Boolean(reduced);
      if (reducedMotion && phase === 'transit') {
        snapToStop(stopIndex + 1);
      }
    },

    setRoute(nextRoute: ScenicTourRoute, nextSpec: RingSpec, setOpts?: SetRouteOptions): void {
      route = nextRoute;
      spec = nextSpec;
      if (setOpts?.preserveProgress && route.stops.length > 0) {
        const clampedIdx =
          ((stopIndex % route.stops.length) + route.stops.length) % route.stops.length;
        const st = stopAt(clampedIdx);
        stopIndex = clampedIdx;
        if (phase === 'dwell') {
          currentPose = { pos: { ...st.pos }, look: [st.look[0], st.look[1]] };
        }
        return;
      }
      playing = false;
      pauseReason = 'manual';
      snapToStop(0);
    },

    step(dtS: number): ScenicTourPose {
      if (!playing || route.stops.length === 0 || !Number.isFinite(dtS) || dtS <= 0) {
        return currentPose;
      }
      const dt = Math.min(0.5, dtS) * SCENIC_TOUR_PACE_MULTIPLIERS[pace];
      const cur = stopAt(stopIndex);

      if (reducedMotion) {
        // Calm discrete viewpoint jumps: hold at each stop for dwellS + transitS, then step.
        const holdS = Math.max(1, cur.dwellS + cur.transitS * 0.5);
        phase = 'dwell';
        phaseElapsedS += dt;
        if (phaseElapsedS >= holdS) {
          return snapToStop(stopIndex + 1);
        }
        currentPose = { pos: { ...cur.pos }, look: [cur.look[0], cur.look[1]] };
        return currentPose;
      }

      phaseElapsedS += dt;
      if (phase === 'dwell') {
        if (phaseElapsedS >= cur.dwellS) {
          phase = 'transit';
          phaseElapsedS -= cur.dwellS;
        } else {
          currentPose = { pos: { ...cur.pos }, look: [cur.look[0], cur.look[1]] };
          return currentPose;
        }
      }

      if (phase === 'transit') {
        const dur = Math.max(0.5, cur.transitS);
        if (phaseElapsedS >= dur) {
          const carry = phaseElapsedS - dur;
          snapToStop(stopIndex + 1);
          phaseElapsedS = Math.min(carry, stopAt(stopIndex).dwellS);
          return currentPose;
        }
        const t = phaseElapsedS / dur;
        const bounds: TourInterpolationBounds | undefined =
          spec.ends === 'caps'
            ? { maxAbsU: spec.widthM * 0.42, maxH: spec.radiusM * CYLINDER_MAX_H_FRAC }
            : undefined;
        currentPose = interpolateTourPose(route.stops, stopIndex, t, spec.circumferenceM, bounds);
      }
      return currentPose;
    },

    snapshot(): ScenicTourSnapshot {
      const cur = stopAt(stopIndex);
      const nxt = stopAt(stopIndex + 1);
      const denom = reducedMotion
        ? Math.max(1, cur.dwellS + cur.transitS * 0.5)
        : phase === 'dwell'
          ? Math.max(0.1, cur.dwellS)
          : Math.max(0.1, cur.transitS);
      const legProgress = Math.max(0, Math.min(1, phaseElapsedS / denom));
      const paceMult = SCENIC_TOUR_PACE_MULTIPLIERS[pace];
      const metrics = computeScenicLegMetrics(cur, nxt, spec.circumferenceM, paceMult);
      const remainingEtaS =
        phase === 'transit'
          ? Math.max(1, Math.round(metrics.etaS * (1 - legProgress)))
          : metrics.etaS;
      return {
        playing,
        pauseReason,
        pace,
        altitudeProfile: route.altitudeProfile,
        stopIndex,
        stopCount: route.stops.length,
        currentStop: cur,
        nextStop: nxt,
        phase,
        legProgress,
        legDistanceM: metrics.distanceM,
        legEtaS: remainingEtaS,
        reducedMotion,
        pose: currentPose,
      };
    },
  };
}
