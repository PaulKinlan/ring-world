// Deterministic Ringworld Flycycle & Ship Time-Trial Courses (`?flags=flight-trials`, Refs #736, #1844).
// Uses `@arcward/core` + `@arcward/detmath` ONLY: 0 banned `Math.*`/`Date`/`**`, NaN/-0 safe.
import { deltaPosS, fromAbsS, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { datan2, dhypot, floorMod } from '@arcward/detmath';

export const FLIGHT_TRIALS_FLAG = 'flight-trials';
export const FLIGHT_TRIALS_TOGGLE_KEY = 'KeyT';
/** Maximum O'Neill Option B land+window strip pairs supported by flight-trial course placement. */
export const MAX_FLIGHT_TRIALS_OPTION_B_PAIRS = 12;

const DEG_PER_RAD = 180 / Math.PI;

export interface FlightGateSpec {
  readonly sFrac: number;
  readonly uFrac: number;
  readonly hM: number;
  readonly radiusM: number;
  readonly label: string;
}

export interface FlightCourseSpec {
  readonly id: string;
  readonly title: string;
  readonly ringClassHint: 'great' | 'small' | 'bishop';
  readonly summary: string;
  readonly goldS: number;
  readonly silverS: number;
  readonly bronzeS: number;
  readonly gates: readonly FlightGateSpec[];
}

export interface ResolvedFlightGate {
  readonly index: number;
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly label: string;
  readonly cumulativeDistM: number;
}

export interface GateTelemetry {
  readonly distanceM: number;
  readonly horizontalM: number;
  readonly altitudeDeltaM: number;
  readonly bearingDeg: number;
  readonly passed: boolean;
}

export const CURATED_FLIGHT_COURSES: readonly FlightCourseSpec[] = [
  {
    id: 'spill-mountain-rim-run',
    title: 'Spill-Mountain Rim Run',
    ringClassHint: 'great',
    summary: 'High-altitude dive along a great-ring escarpment into coastal air gates.',
    goldS: 42,
    silverS: 56,
    bronzeS: 75,
    gates: [
      { sFrac: 0.0, uFrac: 0.35, hM: 920, radiusM: 90, label: 'Summit Launch' },
      { sFrac: 0.00018, uFrac: 0.42, hM: 760, radiusM: 85, label: 'Ridge Saddle' },
      { sFrac: 0.00036, uFrac: 0.52, hM: 540, radiusM: 85, label: 'Basalt Chute' },
      { sFrac: 0.00054, uFrac: 0.48, hM: 310, radiusM: 85, label: 'Estuary Drop' },
      { sFrac: 0.00072, uFrac: 0.38, hM: 120, radiusM: 95, label: 'Sea Bar Finish' },
    ],
  },
  {
    id: 'arch-shadow-canyon-slalom',
    title: 'Arch-Shadow Canyon Slalom',
    ringClassHint: 'small',
    summary: 'Alternating S-curve valley slalom weaving under low bridge clouds.',
    goldS: 34,
    silverS: 45,
    bronzeS: 62,
    gates: [
      { sFrac: 0.12, uFrac: 0.0, hM: 140, radiusM: 75, label: 'Canyon Mouth' },
      { sFrac: 0.1204, uFrac: -0.18, hM: 185, radiusM: 70, label: 'Port Oxbow' },
      { sFrac: 0.1208, uFrac: 0.2, hM: 210, radiusM: 70, label: 'Starboard Bend' },
      { sFrac: 0.1212, uFrac: -0.14, hM: 160, radiusM: 70, label: 'Mist Spire' },
      { sFrac: 0.1216, uFrac: 0.0, hM: 95, radiusM: 80, label: 'Delta Gate' },
    ],
  },
  {
    id: 'kzinti-sky-glider-climb',
    title: 'Kzinti Sky-Glider Thermal Climb',
    ringClassHint: 'small',
    summary: 'Ascending spiral from valley thermals up toward high arch overlook strata.',
    goldS: 46,
    silverS: 60,
    bronzeS: 80,
    gates: [
      { sFrac: 0.31, uFrac: -0.05, hM: 65, radiusM: 80, label: 'Thermal Entry' },
      { sFrac: 0.3103, uFrac: 0.12, hM: 320, radiusM: 85, label: 'Updraft Core' },
      { sFrac: 0.3106, uFrac: -0.08, hM: 690, radiusM: 90, label: 'Cloud Shelf' },
      { sFrac: 0.3109, uFrac: 0.14, hM: 1120, radiusM: 95, label: 'Anvil Crest' },
      { sFrac: 0.3112, uFrac: 0.0, hM: 1480, radiusM: 105, label: 'Zenith Overlook' },
    ],
  },
  {
    id: 'supersonic-chord-sprint',
    title: 'Supersonic Chord Sprint',
    ringClassHint: 'bishop',
    summary: 'Ring-seam crossing low-deck dash aligned straight along spinward azimuth.',
    goldS: 28,
    silverS: 38,
    bronzeS: 52,
    gates: [
      { sFrac: 0.9988, uFrac: 0.0, hM: 110, radiusM: 90, label: 'West Seam Gate' },
      { sFrac: 0.9994, uFrac: 0.04, hM: 135, radiusM: 85, label: 'Boundary Shear' },
      { sFrac: 0.0, uFrac: 0.0, hM: 150, radiusM: 85, label: 'Prime Datum s=0' },
      { sFrac: 0.0006, uFrac: -0.04, hM: 130, radiusM: 85, label: 'Spinward Plume' },
      { sFrac: 0.0012, uFrac: 0.0, hM: 105, radiusM: 95, label: 'East Strip Finish' },
    ],
  },
];

export function cleanZero(n: number): number {
  return n === 0 ? 0 : n;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? cleanZero(v) : fallback;
}

export function courseForId(id: string): FlightCourseSpec | undefined {
  return CURATED_FLIGHT_COURSES.find((c) => c.id === id);
}

export function defaultCourseForRing(spec: RingSpec | null | undefined): FlightCourseSpec {
  const hint = spec?.ringClass;
  const matched = CURATED_FLIGHT_COURSES.find((c) => c.ringClassHint === hint);
  if (matched) return matched;
  const first = CURATED_FLIGHT_COURSES[0];
  if (!first) {
    throw new Error('Expected at least one curated flight course');
  }
  return first;
}

/**
 * Resolves the number of alternating O'Neill Option B land+window strip pairs (`0` for open rings
 * or Option A `bands < 2`, `3` for defaulted/non-finite `oneill-banded-v1`, capped at `12`).
 */
export function resolveFlightTrialsOptionBPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const hasExplicit = typeof spec.bands === 'number' && Number.isFinite(spec.bands);
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  const rawBands = hasExplicit
    ? Math.floor(spec.bands as number)
    : gen === 'oneill-banded-v1'
      ? 6
      : 1;
  if (rawBands < 2) return 0;
  const pairs = rawBands % 2 === 0 ? rawBands / 2 : rawBands;
  return Math.min(MAX_FLIGHT_TRIALS_OPTION_B_PAIRS, Math.max(1, pairs));
}

/** True when normalized circumferential fraction `sFrac` lies inside an Option B glass window bay. */
export function isFlightTrialsSFracOnOptionBWindow(
  sFrac: number,
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): boolean {
  const pairs = resolveFlightTrialsOptionBPairs(spec);
  if (pairs <= 0 || !Number.isFinite(sFrac)) return false;
  const stripCount = pairs * 2;
  const norm = floorMod(sFrac, 1);
  const idx = floorMod(Math.floor(norm * stripCount), stripCount);
  return idx % 2 === 1;
}

/**
 * Snaps normalized `sFrac` cleanly onto the nearest solid Option B land strip (with a 15% strip
 * inset from glass mullions) when `spec` is an O'Neill Option B cylinder; passes through unchanged
 * for open rings and Option A cylinders.
 */
export function snapFlightTrialsSFracToLand(
  sFrac: number,
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  const norm = floorMod(finiteOr(sFrac, 0), 1);
  const pairs = resolveFlightTrialsOptionBPairs(spec);
  if (pairs <= 0) return cleanZero(norm);
  const stripCount = pairs * 2;
  const stripWidth = 1 / stripCount;
  const idx = floorMod(Math.floor(norm * stripCount), stripCount);
  if (idx % 2 === 0) return cleanZero(norm);
  const localPos = norm - idx * stripWidth;
  const inset = stripWidth * 0.15;
  const snapped =
    localPos < stripWidth * 0.5
      ? (idx - 1) * stripWidth + (stripWidth - inset)
      : (idx + 1) * stripWidth + inset;
  return cleanZero(floorMod(snapped, 1));
}

/** Wraps `(pos.ts0, pos.s)` into `[0, circumferenceM)` without IEEE-754 overflow on huge `ts0`/`s`. */
export function wrapFlightTrialsAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const tilePart =
    Number.isFinite(pos.ts0) && Number.isFinite(tilesPerRing) && tilesPerRing > 0
      ? floorMod(pos.ts0, tilesPerRing) * TILE_BASE_M
      : 0;
  const tileWrapped = Number.isFinite(tilePart) ? floorMod(tilePart, circumferenceM) : 0;
  const sWrapped = Number.isFinite(pos.s) ? floorMod(pos.s, circumferenceM) : 0;
  const sum = tileWrapped + sWrapped;
  const wrapped = Number.isFinite(sum)
    ? floorMod(sum, circumferenceM)
    : floorMod(tileWrapped, circumferenceM);
  return cleanZero(wrapped);
}

/**
 * Seam-safe signed delta along `s` in `[-circumferenceM/2, circumferenceM/2]` that preserves
 * canonical `deltaPosS` bit-for-bit on normal coordinates and falls back to overflow-safe modular
 * wrapping when `ts0` or `s` is near IEEE-754 limits (`1e305` / `1e308`).
 */
export function wrapFlightTrialsDeltaS(
  from: Readonly<RingPos>,
  to: Readonly<RingPos>,
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const maxSafeTile = 1e11;
  if (
    Math.abs(from.ts0) <= maxSafeTile &&
    Math.abs(to.ts0) <= maxSafeTile &&
    Math.abs(from.s) <= circumferenceM * 4 &&
    Math.abs(to.s) <= circumferenceM * 4
  ) {
    const fast = deltaPosS(from, to, circumferenceM);
    if (Number.isFinite(fast)) return cleanZero(fast);
  }
  const a = wrapFlightTrialsAbsS(from, circumferenceM);
  const b = wrapFlightTrialsAbsS(to, circumferenceM);
  let d = floorMod(b - a, circumferenceM);
  if (d > circumferenceM * 0.5) d -= circumferenceM;
  return cleanZero(d);
}

/** Resolves curated normalized gate coordinates safely onto `spec` (`0` NaN/-0, Option B land-snapped). */
export function resolveCourseGates(
  course: FlightCourseSpec,
  spec: RingSpec | null | undefined,
): readonly ResolvedFlightGate[] {
  const c =
    spec && Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
      ? spec.circumferenceM
      : 31_415_926;
  const halfW =
    spec && Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM * 0.5 : 160_000;
  const maxCylinderH =
    spec?.ends === 'caps' && Number.isFinite(spec.radiusM) && spec.radiusM > 20
      ? spec.radiusM * 0.88
      : Number.POSITIVE_INFINITY;

  const out: ResolvedFlightGate[] = [];
  let prevPos: RingPos | null = null;
  let totalDistM = 0;

  for (let i = 0; i < course.gates.length; i++) {
    const g = course.gates[i];
    if (!g) continue;
    const safeSFrac = snapFlightTrialsSFracToLand(finiteOr(g.sFrac, 0), spec);
    const absS = safeSFrac * c;
    const u = Math.max(-halfW, Math.min(halfW, finiteOr(g.uFrac, 0) * halfW));
    const h = Math.min(maxCylinderH, Math.max(5, finiteOr(g.hM, 100)));
    const pos = fromAbsS(absS, c, u, h);
    if (prevPos) {
      const ds = wrapFlightTrialsDeltaS(prevPos, pos, c);
      const du = pos.u - prevPos.u;
      const dh = pos.h - prevPos.h;
      const horiz = dhypot(ds, du);
      totalDistM += dhypot(horiz, dh);
    }
    prevPos = pos;
    out.push({
      index: out.length,
      pos: {
        ts0: cleanZero(pos.ts0),
        s: cleanZero(pos.s),
        u: cleanZero(pos.u),
        h: cleanZero(pos.h),
      },
      radiusM: Math.max(10, finiteOr(g.radiusM, 80)),
      label: g.label,
      cumulativeDistM: cleanZero(totalDistM),
    });
  }
  return out;
}

/**
 * Computes seam-safe, overflow-safe distance and spinward bearing `[0, 360)` from `pos` to `gate`.
 */
export function gateProgressAndBearing(
  pos: RingPos | null | undefined,
  gate: ResolvedFlightGate,
  spec: RingSpec | null | undefined,
): GateTelemetry {
  if (
    !pos ||
    !gate?.pos ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(pos.h) ||
    !Number.isFinite(gate.pos.ts0) ||
    !Number.isFinite(gate.pos.s) ||
    !Number.isFinite(gate.pos.u) ||
    !Number.isFinite(gate.pos.h)
  ) {
    return {
      distanceM: Number.POSITIVE_INFINITY,
      horizontalM: Number.POSITIVE_INFINITY,
      altitudeDeltaM: 0,
      bearingDeg: 0,
      passed: false,
    };
  }
  const c =
    spec && Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
      ? spec.circumferenceM
      : 31_415_926;
  const ds = wrapFlightTrialsDeltaS(pos, gate.pos, c);
  const du = cleanZero(gate.pos.u - pos.u);
  const dh = cleanZero(gate.pos.h - pos.h);
  const horizontalM = cleanZero(dhypot(ds, du));
  const distanceM = cleanZero(dhypot(horizontalM, dh));
  const bearingDeg = cleanZero(floorMod(datan2(du, ds) * DEG_PER_RAD, 360));
  return {
    distanceM,
    horizontalM,
    altitudeDeltaM: dh,
    bearingDeg,
    passed: Number.isFinite(distanceM) && distanceM <= gate.radiusM,
  };
}
