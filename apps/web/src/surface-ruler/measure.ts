import { absS, deltaPosS, fromAbsS, type RingPos, type RingSpec, wrapAbsS } from '@arcward/core';
import { clamp, datan2, dsqrt, floorMod } from '@arcward/detmath';

export interface SurfacePin {
  readonly pos: RingPos;
  readonly label: string;
}

export interface CurvatureSample {
  readonly fraction: number;
  readonly distanceM: number;
  readonly curvatureRiseM: number;
  readonly groundDeltaM: number;
}

export interface SurveyMeasurement {
  readonly dsM: number;
  readonly duM: number;
  readonly horizontalDistM: number;
  readonly bearingDeg: number;
  readonly deltaHeightM: number;
  readonly gradePct: number;
  readonly curvatureRiseM: number;
  readonly walkEtaS: number;
  readonly flycycleEtaS: number;
  readonly shipEtaS: number;
  readonly curve: readonly CurvatureSample[];
}

export interface StoredSurveyPins {
  readonly pinA: SurfacePin | null;
  readonly pinB: SurfacePin | null;
}

export const SURFACE_RULER_STORAGE_KEY = 'arcward.surface-ruler.pins.v1';
export const WALK_SPEED_MPS = 5;
export const FLYCYCLE_SPEED_MPS = 90;
export const SHIP_SPEED_MPS = 600;

const RAD_TO_DEG = 180 / Math.PI;
const CURVE_SAMPLE_COUNT = 17;

function cleanZero(n: number): number {
  return n === 0 ? 0 : n;
}

function absVal(n: number): number {
  return n < 0 ? -n : n;
}

/** Overflow-safe Euclidean 2D norm via `@arcward/detmath` (`0` banned `Math.*`). */
function safeHypot2(a: number, b: number): number {
  const aa = absVal(a);
  const bb = absVal(b);
  const hi = Math.max(aa, bb);
  const lo = Math.min(aa, bb);
  if (hi === 0) return 0;
  if (hi <= 1e100) {
    return dsqrt(hi * hi + lo * lo);
  }
  const r = lo / hi;
  return hi * dsqrt(1 + r * r);
}

/** Sanitizes an untrusted or partial `RingPos` into finite normalized coordinates with `+0`. */
export function sanitizeRingPos(
  raw: Partial<RingPos> | null | undefined,
  circumferenceM: number,
): RingPos {
  if (!raw || typeof raw !== 'object') {
    return { ts0: 0, s: 0, u: 0, h: 0 };
  }
  const s = Number.isFinite(raw.s) ? cleanZero(raw.s as number) : 0;
  const ts0 = Number.isFinite(raw.ts0) ? cleanZero(raw.ts0 as number) : 0;
  const u = Number.isFinite(raw.u) ? cleanZero(raw.u as number) : 0;
  const h = Number.isFinite(raw.h) ? cleanZero(raw.h as number) : 0;
  const basePos: RingPos = { ts0, s, u, h };
  if (Number.isFinite(circumferenceM) && circumferenceM > 0) {
    const wrappedAbs = wrapAbsS(absS(basePos), circumferenceM);
    const rebuilt = fromAbsS(wrappedAbs, circumferenceM, u, h);
    return {
      ts0: cleanZero(rebuilt.ts0),
      s: cleanZero(rebuilt.s),
      u: cleanZero(rebuilt.u),
      h: cleanZero(rebuilt.h),
    };
  }
  return basePos;
}

/** Computes exact Ringworld surface distance, Rule-7 upward ground curvature rise, bearing, grade, and ETAs. */
export function measureSurfaceSurvey(
  pinA: SurfacePin,
  pinB: SurfacePin,
  spec: Pick<RingSpec, 'radiusM' | 'circumferenceM'>,
): SurveyMeasurement {
  const circ =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 1;
  const radius = Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : 1;

  const dsM = cleanZero(deltaPosS(pinA.pos, pinB.pos, circ));
  const duM = cleanZero(pinB.pos.u - pinA.pos.u);
  const horizontalDistM = safeHypot2(dsM, duM);

  // Spinward (+s) = 0 deg, +u Rimward = 90 deg, Anti-Spinward = 180 deg, -u = 270 deg.
  const bearingDeg =
    horizontalDistM > 0 ? cleanZero(floorMod(datan2(duM, dsM) * RAD_TO_DEG, 360)) : 0;

  const deltaHeightM = cleanZero(pinB.pos.h - pinA.pos.h);
  const gradePct =
    horizontalDistM > 0.01 ? clamp((deltaHeightM / horizontalDistM) * 100, -999, 999) : 0;

  // Rule 7 exact upward curvature rise: rise = d^2 / (2 * r).
  const curvatureRiseM = (horizontalDistM * horizontalDistM) / (2 * radius);

  const curve: CurvatureSample[] = [];
  for (let i = 0; i < CURVE_SAMPLE_COUNT; i++) {
    const frac = i / (CURVE_SAMPLE_COUNT - 1);
    const d = horizontalDistM * frac;
    curve.push({
      fraction: frac,
      distanceM: d,
      curvatureRiseM: (d * d) / (2 * radius),
      groundDeltaM: deltaHeightM * frac,
    });
  }

  return {
    dsM,
    duM,
    horizontalDistM,
    bearingDeg,
    deltaHeightM,
    gradePct,
    curvatureRiseM,
    walkEtaS: horizontalDistM / WALK_SPEED_MPS,
    flycycleEtaS: horizontalDistM / FLYCYCLE_SPEED_MPS,
    shipEtaS: horizontalDistM / SHIP_SPEED_MPS,
    curve,
  };
}

function getSafeStorage(
  explicit?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  if (explicit !== undefined) return explicit;
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

function parsePin(raw: unknown, circumferenceM: number, fallbackLabel: string): SurfacePin | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  if (!Object.hasOwn(rec, 'pos') || typeof rec.pos !== 'object' || rec.pos === null) {
    return null;
  }
  const rawPos = rec.pos as Record<string, unknown>;
  if (
    !Number.isFinite(rawPos.ts0) ||
    !Number.isFinite(rawPos.s) ||
    !Number.isFinite(rawPos.u) ||
    !Number.isFinite(rawPos.h)
  ) {
    return null;
  }
  const pos = sanitizeRingPos(
    {
      ts0: rawPos.ts0 as number,
      s: rawPos.s as number,
      u: rawPos.u as number,
      h: rawPos.h as number,
    },
    circumferenceM,
  );
  const label =
    Object.hasOwn(rec, 'label') && typeof rec.label === 'string' && rec.label.trim().length > 0
      ? rec.label.trim().slice(0, 48)
      : fallbackLabel;
  return { pos, label };
}

export function loadStoredSurveyPins(
  spec: Pick<RingSpec, 'circumferenceM'>,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): StoredSurveyPins {
  const store = getSafeStorage(storage);
  if (!store) return { pinA: null, pinB: null };
  try {
    const rawText = store.getItem(SURFACE_RULER_STORAGE_KEY);
    if (!rawText) return { pinA: null, pinB: null };
    const parsed: unknown = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object') return { pinA: null, pinB: null };
    const obj = parsed as Record<string, unknown>;
    return {
      pinA: Object.hasOwn(obj, 'pinA') ? parsePin(obj.pinA, spec.circumferenceM, 'Pin A') : null,
      pinB: Object.hasOwn(obj, 'pinB') ? parsePin(obj.pinB, spec.circumferenceM, 'Pin B') : null,
    };
  } catch {
    return { pinA: null, pinB: null };
  }
}

export function saveStoredSurveyPins(
  pinA: SurfacePin | null,
  pinB: SurfacePin | null,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): void {
  const store = getSafeStorage(storage);
  if (!store) return;
  try {
    store.setItem(SURFACE_RULER_STORAGE_KEY, JSON.stringify({ pinA, pinB }));
  } catch {
    // Ignore storage quota or sandbox denials.
  }
}

export function clearStoredSurveyPins(
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): void {
  const store = getSafeStorage(storage);
  if (!store) return;
  try {
    store.removeItem(SURFACE_RULER_STORAGE_KEY);
  } catch {
    // Ignore storage quota or sandbox denials.
  }
}
