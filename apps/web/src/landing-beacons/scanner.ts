// Deterministic landing-zone terrain flatness scanner & approach glide-slope classifier
// (`?flags=landing-beacons`, Refs #331, #1115). Strictly 0 banned Math.*/** / Date calls.
import { absS, deltaPosS, floorMod, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import type { LandingBeaconRenderInput } from './render-bridge.ts';

export type ApproachStatus = 'TOUCHDOWN' | 'CLEAR' | 'APPROACH' | 'STEEP' | 'CRUISE';

export interface ScannedLandingPad {
  readonly id: number;
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly slopeDeg: number;
  readonly clearanceClear: boolean;
}

export interface ApproachGuidance {
  readonly padId: number;
  readonly status: ApproachStatus;
  readonly distanceM: number;
  readonly aglM: number;
  readonly glideSlopeDeg: number;
  readonly forwardS: number;
  readonly lateralU: number;
}

const MAX_CANDIDATES = 18;
const MAX_RETURNED_PADS = 8;
const RAD_TO_DEG = 57.29577951308232;

function clampFinite(v: number | undefined, lo: number, hi: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(lo, Math.min(hi, v));
}

function nextScanRand01(state: { value: number }): number {
  let z = (state.value + 0x9e37_79b9) | 0;
  state.value = z;
  z = Math.imul(z ^ (z >>> 16), 0x85eb_ca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2_ae35);
  return ((z ^ (z >>> 16)) >>> 0) / 4_294_967_296;
}

/** Fast rational atan(x) -> degrees for non-negative slopes (error <= 0.25 deg, 0 Math.atan). */
function positiveSlopeToDeg(tanVal: number): number {
  if (!Number.isFinite(tanVal) || tanVal <= 0) return 0;
  if (tanVal > 1e6) return 90;
  let x = tanVal;
  let complement = false;
  if (x > 1) {
    x = 1 / x;
    complement = true;
  }
  const x2 = x * x;
  // Standard minimax rational approximation for atan(x) on [0, 1].
  const rad =
    x * (0.999866 + x2 * (-0.3302995 + x2 * (0.180141 + x2 * (-0.085133 + x2 * 0.0208351))));
  const deg = rad * RAD_TO_DEG;
  return complement ? Math.max(0, 90 - deg) : Math.max(0, deg);
}

/**
 * Deterministically samples terrain flatness around `origin` to locate suitable nearby
 * landing pads sorted by flatness + proximity (`0` banned Math.* calls).
 */
export function scanLandingPads(
  spec: Readonly<RingSpec> | null | undefined,
  origin: Readonly<RingPos> | null | undefined,
  elevationAt: (pos: RingPos) => number,
): ScannedLandingPad[] {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return [];
  const circM =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM >= 100 ? spec.circumferenceM : 1e6;
  const widthM = Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM : 4000;
  const halfRim = Math.max(0, widthM * 0.42);
  const rawOriginS = origin ? absS(origin) : 0;
  const originS = Number.isFinite(rawOriginS) ? floorMod(rawOriginS, circM) : 0;
  const originU = clampFinite(origin?.u, -halfRim, halfRim, 0);

  const seedLo = typeof spec.seed === 'bigint' ? Number(BigInt.asUintN(32, spec.seed)) : 404;
  const bucket = Math.floor(originS / 400) | 0;
  const prng = { value: (seedLo ^ Math.imul(bucket | 1, 0x27d4_eb2d)) >>> 0 };

  const sampleStepM = 8;
  const candidates: Array<{ pad: ScannedLandingPad; score: number }> = [];

  for (let i = 0; i < MAX_CANDIDATES; i++) {
    const offsetS = 180 + i * 115 + nextScanRand01(prng) * 90;
    const offsetU = (nextScanRand01(prng) - 0.5) * Math.min(widthM * 0.6, 1200);
    const s = floorMod(originS + offsetS, circM);
    const u = Math.max(-halfRim, Math.min(halfRim, originU + offsetU));

    let hC = 0;
    let dhS = 0;
    let dhU = 0;
    try {
      const c = elevationAt(fromAbsS(s, circM, u, 0));
      const sp = elevationAt(fromAbsS(floorMod(s + sampleStepM, circM), circM, u, 0));
      const sn = elevationAt(fromAbsS(floorMod(s - sampleStepM, circM), circM, u, 0));
      const up = elevationAt(fromAbsS(s, circM, u + sampleStepM, 0));
      const un = elevationAt(fromAbsS(s, circM, u - sampleStepM, 0));
      if (
        !Number.isFinite(c) ||
        !Number.isFinite(sp) ||
        !Number.isFinite(sn) ||
        !Number.isFinite(up) ||
        !Number.isFinite(un)
      ) {
        continue;
      }
      hC = c;
      dhS = (sp - sn) / (sampleStepM * 2);
      dhU = (up - un) / (sampleStepM * 2);
    } catch {
      continue;
    }

    const grad = Math.sqrt(dhS * dhS + dhU * dhU);
    const slopeDeg = positiveSlopeToDeg(grad);
    const clearanceClear = hC > 0.5 && slopeDeg <= 10;
    const radiusM = clearanceClear ? 14 : 11;
    // Rank clear flat pads ahead highest, steep/low pads secondary.
    const score = (clearanceClear ? 0 : 1000) + slopeDeg * 12 + offsetS * 0.02;

    candidates.push({
      pad: {
        id: i,
        pos: fromAbsS(s, circM, u, hC),
        radiusM,
        slopeDeg: Math.round(slopeDeg * 10) / 10,
        clearanceClear,
      },
      score,
    });
  }

  candidates.sort((a, b) => a.score - b.score);
  return candidates.slice(0, MAX_RETURNED_PADS).map((c, idx) => ({
    ...c.pad,
    id: idx,
  }));
}

/** Classifies craft approach state against the locked landing pad across the `s = 0` seam. */
export function classifyApproach(
  playerPos: Readonly<RingPos> | null | undefined,
  playerSpeedMps: number,
  pad: Readonly<ScannedLandingPad> | null | undefined,
  circumferenceM: number,
): ApproachGuidance {
  if (!playerPos || !pad?.pos) {
    return {
      padId: 0,
      status: 'CRUISE',
      distanceM: 0,
      aglM: 0,
      glideSlopeDeg: 0,
      forwardS: 0,
      lateralU: 0,
    };
  }
  const circM = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 1e6;
  const ds = deltaPosS(playerPos, pad.pos, circM);
  const du =
    (Number.isFinite(pad.pos.u) ? pad.pos.u : 0) - (Number.isFinite(playerPos.u) ? playerPos.u : 0);
  const dh =
    (Number.isFinite(playerPos.h) ? playerPos.h : 0) - (Number.isFinite(pad.pos.h) ? pad.pos.h : 0);

  const safeDs = Number.isFinite(ds) ? ds : 0;
  const safeDu = Number.isFinite(du) ? du : 0;
  const aglM = Number.isFinite(dh) ? dh : 0;
  const horizDist = Math.sqrt(safeDs * safeDs + safeDu * safeDu);
  const dist3d = Math.sqrt(horizDist * horizDist + aglM * aglM);
  const glideSlopeDeg =
    horizDist > 0.5 ? positiveSlopeToDeg(Math.max(0, aglM) / horizDist) : aglM > 2 ? 90 : 0;
  const safeSpeed = Number.isFinite(playerSpeedMps) && playerSpeedMps >= 0 ? playerSpeedMps : 0;

  let status: ApproachStatus = 'CRUISE';
  if (!pad.clearanceClear || pad.slopeDeg > 12) {
    status = 'STEEP';
  } else if (horizDist <= pad.radiusM * 1.15 && Math.abs(aglM) <= 3.5 && safeSpeed <= 12) {
    status = 'TOUCHDOWN';
  } else if (dist3d <= 450) {
    status = glideSlopeDeg > 28 ? 'STEEP' : 'CLEAR';
  } else if (dist3d <= 1600) {
    status = glideSlopeDeg > 32 ? 'STEEP' : 'APPROACH';
  }

  return {
    padId: pad.id,
    status,
    distanceM: Math.round(dist3d),
    aglM: Math.round(aglM * 10) / 10,
    glideSlopeDeg: Math.round(glideSlopeDeg * 10) / 10,
    forwardS: Math.round(safeDs),
    lateralU: Math.round(safeDu),
  };
}

/** Converts scanned landing pads to render-bridge payloads highlighting the locked pad. */
export function toRenderBeacons(
  pads: readonly ScannedLandingPad[],
  lockedIndex: number,
): LandingBeaconRenderInput[] {
  return pads.map((pad, i) => ({
    id: pad.id,
    pos: pad.pos,
    radiusM: pad.radiusM,
    slopeDeg: pad.slopeDeg,
    state: i === lockedIndex ? 'locked' : pad.clearanceClear ? 'clear' : 'steep',
  }));
}
