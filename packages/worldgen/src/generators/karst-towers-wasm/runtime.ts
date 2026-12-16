// Lazy synchronous WebAssembly runtime for `karst-towers-v1` (Refs #736).
// `karst-towers-kernel.wasm` is strictly <= 4,096 bytes with zero imports and a static
// 2-page (128 KiB) memory so synchronous `new WebAssembly.Module` works on main threads,
// Web Workers, and Node without async setup, with transparent fallback to pure TS.
import { floorMod, TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { clamp, dcos, dcosBatch, dsin, smoothstep } from '@arcward/detmath';
import type { RingContext } from '../../context/ring-context.ts';
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { KARST_TOWERS_KERNEL_WASM_B64 } from './bytes.ts';

export const KARST_TOWERS_WASM_MAX_PAGES = 2;

const TWO_PI = 2 * Math.PI;
const INV_LOCAL_CELL0 = 1 / 4096;
const GRADIENTS = 256;
const MAX_OCT = 16;
const MAX_WRAP_PERIOD = 0x8000_0000;
const MAX_SAFE_COORD = 1e14;
const MAX_MED_TRIG_ARG = 6_000_000;

// Linear memory byte offsets (matching karst-towers-kernel.wat).
const OFF_GX = 0;
const OFF_GY = 2048;
const OFF_H0_BUILDER = 4096;
const OFF_H0_LOCAL = 4160;
const OFF_H0_CLUSTER = 4224;
const OFF_OUT_MINMAX = 4288;
const OFF_COL_MACRO_X = 4352;
const OFF_COL_LX = 4896;
const OFF_COL_KX = 5440;
const OFF_COL_SNORM = 5984;
const OFF_COL_MEANDER = 6528;
const OFF_ROW_TRIBWARP = 8704;
const OFF_BUF_A = 12544;
const OFF_BUF_B = 48512;
const OFF_BUF_C = 84480;
const OFF_OUT_HEIGHTS = 12544;
const OFF_OUT_MAT = 120448;

const HEIGHT_COUNT = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES; // 4489
const MAT_COUNT = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES; // 4225

// xxHash32 two-lane constants matching packages/noise/src/hash.ts & fractal.ts.
const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;
const OCTAVE_TAG = 0x6f63_7476;

const B64_LUT = new Int8Array(128).fill(-1);
{
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alpha.length; i++) {
    B64_LUT[alpha.charCodeAt(i)] = i;
  }
}

export function decodeKarstTowersWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  const n = b64.length;
  let pad = 0;
  if (n > 0 && b64.charCodeAt(n - 1) === 61) pad++;
  if (n > 1 && b64.charCodeAt(n - 2) === 61) pad++;
  const outLen = ((n * 3) >> 2) - pad;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let p = 0;
  for (let i = 0; i < n; i += 4) {
    const c0 = Math.max(B64_LUT[b64.charCodeAt(i)] ?? -1, 0);
    const c1 = Math.max(B64_LUT[b64.charCodeAt(i + 1)] ?? -1, 0);
    const c2 = Math.max(B64_LUT[b64.charCodeAt(i + 2)] ?? -1, 0);
    const c3 = Math.max(B64_LUT[b64.charCodeAt(i + 3)] ?? -1, 0);
    const trip = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (p < outLen) out[p++] = (trip >> 16) & 0xff;
    if (p < outLen) out[p++] = (trip >> 8) & 0xff;
    if (p < outLen) out[p++] = trip & 0xff;
  }
  return out;
}

function hashSeed(seed32: number): number {
  return (seed32 + P5 + 8) | 0;
}

function hashLane(h: number, v: number): number {
  const t = (h + Math.imul(v, P3)) | 0;
  return Math.imul((t << 17) | (t >>> 15), P4);
}

function hashY(h: number, y: number): number {
  let x = (h + Math.imul(y, P3)) | 0;
  x = Math.imul((x << 17) | (x >>> 15), P4);
  x ^= x >>> 15;
  x = Math.imul(x, P2);
  x ^= x >>> 13;
  x = Math.imul(x, P3);
  x ^= x >>> 16;
  return x >>> 0;
}

function octaveStartH0(seed32: number, octIdx: number): number {
  const octSeed = hashY(hashLane(hashSeed(seed32), octIdx), OCTAVE_TAG) | 0;
  return hashSeed(octSeed);
}

interface KarstTowersWasmExports {
  mem: WebAssembly.Memory;
  evalKarstFields(
    step: number,
    baseUM: number,
    invHalfWidthM: number,
    clusterScaleU: number,
    builderPeriodS: number,
    builderOct: number,
    builderGain: number,
    localPeriodS: number,
    localOct: number,
    localGain: number,
    clusterPeriod: number,
  ): void;
  evalKarstTowersTile(
    step: number,
    baseUM: number,
    invHalfWidthM: number,
    amp: number,
    clusterPeriod: number,
    clusterScaleU: number,
    riverCount: number,
    sinkholeFloorH: number,
    riverBedBase: number,
    builderPeriodS: number,
    builderOct: number,
    builderGain: number,
    localPeriodS: number,
    localOct: number,
    localGain: number,
    idWater: number,
    idSand: number,
    idGrass: number,
    idRock: number,
  ): void;
}

export interface KarstTowersWasmRuntime {
  readonly exports: KarstTowersWasmExports;
  readonly colMacroX: Float64Array;
  readonly colLx: Float64Array;
  readonly colKx: Float64Array;
  readonly colSNorm: Float64Array;
  readonly colMeander: Float64Array;
  readonly rowTribWarp: Float64Array;
  readonly bufAView: Float64Array;
  readonly bufBView: Float64Array;
  readonly bufCView: Float64Array;
  readonly outHeightsView: Float32Array;
  readonly outMatView: Uint8Array;
  readonly outMinMaxView: Float64Array;
  readonly h0Builder: Int32Array;
  readonly h0Local: Int32Array;
  readonly h0Cluster: Int32Array;
  readonly largeCosXIn: Float64Array;
  readonly largeCosXOut: Float64Array;
  readonly largeCosYIn: Float64Array;
  readonly largeCosYOut: Float64Array;
  builderSeed: number;
  builderOct: number;
  localSeed: number;
  localOct: number;
  ridgedSeed: number;
}

export interface KarstTowersTileWasmResult {
  readonly heights: Float32Array;
  readonly material: Uint8Array;
  readonly minH: number;
  readonly maxH: number;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: KarstTowersWasmRuntime | null = null;
let disabledForTest = false;

const idle = createWasmIdleController(() => {
  cachedRuntime = null;
});

export function getKarstTowersResidentBytes(): number {
  return cachedRuntime?.exports.mem.buffer.byteLength ?? 0;
}

export function setKarstTowersWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

export function resetKarstTowersWasmForTest(): void {
  cachedBytes = null;
  cachedModule = null;
  idle.dispose();
}

export function getKarstTowersWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeKarstTowersWasmBase64(KARST_TOWERS_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function getKarstTowersWasmModule(): WebAssembly.Module | null {
  if (disabledForTest || typeof WebAssembly === 'undefined') return null;
  if (cachedModule === null) {
    try {
      cachedModule = new WebAssembly.Module(getKarstTowersWasmBytes());
    } catch {
      return null;
    }
  }
  return cachedModule;
}

function getOrCreateRuntime(): KarstTowersWasmRuntime | null {
  if (disabledForTest) return null;
  if (cachedRuntime !== null) return cachedRuntime;
  const mod = getKarstTowersWasmModule();
  if (!mod) return null;
  try {
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as KarstTowersWasmExports;
    const buf = exports.mem.buffer;
    if (buf.byteLength > KARST_TOWERS_WASM_MAX_PAGES * 65_536) return null;

    const gx = new Float64Array(buf, OFF_GX, GRADIENTS);
    const gy = new Float64Array(buf, OFF_GY, GRADIENTS);
    for (let i = 0; i < GRADIENTS; i++) {
      const a = (i * 2 * Math.PI) / GRADIENTS;
      gx[i] = dcos(a) * Math.SQRT2;
      gy[i] = dsin(a) * Math.SQRT2;
    }

    cachedRuntime = {
      exports,
      colMacroX: new Float64Array(buf, OFF_COL_MACRO_X, TILE_HEIGHT_SAMPLES),
      colLx: new Float64Array(buf, OFF_COL_LX, TILE_HEIGHT_SAMPLES),
      colKx: new Float64Array(buf, OFF_COL_KX, TILE_HEIGHT_SAMPLES),
      colSNorm: new Float64Array(buf, OFF_COL_SNORM, TILE_HEIGHT_SAMPLES),
      colMeander: new Float64Array(buf, OFF_COL_MEANDER, TILE_HEIGHT_SAMPLES),
      rowTribWarp: new Float64Array(buf, OFF_ROW_TRIBWARP, TILE_HEIGHT_SAMPLES),
      bufAView: new Float64Array(buf, OFF_BUF_A, HEIGHT_COUNT),
      bufBView: new Float64Array(buf, OFF_BUF_B, HEIGHT_COUNT),
      bufCView: new Float64Array(buf, OFF_BUF_C, HEIGHT_COUNT),
      outHeightsView: new Float32Array(buf, OFF_OUT_HEIGHTS, HEIGHT_COUNT),
      outMatView: new Uint8Array(buf, OFF_OUT_MAT, MAT_COUNT),
      outMinMaxView: new Float64Array(buf, OFF_OUT_MINMAX, 2),
      h0Builder: new Int32Array(buf, OFF_H0_BUILDER, MAX_OCT),
      h0Local: new Int32Array(buf, OFF_H0_LOCAL, MAX_OCT),
      h0Cluster: new Int32Array(buf, OFF_H0_CLUSTER, MAX_OCT),
      largeCosXIn: new Float64Array(HEIGHT_COUNT),
      largeCosXOut: new Float64Array(HEIGHT_COUNT),
      largeCosYIn: new Float64Array(HEIGHT_COUNT),
      largeCosYOut: new Float64Array(HEIGHT_COUNT),
      builderSeed: 0,
      builderOct: -1,
      localSeed: 0,
      localOct: -1,
      ridgedSeed: 0,
    };
    return cachedRuntime;
  } catch {
    return null;
  }
}

export function getKarstTowersTileRuntime(
  ctx: RingContext,
  safeOct: number,
): KarstTowersWasmRuntime | null {
  const rt = getOrCreateRuntime();
  if (!rt) return null;
  const bOct = ctx.builderOctaves.octaves;
  if (!Number.isInteger(bOct) || bOct < 1 || bOct > MAX_OCT) return null;
  if (!Number.isInteger(safeOct) || safeOct < 0 || safeOct > MAX_OCT) return null;

  const bSeed = ctx.builderSeed | 0;
  if (rt.builderSeed !== bSeed || rt.builderOct !== bOct) {
    for (let i = 0; i < bOct; i++) {
      rt.h0Builder[i] = octaveStartH0(bSeed, i);
    }
    rt.builderSeed = bSeed;
    rt.builderOct = bOct;
  }

  const lSeed = ctx.fbmSeed | 0;
  if (rt.localSeed !== lSeed || rt.localOct !== safeOct) {
    for (let i = 0; i < safeOct; i++) {
      rt.h0Local[i] = octaveStartH0(lSeed, i);
    }
    rt.localSeed = lSeed;
    rt.localOct = safeOct;
  }

  const rSeed = ctx.ridgedSeed | 0;
  if (rt.ridgedSeed !== rSeed || rt.h0Cluster[0] === 0) {
    rt.h0Cluster[0] = octaveStartH0(rSeed, 0);
    rt.ridgedSeed = rSeed;
  }

  idle.touch();
  return rt;
}

function evalKarstLargeAngleBlend(
  rt: KarstTowersWasmRuntime,
  ctx: RingContext,
  step: number,
  baseUM: number,
  amp: number,
  clusterScaleU: number,
  riverCount: number,
  sinkholeFloorH: number,
  riverBedBase: number,
  safeOct: number,
): KarstTowersTileWasmResult {
  const {
    colKx,
    colSNorm,
    colMeander,
    rowTribWarp,
    bufAView,
    bufBView,
    bufCView,
    largeCosXIn,
    largeCosXOut,
    largeCosYIn,
    largeCosYOut,
  } = rt;

  if (safeOct > 0) {
    let idx = 0;
    for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
      const uM = baseUM + (row - 1) * step;
      const kyTwoPi = uM * clusterScaleU * TWO_PI;
      for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
        const macroFbm = bufAView[idx] ?? 0;
        const kx = colKx[col] ?? 0;
        largeCosXIn[idx] = kx * TWO_PI + macroFbm * 2.1;
        largeCosYIn[idx] = kyTwoPi - macroFbm * 1.9;
        idx++;
      }
    }
    dcosBatch(largeCosXIn, largeCosXOut);
    dcosBatch(largeCosYIn, largeCosYOut);
  }

  const ids = ctx.materialIds;
  const heights = new Float32Array(HEIGHT_COUNT);
  const material = new Uint8Array(MAT_COUNT);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;

  let idx = 0;
  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    const absU = Math.abs(uNorm);
    const tribWarp = rowTribWarp[row] ?? 0;
    const rowEdgeFade = 1 - smoothstep(0.74, 0.94, absU);
    const rowRimLift = 0.06 * smoothstep(0.75, 0.98, absU);
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const sNorm = colSNorm[col] ?? 0;
      const macroFbm = bufAView[idx] ?? 0;
      const mainMeander = (colMeander[col] ?? 0) + macroFbm * 0.22;
      const distMainRiver = Math.abs(uNorm - mainMeander);
      const mainRiverMask = 1 - smoothstep(0.035, 0.115, distMainRiver);

      const tribPhase = floorMod(sNorm * riverCount + tribWarp + macroFbm * 0.16, 1);
      const tribDist = Math.abs(tribPhase - 0.5) * 2;
      const tribMask =
        (1 - smoothstep(0.04, 0.15, tribDist)) * smoothstep(0.08, 0.45, distMainRiver);
      const riverMask = Math.max(mainRiverMask, tribMask * 0.85);

      let detailH = 0;
      let towerField = 0.45;
      if (safeOct > 0) {
        detailH = (bufBView[idx] ?? 0) * amp * 0.045;
        const ridgeCluster = bufCView[idx] ?? 0;
        const domeCell = 0.5 + 0.25 * (largeCosXOut[idx] ?? 0) + 0.25 * (largeCosYOut[idx] ?? 0);
        towerField = ridgeCluster * 0.58 + domeCell * 0.42;
      }

      const sinkholeMask =
        smoothstep(0.32, 0.14, towerField) *
        smoothstep(0.1, -0.35, macroFbm) *
        rowEdgeFade *
        (1 - riverMask);
      const clusterEnvelope = smoothstep(-0.32, 0.38, macroFbm) * (1 - riverMask * 0.94);
      const rawTower = smoothstep(0.42, 0.88, towerField) * (0.45 + 0.55 * clusterEnvelope);
      const towerMask = rawTower * (1.28 - 0.28 * rawTower);
      const towerH = towerMask * amp * 0.62;
      const valleyFloorH = (0.045 + 0.04 * (macroFbm * 0.5 + 0.5) + rowRimLift) * amp + detailH;
      const riverBedH = riverBedBase + detailH * 0.15;
      const landH = valleyFloorH + towerH;
      const withSinkhole = landH * (1 - sinkholeMask) + sinkholeFloorH * sinkholeMask;
      const h = withSinkhole * (1 - riverMask) + riverBedH * riverMask;

      heights[idx] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        let mat = ids.grass;
        if (h <= 0) mat = ids.water;
        else if (riverMask > 0.22 && h < 2.6) mat = ids.sand;
        else if (towerMask > 0.18 && towerMask < 0.78) mat = ids.rock;
        material[mRowOff + mCol] = mat;
      }
      idx++;
    }
  }

  return { heights, material, minH, maxH };
}

export function evalKarstTowersTileWasm(
  ctx: RingContext,
  step: number,
  wrappedTs: number,
  tu: number,
  safeOct: number,
  amp: number,
  clusterPeriod: number,
  riverCount: number,
  sinkholeFloorH: number,
  riverBedBase: number,
): KarstTowersTileWasmResult | null {
  const c = ctx.spec.circumferenceM;
  const bOct = ctx.builderOctaves;
  const lOct = ctx.localOctaves;
  if (
    !Number.isFinite(step) ||
    step <= 0 ||
    !Number.isFinite(wrappedTs) ||
    !Number.isFinite(tu) ||
    !Number.isFinite(c) ||
    c <= 0 ||
    c > MAX_SAFE_COORD ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    !Number.isFinite(amp) ||
    !Number.isInteger(clusterPeriod) ||
    clusterPeriod < 0 ||
    clusterPeriod > MAX_WRAP_PERIOD ||
    !Number.isFinite(riverCount) ||
    !Number.isFinite(sinkholeFloorH) ||
    !Number.isFinite(riverBedBase) ||
    !Number.isFinite(ctx.builderBandPhase) ||
    !Number.isFinite(ctx.builderPeriodS) ||
    bOct.lacunarity !== 2 ||
    bOct.firstPeriodY !== 0 ||
    !Number.isInteger(bOct.firstPeriodX) ||
    bOct.firstPeriodX < 0 ||
    bOct.firstPeriodX > MAX_WRAP_PERIOD ||
    !Number.isFinite(bOct.gain) ||
    bOct.gain <= 0 ||
    lOct.lacunarity !== 2 ||
    lOct.firstPeriodY !== 0 ||
    !Number.isInteger(lOct.firstPeriodX) ||
    lOct.firstPeriodX < 0 ||
    lOct.firstPeriodX > MAX_WRAP_PERIOD ||
    !Number.isFinite(lOct.gain) ||
    lOct.gain <= 0
  ) {
    return null;
  }

  const baseSM = wrappedTs * step * TILE_BASE_M;
  const baseUM = tu * step * TILE_BASE_M;
  if (
    !Number.isFinite(baseSM) ||
    !Number.isFinite(baseUM) ||
    Math.abs(baseUM) > MAX_SAFE_COORD ||
    Math.abs(baseSM) > MAX_SAFE_COORD
  ) {
    return null;
  }

  const rt = getKarstTowersTileRuntime(ctx, safeOct);
  if (!rt) return null;

  const invC = 1 / c;
  const clusterScaleU = clusterPeriod * invC;
  const { colMacroX, colLx, colKx, colSNorm, colMeander, rowTribWarp } = rt;
  let maxKx = 0;
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    const kx = sNorm * clusterPeriod;
    colSNorm[col] = sNorm;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colKx[col] = kx;
    colMeander[col] = 0.34 * dsin(sNorm * TWO_PI * riverCount + ctx.builderBandPhase);
    if (kx > maxKx) maxKx = kx;
  }

  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    rowTribWarp[row] = 0.18 * dsin(uNorm * TWO_PI * 1.5 + ctx.builderBandPhase);
  }

  const maxKy = Math.abs(baseUM + 65 * step) * clusterScaleU;
  const needsLargeRem =
    safeOct > 0 &&
    (maxKx * TWO_PI + 4 >= MAX_MED_TRIG_ARG || maxKy * TWO_PI + 4 >= MAX_MED_TRIG_ARG);

  if (needsLargeRem) {
    rt.exports.evalKarstFields(
      step,
      baseUM,
      ctx.invHalfWidthM,
      clusterScaleU,
      bOct.firstPeriodX,
      bOct.octaves,
      bOct.gain,
      lOct.firstPeriodX,
      safeOct,
      lOct.gain,
      clusterPeriod,
    );
    return evalKarstLargeAngleBlend(
      rt,
      ctx,
      step,
      baseUM,
      amp,
      clusterScaleU,
      riverCount,
      sinkholeFloorH,
      riverBedBase,
      safeOct,
    );
  }

  const ids = ctx.materialIds;
  rt.exports.evalKarstTowersTile(
    step,
    baseUM,
    ctx.invHalfWidthM,
    amp,
    clusterPeriod,
    clusterScaleU,
    riverCount,
    sinkholeFloorH,
    riverBedBase,
    bOct.firstPeriodX,
    bOct.octaves,
    bOct.gain,
    lOct.firstPeriodX,
    safeOct,
    lOct.gain,
    ids.water,
    ids.sand,
    ids.grass,
    ids.rock,
  );

  const heights = new Float32Array(HEIGHT_COUNT);
  heights.set(rt.outHeightsView);
  const material = new Uint8Array(MAT_COUNT);
  material.set(rt.outMatView);

  return {
    heights,
    material,
    minH: rt.outMinMaxView[0] ?? 0,
    maxH: rt.outMinMaxView[1] ?? 0,
  };
}
