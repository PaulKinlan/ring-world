// Deterministic Ringworld Celestial Astrolabe & Star-Compass math (issue #736).
// Uses @arcward/light + @arcward/detmath only (0 banned Math.*/Date/** calls),
// wraps ring-seam coordinates cleanly, and guards all non-finite inputs.

import {
  absS,
  type LightSample,
  type RingPos,
  type RingSpec,
  type WorldAddress,
} from '@arcward/core';
import { clamp, datan2, dsqrt, floorMod } from '@arcward/detmath';
import {
  createLightSample,
  dayFractionAt,
  dayLengthS,
  lightAtInto,
  nextSpectacle,
} from '@arcward/light';
import { formatPostcardClock, formatPostcardUrl } from '../postcard/compose.ts';
import { addressFromView } from '../world.ts';

const PI = Math.PI;
const DEG_PER_RAD = 180 / PI;

export type RingCardinalLabel =
  | 'Spinward (+S)'
  | 'North Rim (+U)'
  | 'Anti-Spin (-S)'
  | 'South Rim (-U)';

export interface StarCompassFix {
  readonly ring: string;
  readonly summaryLine: string;
  readonly shareUrl: string;
  readonly clock: string;
}

export interface StarCompassSnapshot {
  readonly scheme: 'squares' | 'orbital' | 'artificial';
  /** Local day fraction in [0, 1): 0 = midnight / totality, 0.5 = solar noon. */
  readonly dayFraction: number;
  readonly dayLengthS: number;
  /** Shadow-square angular phase dial angle in [0, 360) deg. */
  readonly phaseDialDeg: number;
  /** Angular width of one shadow-square slot/plate in degrees (0 for non-squares). */
  readonly shadowSquareSpanDeg: number;
  /** Visible solar disc fraction in [0, 1]. */
  readonly sunVisible: number;
  /** Sky luminance factor in [0, 1]. */
  readonly skyLight: number;
  /** Star altitude above the local ring plane in [-90, +90] deg. */
  readonly starAltitudeDeg: number;
  /** Star azimuth bearing in [0, 360) deg (0 = North Rim +U, 90 = Spinward +S). */
  readonly starBearingDeg: number;
  /** Player look azimuth bearing in [0, 360) deg (0 = +U, 90 = +S). */
  readonly lookBearingDeg: number;
  /** Nearest Ringworld cardinal direction aligned with player look. */
  readonly cardinalLabel: RingCardinalLabel;
  /** Signed angular offset in (-180, +180] from Spinward (+S). */
  readonly spinwardDeltaDeg: number;
  readonly nextSpectacleLabel: string;
  readonly nextSpectacleWaitS: number;
  readonly wrappedSM: number;
  readonly safeUM: number;
  readonly safeHM: number;
  readonly fix: StarCompassFix;
}

export interface ComputeStarCompassOptions {
  readonly address?: WorldAddress;
  readonly origin?: string;
  readonly scratch?: LightSample;
}

const SHARED_SCRATCH = createLightSample();

function finiteOr(x: number, fallback: number): number {
  return Number.isFinite(x) ? x : fallback;
}

function normZero(x: number): number {
  return x === 0 ? 0 : x;
}

/** Classifies a bearing in [0, 360) deg (0 = +U North Rim, 90 = +S Spinward) into Ringworld cardinals. */
export function ringCardinalForBearing(bearingDeg: number): RingCardinalLabel {
  const b = floorMod(finiteOr(bearingDeg, 90), 360);
  if (b >= 45 && b < 135) return 'Spinward (+S)';
  if (b >= 135 && b < 225) return 'South Rim (-U)';
  if (b >= 225 && b < 315) return 'Anti-Spin (-S)';
  return 'North Rim (+U)';
}

/** Builds a clean astronomical Ring-Address fix string & shareable URL (safe when origin is empty/'null'). */
export function buildAstronomicalFix(
  spec: RingSpec | undefined | null,
  address: WorldAddress | undefined | null,
  pos: RingPos,
  look: readonly [number, number],
  timeS: number,
  starAltitudeDeg: number,
  starBearingDeg: number,
  dayFraction: number,
  origin?: string,
): StarCompassFix {
  const safeOrigin =
    typeof origin === 'string' && origin && origin !== 'null' ? origin : 'https://arcward.app';
  const baseAddr: WorldAddress = address ?? {
    ring: spec?.name ?? 'arcward-ring',
    overrides: {},
    flags: [],
  };
  const viewAddr =
    spec && Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
      ? addressFromView(spec, baseAddr, {
          pos,
          look: [finiteOr(look[0], 0), finiteOr(look[1], 0)],
          timeS: finiteOr(timeS, 0),
        })
      : baseAddr;
  const withTime: WorldAddress = { ...viewAddr, t: clamp(finiteOr(dayFraction, 0.5), 0, 0.999999) };
  const { fullUrl: shareUrl } = formatPostcardUrl(withTime, safeOrigin);
  const clock = formatPostcardClock(withTime.t) || '12:00';
  const summaryLine = `${withTime.ring} · T${clock} · ★ Alt ${starAltitudeDeg.toFixed(1)}° Az ${starBearingDeg.toFixed(0)}° · ${shareUrl}`;
  return {
    ring: withTime.ring,
    summaryLine,
    shareUrl,
    clock,
  };
}

/**
 * Computes deterministic Ringworld Celestial Astrolabe & Star-Compass state for `spec` at `(pos, look, timeS)`.
 */
export function computeStarCompass(
  spec: RingSpec | undefined | null,
  pos: RingPos | undefined | null,
  look: readonly [number, number] | undefined | null,
  timeS: number,
  opts: ComputeStarCompassOptions = {},
): StarCompassSnapshot {
  const safePos: RingPos =
    pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
      ? pos
      : { ts0: 0, s: 0, u: 0, h: 0 };
  const safeYaw = look && Number.isFinite(look[0]) ? look[0] : 0;
  const safePitch = look && Number.isFinite(look[1]) ? look[1] : 0;
  const safeTS = finiteOr(timeS, 0);

  const hasValidSpec =
    Boolean(spec?.light) &&
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0;

  const wrappedSM = hasValidSpec && spec ? floorMod(absS(safePos), spec.circumferenceM) : 0;
  const safeUM = safePos.u;
  const safeHM = safePos.h;
  const scratch = opts.scratch ?? SHARED_SCRATCH;

  let dayFrac = 0.5;
  let dayLen = 0;
  let sunVisible = 1;
  let skyLight = 1;
  let sunS = 0;
  let sunU = 0;
  let sunUp = 1;
  let nextLabel = 'Noon';
  let nextWaitS = 0;
  let spanDeg = 0;
  let scheme: 'squares' | 'orbital' | 'artificial' = 'squares';

  if (hasValidSpec && spec) {
    scheme =
      spec.light.kind === 'squares' ||
      spec.light.kind === 'orbital' ||
      spec.light.kind === 'artificial'
        ? spec.light.kind
        : 'artificial';
    const rawLen = dayLengthS(spec);
    dayLen = Number.isFinite(rawLen) && rawLen > 0 ? rawLen : 0;
    const rawFrac = dayFractionAt(spec, wrappedSM, safeTS);
    dayFrac = Number.isFinite(rawFrac) ? floorMod(rawFrac, 1) : 0.5;

    lightAtInto(spec, wrappedSM, safeUM, safeTS, scratch);
    sunVisible = Number.isFinite(scratch.sunVisible) ? clamp(scratch.sunVisible, 0, 1) : 1;
    skyLight = Number.isFinite(scratch.skyLight) ? clamp(scratch.skyLight, 0, 1) : 1;
    sunS = Number.isFinite(scratch.sunDirLocal[0]) ? scratch.sunDirLocal[0] : 0;
    sunU = Number.isFinite(scratch.sunDirLocal[1]) ? scratch.sunDirLocal[1] : 0;
    sunUp = Number.isFinite(scratch.sunDirLocal[2]) ? scratch.sunDirLocal[2] : 1;

    const specEv = nextSpectacle(spec, wrappedSM, safeTS, undefined, 0);
    nextLabel = specEv.label;
    nextWaitS = Number.isFinite(specEv.waitS) && specEv.waitS >= 0 ? specEv.waitS : 0;

    if (spec.light.kind === 'squares' && Number.isFinite(spec.light.plates.angularLength)) {
      spanDeg = Math.max(0, spec.light.plates.angularLength * DEG_PER_RAD);
    }
  }

  const horiz = dsqrt(sunS * sunS + sunU * sunU);
  const starAltitudeDeg = normZero(datan2(sunUp, horiz) * DEG_PER_RAD);
  const starBearingDeg = normZero(
    horiz > 1e-9 ? floorMod(datan2(sunS, sunU) * DEG_PER_RAD, 360) : 90,
  );
  // Look yaw = 0 faces Spinward (+S -> bearing 90 deg); yaw increases clockwise toward -U (South Rim).
  const lookBearingDeg = normZero(floorMod(90 + safeYaw * DEG_PER_RAD, 360));
  const cardinalLabel = ringCardinalForBearing(lookBearingDeg);
  const rawDelta = floorMod(lookBearingDeg - 90 + 180, 360) - 180;
  const spinwardDeltaDeg = normZero(rawDelta <= -180 ? 180 : rawDelta);

  const fix = buildAstronomicalFix(
    spec,
    opts.address,
    safePos,
    [safeYaw, safePitch],
    safeTS,
    starAltitudeDeg,
    starBearingDeg,
    dayFrac,
    opts.origin,
  );

  return {
    scheme,
    dayFraction: normZero(dayFrac),
    dayLengthS: dayLen,
    phaseDialDeg: normZero(dayFrac * 360),
    shadowSquareSpanDeg: spanDeg,
    sunVisible,
    skyLight,
    starAltitudeDeg,
    starBearingDeg,
    lookBearingDeg,
    cardinalLabel,
    spinwardDeltaDeg,
    nextSpectacleLabel: nextLabel,
    nextSpectacleWaitS: nextWaitS,
    wrappedSM,
    safeUM,
    safeHM,
    fix,
  };
}
