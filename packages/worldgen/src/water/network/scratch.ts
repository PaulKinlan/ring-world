// Reusable typed-array scratch pools and batched helpers for drainage tree construction (`tree.ts`).
// Arrays acquired here are ephemeral to one `buildTreePooled` / `finishTree` call and
// must never be returned directly on `WaterNetwork` or held across calls.
import { dpowBatch } from '@arcward/detmath';

interface BuildArrays {
  ground: Float64Array;
  level: Float64Array;
  q: Float64Array;
  qExt: Float64Array;
  qPerennial: Float64Array;
  area: Int32Array;
  lakeRaw: Int32Array;
  order: Int32Array;
}

const BUILD_POOL = {
  cap: 0,
  ground: new Float64Array(0),
  level: new Float64Array(0),
  q: new Float64Array(0),
  qExt: new Float64Array(0),
  qPerennial: new Float64Array(0),
  area: new Int32Array(0),
  lakeRaw: new Int32Array(0),
  order: new Int32Array(0),
};

export function acquireBuildArrays(n: number): BuildArrays {
  if (n > BUILD_POOL.cap) {
    BUILD_POOL.cap = n;
    BUILD_POOL.ground = new Float64Array(n);
    BUILD_POOL.level = new Float64Array(n);
    BUILD_POOL.q = new Float64Array(n);
    BUILD_POOL.qExt = new Float64Array(n);
    BUILD_POOL.qPerennial = new Float64Array(n);
    BUILD_POOL.area = new Int32Array(n);
    BUILD_POOL.lakeRaw = new Int32Array(n);
    BUILD_POOL.order = new Int32Array(n);
  }
  const ground = BUILD_POOL.ground.subarray(0, n);
  const level = BUILD_POOL.level.subarray(0, n);
  const q = BUILD_POOL.q.subarray(0, n);
  const qExt = BUILD_POOL.qExt.subarray(0, n);
  const qPerennial = BUILD_POOL.qPerennial.subarray(0, n);
  const area = BUILD_POOL.area.subarray(0, n);
  const lakeRaw = BUILD_POOL.lakeRaw.subarray(0, n);
  const order = BUILD_POOL.order.subarray(0, n);
  ground.fill(0);
  level.fill(0);
  q.fill(0);
  qExt.fill(0);
  qPerennial.fill(0);
  area.fill(0);
  lakeRaw.fill(-1);
  return { ground, level, q, qExt, qPerennial, area, lakeRaw, order };
}

export const TREE_TEMP_SCRATCH = {
  sx: new Float64Array(25),
  sy: new Float64Array(25),
  ddy2: new Float64Array(25),
  colCap: 0,
  colSw: new Float64Array(0),
  colGiI32: new Int32Array(0),
  colGi: new Float64Array(0),
};

export function acquireTreeColScratch(nx: number): {
  colSw: Float64Array;
  colGiI32: Int32Array;
  colGi: Float64Array;
} {
  if (nx > TREE_TEMP_SCRATCH.colCap) {
    TREE_TEMP_SCRATCH.colCap = nx;
    TREE_TEMP_SCRATCH.colSw = new Float64Array(nx);
    TREE_TEMP_SCRATCH.colGiI32 = new Int32Array(nx);
    TREE_TEMP_SCRATCH.colGi = new Float64Array(nx);
  }
  return {
    colSw: TREE_TEMP_SCRATCH.colSw.subarray(0, nx),
    colGiI32: TREE_TEMP_SCRATCH.colGiI32.subarray(0, nx),
    colGi: TREE_TEMP_SCRATCH.colGi.subarray(0, nx),
  };
}

export function fillProvinceMaskFallback(
  nx: number,
  ny: number,
  originS: number,
  originU: number,
  cellM: number,
  half: number,
  Ls: number,
  Lu: number,
  self: number,
  flags: Uint8Array,
  cellIn: number,
): void {
  const { sx, sy, ddy2 } = TREE_TEMP_SCRATCH;
  for (let j = 0; j < ny; j++) {
    const u0 = originU + j * cellM;
    if (u0 + cellM <= -half || u0 >= half) continue;
    const uC = u0 + 0.5 * cellM;
    // Clamp rim-straddling cell centres onto the ring floor so border queries stay valid.
    const uSample = uC < -half ? -half : Math.min(uC, half);
    const y = uSample / Lu;
    for (let k = 0; k < 25; k++) {
      const ddy = y - (sy[k] as number);
      ddy2[k] = ddy * ddy;
    }
    const rowOff = j * nx;
    for (let i = 0; i < nx; i++) {
      const sC = originS + (i + 0.5) * cellM;
      const x = sC / Ls;
      let best = 0;
      let bestD = Number.POSITIVE_INFINITY;
      for (let k = 0; k < 25; k++) {
        const ddx = x - (sx[k] as number);
        const d2 = ddx * ddx + (ddy2[k] as number);
        if (d2 < bestD) {
          bestD = d2;
          best = k;
        }
      }
      if (best === self) flags[rowOff + i] = cellIn;
    }
  }
}

export function initBuildDischarge(
  orderLength: number,
  order: Int32Array,
  dry: boolean,
  runoff: number,
  q: Float64Array,
  qPerennial: Float64Array,
  area: Int32Array,
): void {
  if (dry) {
    for (let k = 0; k < orderLength; k++) {
      const idx = order[k] as number;
      q[idx] = runoff;
      area[idx] = 1;
    }
  } else {
    for (let k = 0; k < orderLength; k++) {
      const idx = order[k] as number;
      q[idx] = runoff;
      qPerennial[idx] = runoff;
      area[idx] = 1;
    }
  }
}

export function saturateDischargeFallback(
  n: number,
  maxQ: number,
  q: Float64Array,
  qExt: Float64Array,
  qPerennial: Float64Array,
): void {
  for (let idx = 0; idx < n; idx++) {
    const raw = q[idx] as number;
    if (raw <= 0) continue;
    const sat = (raw * maxQ) / (raw + maxQ);
    const scale = sat / raw;
    q[idx] = sat;
    // Keep the external and perennial shares, so dry/wet flags stay right across saturation.
    qExt[idx] = (qExt[idx] as number) * scale;
    qPerennial[idx] = (qPerennial[idx] as number) * scale;
  }
}

const FINISH_SCRATCH = {
  cap: 0,
  chanIdx: new Int32Array(0),
  chanQ: new Float64Array(0),
  expHalf: new Float64Array(0),
  expFour: new Float64Array(0),
  outHalf: new Float64Array(0),
  outFour: new Float64Array(0),
};

export function recordFinishChannel(chanCount: number, idx: number, q: number): number {
  const minCap = chanCount + 1;
  if (minCap > FINISH_SCRATCH.cap) {
    let nextCap = FINISH_SCRATCH.cap > 0 ? FINISH_SCRATCH.cap : 512;
    while (nextCap < minCap) nextCap *= 2;
    const chanIdx = new Int32Array(nextCap);
    const chanQ = new Float64Array(nextCap);
    if (FINISH_SCRATCH.cap > 0) {
      chanIdx.set(FINISH_SCRATCH.chanIdx);
      chanQ.set(FINISH_SCRATCH.chanQ);
    }
    FINISH_SCRATCH.cap = nextCap;
    FINISH_SCRATCH.chanIdx = chanIdx;
    FINISH_SCRATCH.chanQ = chanQ;
    FINISH_SCRATCH.expHalf = new Float64Array(nextCap).fill(0.5);
    FINISH_SCRATCH.expFour = new Float64Array(nextCap).fill(0.4);
    FINISH_SCRATCH.outHalf = new Float64Array(nextCap);
    FINISH_SCRATCH.outFour = new Float64Array(nextCap);
  }
  FINISH_SCRATCH.chanIdx[chanCount] = idx;
  FINISH_SCRATCH.chanQ[chanCount] = q;
  return chanCount + 1;
}

export function fillChannelShapesBatch(
  chanCount: number,
  widthM: Float32Array,
  depthM: Float32Array,
  speedMps: Float32Array,
): void {
  if (chanCount <= 0) return;
  const qs = FINISH_SCRATCH.chanQ.subarray(0, chanCount);
  const o5 = FINISH_SCRATCH.outHalf.subarray(0, chanCount);
  const o4 = FINISH_SCRATCH.outFour.subarray(0, chanCount);
  dpowBatch(qs, FINISH_SCRATCH.expHalf.subarray(0, chanCount), o5);
  dpowBatch(qs, FINISH_SCRATCH.expFour.subarray(0, chanCount), o4);
  const chanIdx = FINISH_SCRATCH.chanIdx;
  for (let k = 0; k < chanCount; k++) {
    const c = chanIdx[k] as number;
    const q = qs[k] as number;
    const w = 4 * (o5[k] as number);
    const dep = 0.35 * (o4[k] as number);
    let spd = q / (w * dep);
    if (spd < 0.2) spd = 0.2;
    if (spd > 6) spd = 6;
    widthM[c] = w;
    depthM[c] = dep;
    speedMps[c] = spd;
  }
}
