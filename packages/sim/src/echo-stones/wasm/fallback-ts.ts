// Pure TypeScript fallback scans and shared Euclidean helpers for `echo-stones/wasm`.
import { deltaPosS, type RingPos } from '@arcward/core';

const scratchOrigin: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchTarget: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

/** Overflow-safe 2D Euclidean norm matching `echo-stones-kernel.wat` (`0`-ULP). */
export function hypot2(a: number, b: number): number {
  const ax = Math.abs(a);
  const ay = Math.abs(b);
  const m = Math.max(ax, ay);
  if (m === 0) return 0;
  if (!Number.isFinite(m)) return m;
  const sx = ax / m;
  const sy = ay / m;
  return m * Math.sqrt(sx * sx + sy * sy);
}

/** Overflow-safe 3D Euclidean norm matching `echo-stones-kernel.wat` (`0`-ULP). */
export function hypot3(a: number, b: number, c: number): number {
  const ax = Math.abs(a);
  const ay = Math.abs(b);
  const az = Math.abs(c);
  const m = Math.max(ax, ay, az);
  if (m === 0) return 0;
  if (!Number.isFinite(m)) return m;
  const sx = ax / m;
  const sy = ay / m;
  const sz = az / m;
  return m * Math.sqrt(sx * sx + sy * sy + sz * sz);
}

export function scanNearbyPureTs(
  ts0: Float64Array,
  s: Float64Array,
  u: Float64Array,
  h: Float64Array,
  createdSimS: Float64Array,
  count: number,
  origTs0: number,
  origS: number,
  origU: number,
  origH: number,
  circumferenceM: number,
  simTimeS: number,
  maxDistM: number,
  weatheringWindowS: number,
  outIndices: Int32Array,
  outDistM: Float64Array,
  outPatina: Float64Array,
  outOffset: number,
): number {
  scratchOrigin.ts0 = origTs0;
  scratchOrigin.s = origS;
  scratchOrigin.u = origU;
  scratchOrigin.h = origH;

  const validWindow =
    Number.isFinite(simTimeS) && Number.isFinite(weatheringWindowS) && weatheringWindowS > 0;
  let hits = 0;

  for (let i = 0; i < count; i++) {
    const du = (u[i] as number) - origU;
    if (!(Math.abs(du) <= maxDistM)) continue;
    const dh = (h[i] as number) - origH;
    if (!(Math.abs(dh) <= maxDistM)) continue;
    scratchTarget.ts0 = ts0[i] as number;
    scratchTarget.s = s[i] as number;
    scratchTarget.u = u[i] as number;
    scratchTarget.h = h[i] as number;
    const ds = deltaPosS(scratchOrigin, scratchTarget, circumferenceM);
    if (!(Math.abs(ds) <= maxDistM)) continue;
    const distM = hypot3(ds, du, dh);
    if (!(distM <= maxDistM)) continue;

    let patina = 0;
    if (validWindow) {
      const created = createdSimS[i] as number;
      if (Number.isFinite(created)) {
        const ageS = simTimeS - created;
        if (ageS > 0) patina = Math.min(1, ageS / weatheringWindowS);
      }
    }

    const outIdx = outOffset + hits;
    outIndices[outIdx] = i;
    outDistM[outIdx] = distM;
    outPatina[outIdx] = patina;
    hits++;
  }
  return hits;
}

export function scanResonancePureTs(
  ts0: Float64Array,
  s: Float64Array,
  u: Float64Array,
  h: Float64Array,
  createdSimS: Float64Array,
  count: number,
  origTs0: number,
  origS: number,
  origU: number,
  origH: number,
  circumferenceM: number,
  simTimeS: number,
  rx: number,
  ry: number,
  audibleRangeM: number,
  humRangeM: number,
  weatheringWindowS: number,
  outIndices: Int32Array,
  outDistM: Float64Array,
  outPatina: Float64Array,
  outGain: Float64Array,
  outPan: Float64Array,
  outOffset: number,
): number {
  if (audibleRangeM <= 0) return 0;
  scratchOrigin.ts0 = origTs0;
  scratchOrigin.s = origS;
  scratchOrigin.u = origU;
  scratchOrigin.h = origH;

  const validWindow =
    Number.isFinite(simTimeS) && Number.isFinite(weatheringWindowS) && weatheringWindowS > 0;
  let hits = 0;

  for (let i = 0; i < count; i++) {
    const du = (u[i] as number) - origU;
    if (!(Math.abs(du) <= audibleRangeM)) continue;
    const dh = (h[i] as number) - origH;
    if (!(Math.abs(dh) <= audibleRangeM)) continue;
    scratchTarget.ts0 = ts0[i] as number;
    scratchTarget.s = s[i] as number;
    scratchTarget.u = u[i] as number;
    scratchTarget.h = h[i] as number;
    const ds = deltaPosS(scratchOrigin, scratchTarget, circumferenceM);
    if (!(Math.abs(ds) <= audibleRangeM)) continue;
    const distM = hypot3(ds, du, dh);
    if (!(distM <= audibleRangeM)) continue;

    let patina = 0;
    if (validWindow) {
      const created = createdSimS[i] as number;
      if (Number.isFinite(created)) {
        const ageS = simTimeS - created;
        if (ageS > 0) patina = Math.min(1, ageS / weatheringWindowS);
      }
    }

    const tBase = Math.max(0, 1 - distM / audibleRangeM);
    let gain = tBase * tBase;
    if (humRangeM > 0 && distM <= humRangeM) {
      const tHum = 1 - distM / humRangeM;
      gain = Math.min(1, gain + 0.25 * (tHum * tHum));
    }
    gain *= 1 - 0.15 * patina;

    const horiz = hypot2(ds, du);
    let pan = 0;
    if (horiz > 1e-6) {
      const raw = (ds * rx + du * ry) / horiz;
      if (Number.isFinite(raw)) {
        pan = Math.max(-1, Math.min(1, raw));
        if (pan === 0) pan = 0;
      }
    }

    const outIdx = outOffset + hits;
    outIndices[outIdx] = i;
    outDistM[outIdx] = distM;
    outPatina[outIdx] = patina;
    outGain[outIdx] = gain;
    outPan[outIdx] = pan;
    hits++;
  }
  return hits;
}
