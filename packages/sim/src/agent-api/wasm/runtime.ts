// Zero-import WAT/WASM runtime & pure-TS fallback for `@arcward/sim` `agent-api`
// (`packages/sim/src/agent-api/wasm/runtime.ts`, Refs #736).
//
// `agent-grid-kernel.wasm` is <= 4,096 bytes with zero external imports so
// `new WebAssembly.Module(bytes)` compiles synchronously in browsers, workers, and Node.
import { deltaPosS, floorMod, type RingPos } from '@arcward/core';
import { wrapAngle } from '../../core/look.ts';
import { wrapPos } from '../../core/pos.ts';
import { AGENT_GRID_KERNEL_WASM_B64 } from './bytes.ts';

export const AGENT_GRID_WASM_MAX_CELLS = 1280;

const RAD_TO_DEG = 180 / Math.PI;
const WATER_SURFACE_THRESHOLD_M = 0.15;

// Pure-JS base64 decoder using a static lookup table (zero `atob` dependency).
const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LUT = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LUT[B64_ALPHABET.charCodeAt(i)] = i;
}

export function decodeAgentGridWasmB64(b64: string): Uint8Array<ArrayBuffer> {
  let validLen = b64.length;
  while (validLen > 0 && b64.charCodeAt(validLen - 1) === 61) validLen--;
  const out = new Uint8Array(new ArrayBuffer((validLen * 3) >> 2));
  let outIdx = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < validLen; i++) {
    const code = b64.charCodeAt(i);
    if (code >= 128) continue;
    const val = B64_LUT[code] ?? -1;
    if (val < 0) continue;
    acc = (acc << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outIdx++] = (acc >> bits) & 0xff;
    }
  }
  return outIdx === out.length ? out : out.subarray(0, outIdx);
}

export interface AgentGridKernelExports {
  readonly mem: WebAssembly.Memory;
  prepareGridCoords(
    size: number,
    stepM: number,
    origTs0: number,
    origS: number,
    origU: number,
    cy: number,
    sy: number,
    maxU: number,
    circumferenceM: number,
  ): number;
  evaluateGridCells(
    size: number,
    stepM: number,
    origH: number,
    maxSlopeTan: number,
    swimDepthM: number,
  ): void;
  projectOverlaysBatch(
    count: number,
    origTs0: number,
    origS: number,
    origU: number,
    cy: number,
    sy: number,
    stepM: number,
    half: number,
    size: number,
    circumferenceM: number,
  ): void;
  scoreFrontierBatch(
    count: number,
    origTs0: number,
    origS: number,
    origU: number,
    origH: number,
    yawRad: number,
    circumferenceM: number,
    prefDistM: number,
    slopePenalty: number,
    waterPenalty: number,
    elevWeight: number,
  ): number;
  computeBearingTarget(
    startTs0: number,
    startS: number,
    startU: number,
    bearingRad: number,
    distM: number,
    maxU: number,
    circumferenceM: number,
  ): void;
  evalAutopilotPose(
    curTs0: number,
    curS: number,
    curU: number,
    curYaw: number,
    tgtTs0: number,
    tgtS: number,
    tgtU: number,
    progTs0: number,
    progS: number,
    progU: number,
    circumferenceM: number,
  ): void;
  evalAutopilotSteer(
    targetYaw: number,
    curYaw: number,
    distM: number,
    dtS: number,
    maxYawRate: number,
    arrivalRadiusM: number,
    isWalk: number,
    phase: number,
    recDir: number,
    recTicks: number,
    tanTicks: number,
    flankTicks: number,
    blocked: number,
    suggest: number,
  ): number;
}

export interface AgentGridWasmRuntime {
  readonly byteLength: number;
  readonly exports: AgentGridKernelExports;
  readonly scalarF64: Float64Array;
  readonly scalarI32: Int32Array;
  readonly cellInBounds: Uint8Array;
  readonly cellWalkable: Uint8Array;
  readonly cellSurfCode: Uint8Array;
  readonly cellElevDm: Int32Array;
  readonly ovRow: Int32Array;
  readonly ovCol: Int32Array;
  readonly cellH: Float64Array;
  readonly cellWd: Float64Array;
  readonly cellTs0: Float64Array;
  readonly cellS: Float64Array;
  readonly cellU: Float64Array;
  readonly cellSlope: Float64Array;
  readonly outDist: Float64Array;
  readonly outBearing: Float64Array;
  readonly outScore: Float64Array;
}

let cachedRuntime: AgentGridWasmRuntime | null | undefined;
let forceTsFallback = false;

function initRuntime(): AgentGridWasmRuntime | null {
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    return null;
  }
  try {
    const bytes = decodeAgentGridWasmB64(AGENT_GRID_KERNEL_WASM_B64);
    if (bytes.byteLength === 0) return null;
    const mod = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(mod).length !== 0) return null;
    const inst = new WebAssembly.Instance(mod, {});
    const exports = inst.exports as unknown as AgentGridKernelExports;
    const buf = exports.mem.buffer;
    return {
      byteLength: bytes.byteLength,
      exports,
      scalarF64: new Float64Array(buf, 0, 32),
      scalarI32: new Int32Array(buf, 256, 32),
      cellInBounds: new Uint8Array(buf, 384, AGENT_GRID_WASM_MAX_CELLS),
      cellWalkable: new Uint8Array(buf, 1664, AGENT_GRID_WASM_MAX_CELLS),
      cellSurfCode: new Uint8Array(buf, 2944, AGENT_GRID_WASM_MAX_CELLS),
      cellElevDm: new Int32Array(buf, 4224, AGENT_GRID_WASM_MAX_CELLS),
      ovRow: new Int32Array(buf, 9344, AGENT_GRID_WASM_MAX_CELLS),
      ovCol: new Int32Array(buf, 14464, AGENT_GRID_WASM_MAX_CELLS),
      cellH: new Float64Array(buf, 19584, AGENT_GRID_WASM_MAX_CELLS),
      cellWd: new Float64Array(buf, 29824, AGENT_GRID_WASM_MAX_CELLS),
      cellTs0: new Float64Array(buf, 40064, AGENT_GRID_WASM_MAX_CELLS),
      cellS: new Float64Array(buf, 50304, AGENT_GRID_WASM_MAX_CELLS),
      cellU: new Float64Array(buf, 60544, AGENT_GRID_WASM_MAX_CELLS),
      cellSlope: new Float64Array(buf, 70784, AGENT_GRID_WASM_MAX_CELLS),
      outDist: new Float64Array(buf, 81024, AGENT_GRID_WASM_MAX_CELLS),
      outBearing: new Float64Array(buf, 91264, AGENT_GRID_WASM_MAX_CELLS),
      outScore: new Float64Array(buf, 101504, AGENT_GRID_WASM_MAX_CELLS),
    };
  } catch {
    return null;
  }
}

export function getAgentGridWasmRuntime(): AgentGridWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime === undefined) cachedRuntime = initRuntime();
  return cachedRuntime;
}

export function hasAgentGridWasmRuntime(): boolean {
  return getAgentGridWasmRuntime() !== null;
}

export function getAgentGridWasmByteLength(): number {
  const rt = getAgentGridWasmRuntime();
  return rt ? rt.byteLength : 0;
}

export function setForceAgentGridTsFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

function posZero(x: number): number {
  return x === 0 ? 0 : x;
}

function safeDist2D(ds: number, du: number): number {
  if (!Number.isFinite(ds) || !Number.isFinite(du)) return Number.POSITIVE_INFINITY;
  const sq = ds * ds + du * du;
  if (Number.isFinite(sq) && (sq > 0 || (ds === 0 && du === 0))) {
    return Math.sqrt(sq);
  }
  const ax = Math.abs(ds);
  const ay = Math.abs(du);
  const m = Math.max(ax, ay);
  if (m === 0) return 0;
  const rx = ax / m;
  const ry = ay / m;
  return m * Math.sqrt(rx * rx + ry * ry);
}

// Reusable scratch buffers for TS fallback paths (zero per-call allocation).
const tsInBounds = new Uint8Array(AGENT_GRID_WASM_MAX_CELLS);
const tsWalkable = new Uint8Array(AGENT_GRID_WASM_MAX_CELLS);
const tsSurfCode = new Uint8Array(AGENT_GRID_WASM_MAX_CELLS);
const tsElevDm = new Int32Array(AGENT_GRID_WASM_MAX_CELLS);
const tsCellTs0 = new Float64Array(AGENT_GRID_WASM_MAX_CELLS);
const tsCellS = new Float64Array(AGENT_GRID_WASM_MAX_CELLS);
const tsCellU = new Float64Array(AGENT_GRID_WASM_MAX_CELLS);
const tsCellH = new Float64Array(AGENT_GRID_WASM_MAX_CELLS);
const tsCellWd = new Float64Array(AGENT_GRID_WASM_MAX_CELLS);
const tsCellSlope = new Float64Array(AGENT_GRID_WASM_MAX_CELLS);
const tsPosScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

export interface PreparedGridCoordsView {
  readonly inCount: number;
  readonly cellTs0: Float64Array;
  readonly cellS: Float64Array;
  readonly cellU: Float64Array;
  readonly cellH: Float64Array;
  readonly cellWd: Float64Array;
  readonly cellInBounds: Uint8Array;
  readonly usedWasm: boolean;
}

export function prepareGridCoordsKernel(
  size: number,
  stepM: number,
  origTs0: number,
  origS: number,
  origU: number,
  cy: number,
  sy: number,
  maxU: number,
  circumferenceM: number,
): PreparedGridCoordsView {
  const total = size * size;
  const rt = total <= AGENT_GRID_WASM_MAX_CELLS ? getAgentGridWasmRuntime() : null;
  if (rt) {
    const inCount = rt.exports.prepareGridCoords(
      size,
      stepM,
      origTs0,
      origS,
      origU,
      cy,
      sy,
      maxU,
      circumferenceM,
    );
    return {
      inCount,
      cellTs0: rt.cellTs0,
      cellS: rt.cellS,
      cellU: rt.cellU,
      cellH: rt.cellH,
      cellWd: rt.cellWd,
      cellInBounds: rt.cellInBounds,
      usedWasm: true,
    };
  }

  const half = (size - 1) >> 1;
  let inCount = 0;
  for (let r = 0; r < size; r++) {
    const fwdM = (half - r) * stepM;
    for (let c = 0; c < size; c++) {
      const idx = r * size + c;
      const rightM = (c - half) * stepM;
      const ds = fwdM * cy - rightM * sy;
      const du = fwdM * sy + rightM * cy;
      const targetU = origU + du;
      if (!Number.isFinite(targetU) || Math.abs(targetU) > maxU) {
        tsInBounds[idx] = 0;
        tsCellTs0[idx] = origTs0;
        tsCellS[idx] = origS;
        tsCellU[idx] = origU;
      } else {
        tsInBounds[idx] = 1;
        tsPosScratch.ts0 = origTs0;
        tsPosScratch.s = origS + ds;
        tsPosScratch.u = targetU;
        tsPosScratch.h = 0;
        wrapPos(tsPosScratch, circumferenceM);
        tsCellTs0[idx] = posZero(tsPosScratch.ts0);
        tsCellS[idx] = posZero(tsPosScratch.s);
        tsCellU[idx] = posZero(targetU);
        inCount++;
      }
    }
  }
  return {
    inCount,
    cellTs0: tsCellTs0,
    cellS: tsCellS,
    cellU: tsCellU,
    cellH: tsCellH,
    cellWd: tsCellWd,
    cellInBounds: tsInBounds,
    usedWasm: false,
  };
}

export interface AgentGridStatsSummary {
  readonly walkableCount: number;
  readonly blockedCount: number;
  readonly waterCount: number;
  readonly steepCount: number;
  readonly outOfBoundsCount: number;
  readonly minElevDm: number;
  readonly maxElevDm: number;
  readonly meanElevDm: number;
  readonly maxSlopeTan: number;
  readonly meanSlopeTan: number;
}

export interface EvaluatedGridView {
  readonly elevDm: Int32Array;
  readonly slopeTan: Float64Array;
  readonly walkable: Uint8Array;
  /** 0 = 'B', 1 = 'W', 2 = 'R', 3 = 'G' */
  readonly surfCode: Uint8Array;
  readonly stats: AgentGridStatsSummary;
  readonly usedWasm: boolean;
}

export function evaluateGridCellsKernel(
  size: number,
  stepM: number,
  origH: number,
  maxSlopeTan: number,
  swimDepthM: number,
  heights?: ArrayLike<number>,
  waterDepths?: ArrayLike<number>,
  inBounds?: ArrayLike<number>,
): EvaluatedGridView {
  if (size <= 0) {
    return {
      elevDm: tsElevDm,
      slopeTan: tsCellSlope,
      walkable: tsWalkable,
      surfCode: tsSurfCode,
      stats: {
        walkableCount: 0,
        blockedCount: 0,
        waterCount: 0,
        steepCount: 0,
        outOfBoundsCount: 0,
        minElevDm: 0,
        maxElevDm: 0,
        meanElevDm: 0,
        maxSlopeTan: 0,
        meanSlopeTan: 0,
      },
      usedWasm: hasAgentGridWasmRuntime(),
    };
  }
  const total = size * size;
  const rt = total <= AGENT_GRID_WASM_MAX_CELLS ? getAgentGridWasmRuntime() : null;
  if (rt) {
    if (heights) {
      for (let i = 0; i < total; i++) rt.cellH[i] = heights[i] ?? origH;
    }
    if (waterDepths) {
      for (let i = 0; i < total; i++) rt.cellWd[i] = waterDepths[i] ?? 0;
    }
    if (inBounds) {
      for (let i = 0; i < total; i++) rt.cellInBounds[i] = inBounds[i] ? 1 : 0;
    }
    rt.exports.evaluateGridCells(size, stepM, origH, maxSlopeTan, swimDepthM);
    return {
      elevDm: rt.cellElevDm,
      slopeTan: rt.cellSlope,
      walkable: rt.cellWalkable,
      surfCode: rt.cellSurfCode,
      stats: {
        walkableCount: rt.scalarI32[0] ?? 0,
        blockedCount: rt.scalarI32[1] ?? 0,
        waterCount: rt.scalarI32[2] ?? 0,
        steepCount: rt.scalarI32[3] ?? 0,
        outOfBoundsCount: rt.scalarI32[4] ?? 0,
        minElevDm: rt.scalarF64[0] ?? 0,
        maxElevDm: rt.scalarF64[1] ?? 0,
        meanElevDm: rt.scalarF64[2] ?? 0,
        maxSlopeTan: rt.scalarF64[3] ?? 0,
        meanSlopeTan: rt.scalarF64[4] ?? 0,
      },
      usedWasm: true,
    };
  }

  const hArr = heights ?? tsCellH;
  const wdArr = waterDepths ?? tsCellWd;
  const ibArr = inBounds ?? tsInBounds;

  let walkCount = 0;
  let blkCount = 0;
  let watCount = 0;
  let steepCount = 0;
  let oobCount = 0;
  let inCount = 0;
  let minElev = Number.POSITIVE_INFINITY;
  let maxElev = Number.NEGATIVE_INFINITY;
  let sumElev = 0;
  let maxSlope = 0;
  let sumSlope = 0;

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const idx = r * size + c;
      if (!ibArr[idx]) {
        tsElevDm[idx] = 0;
        tsCellSlope[idx] = 0;
        tsWalkable[idx] = 0;
        tsSurfCode[idx] = 0;
        oobCount++;
        continue;
      }
      const h = hArr[idx] ?? origH;
      const dhDm = Math.round((h - origH) * 10);
      const clampedElev = Number.isFinite(dhDm) ? Math.max(-32_767, Math.min(32_767, dhDm)) | 0 : 0;
      tsElevDm[idx] = clampedElev;

      const cPrev = c > 0 && ibArr[idx - 1] ? c - 1 : c;
      const cNext = c < size - 1 && ibArr[idx + 1] ? c + 1 : c;
      const rPrev = r > 0 && ibArr[idx - size] ? r - 1 : r;
      const rNext = r < size - 1 && ibArr[idx + size] ? r + 1 : r;
      const dcSpan = Math.max(1, cNext - cPrev) * stepM;
      const drSpan = Math.max(1, rNext - rPrev) * stepM;
      const gx = ((hArr[r * size + cNext] ?? h) - (hArr[r * size + cPrev] ?? h)) / dcSpan;
      const gy = ((hArr[rNext * size + c] ?? h) - (hArr[rPrev * size + c] ?? h)) / drSpan;
      const slopeSq = gx * gx + gy * gy;
      const slopeTan = Number.isFinite(slopeSq) ? Math.sqrt(slopeSq) : Number.POSITIVE_INFINITY;
      tsCellSlope[idx] = slopeTan;

      const wd = wdArr[idx] ?? 0;
      const canWalk = slopeTan <= maxSlopeTan && wd <= swimDepthM ? 1 : 0;
      tsWalkable[idx] = canWalk;
      if (wd >= WATER_SURFACE_THRESHOLD_M) {
        tsSurfCode[idx] = 1;
        watCount++;
      } else {
        tsSurfCode[idx] = slopeTan > 0.75 ? 2 : 3;
      }
      if (slopeTan > maxSlopeTan) steepCount++;
      if (canWalk) walkCount++;
      else blkCount++;

      minElev = Math.min(minElev, clampedElev);
      maxElev = Math.max(maxElev, clampedElev);
      sumElev += clampedElev;
      if (Number.isFinite(slopeTan)) {
        maxSlope = Math.max(maxSlope, slopeTan);
        sumSlope += slopeTan;
      }
      inCount++;
    }
  }

  return {
    elevDm: tsElevDm,
    slopeTan: tsCellSlope,
    walkable: tsWalkable,
    surfCode: tsSurfCode,
    stats: {
      walkableCount: walkCount,
      blockedCount: blkCount,
      waterCount: watCount,
      steepCount,
      outOfBoundsCount: oobCount,
      minElevDm: inCount > 0 ? minElev : 0,
      maxElevDm: inCount > 0 ? maxElev : 0,
      meanElevDm: inCount > 0 ? sumElev / inCount : 0,
      maxSlopeTan: maxSlope,
      meanSlopeTan: inCount > 0 ? sumSlope / inCount : 0,
    },
    usedWasm: false,
  };
}

export function projectOverlaysKernel(
  ts0List: ArrayLike<number>,
  sList: ArrayLike<number>,
  uList: ArrayLike<number>,
  count: number,
  origTs0: number,
  origS: number,
  origU: number,
  cy: number,
  sy: number,
  stepM: number,
  half: number,
  size: number,
  circumferenceM: number,
  outRow: Int32Array,
  outCol: Int32Array,
): boolean {
  if (count <= 0) return true;
  const rt = getAgentGridWasmRuntime();
  if (rt) {
    for (let offset = 0; offset < count; offset += AGENT_GRID_WASM_MAX_CELLS) {
      const batch = Math.min(AGENT_GRID_WASM_MAX_CELLS, count - offset);
      for (let i = 0; i < batch; i++) {
        rt.cellTs0[i] = ts0List[offset + i] ?? Number.NaN;
        rt.cellS[i] = sList[offset + i] ?? Number.NaN;
        rt.cellU[i] = uList[offset + i] ?? Number.NaN;
      }
      rt.exports.projectOverlaysBatch(
        batch,
        origTs0,
        origS,
        origU,
        cy,
        sy,
        stepM,
        half,
        size,
        circumferenceM,
      );
      for (let i = 0; i < batch; i++) {
        outRow[offset + i] = rt.ovRow[i] ?? -1;
        outCol[offset + i] = rt.ovCol[i] ?? -1;
      }
    }
    return true;
  }

  for (let i = 0; i < count; i++) {
    const tTs0 = ts0List[i] ?? Number.NaN;
    const tS = sList[i] ?? Number.NaN;
    const tU = uList[i] ?? Number.NaN;
    if (!Number.isFinite(tTs0) || !Number.isFinite(tS) || !Number.isFinite(tU)) {
      outRow[i] = -1;
      outCol[i] = -1;
      continue;
    }
    tsPosScratch.ts0 = tTs0;
    tsPosScratch.s = tS;
    tsPosScratch.u = tU;
    tsPosScratch.h = 0;
    const ds = deltaPosS({ ts0: origTs0, s: origS, u: origU, h: 0 }, tsPosScratch, circumferenceM);
    const du = tU - origU;
    const fwd = ds * cy + du * sy;
    const right = -ds * sy + du * cy;
    const row = Math.round(half - fwd / stepM);
    const col = Math.round(half + right / stepM);
    if (
      !Number.isFinite(row) ||
      !Number.isFinite(col) ||
      row < 0 ||
      row >= size ||
      col < 0 ||
      col >= size
    ) {
      outRow[i] = -1;
      outCol[i] = -1;
    } else {
      outRow[i] = row;
      outCol[i] = col;
    }
  }
  return false;
}

export interface FrontierBatchInput {
  readonly count: number;
  readonly ts0: ArrayLike<number>;
  readonly s: ArrayLike<number>;
  readonly u: ArrayLike<number>;
  readonly h: ArrayLike<number>;
  readonly waterDepth: ArrayLike<number>;
  readonly slopeTan: ArrayLike<number>;
  readonly walkable: ArrayLike<number>;
}

export interface FrontierBatchOptions {
  readonly preferredDistM?: number;
  readonly slopePenalty?: number;
  readonly waterPenalty?: number;
  readonly elevGainWeight?: number;
}

export interface FrontierBatchResult {
  readonly bestIdx: number;
  readonly bestScore: number;
  readonly meanScore: number;
  readonly validCount: number;
  readonly dists: Float64Array;
  readonly relBearingsDeg: Float64Array;
  readonly scores: Float64Array;
  readonly usedWasm: boolean;
}

export function scoreFrontierBatchKernel(
  input: FrontierBatchInput,
  origin: Readonly<RingPos>,
  yawRad: number,
  circumferenceM: number,
  opts: FrontierBatchOptions = {},
): FrontierBatchResult {
  const count = Math.max(0, Math.floor(input.count));
  const dists = new Float64Array(count);
  const relBearingsDeg = new Float64Array(count);
  const scores = new Float64Array(count);
  if (
    count === 0 ||
    !Number.isFinite(origin.ts0) ||
    !Number.isFinite(origin.s) ||
    !Number.isFinite(origin.u) ||
    !Number.isFinite(origin.h) ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0)
  ) {
    return {
      bestIdx: -1,
      bestScore: 0,
      meanScore: 0,
      validCount: 0,
      dists,
      relBearingsDeg,
      scores,
      usedWasm: false,
    };
  }

  const prefDistM =
    opts.preferredDistM !== undefined && Number.isFinite(opts.preferredDistM)
      ? opts.preferredDistM
      : 32;
  const slopePen =
    opts.slopePenalty !== undefined && Number.isFinite(opts.slopePenalty) ? opts.slopePenalty : 1.2;
  const waterPen =
    opts.waterPenalty !== undefined && Number.isFinite(opts.waterPenalty) ? opts.waterPenalty : 0.8;
  const elevWeight =
    opts.elevGainWeight !== undefined && Number.isFinite(opts.elevGainWeight)
      ? opts.elevGainWeight
      : 0.02;
  const safeYaw = Number.isFinite(yawRad) ? yawRad : 0;

  const rt = getAgentGridWasmRuntime();
  if (rt) {
    let bestIdx = -1;
    let bestScore = Number.NEGATIVE_INFINITY;
    let totalScore = 0;
    let validCount = 0;

    for (let offset = 0; offset < count; offset += AGENT_GRID_WASM_MAX_CELLS) {
      const batch = Math.min(AGENT_GRID_WASM_MAX_CELLS, count - offset);
      for (let i = 0; i < batch; i++) {
        const k = offset + i;
        rt.cellTs0[i] = input.ts0[k] ?? Number.NaN;
        rt.cellS[i] = input.s[k] ?? Number.NaN;
        rt.cellU[i] = input.u[k] ?? Number.NaN;
        rt.cellH[i] = input.h[k] ?? Number.NaN;
        rt.cellWd[i] = input.waterDepth[k] ?? 0;
        rt.cellSlope[i] = input.slopeTan[k] ?? Number.NaN;
        rt.cellWalkable[i] = input.walkable[k] ? 1 : 0;
      }
      const localBest = rt.exports.scoreFrontierBatch(
        batch,
        origin.ts0,
        origin.s,
        origin.u,
        origin.h,
        safeYaw,
        circumferenceM,
        prefDistM,
        slopePen,
        waterPen,
        elevWeight,
      );
      dists.set(rt.outDist.subarray(0, batch), offset);
      relBearingsDeg.set(rt.outBearing.subarray(0, batch), offset);
      scores.set(rt.outScore.subarray(0, batch), offset);

      const batchValid = rt.scalarI32[6] ?? 0;
      if (batchValid > 0 && localBest >= 0) {
        const batchBestScore = rt.scalarF64[5] ?? Number.NEGATIVE_INFINITY;
        const batchMeanScore = rt.scalarF64[6] ?? 0;
        totalScore += batchMeanScore * batchValid;
        validCount += batchValid;
        if (batchBestScore > bestScore) {
          bestScore = batchBestScore;
          bestIdx = offset + localBest;
        }
      }
    }
    return {
      bestIdx,
      bestScore: validCount > 0 ? bestScore : 0,
      meanScore: validCount > 0 ? totalScore / validCount : 0,
      validCount,
      dists,
      relBearingsDeg,
      scores,
      usedWasm: true,
    };
  }

  const prefSafe = Math.max(1, prefDistM);
  let bestIdx = -1;
  let bestScore = Number.NEGATIVE_INFINITY;
  let sumScore = 0;
  let validCount = 0;
  for (let i = 0; i < count; i++) {
    const tTs0 = input.ts0[i] ?? Number.NaN;
    const tS = input.s[i] ?? Number.NaN;
    const tU = input.u[i] ?? Number.NaN;
    const tH = input.h[i] ?? Number.NaN;
    if (
      !Number.isFinite(tTs0) ||
      !Number.isFinite(tS) ||
      !Number.isFinite(tU) ||
      !Number.isFinite(tH)
    ) {
      dists[i] = Number.POSITIVE_INFINITY;
      relBearingsDeg[i] = 0;
      scores[i] = Number.NEGATIVE_INFINITY;
      continue;
    }
    tsPosScratch.ts0 = tTs0;
    tsPosScratch.s = tS;
    tsPosScratch.u = tU;
    tsPosScratch.h = tH;
    const ds = deltaPosS(origin, tsPosScratch, circumferenceM);
    const du = tU - origin.u;
    const dist = safeDist2D(ds, du);
    const bRad = posZero(Math.atan2(du, ds));
    const relYaw = wrapAngle(bRad - safeYaw);
    const align = 1 - Math.abs(relYaw) / Math.PI;
    const dScore = 1 / (1 + Math.abs(dist - prefDistM) / prefSafe);
    const eGain = Math.min(1.5, Math.max(-0.5, (tH - origin.h) * elevWeight));
    const wd = Math.max(0, input.waterDepth[i] ?? 0);
    const sl = input.slopeTan[i] ?? Number.NaN;
    const score =
      !input.walkable[i] || !Number.isFinite(sl)
        ? -1_000_000_000 - dist
        : dScore + align * 0.35 + eGain - (sl * slopePen + wd * waterPen);
    dists[i] = dist;
    relBearingsDeg[i] = relYaw * RAD_TO_DEG;
    scores[i] = score;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
    sumScore += score;
    validCount++;
  }
  return {
    bestIdx,
    bestScore: validCount > 0 ? bestScore : 0,
    meanScore: validCount > 0 ? sumScore / validCount : 0,
    validCount,
    dists,
    relBearingsDeg,
    scores,
    usedWasm: false,
  };
}

export interface BearingTargetResult {
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly initDistM: number;
  readonly usedWasm: boolean;
}

export function computeBearingTargetKernel(
  startTs0: number,
  startS: number,
  startU: number,
  bearingRad: number,
  distM: number,
  maxU: number,
  circumferenceM: number,
): BearingTargetResult {
  const safeBearing = Number.isFinite(bearingRad) ? bearingRad : 0;
  const safeDist = Number.isFinite(distM) && distM > 0 ? distM : 0;
  const rt =
    Number.isFinite(circumferenceM) && circumferenceM > 0 ? getAgentGridWasmRuntime() : null;
  if (rt) {
    rt.exports.computeBearingTarget(
      startTs0,
      startS,
      startU,
      safeBearing,
      safeDist,
      maxU,
      circumferenceM,
    );
    return {
      ts0: rt.scalarF64[19] ?? startTs0,
      s: rt.scalarF64[20] ?? startS,
      u: rt.scalarF64[21] ?? startU,
      initDistM: rt.scalarF64[22] ?? 0,
      usedWasm: true,
    };
  }
  const rawU = startU + Math.sin(safeBearing) * safeDist;
  const tU = posZero(maxU > 0 ? Math.max(-maxU, Math.min(maxU, rawU)) : rawU);
  const tPos: RingPos = {
    ts0: startTs0,
    s: startS + Math.cos(safeBearing) * safeDist,
    u: tU,
    h: 0,
  };
  if (Number.isFinite(circumferenceM) && circumferenceM > 0) wrapPos(tPos, circumferenceM);
  const initDistM =
    Number.isFinite(circumferenceM) && circumferenceM > 0
      ? safeDist2D(
          deltaPosS({ ts0: startTs0, s: startS, u: startU, h: 0 }, tPos, circumferenceM),
          tPos.u - startU,
        )
      : 0;
  return {
    ts0: posZero(tPos.ts0),
    s: posZero(tPos.s),
    u: tU,
    initDistM,
    usedWasm: false,
  };
}

export interface AutopilotPoseEval {
  readonly ds: number;
  readonly du: number;
  readonly distM: number;
  readonly targetYaw: number;
  readonly bearingDeg: number;
  readonly relBearingDeg: number;
  readonly progMovedM: number;
  readonly usedWasm: boolean;
}

export function evalAutopilotPoseKernel(
  curTs0: number,
  curS: number,
  curU: number,
  curYaw: number,
  tgtTs0: number,
  tgtS: number,
  tgtU: number,
  progTs0: number,
  progS: number,
  progU: number,
  circumferenceM: number,
): AutopilotPoseEval {
  const rt = getAgentGridWasmRuntime();
  if (rt) {
    rt.exports.evalAutopilotPose(
      curTs0,
      curS,
      curU,
      curYaw,
      tgtTs0,
      tgtS,
      tgtU,
      progTs0,
      progS,
      progU,
      circumferenceM,
    );
    return {
      ds: rt.scalarF64[8] ?? 0,
      du: rt.scalarF64[9] ?? 0,
      distM: rt.scalarF64[10] ?? 0,
      targetYaw: rt.scalarF64[11] ?? 0,
      bearingDeg: rt.scalarF64[12] ?? 0,
      relBearingDeg: rt.scalarF64[13] ?? 0,
      progMovedM: rt.scalarF64[14] ?? 0,
      usedWasm: true,
    };
  }
  const cur: RingPos = { ts0: curTs0, s: curS, u: curU, h: 0 };
  const tgt: RingPos = { ts0: tgtTs0, s: tgtS, u: tgtU, h: 0 };
  const prog: RingPos = { ts0: progTs0, s: progS, u: progU, h: 0 };
  const ds = deltaPosS(cur, tgt, circumferenceM);
  const du = tgtU - curU;
  const distM = safeDist2D(ds, du);
  const targetYaw = posZero(Math.atan2(du, ds));
  const bearingDeg = floorMod(targetYaw * RAD_TO_DEG, 360);
  const relYaw = wrapAngle(targetYaw - curYaw);
  const relBearingDeg = posZero(Math.round(relYaw * RAD_TO_DEG * 10) / 10);
  const progMovedM = safeDist2D(deltaPosS(prog, cur, circumferenceM), curU - progU);
  return {
    ds,
    du,
    distM,
    targetYaw,
    bearingDeg,
    relBearingDeg,
    progMovedM,
    usedWasm: false,
  };
}

export interface AutopilotSteerEval {
  readonly steerYaw: number;
  readonly lookYawRad: number;
  readonly moveX: number;
  readonly moveY: number;
  readonly wantJump: boolean;
  readonly usedWasm: boolean;
}

export function evalAutopilotSteerKernel(
  targetYaw: number,
  curYaw: number,
  distM: number,
  dtS: number,
  maxYawRate: number,
  arrivalRadiusM: number,
  isWalk: boolean,
  phaseCode: 0 | 1 | 2 | 3,
  recDir: number,
  recTicks: number,
  tanTicks: number,
  flankTicks: number,
  blockedAhead: boolean,
  suggestCode: 0 | 1 | 2 | 3,
): AutopilotSteerEval {
  const rt = getAgentGridWasmRuntime();
  if (rt) {
    const wantJump =
      rt.exports.evalAutopilotSteer(
        targetYaw,
        curYaw,
        distM,
        dtS,
        maxYawRate,
        arrivalRadiusM,
        isWalk ? 1 : 0,
        phaseCode,
        recDir,
        recTicks,
        tanTicks,
        flankTicks,
        blockedAhead ? 1 : 0,
        suggestCode,
      ) !== 0;
    return {
      steerYaw: rt.scalarF64[15] ?? targetYaw,
      lookYawRad: rt.scalarF64[16] ?? curYaw,
      moveX: rt.scalarF64[17] ?? 0,
      moveY: rt.scalarF64[18] ?? 0,
      wantJump,
      usedWasm: true,
    };
  }

  let yawBias = 0;
  let wantJump = false;
  if (phaseCode === 1 || phaseCode === 2) {
    yawBias = recDir * (Math.PI / 3);
    wantJump = recTicks >= tanTicks - 3;
  } else if (phaseCode === 3) {
    yawBias = recDir * ((95 * Math.PI) / 180);
    wantJump = recTicks >= flankTicks - 3;
  } else if (isWalk && blockedAhead) {
    if (suggestCode === 1) yawBias = -(35 * Math.PI) / 180;
    else if (suggestCode === 2) yawBias = (35 * Math.PI) / 180;
    else if (suggestCode === 3) wantJump = true;
  }

  const steerYaw = wrapAngle(targetYaw + yawBias);
  const yawErr = wrapAngle(steerYaw - curYaw);
  const maxStep = maxYawRate * dtS;
  const clampedStep = Math.max(-maxStep, Math.min(maxStep, yawErr));
  const lookYawRad = wrapAngle(curYaw + clampedStep);
  const travelErr = wrapAngle(steerYaw - lookYawRad);
  const twoArr = arrivalRadiusM * 2;
  const slow = isWalk && distM < twoArr ? Math.max(0.35, distM / twoArr) : 1;
  return {
    steerYaw,
    lookYawRad,
    moveX: posZero(Math.sin(travelErr) * slow),
    moveY: posZero(Math.cos(travelErr) * slow),
    wantJump,
    usedWasm: false,
  };
}
