// Reusable typed-array scratch pools for drainage tree construction (`tree.ts`).
// Arrays acquired here are ephemeral to one `buildTreePooled` / `finishTree` call and
// must never be returned directly on `WaterNetwork` or held across calls.

export interface BuildArrays {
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

export const FINISH_SCRATCH = {
  cap: 0,
  chanIdx: new Int32Array(0),
  chanQ: new Float64Array(0),
  expHalf: new Float64Array(0),
  expFour: new Float64Array(0),
  outHalf: new Float64Array(0),
  outFour: new Float64Array(0),
};

export function ensureFinishScratch(minCap: number): void {
  if (minCap <= FINISH_SCRATCH.cap) return;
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
