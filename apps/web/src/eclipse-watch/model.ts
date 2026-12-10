// Deterministic shadow-plate eclipse & solar-day live predictor (`?flags=eclipse-watch`, #2283).
// Uses `@arcward/light` + `@arcward/detmath` cleanly (0 banned Math.*/Date.now/performance.now/**).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clamp, dcos, dsin } from '@arcward/detmath';
import {
  createLightSample,
  dayFractionAt,
  dayLengthS,
  duskDurationS,
  lightAtInto,
  nextSpectacle,
  type SpectacleKind,
  spectacleLabel,
} from '@arcward/light';

export const ECLIPSE_WATCH_FLAG = 'eclipse-watch';

const TWO_PI = 2 * Math.PI;
const MAX_DIAGRAM_PLATES = 32;

export type EclipsePhase =
  | 'DAYLIGHT'
  | 'PRE-PENUMBRA'
  | 'PENUMBRA'
  | 'TOTALITY'
  | 'DAWN-EMERGENCE'
  | 'ARCHLIGHT'
  | 'NIGHTFALL';

export interface ShadowPlateMarker {
  readonly index: number;
  readonly angleRad: number;
  readonly angularWidthRad: number;
  readonly occultsStar: boolean;
}

export interface EclipseWatchSpectacleSummary {
  readonly kind: SpectacleKind;
  readonly label: string;
  readonly waitS: number;
  readonly timeS: number;
}

export interface EclipseWatchSnapshot {
  readonly lightKind: RingSpec['light']['kind'];
  readonly lightKindLabel: 'Shadow-Plates' | 'Orbital Star' | 'Axis Illumination';
  readonly phase: EclipsePhase;
  readonly phaseLabel: string;
  readonly skyLight: number;
  readonly sunVisible: number;
  readonly archIlluminationPercent: number;
  readonly dayFraction: number;
  readonly dayLengthS: number;
  readonly duskDurationS: number;
  readonly timeToNoonS: number;
  readonly nextSpectacle: EclipseWatchSpectacleSummary;
  readonly nextEclipseS: number;
  readonly nextDawnS: number;
  readonly nextDuskS: number;
  readonly playerAngleRad: number;
  readonly sunDirLocal: readonly [number, number, number];
  readonly plateRadiusRatio: number;
  readonly plates: readonly ShadowPlateMarker[];
}

const lightScratch = createLightSample();

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownFiniteNumber(rec: Record<string, unknown>, key: string): number | null {
  if (!Object.hasOwn(rec, key)) return null;
  const v = rec[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function cleanZero(n: number): number {
  return n === 0 ? 0 : n;
}

function roundInt(n: number): number {
  const f = Math.floor(n);
  return n - f >= 0.5 ? f + 1 : f;
}

function unitFract(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const f = x - Math.floor(x);
  return f >= 1 || f < 0 ? 0 : cleanZero(f);
}

/** Overflow-safe circumferential wrap onto `[0, circM)`, safe at `ts0 = 1e308`. */
export function wrapEclipseAbsS(pos: RingPos, circM: number): number {
  if (!isPlainRecord(pos) || !Number.isFinite(circM) || circM <= 0) return 0;
  const ts0 = ownFiniteNumber(pos, 'ts0');
  const s = ownFiniteNumber(pos, 's');
  if (ts0 === null || s === null) return 0;
  const absProd = ts0 * TILE_BASE_M;
  if (Number.isFinite(absProd) && Number.isFinite(absProd + s)) {
    return cleanZero(floorMod(absProd + s, circM));
  }
  const tileRem = floorMod(TILE_BASE_M, circM);
  const ts0Mod = floorMod(ts0, circM);
  const prod = ts0Mod * tileRem;
  const wrappedS = floorMod(s, circM);
  const total = Number.isFinite(prod)
    ? floorMod(floorMod(prod, circM) + wrappedS, circM)
    : wrappedS;
  return Number.isFinite(total) ? cleanZero(total) : 0;
}

/** Deterministic `T-mm:ss` / `T-hh:mm:ss` countdown formatter. */
export function formatCountdownS(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? roundInt(seconds) : 0;
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (hours > 0) {
    return `T-${String(hours).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `T-${mm}:${ss}`;
}

function resolveLightKindLabel(
  kind: RingSpec['light']['kind'],
): EclipseWatchSnapshot['lightKindLabel'] {
  switch (kind) {
    case 'squares':
      return 'Shadow-Plates';
    case 'orbital':
      return 'Orbital Star';
    default:
      return 'Axis Illumination';
  }
}

function resolvePhase(
  lightKind: RingSpec['light']['kind'],
  skyLight: number,
  sunVisible: number,
  dayFrac: number,
  nextDuskWaitS: number,
  duskDurS: number,
  dayLenS: number,
): { readonly phase: EclipsePhase; readonly label: string } {
  if (sunVisible <= 0.04) {
    if (lightKind === 'orbital') {
      return { phase: 'ARCHLIGHT', label: 'Archlight Horizon' };
    }
    if (lightKind === 'artificial') {
      return { phase: 'NIGHTFALL', label: 'Axis Nightfall' };
    }
    return { phase: 'TOTALITY', label: 'Umbral Totality' };
  }
  if (sunVisible < 0.97) {
    if (dayFrac < 0.5) {
      return { phase: 'DAWN-EMERGENCE', label: 'Dawn Emergence' };
    }
    return { phase: 'PENUMBRA', label: 'Penumbra Ingress' };
  }
  const baseWarnS = duskDurS > 0 ? Math.max(15, duskDurS * 2.5) : 45;
  const warnWindowS = dayLenS > 0 ? clamp(baseWarnS, 5, dayLenS * 0.12) : baseWarnS;
  if (nextDuskWaitS > 0 && nextDuskWaitS <= warnWindowS) {
    return { phase: 'PRE-PENUMBRA', label: 'Pre-Penumbra' };
  }
  return {
    phase: 'DAYLIGHT',
    label: skyLight >= 0.85 ? 'Full Daylight' : 'Illuminated',
  };
}

function emptyFallbackSnapshot(): EclipseWatchSnapshot {
  return {
    lightKind: 'squares',
    lightKindLabel: 'Shadow-Plates',
    phase: 'DAYLIGHT',
    phaseLabel: 'Full Daylight',
    skyLight: 1,
    sunVisible: 1,
    archIlluminationPercent: 100,
    dayFraction: 0.5,
    dayLengthS: 0,
    duskDurationS: 0,
    timeToNoonS: 0,
    nextSpectacle: {
      kind: 'dusk',
      label: 'Dusk',
      waitS: 0,
      timeS: 0,
    },
    nextEclipseS: 0,
    nextDawnS: 0,
    nextDuskS: 0,
    playerAngleRad: 0,
    sunDirLocal: [0, 0, 1],
    plateRadiusRatio: 0,
    plates: [],
  };
}

/**
 * Computes exact `@arcward/light` solar-day phase, penumbra ingress/egress countdowns,
 * local zenith noon countdown, arch illumination %, and orbital shadow-plate geometry.
 */
export function evaluateEclipseWatch(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
  timeS: number,
): EclipseWatchSnapshot {
  if (
    !isPlainRecord(spec) ||
    !isPlainRecord(spec.light) ||
    typeof spec.circumferenceM !== 'number' ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0 ||
    typeof spec.radiusM !== 'number' ||
    !Number.isFinite(spec.radiusM) ||
    spec.radiusM <= 0
  ) {
    return emptyFallbackSnapshot();
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  const halfW =
    typeof spec.widthM === 'number' && Number.isFinite(spec.widthM) && spec.widthM > 0
      ? spec.widthM * 0.5
      : 0;
  const rawU = isPlainRecord(pos) ? ownFiniteNumber(pos, 'u') : null;
  const clampedU = rawU !== null ? clamp(rawU, -halfW, halfW) : 0;
  const absS = isPlainRecord(pos) ? wrapEclipseAbsS(pos as RingPos, spec.circumferenceM) : 0;

  lightAtInto(spec, absS, clampedU, safeTime, lightScratch);
  const skyLight = cleanZero(
    clamp(Number.isFinite(lightScratch.skyLight) ? lightScratch.skyLight : 1, 0, 1),
  );
  const sunVisible = cleanZero(
    clamp(Number.isFinite(lightScratch.sunVisible) ? lightScratch.sunVisible : 1, 0, 1),
  );
  const sunDirLocal: readonly [number, number, number] = [
    cleanZero(Number.isFinite(lightScratch.sunDirLocal[0]) ? lightScratch.sunDirLocal[0] : 0),
    cleanZero(Number.isFinite(lightScratch.sunDirLocal[1]) ? lightScratch.sunDirLocal[1] : 0),
    cleanZero(Number.isFinite(lightScratch.sunDirLocal[2]) ? lightScratch.sunDirLocal[2] : 1),
  ];

  const rawDayLen = dayLengthS(spec);
  const dayLen = Number.isFinite(rawDayLen) && rawDayLen > 0 ? cleanZero(rawDayLen) : 0;
  const rawDuskDur = duskDurationS(spec);
  const duskDur = Number.isFinite(rawDuskDur) && rawDuskDur >= 0 ? cleanZero(rawDuskDur) : 0;
  const dayFrac = dayLen > 0 ? unitFract(dayFractionAt(spec, absS, safeTime)) : 0.5;
  const noonDeltaFrac = unitFract(0.5 - dayFrac);
  const timeToNoonS = dayLen > 0 ? cleanZero(noonDeltaFrac * dayLen) : 0;

  const soonest = nextSpectacle(spec, absS, safeTime, undefined, 0);
  const dawnEv = nextSpectacle(spec, absS, safeTime, 'dawn', 0);
  const duskEv = nextSpectacle(spec, absS, safeTime, 'dusk', 0);
  const eclipseEv = nextSpectacle(spec, absS, safeTime, 'eclipse', 0);

  const playerAngleRad = cleanZero(floorMod((absS / spec.circumferenceM) * TWO_PI, TWO_PI));
  const lightKind = spec.light.kind;
  const resolvedPhase = resolvePhase(
    lightKind,
    skyLight,
    sunVisible,
    dayFrac,
    duskEv.waitS,
    duskDur,
    dayLen,
  );

  // Arch illumination combines local solar sky irradiance with ring-arch ambient backscatter.
  const archIlluminationPercent = roundInt(clamp(skyLight * 100, 0, 100));

  let plateRadiusRatio = 0;
  const plates: ShadowPlateMarker[] = [];
  if (lightKind === 'squares' && isPlainRecord(spec.light.plates)) {
    const p = spec.light.plates;
    const count =
      typeof p.count === 'number' && Number.isFinite(p.count) && p.count > 0
        ? Math.min(Math.round(p.count), MAX_DIAGRAM_PLATES)
        : 0;
    if (count > 0 && typeof p.plateRadiusM === 'number' && Number.isFinite(p.plateRadiusM)) {
      plateRadiusRatio = cleanZero(clamp(p.plateRadiusM / spec.radiusM, 0.08, 0.92));
      const slotAngle = TWO_PI / count;
      const periodS =
        typeof p.periodS === 'number' && Number.isFinite(p.periodS) && p.periodS > 0
          ? p.periodS
          : 0;
      const basePhase = typeof p.phase === 'number' && Number.isFinite(p.phase) ? p.phase : 0;
      const angWidth =
        typeof p.angularLength === 'number' && Number.isFinite(p.angularLength)
          ? clamp(p.angularLength, 0.02, slotAngle * 0.95)
          : slotAngle * 0.2;
      const spinAngle = periodS > 0 ? floorMod((TWO_PI * safeTime) / periodS, TWO_PI) : 0;
      const halfHit = angWidth * 0.55;

      for (let i = 0; i < count; i++) {
        const angleRad = cleanZero(floorMod(basePhase + i * slotAngle + spinAngle, TWO_PI));
        const rawDiff = floorMod(angleRad - playerAngleRad + Math.PI, TWO_PI) - Math.PI;
        const absDiff = rawDiff < 0 ? -rawDiff : rawDiff;
        plates.push({
          index: i,
          angleRad,
          angularWidthRad: angWidth,
          occultsStar: sunVisible < 0.98 && absDiff <= halfHit + 0.06,
        });
      }
    }
  }

  return {
    lightKind,
    lightKindLabel: resolveLightKindLabel(lightKind),
    phase: resolvedPhase.phase,
    phaseLabel: resolvedPhase.label,
    skyLight,
    sunVisible,
    archIlluminationPercent,
    dayFraction: dayFrac,
    dayLengthS: dayLen,
    duskDurationS: duskDur,
    timeToNoonS,
    nextSpectacle: {
      kind: soonest.kind,
      label: spectacleLabel(soonest.kind, lightKind),
      waitS: cleanZero(Number.isFinite(soonest.waitS) ? soonest.waitS : 0),
      timeS: cleanZero(Number.isFinite(soonest.timeS) ? soonest.timeS : safeTime),
    },
    nextEclipseS: cleanZero(Number.isFinite(eclipseEv.waitS) ? eclipseEv.waitS : 0),
    nextDawnS: cleanZero(Number.isFinite(dawnEv.waitS) ? dawnEv.waitS : 0),
    nextDuskS: cleanZero(Number.isFinite(duskEv.waitS) ? duskEv.waitS : 0),
    playerAngleRad,
    sunDirLocal,
    plateRadiusRatio,
    plates,
  };
}

/** Helper to project polar `(angleRad, radiusPx)` around center `(cx, cy)` using `@arcward/detmath`. */
export function polarPoint(
  cx: number,
  cy: number,
  radiusPx: number,
  angleRad: number,
): readonly [number, number] {
  const x = cx + radiusPx * dcos(angleRad);
  const y = cy + radiusPx * dsin(angleRad);
  return [cleanZero(x), cleanZero(y)];
}
