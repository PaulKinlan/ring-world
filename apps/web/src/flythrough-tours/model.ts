// Curated multi-waypoint sightseeing tour loops (`?flags=flythrough-tours`, #2330).
// Pure `@arcward/core` + `@arcward/detmath` seam-safe math: 0 banned Math.*/Date/performance.now/**, 0 #8544 IP.
import {
  deltaPosS,
  fromAbsS,
  normalisePos,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { clamp, datan2, dcos, dhypot, dsin, floorMod, smoothstep } from '@arcward/detmath';

export const FLYTHROUGH_TOURS_FLAG = 'flythrough-tours';

export type TourRouteId =
  | 'great-arch-dawn'
  | 'small-canyon-sweep'
  | 'bishop-orbital-horizon'
  | 'oneill-banded-glide';

export type TourSpeed = 0.5 | 1 | 2;
export type TourPauseReason = 'user' | 'manual-input' | 'hidden' | 'shared-world';

export const TOUR_SPEEDS: readonly TourSpeed[] = [0.5, 1, 2];

export interface CuratedTourWaypointSpec {
  readonly id: string;
  readonly name: string;
  readonly caption: string;
  readonly sFrac: number;
  readonly uFrac: number;
  readonly altitudeM: number;
  readonly yawOffsetRad: number;
  readonly pitchRad: number;
  readonly dwellS: number;
}

export interface CuratedTourSpec {
  readonly id: TourRouteId;
  readonly shortLabel: string;
  readonly title: string;
  readonly summary: string;
  readonly speedMps: number;
  readonly waypoints: readonly CuratedTourWaypointSpec[];
}

export interface ResolvedTourStop {
  readonly id: string;
  readonly name: string;
  readonly caption: string;
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly dwellS: number;
}

export interface ResolvedTourRoute {
  readonly id: TourRouteId;
  readonly shortLabel: string;
  readonly title: string;
  readonly summary: string;
  readonly circumferenceM: number;
  readonly speedMps: number;
  readonly stops: readonly ResolvedTourStop[];
  readonly legDistancesM: readonly number[];
  readonly legDurationsS: readonly number[];
  readonly totalDistanceM: number;
}

export interface TourPlaybackState {
  readonly route: ResolvedTourRoute;
  readonly playing: boolean;
  readonly speed: TourSpeed;
  readonly legIndex: number;
  readonly legElapsedS: number;
  readonly legProgress: number;
  readonly pauseReason: TourPauseReason | null;
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly activeStop: ResolvedTourStop;
  readonly nextStop: ResolvedTourStop;
}

const DEFAULT_CIRC_M = 1_000_000;
const DEFAULT_WIDTH_M = 10_000;
const TWO_PI = 2 * Math.PI;

export const CURATED_TOUR_ROUTES: readonly CuratedTourSpec[] = [
  {
    id: 'great-arch-dawn',
    shortLabel: 'Great',
    title: 'Great Arch Dawn Climb',
    summary: 'Sweeps from canyon basin up to the rimwall cloud deck and spinward Arch horizon.',
    speedMps: 420,
    waypoints: [
      {
        id: 'basin-launch',
        name: 'Spinward Basin',
        caption: 'Low pass down the spinward valley floor.',
        sFrac: 0.02,
        uFrac: 0.0,
        altitudeM: 180,
        yawOffsetRad: 0,
        pitchRad: 0.08,
        dwellS: 4,
      },
      {
        id: 'rim-shelf',
        name: 'Starboard Rimwall',
        caption: 'Climbing along the misty boundary cliffs.',
        sFrac: 0.055,
        uFrac: 0.38,
        altitudeM: 920,
        yawOffsetRad: -0.25,
        pitchRad: 0.16,
        dwellS: 4,
      },
      {
        id: 'arch-crown',
        name: 'Dawn Arch Crown',
        caption: 'High meridian overlook tracing the distant ring ribbon.',
        sFrac: 0.095,
        uFrac: 0.04,
        altitudeM: 1_850,
        yawOffsetRad: 0,
        pitchRad: 0.42,
        dwellS: 5,
      },
      {
        id: 'port-return',
        name: 'Port Terrace Glide',
        caption: 'Descending across port foothills back to basin level.',
        sFrac: 0.06,
        uFrac: -0.32,
        altitudeM: 640,
        yawOffsetRad: 0.22,
        pitchRad: -0.06,
        dwellS: 4,
      },
    ],
  },
  {
    id: 'small-canyon-sweep',
    shortLabel: 'Small',
    title: 'Small Ring Canyon Sweep',
    summary: 'Tight coastal gorge run hugging water channels and ridge saddles.',
    speedMps: 260,
    waypoints: [
      {
        id: 'canyon-gate',
        name: 'Gorge Entry',
        caption: 'Skimming above the river bend.',
        sFrac: 0.14,
        uFrac: -0.15,
        altitudeM: 140,
        yawOffsetRad: 0.1,
        pitchRad: 0.02,
        dwellS: 4,
      },
      {
        id: 'coastal-shelf',
        name: 'Lagoon Overlook',
        caption: 'Banking across shallow bay water.',
        sFrac: 0.22,
        uFrac: 0.24,
        altitudeM: 380,
        yawOffsetRad: -0.15,
        pitchRad: -0.05,
        dwellS: 4,
      },
      {
        id: 'saddle-crest',
        name: 'Ridge Saddle',
        caption: 'Cresting the central highland ridge.',
        sFrac: 0.3,
        uFrac: 0.0,
        altitudeM: 760,
        yawOffsetRad: 0,
        pitchRad: 0.18,
        dwellS: 4,
      },
      {
        id: 'spinward-approach',
        name: 'Spinward Foothills',
        caption: 'Gliding home along the terraced rim.',
        sFrac: 0.2,
        uFrac: -0.28,
        altitudeM: 310,
        yawOffsetRad: 0.18,
        pitchRad: -0.04,
        dwellS: 4,
      },
    ],
  },
  {
    id: 'bishop-orbital-horizon',
    shortLabel: 'Bishop',
    title: 'Bishop Orbital Horizon',
    summary: 'Long-horizon twilight tour framing the upward-curving orbital horizon.',
    speedMps: 310,
    waypoints: [
      {
        id: 'horizon-rise',
        name: 'Twilight Meridian',
        caption: 'Looking toward the rising arc of opposite terrain.',
        sFrac: 0.42,
        uFrac: 0.0,
        altitudeM: 420,
        yawOffsetRad: 0,
        pitchRad: 0.24,
        dwellS: 5,
      },
      {
        id: 'rim-lookout',
        name: 'Starboard Cliff',
        caption: 'Sweeping along the outer wall parapet.',
        sFrac: 0.5,
        uFrac: 0.35,
        altitudeM: 880,
        yawOffsetRad: -0.3,
        pitchRad: 0.12,
        dwellS: 4,
      },
      {
        id: 'antipode-view',
        name: 'Zenith Vista',
        caption: 'High above the floor facing the overhead arch.',
        sFrac: 0.58,
        uFrac: -0.05,
        altitudeM: 1_320,
        yawOffsetRad: 0.05,
        pitchRad: 0.48,
        dwellS: 5,
      },
      {
        id: 'sanctuary-descent',
        name: 'Calm Valley Descent',
        caption: 'Returning smoothly through twilight haze.',
        sFrac: 0.49,
        uFrac: -0.25,
        altitudeM: 360,
        yawOffsetRad: 0.2,
        pitchRad: -0.08,
        dwellS: 4,
      },
    ],
  },
  {
    id: 'oneill-banded-glide',
    shortLabel: 'O’Neill',
    title: 'O’Neill Banded Cylinder Glide',
    summary: 'Zero-g axis drift between land strips, glass window bands, and end-cap vistas.',
    speedMps: 190,
    waypoints: [
      {
        id: 'land-strip-one',
        name: 'Land Strip Alpha',
        caption: 'Rising cleanly above the terraced meadow strip.',
        sFrac: 0.04,
        uFrac: 0.0,
        altitudeM: 220,
        yawOffsetRad: 0,
        pitchRad: 0.22,
        dwellS: 4,
      },
      {
        id: 'window-panes',
        name: 'Window Strip Drift',
        caption: 'Cruising past translucent skylight bays.',
        sFrac: 0.28,
        uFrac: 0.32,
        altitudeM: 540,
        yawOffsetRad: -0.25,
        pitchRad: 0.3,
        dwellS: 4,
      },
      {
        id: 'axis-microgravity',
        name: '0g Centerline Axis',
        caption: 'Floating near the central microgravity spine.',
        sFrac: 0.56,
        uFrac: 0.0,
        altitudeM: 950,
        yawOffsetRad: 0,
        pitchRad: 0.1,
        dwellS: 5,
      },
      {
        id: 'endcap-return',
        name: 'End-Cap Approach',
        caption: 'Looking back along the concentric habitat strips.',
        sFrac: 0.82,
        uFrac: -0.24,
        altitudeM: 460,
        yawOffsetRad: 0.28,
        pitchRad: -0.08,
        dwellS: 4,
      },
    ],
  },
];

function cleanZero(n: number): number {
  return n === 0 ? 0 : n;
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? cleanZero(v) : fallback;
}

function positiveOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;
}

export function wrapAngleRad(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  return cleanZero(floorMod(rad, TWO_PI));
}

export function signedAngleDiffRad(fromRad: number, toRad: number): number {
  const f = finiteOr(fromRad, 0);
  const t = finiteOr(toRad, 0);
  let d = floorMod(t - f + Math.PI, TWO_PI) - Math.PI;
  if (d <= -Math.PI) d += TWO_PI;
  return cleanZero(d);
}

/**
 * Selects the best matching curated tour route for any `RingSpec`.
 */
export function recommendTourIdForSpec(spec: RingSpec | null | undefined): TourRouteId {
  if (!spec || typeof spec !== 'object') return 'great-arch-dawn';
  const rc = typeof spec.ringClass === 'string' ? spec.ringClass.toLowerCase() : '';
  if (
    spec.ends === 'caps' ||
    (typeof spec.bands === 'number' && spec.bands >= 2) ||
    rc.includes('cylinder') ||
    rc.includes('oneill') ||
    rc.includes('habitat')
  ) {
    return 'oneill-banded-glide';
  }
  if (rc.includes('orbital') || rc.includes('bishop')) return 'bishop-orbital-horizon';
  if (rc.includes('small')) return 'small-canyon-sweep';
  if (rc.includes('great')) return 'great-arch-dawn';
  const circ = positiveOr(spec.circumferenceM, DEFAULT_CIRC_M);
  if (circ <= 250_000) return 'small-canyon-sweep';
  if (circ <= 2_000_000) return 'bishop-orbital-horizon';
  return 'great-arch-dawn';
}

/**
 * Resolves a curated sightseeing route onto a `RingSpec`, computing exact seam-safe positions,
 * tangent-following headings (`0 = +s`), leg distances via `deltaPosS`, and leg durations.
 */
export function resolveTourRoute(
  spec: RingSpec | null | undefined,
  routeId?: TourRouteId,
): ResolvedTourRoute {
  const chosenId = routeId ?? recommendTourIdForSpec(spec);
  const template = CURATED_TOUR_ROUTES.find((r) => r.id === chosenId) ?? CURATED_TOUR_ROUTES[0];
  if (!template) {
    throw new Error('CURATED_TOUR_ROUTES missing');
  }

  const circM = positiveOr(spec?.circumferenceM, DEFAULT_CIRC_M);
  const widthM = positiveOr(spec?.widthM, DEFAULT_WIDTH_M);
  const halfWidthM = widthM * 0.5;
  const speedMps = positiveOr(template.speedMps, 240);

  const rawPositions: RingPos[] = template.waypoints.map((wp) => {
    const absPos = cleanZero(floorMod(wp.sFrac, 1) * circM);
    const uClamped = cleanZero(clamp(wp.uFrac, -0.45, 0.45) * widthM);
    const hClamped = cleanZero(Math.max(20, finiteOr(wp.altitudeM, 180)));
    const p = normalisePos(
      fromAbsS(absPos, circM, clamp(uClamped, -halfWidthM, halfWidthM), hClamped),
      circM,
    );
    return {
      ts0: cleanZero(p.ts0),
      s: cleanZero(p.s),
      u: cleanZero(p.u),
      h: cleanZero(p.h),
    };
  });

  const stops: ResolvedTourStop[] = [];
  const legDistancesM: number[] = [];
  const legDurationsS: number[] = [];
  let totalDistanceM = 0;

  for (let i = 0; i < template.waypoints.length; i++) {
    const wp = template.waypoints[i];
    const pos = rawPositions[i];
    const nextPos = rawPositions[(i + 1) % rawPositions.length];
    if (!wp || !pos || !nextPos) continue;

    const ds = cleanZero(deltaPosS(pos, nextPos, circM));
    const du = cleanZero(nextPos.u - pos.u);
    const dh = cleanZero(nextPos.h - pos.h);
    const horiz = dhypot(ds, du);
    const dist3d = cleanZero(dhypot(horiz, dh));
    const legYaw = horiz > 0.001 ? datan2(du, ds) : 0;
    const yaw = wrapAngleRad(legYaw + wp.yawOffsetRad);
    const pitch = cleanZero(clamp(wp.pitchRad, -1.2, 1.2));

    stops.push({
      id: wp.id,
      name: wp.name,
      caption: wp.caption,
      pos,
      look: [yaw, pitch],
      dwellS: positiveOr(wp.dwellS, 4),
    });
    legDistancesM.push(dist3d);
    const travelS = Math.max(wp.dwellS, Math.min(24, dist3d / speedMps + wp.dwellS * 0.5));
    legDurationsS.push(cleanZero(travelS));
    totalDistanceM = cleanZero(totalDistanceM + dist3d);
  }

  return {
    id: template.id,
    shortLabel: template.shortLabel,
    title: template.title,
    summary: template.summary,
    circumferenceM: circM,
    speedMps,
    stops,
    legDistancesM,
    legDurationsS,
    totalDistanceM,
  };
}

/**
 * Interpolates a continuous seam-safe tour pose `(pos, look)` along leg `legIndex` at
 * progress `t in [0, 1]` using `deltaPosS` and shortest-arc yaw interpolation.
 */
export function evaluateTourLegPose(
  route: ResolvedTourRoute,
  legIndex: number,
  t: number,
): { readonly pos: RingPos; readonly look: readonly [number, number] } {
  const count = route.stops.length;
  if (count === 0) {
    return { pos: { ts0: 0, s: 0, u: 0, h: 120 }, look: [0, 0] };
  }
  const idx = floorMod(Math.trunc(finiteOr(legIndex, 0)), count);
  const nextIdx = (idx + 1) % count;
  const from = route.stops[idx] ?? route.stops[0];
  const to = route.stops[nextIdx] ?? from;
  if (!from || !to) {
    return { pos: { ts0: 0, s: 0, u: 0, h: 120 }, look: [0, 0] };
  }

  const eased = smoothstep(0, 1, clamp(finiteOr(t, 0), 0, 1));
  const circ = positiveOr(route.circumferenceM, DEFAULT_CIRC_M);
  const ds = deltaPosS(from.pos, to.pos, circ);
  const du = to.pos.u - from.pos.u;
  const dh = to.pos.h - from.pos.h;

  // Pre-reduce extreme Float64 `ts0` (up to `1e308`) modulo `tiles` so `normalisePos` carry never rounds away.
  const circTiles = circ / TILE_BASE_M;
  const rawTs0 = finiteOr(from.pos.ts0, 0);
  const ts0Floor = Math.floor(rawTs0);
  const modTs0 = circTiles > 0 && Number.isFinite(circTiles) ? floorMod(ts0Floor, circTiles) : 0;
  const stepped = normalisePos(
    {
      ts0: modTs0 + (rawTs0 - ts0Floor),
      s: finiteOr(from.pos.s, 0) + ds * eased,
      u: finiteOr(from.pos.u, 0) + du * eased,
      h: Math.max(5, finiteOr(from.pos.h, 120) + dh * eased),
    },
    circ,
  );

  const yawDelta = signedAngleDiffRad(from.look[0], to.look[0]);
  const yaw = wrapAngleRad(from.look[0] + yawDelta * eased);
  const pitch = cleanZero(clamp(from.look[1] + (to.look[1] - from.look[1]) * eased, -1.2, 1.2));

  return {
    pos: {
      ts0: cleanZero(stepped.ts0),
      s: cleanZero(stepped.s),
      u: cleanZero(stepped.u),
      h: cleanZero(stepped.h),
    },
    look: [yaw, pitch],
  };
}

export function createTourState(
  route: ResolvedTourRoute,
  options: { readonly playing?: boolean; readonly speed?: TourSpeed } = {},
): TourPlaybackState {
  const firstStop = route.stops[0] ?? {
    id: 'origin',
    name: 'Origin',
    caption: '',
    pos: { ts0: 0, s: 0, u: 0, h: 120 },
    look: [0, 0] as const,
    dwellS: 4,
  };
  const nextStop = route.stops[1] ?? firstStop;
  const pose = evaluateTourLegPose(route, 0, 0);
  return {
    route,
    playing: options.playing ?? false,
    speed: options.speed ?? 1,
    legIndex: 0,
    legElapsedS: 0,
    legProgress: 0,
    pauseReason: null,
    pos: pose.pos,
    look: pose.look,
    activeStop: firstStop,
    nextStop,
  };
}

export function stepTourState(state: TourPlaybackState, dtS: number): TourPlaybackState {
  if (!state.playing || state.route.stops.length === 0) return state;
  const dt = Math.max(0, clamp(finiteOr(dtS, 0), 0, 0.5)) * state.speed;
  if (dt <= 0) return state;

  const count = state.route.stops.length;
  let legIdx = floorMod(state.legIndex, count);
  let elapsed = state.legElapsedS + dt;

  // Advance cleanly across leg boundaries without losing residual delta time.
  for (let guard = 0; guard < count + 2; guard++) {
    const dur = positiveOr(state.route.legDurationsS[legIdx], 4);
    if (elapsed < dur) break;
    elapsed -= dur;
    legIdx = (legIdx + 1) % count;
  }

  const activeDur = positiveOr(state.route.legDurationsS[legIdx], 4);
  const progress = cleanZero(clamp(elapsed / activeDur, 0, 1));
  const pose = evaluateTourLegPose(state.route, legIdx, progress);
  const activeStop = state.route.stops[legIdx] ?? state.activeStop;
  const nextStop = state.route.stops[(legIdx + 1) % count] ?? activeStop;

  return {
    ...state,
    legIndex: legIdx,
    legElapsedS: cleanZero(elapsed),
    legProgress: progress,
    pos: pose.pos,
    look: pose.look,
    activeStop,
    nextStop,
  };
}

export function jumpTourToStop(state: TourPlaybackState, targetIndex: number): TourPlaybackState {
  const count = state.route.stops.length;
  if (count === 0) return state;
  const legIdx = floorMod(Math.trunc(finiteOr(targetIndex, 0)), count);
  const pose = evaluateTourLegPose(state.route, legIdx, 0);
  const activeStop = state.route.stops[legIdx] ?? state.activeStop;
  const nextStop = state.route.stops[(legIdx + 1) % count] ?? activeStop;
  return {
    ...state,
    legIndex: legIdx,
    legElapsedS: 0,
    legProgress: 0,
    pos: pose.pos,
    look: pose.look,
    activeStop,
    nextStop,
  };
}

export function formatTourDistanceM(meters: number): string {
  const m = Math.abs(finiteOr(meters, 0));
  if (m >= 1_000_000) return `${(m / 1_000_000).toFixed(2)} Mm`;
  if (m >= 10_000) return `${(m / 1_000).toFixed(1)} km`;
  if (m >= 1_000) return `${(m / 1_000).toFixed(2)} km`;
  return `${Math.round(m)} m`;
}

export function routePointPolar(
  cx: number,
  cy: number,
  radius: number,
  angleRad: number,
): { readonly x: number; readonly y: number } {
  const a = finiteOr(angleRad, 0);
  return {
    x: cleanZero(cx + radius * dsin(a)),
    y: cleanZero(cy - radius * dcos(a)),
  };
}
