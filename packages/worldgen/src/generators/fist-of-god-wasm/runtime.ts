// Lazy synchronous WebAssembly runtime for `fist-of-god-v1` (Refs #736, #2219).
// `fist-of-god-kernel.wasm` is strictly <= 4,096 bytes with zero imports and a static
// 2-page (128 KiB) memory so synchronous `new WebAssembly.Module` works on main threads,
// Web Workers, and Node without async setup, with transparent fallback to pure TS.
import { floorMod, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { clamp, dcos, dhypot, dsin, dsinBatch, smoothstep } from '@arcward/detmath';
import type { RingContext } from '../../context/ring-context.ts';
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { FIST_OF_GOD_KERNEL_WASM_B64 } from './bytes.ts';

export const FIST_OF_GOD_WASM_MAX_PAGES = 2;

const TWO_PI = 2 * Math.PI;
const INV_TWO_PI = 1 / TWO_PI;
const INV_LOCAL_CELL0 = 1 / 4096;
const CALDERA_TERRACE_STEPS = 5;
const INV_CALDERA_TERRACE_STEPS = 1 / CALDERA_TERRACE_STEPS;
const GRADIENTS = 256;
const MAX_OCT = 16;
const MAX_WRAP_PERIOD = 0x8000_0000;
const MAX_SAFE_COORD = 1e14;

// Linear memory byte offsets (matching fist-of-god-kernel.wat).
const OFF_GX = 0;
const OFF_GY = 2048;
const OFF_H0_BUILDER = 4096;
const OFF_H0_FBM = 4160;
const OFF_H0_RIDGED = 4224;
const OFF_OUT_MINMAX = 4288;
const OFF_COL_MACRO_X = 4352;
const OFF_COL_LX = 4896;
const OFF_COL_DX = 5440;
const OFF_BUF_A = 10880;
const OFF_BUF_B = 46848;
const OFF_BUF_C = 82816;
const OFF_OUT_HEIGHTS = 10880;
const OFF_OUT_MAT = 118784;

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

export function decodeFistOfGodWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

interface FistOfGodWasmExports {
  mem: WebAssembly.Memory;
  evalFistOfGodTile(
    fieldsOnly: number,
    step: number,
    baseUM: number,
    invHalfWidthM: number,
    amp: number,
    impactCount: number,
    rotC: number,
    rotS: number,
    seaFloorBase: number,
    isCylinder: number,
    capCeiling: number,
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
    idSnow: number,
    idFoundation: number,
  ): void;
}

export interface FistOfGodWasmRuntime {
  readonly exports: FistOfGodWasmExports;
  readonly colMacroX: Float64Array;
  readonly colLx: Float64Array;
  readonly colDx: Float64Array;
  readonly bufAView: Float64Array;
  readonly bufBView: Float64Array;
  readonly bufCView: Float64Array;
  readonly outHeightsView: Float32Array;
  readonly outMatView: Uint8Array;
  readonly outMinMaxView: Float64Array;
  readonly h0BuilderView: Int32Array;
  readonly h0FbmView: Int32Array;
  readonly h0RidgedView: Int32Array;
  cachedBuilderSeed: number;
  cachedBuilderOct: number;
  cachedFbmSeed: number;
  cachedRidgedSeed: number;
  cachedLocalOct: number;
}

export interface FistOfGodWasmTileOut {
  readonly heights: Float32Array<ArrayBuffer>;
  readonly material: Uint8Array<ArrayBuffer>;
  readonly minH: number;
  readonly maxH: number;
}

const colSNormScratch = new Float64Array(TILE_HEIGHT_SAMPLES);
const spillArgsScratch = new Float64Array(HEIGHT_COUNT);
const spillSinScratch = new Float64Array(HEIGHT_COUNT);

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let moduleLoadAttempted = false;
let cachedRuntime: FistOfGodWasmRuntime | null = null;
let runtimeLoadAttempted = false;
let testDisabled = false;

const idle = createWasmIdleController(() => {
  cachedRuntime = null;
  runtimeLoadAttempted = false;
});

export function getFistOfGodResidentBytes(): number {
  return cachedRuntime?.exports.mem.buffer.byteLength ?? 0;
}

export function getFistOfGodWasmBytes(): Uint8Array<ArrayBuffer> {
  if (!cachedBytes) {
    cachedBytes = decodeFistOfGodWasmBase64(FIST_OF_GOD_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function getFistOfGodWasmModule(): WebAssembly.Module | null {
  if (testDisabled || typeof WebAssembly === 'undefined') return null;
  if (cachedModule) return cachedModule;
  if (moduleLoadAttempted) return null;
  moduleLoadAttempted = true;
  try {
    const bytes = getFistOfGodWasmBytes();
    const mod = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(mod).length !== 0) return null;
    cachedModule = mod;
    return cachedModule;
  } catch {
    return null;
  }
}

export function setFistOfGodWasmDisabledForTest(disabled: boolean): void {
  testDisabled = disabled;
}

export function resetFistOfGodWasmForTest(): void {
  cachedBytes = null;
  cachedModule = null;
  moduleLoadAttempted = false;
  idle.dispose();
}

function initRuntime(): FistOfGodWasmRuntime | null {
  if (testDisabled || typeof WebAssembly === 'undefined') return null;
  if (cachedRuntime) return cachedRuntime;
  if (runtimeLoadAttempted) return null;
  runtimeLoadAttempted = true;
  const mod = getFistOfGodWasmModule();
  if (!mod) return null;

  try {
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as FistOfGodWasmExports;
    const buf = exports.mem.buffer;
    if (buf.byteLength > FIST_OF_GOD_WASM_MAX_PAGES * 65_536) return null;

    const gx = new Float64Array(buf, OFF_GX, GRADIENTS);
    const gy = new Float64Array(buf, OFF_GY, GRADIENTS);
    for (let i = 0; i < GRADIENTS; i++) {
      const theta = (i * TWO_PI) / GRADIENTS;
      gx[i] = Math.SQRT2 * dcos(theta);
      gy[i] = Math.SQRT2 * dsin(theta);
    }

    cachedRuntime = {
      exports,
      colMacroX: new Float64Array(buf, OFF_COL_MACRO_X, TILE_HEIGHT_SAMPLES),
      colLx: new Float64Array(buf, OFF_COL_LX, TILE_HEIGHT_SAMPLES),
      colDx: new Float64Array(buf, OFF_COL_DX, TILE_HEIGHT_SAMPLES),
      bufAView: new Float64Array(buf, OFF_BUF_A, HEIGHT_COUNT),
      bufBView: new Float64Array(buf, OFF_BUF_B, HEIGHT_COUNT),
      bufCView: new Float64Array(buf, OFF_BUF_C, HEIGHT_COUNT),
      outHeightsView: new Float32Array(buf, OFF_OUT_HEIGHTS, HEIGHT_COUNT),
      outMatView: new Uint8Array(buf, OFF_OUT_MAT, MAT_COUNT),
      outMinMaxView: new Float64Array(buf, OFF_OUT_MINMAX, 2),
      h0BuilderView: new Int32Array(buf, OFF_H0_BUILDER, MAX_OCT),
      h0FbmView: new Int32Array(buf, OFF_H0_FBM, MAX_OCT),
      h0RidgedView: new Int32Array(buf, OFF_H0_RIDGED, MAX_OCT),
      cachedBuilderSeed: Number.NaN,
      cachedBuilderOct: -1,
      cachedFbmSeed: Number.NaN,
      cachedRidgedSeed: Number.NaN,
      cachedLocalOct: -1,
    };
    return cachedRuntime;
  } catch {
    return null;
  }
}

export function getFistOfGodTileRuntime(
  ctx: RingContext,
  safeOct: number,
): FistOfGodWasmRuntime | null {
  const rt = initRuntime();
  if (!rt) return null;

  const bSeed = ctx.builderSeed | 0;
  const bOct = ctx.builderOctaves.octaves | 0;
  if (rt.cachedBuilderSeed !== bSeed || rt.cachedBuilderOct !== bOct) {
    for (let o = 0; o < bOct; o++) {
      rt.h0BuilderView[o] = octaveStartH0(bSeed, o);
    }
    rt.cachedBuilderSeed = bSeed;
    rt.cachedBuilderOct = bOct;
  }

  const fSeed = ctx.fbmSeed | 0;
  const rSeed = ctx.ridgedSeed | 0;
  if (
    rt.cachedFbmSeed !== fSeed ||
    rt.cachedRidgedSeed !== rSeed ||
    rt.cachedLocalOct !== safeOct
  ) {
    for (let o = 0; o < safeOct; o++) {
      rt.h0FbmView[o] = octaveStartH0(fSeed, o);
      rt.h0RidgedView[o] = octaveStartH0(rSeed, o);
    }
    rt.cachedFbmSeed = fSeed;
    rt.cachedRidgedSeed = rSeed;
    rt.cachedLocalOct = safeOct;
  }

  idle.touch();
  return rt;
}

function evalFistFlankBlend(
  rt: FistOfGodWasmRuntime,
  ctx: RingContext,
  step: number,
  baseUM: number,
  amp: number,
  impactCount: number,
  spillHarm: number,
  rotC: number,
  rotS: number,
  seaFloorBase: number,
  isCylinder: boolean,
  capCeiling: number,
  flankStart: number,
  spillScale: number,
  hasDetail: boolean,
): FistOfGodWasmTileOut {
  const { bufAView, bufBView, bufCView, colDx } = rt;
  const bandPhase = ctx.builderBandPhase;

  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    const absU = Math.abs(uNorm);
    const rowOff = row * TILE_HEIGHT_SAMPLES;
    const rowArg = absU * 5.0;
    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const sNorm = colSNormScratch[col] ?? 0;
      spillArgsScratch[rowOff + col] = sNorm * TWO_PI * spillHarm + rowArg + bandPhase;
    }
  }
  dsinBatch(spillArgsScratch, spillSinScratch);

  const heights = new Float32Array(HEIGHT_COUNT);
  const material = new Uint8Array(MAT_COUNT);
  const ids = ctx.materialIds;
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;

  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    const absU = Math.abs(uNorm);
    const dy = uNorm * 1.48;
    const flankEnv = smoothstep(flankStart, 0.98, absU);
    const snowLine = amp * (0.58 - 0.06 * absU);
    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const idx = hRowOff + col;
      const dx = colDx[col] ?? 0;
      const macroFbm = bufAView[idx] ?? 0;
      const detailFbm = hasDetail ? (bufBView[idx] ?? 0) : 0;
      const ridgeVal = hasDetail ? (bufCView[idx] ?? 0) : 0.4;

      const r = dhypot(dx, dy);
      const warpEnv = smoothstep(0.05, 0.22, r) * (1 - smoothstep(0.76, 0.94, r));
      const rWarp = Math.max(0, r + macroFbm * 0.055 * warpEnv);

      let canyonWave = 0;
      let fluteWave = 0;
      if (r > 1e-4 && r < 0.95) {
        const invR = 1 / r;
        const cx = dx * invR;
        const cy = dy * invR;
        const c3 = cx * (4 * cx * cx - 3);
        const s3 = cy * (3 - 4 * cy * cy);
        const c6 = 2 * c3 * c3 - 1;
        const s6 = 2 * s3 * c3;
        const c6Rot = c6 * rotC - s6 * rotS;
        const s6Rot = s6 * rotC + c6 * rotS;
        fluteWave = 0.5 + 0.5 * c6Rot;
        const twist = 0.28 * r + 0.22 * macroFbm;
        canyonWave = c6Rot * dcos(twist) - s6Rot * dsin(twist);
      }

      const spireBase = 1 - smoothstep(0.0, 0.26, rWarp);
      const spireSharp = spireBase * spireBase * (0.45 + 0.55 * spireBase);
      const fluteEnv = smoothstep(0.02, 0.14, rWarp) * (1 - smoothstep(0.18, 0.28, rWarp));
      const spireH = amp * (1.38 * spireSharp + 0.14 * fluteWave * fluteEnv);

      const ringDist = Math.abs(rWarp - 0.45);
      const rawRing = 1 - smoothstep(0.03, 0.22, ringDist);
      const wallScaled = rawRing * CALDERA_TERRACE_STEPS;
      const wallStep = Math.floor(wallScaled);
      const wallFrac = wallScaled - wallStep;
      const wallTerraced =
        (wallStep + smoothstep(0.68, 0.94, wallFrac)) * INV_CALDERA_TERRACE_STEPS;
      const calderaWallH = amp * 0.72 * wallTerraced;

      const moatMask = 1 - smoothstep(0.02, 0.095, Math.abs(rWarp - 0.27));

      const canyonRadialEnv = smoothstep(0.14, 0.24, r) * (1 - smoothstep(0.76, 0.92, r));
      const canyonCore = smoothstep(0.74, 0.96, canyonWave) * canyonRadialEnv;

      const deltaEnv =
        smoothstep(0.36, 0.86, canyonWave) *
        smoothstep(0.54, 0.66, rWarp) *
        (1 - smoothstep(0.74, 0.88, rWarp));
      const deltaScaled = deltaEnv * 3;
      const deltaStep = Math.floor(deltaScaled);
      const deltaTerraced = (deltaStep + smoothstep(0.65, 0.92, deltaScaled - deltaStep)) * (1 / 3);

      const impactApron = 1 - smoothstep(0.52, 0.76, rWarp);
      const apronLandBase = amp * (0.14 + 0.08 * macroFbm);
      const baseTerrainH =
        seaFloorBase * (1 - impactApron) +
        apronLandBase * impactApron +
        macroFbm * amp * 0.16 * (0.55 + 0.45 * (1 - impactApron));

      const spillWave = 0.5 + 0.5 * (spillSinScratch[idx] ?? 0);
      const spillMountainH =
        flankEnv * amp * spillScale * (0.48 + 0.34 * spillWave + 0.18 * (macroFbm * 0.5 + 0.5));

      const positiveImpactH = spireH + calderaWallH;
      const canyonCarveDepth = canyonCore * (positiveImpactH * 0.82 + amp * 0.14);
      const moatCarve = moatMask * amp * 0.16 * (1 - spireSharp);
      const deltaLift = deltaTerraced * amp * 0.22 * (1 - canyonCore * 0.85);

      const detailScale = hasDetail
        ? (detailFbm * 0.34 + (ridgeVal - 0.34) * 0.66) * amp * 0.34
        : 0;
      const detailWeight =
        (0.22 + 0.78 * clamp(impactApron + flankEnv + spireBase, 0, 1)) * (1 - canyonCore * 0.55);

      let heightM =
        baseTerrainH +
        positiveImpactH -
        canyonCarveDepth -
        moatCarve +
        deltaLift +
        spillMountainH +
        detailScale * detailWeight;

      const tarnMoatW = smoothstep(0.5, 0.85, moatMask);
      const tarnCanyonW = 1 - smoothstep(0.15, 0.35, canyonCore);
      const tarnRidgeW = 1 - smoothstep(0.45, 0.62, ridgeVal);
      const tarnElevW =
        smoothstep(amp * 0.02, amp * 0.08, heightM) *
        (1 - smoothstep(amp * 0.22, amp * 0.32, heightM));
      const tarnBlend = tarnMoatW * tarnCanyonW * tarnRidgeW * tarnElevW;
      if (tarnBlend > 0) {
        const tarnFloorH = amp * 0.09 - tarnMoatW * 8;
        const tarnTargetH = Math.min(heightM, tarnFloorH);
        heightM = heightM * (1 - tarnBlend) + tarnTargetH * tarnBlend;
      }

      const riverCoreW = smoothstep(0.68, 0.92, canyonCore);
      const riverRadW = smoothstep(0.24, 0.3, rWarp) * (1 - smoothstep(0.72, 0.8, rWarp));
      const riverElevW =
        smoothstep(-2, 6, heightM) * (1 - smoothstep(amp * 0.14, amp * 0.22, heightM));
      const riverBlend = riverCoreW * riverRadW * riverElevW * (1 - tarnBlend);
      if (riverBlend > 0) {
        const riverTargetH = Math.max(-4, heightM - amp * 0.06);
        heightM = heightM * (1 - riverBlend) + riverTargetH * riverBlend;
      }
      const isGlacialWater = tarnBlend > 0.55 || riverBlend > 0.45;

      if (isCylinder && heightM > capCeiling) {
        heightM = capCeiling;
      }

      heights[idx] = heightM;
      if (heightM < minH) minH = heightM;
      if (heightM > maxH) maxH = heightM;

      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        const isSummitScar = rWarp < 0.048 && heightM > amp * 0.95 && impactCount >= 2;
        if (heightM <= 0 || isGlacialWater) {
          material[mRowOff + mCol] = ids.water;
        } else if (isSummitScar) {
          material[mRowOff + mCol] = ids.foundation;
        } else {
          const terraceRiser = clamp(
            smoothstep(0.64, 0.8, wallFrac) *
              (1 - smoothstep(0.9, 0.98, wallFrac)) *
              smoothstep(0.08, 0.22, rawRing),
            0,
            1,
          );
          const canyonWall = clamp(
            smoothstep(0.56, 0.78, canyonWave) *
              (1 - smoothstep(0.86, 0.98, canyonWave)) *
              canyonRadialEnv,
            0,
            1,
          );
          if (heightM < 7.5 && terraceRiser < 0.3 && canyonWall < 0.3) {
            material[mRowOff + mCol] = ids.sand;
          } else if (heightM > snowLine && canyonWall < 0.68 && terraceRiser < 0.65) {
            material[mRowOff + mCol] = ids.snow;
          } else if (terraceRiser > 0.28 || canyonWall > 0.32 || heightM > amp * 0.38) {
            material[mRowOff + mCol] = ids.rock;
          } else {
            material[mRowOff + mCol] = ids.grass;
          }
        }
      }
    }
  }

  return { heights, material, minH, maxH };
}

export function evalFistOfGodTileWasm(
  ctx: RingContext,
  step: number,
  baseSM: number,
  baseUM: number,
  safeOct: number,
  amp: number,
  impactCount: number,
): FistOfGodWasmTileOut | null {
  if (testDisabled) return null;

  const c = ctx.spec.circumferenceM;
  const bOct = ctx.builderOctaves;
  const lOct = ctx.localOctaves;
  if (
    !Number.isFinite(c) ||
    c <= 0 ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    !Number.isFinite(amp) ||
    !Number.isInteger(impactCount) ||
    impactCount < 2 ||
    !Number.isFinite(ctx.builderBandPhase) ||
    !Number.isFinite(ctx.builderPeriodS) ||
    !Number.isFinite(ctx.spec.oceanFraction) ||
    bOct.lacunarity !== 2 ||
    bOct.firstPeriodY !== 0 ||
    !Number.isInteger(bOct.firstPeriodX) ||
    bOct.firstPeriodX < 0 ||
    bOct.octaves < 1 ||
    bOct.octaves > MAX_OCT ||
    bOct.firstPeriodX * (1 << (bOct.octaves - 1)) >= MAX_WRAP_PERIOD ||
    !Number.isFinite(bOct.gain) ||
    bOct.gain <= 0 ||
    lOct.lacunarity !== 2 ||
    lOct.firstPeriodY !== 0 ||
    !Number.isInteger(lOct.firstPeriodX) ||
    lOct.firstPeriodX < 0 ||
    safeOct < 0 ||
    safeOct > MAX_OCT ||
    (safeOct > 0 && lOct.firstPeriodX * (1 << (safeOct - 1)) >= MAX_WRAP_PERIOD) ||
    !Number.isFinite(lOct.gain) ||
    lOct.gain <= 0
  ) {
    return null;
  }

  if (
    !Number.isFinite(baseSM) ||
    !Number.isFinite(baseUM) ||
    Math.abs(baseSM) > MAX_SAFE_COORD ||
    Math.abs(baseUM) > MAX_SAFE_COORD
  ) {
    return null;
  }

  if (safeOct > 0) {
    const maxAbsLy =
      Math.max(Math.abs(baseUM - step), Math.abs(baseUM + 65 * step)) * INV_LOCAL_CELL0;
    if (maxAbsLy * (1 << (safeOct - 1)) >= MAX_WRAP_PERIOD - 4) {
      return null;
    }
  }

  const rt = getFistOfGodTileRuntime(ctx, safeOct);
  if (!rt) return null;

  const isCylinder = ctx.spec.ends === 'caps';
  const flankStart = isCylinder ? 0.74 : 0.65;
  const spillScale = isCylinder ? 0.52 : 0.82;
  const safeRadius =
    Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  const capCeiling = isCylinder ? clamp(safeRadius * 0.18, 120, 560) : 0;

  let needsFlankSpill = false;
  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    if (Math.abs(uNorm) > flankStart) {
      needsFlankSpill = true;
      break;
    }
  }

  const invC = 1 / c;
  const phaseShift = floorMod(ctx.builderBandPhase * INV_TWO_PI, 1);
  const { colMacroX, colLx, colDx } = rt;
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    colSNormScratch[col] = sNorm;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    const cellPhaseS = floorMod(sNorm * impactCount + phaseShift, 1);
    colDx[col] = (cellPhaseS - 0.5) * 2;
  }

  const rotC = dcos(ctx.builderBandPhase);
  const rotS = dsin(ctx.builderBandPhase);
  const oceanBias = clamp(ctx.spec.oceanFraction, 0.15, 0.85);
  const seaFloorBase = -(0.28 + 0.14 * (oceanBias - 0.35)) * amp;
  const spillHarm = Math.max(3, impactCount * 2);
  const ids = ctx.materialIds;

  rt.exports.evalFistOfGodTile(
    needsFlankSpill ? 1 : 0,
    step,
    baseUM,
    ctx.invHalfWidthM,
    amp,
    impactCount,
    rotC,
    rotS,
    seaFloorBase,
    isCylinder ? 1 : 0,
    capCeiling,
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
    ids.snow,
    ids.foundation,
  );

  if (needsFlankSpill) {
    return evalFistFlankBlend(
      rt,
      ctx,
      step,
      baseUM,
      amp,
      impactCount,
      spillHarm,
      rotC,
      rotS,
      seaFloorBase,
      isCylinder,
      capCeiling,
      flankStart,
      spillScale,
      safeOct > 0,
    );
  }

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
