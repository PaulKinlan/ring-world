// Pure TypeScript fallback implementations and shared Euclidean helpers for `artifacts/wasm`.
import { deltaPosS, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';

const MAX_SAFE_RING_COORD = 1e15;
const BOTTLE_BEACH_DEPTH_M = 0.05;
const BOTTLE_MIN_FLOW_SPEED_MPS = 0.05;
const BOTTLE_MAX_STEP_SPEED_MPS = 6.0;
const BOTTLE_DRIFT_FACTOR = 0.85;

const scratchOrigin: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchTarget: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

/** Overflow-safe 2D Euclidean norm matching `artifacts-kernel.wat` (`0`-ULP). */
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

/** Overflow-safe 3D Euclidean norm matching `artifacts-kernel.wat` (`0`-ULP). */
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

function normaliseScalars(
  ts0: number,
  s: number,
  tiles: number,
): { readonly ok: boolean; readonly ts0: number; readonly s: number } {
  let nts0: number;
  let ns: number;
  if (s >= 0 && s < TILE_BASE_M && Number.isInteger(ts0) && ts0 >= 0 && ts0 < tiles) {
    nts0 = ts0;
    ns = s;
  } else {
    const ts0Floor = Math.floor(ts0);
    const sTotal = s + (ts0 - ts0Floor) * TILE_BASE_M;
    let carry = Math.floor(sTotal / TILE_BASE_M);
    ns = sTotal - carry * TILE_BASE_M;
    if (ns >= TILE_BASE_M) {
      ns = 0;
      carry += 1;
    } else if (ns < 0) {
      ns = 0;
    }
    nts0 = floorMod(ts0Floor + carry, tiles);
    if (ns === 0) ns = 0;
  }
  const ok =
    Number.isFinite(nts0) &&
    Math.abs(nts0) <= MAX_SAFE_RING_COORD &&
    Number.isFinite(ns) &&
    Math.abs(ns) <= MAX_SAFE_RING_COORD;
  return { ok, ts0: nts0, s: ns };
}

export function advectUniformPureTs(
  ts0: Float64Array,
  s: Float64Array,
  u: Float64Array,
  h: Float64Array,
  traveledM: Float64Array,
  lastSimS: Float64Array,
  stallCount: Int32Array,
  state: Int32Array,
  offset: number,
  count: number,
  circumferenceM: number,
  halfW: number,
  hDt: number,
  substeps: number,
  flowS: number,
  flowU: number,
  surfaceM: number,
  isSurface: boolean,
  isSea: boolean,
  depthM: number,
): number {
  const tiles = circumferenceM / TILE_BASE_M;
  const dry = !isSurface || isSea || !(depthM >= BOTTLE_BEACH_DEPTH_M);
  const finSurf = Number.isFinite(surfaceM);
  let flowMag = dry ? -1 : hypot2(flowS, flowU);
  let vx = 0;
  let vy = 0;
  if (!dry) {
    if (!Number.isFinite(flowMag) || flowMag < BOTTLE_MIN_FLOW_SPEED_MPS) {
      flowMag = -1;
    } else {
      vx = flowS * BOTTLE_DRIFT_FACTOR;
      vy = flowU * BOTTLE_DRIFT_FACTOR;
      const vMag = hypot2(vx, vy);
      if (vMag > BOTTLE_MAX_STEP_SPEED_MPS && vMag > 0) {
        const scale = BOTTLE_MAX_STEP_SPEED_MPS / vMag;
        vx *= scale;
        vy *= scale;
      }
    }
  }

  let settled = 0;
  for (let i = 0; i < count; i++) {
    const idx = offset + i;
    let st = state[idx] as number;
    if (st === 0) continue;

    let bTs0 = ts0[idx] as number;
    let bS = s[idx] as number;
    let bU = u[idx] as number;
    let bH = h[idx] as number;
    let trav = traveledM[idx] as number;
    let lastT = lastSimS[idx] as number;
    let stall = stallCount[idx] as number;

    if (!Number.isFinite(trav) || trav < 0) trav = 0;
    if (!Number.isFinite(lastT)) lastT = 0;

    if (bU < -halfW) bU = -halfW;
    else if (bU > halfW) bU = halfW;

    const initNorm = normaliseScalars(bTs0, bS, tiles);
    if (!Number.isFinite(bU) || !Number.isFinite(bH) || !initNorm.ok) continue;
    bTs0 = initNorm.ts0;
    bS = initNorm.s;

    for (let step = 0; step < substeps; step++) {
      if (dry) {
        if (isSurface && finSurf) bH = surfaceM;
        st = 0;
        stall = 0;
        lastT += hDt;
        settled++;
        break;
      }
      if (flowMag < 0) {
        if (finSurf) bH = surfaceM;
        lastT += hDt;
        stall++;
        if (stall >= 2) {
          st = 0;
          stall = 0;
          settled++;
          break;
        }
        continue;
      }
      stall = 0;
      let nU = bU + vy * hDt;
      if (nU < -halfW) nU = -halfW;
      else if (nU > halfW) nU = halfW;
      const nextNorm = normaliseScalars(bTs0, bS + vx * hDt, tiles);
      if (!nextNorm.ok) break;
      scratchOrigin.ts0 = bTs0;
      scratchOrigin.s = bS;
      scratchTarget.ts0 = nextNorm.ts0;
      scratchTarget.s = nextNorm.s;
      const ds = deltaPosS(scratchOrigin, scratchTarget, circumferenceM);
      const du = nU - bU;
      const dist = hypot2(ds, du);
      if (Number.isFinite(dist) && dist > 0) trav += dist;
      bTs0 = nextNorm.ts0;
      bS = nextNorm.s;
      bU = nU;
      if (finSurf) bH = surfaceM;
      lastT += hDt;
    }

    ts0[idx] = bTs0;
    s[idx] = bS;
    u[idx] = bU;
    h[idx] = bH;
    traveledM[idx] = trav;
    lastSimS[idx] = lastT;
    stallCount[idx] = stall;
    state[idx] = st;
  }
  return settled;
}

export function scanVisiblePureTs(
  ts0: Float64Array,
  s: Float64Array,
  u: Float64Array,
  h: Float64Array,
  createdSimS: Float64Array,
  kind: Int32Array,
  count: number,
  origTs0: number,
  origS: number,
  origU: number,
  origH: number,
  circumferenceM: number,
  simTimeS: number,
  bottleRangeM: number,
  chimeRangeM: number,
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
    const range = (kind[i] as number) !== 0 ? chimeRangeM : bottleRangeM;
    const du = (u[i] as number) - origU;
    if (!(Math.abs(du) <= range)) continue;
    const dh = (h[i] as number) - origH;
    if (!(Math.abs(dh) <= range)) continue;
    scratchTarget.ts0 = ts0[i] as number;
    scratchTarget.s = s[i] as number;
    scratchTarget.u = u[i] as number;
    scratchTarget.h = h[i] as number;
    const ds = deltaPosS(scratchOrigin, scratchTarget, circumferenceM);
    if (!(Math.abs(ds) <= range)) continue;
    const distM = hypot3(ds, du, dh);
    if (!(distM <= range)) continue;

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

export function scanAudiblePureTs(
  ts0: Float64Array,
  s: Float64Array,
  u: Float64Array,
  h: Float64Array,
  count: number,
  origTs0: number,
  origS: number,
  origU: number,
  origH: number,
  circumferenceM: number,
  rx: number,
  ry: number,
  audibleRangeM: number,
  outIndices: Int32Array,
  outDistM: Float64Array,
  outGain: Float64Array,
  outPan: Float64Array,
  outOffset: number,
): number {
  scratchOrigin.ts0 = origTs0;
  scratchOrigin.s = origS;
  scratchOrigin.u = origU;
  scratchOrigin.h = origH;

  let hits = 0;
  for (let i = 0; i < count; i++) {
    const du = (u[i] as number) - origU;
    if (!(Math.abs(du) < audibleRangeM)) continue;
    const dh = (h[i] as number) - origH;
    if (!(Math.abs(dh) < audibleRangeM)) continue;
    scratchTarget.ts0 = ts0[i] as number;
    scratchTarget.s = s[i] as number;
    scratchTarget.u = u[i] as number;
    scratchTarget.h = h[i] as number;
    const ds = deltaPosS(scratchOrigin, scratchTarget, circumferenceM);
    if (!(Math.abs(ds) < audibleRangeM)) continue;
    const distM = hypot3(ds, du, dh);
    if (!(distM < audibleRangeM)) continue;

    const t = Math.max(0, 1 - distM / audibleRangeM);
    const gain = t * t;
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
    outGain[outIdx] = gain;
    outPan[outIdx] = pan;
    hits++;
  }
  return hits;
}
