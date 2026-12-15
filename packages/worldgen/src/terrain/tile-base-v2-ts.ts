// Pure-TypeScript reference implementation for terrain v2 (Wave 45-A, #5876; #6678):
// 71x71 domain-warped C2 smooth-abs multifractal base + 2-pass 69x69->67x67 thermal talus
// & curvature crest-rounding filter, kept 0-ULP bit-exact with `terrain-v2-kernel.wat`.
import { TILE_HEIGHT_SAMPLES } from '@arcward/core';
import {
  BUILDER_HEIGHT_SCALE_M,
  LOCAL_GAIN,
  type RingContext,
  TERRAIN_OCTAVES,
} from '../context/ring-context.ts';
import { fillTileProvinceV2 } from './tile-base-v2-province.ts';
import {
  applyTerraceBatchV2,
  prepareTileAxesV2Ts,
  runTalusPassTs,
} from './tile-base-v2-talus-ts.ts';
import {
  evalV2OctaveEnvelope,
  SMOOTH_RIDGE_K,
  SMOOTH_RIDGE_K2,
  V2_GRID_SAMPLES,
  V2_STENCIL_PAD,
  V2_TALUS_SLOPE,
  V2_WARP_STRENGTH,
  v2WarpStartH0,
} from './v2.ts';
import {
  BUILDER_GAIN,
  BUILDER_OCTAVE_COUNT,
  clampUnit,
  fade,
  getLatticeGradTables,
  hashLane32,
  hashY32,
  LOCAL_OCTAVE_NORM,
  MAX_PROVINCE_PERIOD_S,
  MAX_PROVINCE_STYLES,
  validateAndWriteRingTables,
  wrapPos,
} from './wasm/shared.ts';

const G = V2_GRID_SAMPLES; // 71
const G2 = G * G; // 5041
const SR_K = SMOOTH_RIDGE_K;
const SR_K2 = SMOOTH_RIDGE_K2;
const OCT_NORM = LOCAL_OCTAVE_NORM;
const GAIN_L = LOCAL_GAIN;
const B_H_SCALE = BUILDER_HEIGHT_SCALE_M;
const WARP_STR = V2_WARP_STRENGTH;
const STENCIL_PAD = V2_STENCIL_PAD;
const H_SAMPLES = TILE_HEIGHT_SAMPLES;
const clampU = clampUnit;
const fadeQ = fade;
const hLane = hashLane32;
const hY = hashY32;
const evalEnv = evalV2OctaveEnvelope;

// Ring & coordinate scratch (71-wide).
let cachedCtxRef: WeakRef<RingContext> | null = null;
let cachedStyleCount = 0;
const octH0Builder = new Int32Array(4);
const octH0Fbm = new Int32Array(16);
const octH0Ridged = new Int32Array(16);
const provCdfBuf = new Float64Array(MAX_PROVINCE_STYLES);
const styleAmp = new Float64Array(MAX_PROVINCE_STYLES);
const styleRidge = new Float64Array(MAX_PROVINCE_STYLES);
const styleTerrace = new Float64Array(MAX_PROVINCE_STYLES);

const colSNorm = new Float64Array(G);
const colXB = new Float64Array(G);
const colXL = new Float64Array(G);
const rowYB = new Float64Array(G);
const rowBands = new Float64Array(G);
const rowRimScale = new Float64Array(G);
const rowYL = new Float64Array(G);
const rowYP = new Float64Array(G);

const scrX = new Float64Array(G);
const scrTx = new Float64Array(G);
const scrU = new Float64Array(G);
const scrHx0 = new Int32Array(G);
const scrHx1 = new Int32Array(G);
const scrHx0R = new Int32Array(G);
const scrHx1R = new Int32Array(G);
const rowGradsF = new Float64Array(G * 8);
const rowGradsR = new Float64Array(G * 8);

const gridMacroH = new Float64Array(G2);
const bufFbm = new Float64Array(G2);
const bufRidged = new Float64Array(G2);
const bufAmp = new Float64Array(G2);
const bufRidgeW = new Float64Array(G2);
const bufEnv = new Float64Array(G2);

const talusA = new Float32Array(G2);
const talusB = new Float32Array(G2);
const outBaseH = new Float64Array(H_SAMPLES * H_SAMPLES);
const { gx: GX, gy: GY } = getLatticeGradTables();

function fillRowGradCache71(
  dst: Float64Array,
  hx0Arr: Int32Array,
  hx1Arr: Int32Array,
  fyI: number,
  y1I: number,
): void {
  let prevHx0 = 0;
  let prevHx1 = 0;
  let hasPrev = false;
  for (let col = 0; col < G; col++) {
    const hx0 = hx0Arr[col] as number;
    const hx1 = hx1Arr[col] as number;
    const off = col << 3;
    if (!hasPrev || hx0 !== prevHx0 || hx1 !== prevHx1) {
      const i00 = hY(hx0, fyI) >>> 24;
      const i10 = hY(hx1, fyI) >>> 24;
      const i01 = hY(hx0, y1I) >>> 24;
      const i11 = hY(hx1, y1I) >>> 24;
      dst[off] = GX[i00] as number;
      dst[off + 1] = GY[i00] as number;
      dst[off + 2] = GX[i10] as number;
      dst[off + 3] = GY[i10] as number;
      dst[off + 4] = GX[i01] as number;
      dst[off + 5] = GY[i01] as number;
      dst[off + 6] = GX[i11] as number;
      dst[off + 7] = GY[i11] as number;
      prevHx0 = hx0;
      prevHx1 = hx1;
      hasPrev = true;
    } else {
      for (let k = 0; k < 8; k++) dst[off + k] = dst[off - 8 + k] as number;
    }
  }
}

function bilerpCell8(
  g: Float64Array,
  off: number,
  tx: number,
  sx: number,
  ty: number,
  sy: number,
  u: number,
  v: number,
): number {
  const d00 = (g[off] as number) * tx + (g[off + 1] as number) * ty;
  const d10 = (g[off + 2] as number) * sx + (g[off + 3] as number) * ty;
  const d01 = (g[off + 4] as number) * tx + (g[off + 5] as number) * sy;
  const d11 = (g[off + 6] as number) * sx + (g[off + 7] as number) * sy;
  const a = d00 + u * (d10 - d00);
  const b = d01 + u * (d11 - d01);
  return a + v * (b - a);
}

function accumOctavesV2Ts(
  colX: Float64Array,
  rowY: Float64Array,
  firstPeriodX: number,
  gain: number,
  startOct: number,
  endOct: number,
  includeSmoothRidged: boolean,
  fbmAcc: Float64Array,
  h0Primary: Int32Array,
): void {
  fbmAcc.fill(0);
  if (includeSmoothRidged) bufRidged.fill(0);
  if (startOct >= endOct) return;
  let amp = 1;
  let px = firstPeriodX;
  let scalePow = 1;
  for (let o = 0; o < startOct; o++) {
    amp *= gain;
    px *= 2;
    scalePow *= 2;
  }
  for (let col = 0; col < G; col++) {
    scrX[col] = wrapPos(colX[col] as number, firstPeriodX) * scalePow;
  }

  for (let oct = startOct; oct < endOct; oct++) {
    const h0 = h0Primary[oct] as number;
    const h0R = octH0Ridged[oct] as number;
    for (let col = 0; col < G; col++) {
      const x = scrX[col] as number;
      const fx = Math.floor(x);
      const tx = x - fx;
      let x1 = fx + 1;
      if (x1 === px) x1 = 0;
      const fxI = fx | 0;
      const x1I = x1 | 0;
      scrTx[col] = tx;
      scrU[col] = fadeQ(tx);
      scrHx0[col] = hLane(h0, fxI);
      scrHx1[col] = hLane(h0, x1I);
      if (includeSmoothRidged) {
        scrHx0R[col] = hLane(h0R, fxI);
        scrHx1R[col] = hLane(h0R, x1I);
      }
      scrX[col] = x * 2;
    }

    let prevFyI = 0x7fff_ffff;
    let prevY1I = 0x7fff_ffff;
    for (let row = 0; row < G; row++) {
      const y = (rowY[row] as number) * scalePow;
      const fy = Math.floor(y);
      const ty = y - fy;
      const sy = ty - 1;
      const fyI = fy | 0;
      const y1I = (fy + 1) | 0;
      const v = fadeQ(ty);
      if (fyI !== prevFyI || y1I !== prevY1I) {
        prevFyI = fyI;
        prevY1I = y1I;
        fillRowGradCache71(rowGradsF, scrHx0, scrHx1, fyI, y1I);
        if (includeSmoothRidged) fillRowGradCache71(rowGradsR, scrHx0R, scrHx1R, fyI, y1I);
      }

      const rowOff = row * G;
      for (let col = 0; col < G; col++) {
        const gOff = col << 3;
        const tx = scrTx[col] as number;
        const sx = tx - 1;
        const u = scrU[col] as number;
        const idx = rowOff + col;
        fbmAcc[idx] =
          (fbmAcc[idx] as number) + amp * bilerpCell8(rowGradsF, gOff, tx, sx, ty, sy, u, v);
        if (includeSmoothRidged) {
          const rn = bilerpCell8(rowGradsR, gOff, tx, sx, ty, sy, u, v);
          const r = 1 - (Math.sqrt(rn * rn + SR_K2) - SR_K);
          bufRidged[idx] = (bufRidged[idx] as number) + amp * (2 * r * r - 1);
        }
      }
    }

    amp *= gain;
    px *= 2;
    scalePow *= 2;
  }
}

const warpGradF = new Float64Array(8);
const warpGradR = new Float64Array(8);

function loadWarpCell8(
  dst: Float64Array,
  h0: number,
  fxI: number,
  x1I: number,
  fyI: number,
  y1I: number,
): void {
  const hx0 = hLane(h0, fxI);
  const hx1 = hLane(h0, x1I);
  const i00 = hY(hx0, fyI) >>> 24;
  const i10 = hY(hx1, fyI) >>> 24;
  const i01 = hY(hx0, y1I) >>> 24;
  const i11 = hY(hx1, y1I) >>> 24;
  dst[0] = GX[i00] as number;
  dst[1] = GY[i00] as number;
  dst[2] = GX[i10] as number;
  dst[3] = GY[i10] as number;
  dst[4] = GX[i01] as number;
  dst[5] = GY[i01] as number;
  dst[6] = GX[i11] as number;
  dst[7] = GY[i11] as number;
}

function evalWarpedOctaveTs(
  octIdx: 0 | 1,
  h0F: number,
  h0R: number,
  period: number,
  scale: number,
  uniform: boolean,
  uniformAmp: number,
  uniformRidgeW: number,
  anyRidge: boolean,
): void {
  let cFxF = -0x8000_0000;
  let cFyF = -0x8000_0000;
  let cFxR = -0x8000_0000;
  let cFyR = -0x8000_0000;

  for (let i = 0; i < G2; i++) {
    let wx = (bufFbm[i] as number) * scale;
    if (wx >= period) wx = 0;
    const wy = (bufRidged[i] as number) * scale;
    const fx = Math.floor(wx);
    const fy = Math.floor(wy);
    const tx = wx - fx;
    const ty = wy - fy;
    let x1 = fx + 1;
    if (x1 === period) x1 = 0;
    const fxI = fx | 0;
    const x1I = x1 | 0;
    const fyI = fy | 0;
    const y1I = (fy + 1) | 0;
    const sx = tx - 1;
    const sy = ty - 1;
    const u = fadeQ(tx);
    const v = fadeQ(ty);

    if (fxI !== cFxF || fyI !== cFyF) {
      loadWarpCell8(warpGradF, h0F, fxI, x1I, fyI, y1I);
      cFxF = fxI;
      cFyF = fyI;
    }
    const nF = bilerpCell8(warpGradF, 0, tx, sx, ty, sy, u, v);

    const ridgeW = uniform ? uniformRidgeW : (bufRidgeW[i] as number);
    let mix = nF;
    if (anyRidge && ridgeW !== 0) {
      if (fxI !== cFxR || fyI !== cFyR) {
        loadWarpCell8(warpGradR, h0R, fxI, x1I, fyI, y1I);
        cFxR = fxI;
        cFyR = fyI;
      }
      const rn = bilerpCell8(warpGradR, 0, tx, sx, ty, sy, u, v);
      const r = 1 - (Math.sqrt(rn * rn + SR_K2) - SR_K);
      mix = (1 - ridgeW) * nF + ridgeW * (2 * r * r - 1);
    }

    if (octIdx === 0) {
      const amp = uniform ? uniformAmp : (bufAmp[i] as number);
      bufEnv[i] = amp * evalEnv(mix);
      gridMacroH[i] = (gridMacroH[i] as number) + amp * (mix / OCT_NORM);
    } else {
      gridMacroH[i] =
        (gridMacroH[i] as number) + (bufEnv[i] as number) * ((GAIN_L * mix) / OCT_NORM);
    }
  }
}

/**
 * Pure-TS reference for terrain v2 tile base + 2-pass thermal talus + crest rounding.
 * Computes exact 67x67 `Float64Array` output matching `fillTileBaseHeightsV2Wasm` bit-for-bit.
 */
export function fillTileBaseHeightsV2Ts(
  ctx: RingContext,
  baseTs0: number,
  baseTuVert: number,
  step: number,
  octaveEnd: number,
): Float64Array | null {
  if (
    !Number.isInteger(octaveEnd) ||
    octaveEnd < 0 ||
    octaveEnd > TERRAIN_OCTAVES ||
    !Number.isFinite(baseTs0) ||
    !Number.isFinite(baseTuVert) ||
    !Number.isFinite(step) ||
    step <= 0
  ) {
    return null;
  }
  if (cachedCtxRef?.deref() !== ctx) {
    cachedCtxRef = null;
    cachedStyleCount = validateAndWriteRingTables(
      ctx,
      octH0Builder,
      octH0Fbm,
      octH0Ridged,
      provCdfBuf,
      styleAmp,
      styleRidge,
      styleTerrace,
    );
    if (cachedStyleCount === 0) return null;
    cachedCtxRef = new WeakRef(ctx);
  }

  if (
    !Number.isFinite(ctx.tilesAround0) ||
    ctx.tilesAround0 <= 0 ||
    !Number.isInteger(ctx.localPeriodS) ||
    ctx.localPeriodS <= 0 ||
    !Number.isInteger(ctx.provincePeriodS) ||
    ctx.provincePeriodS <= 0 ||
    ctx.provincePeriodS > MAX_PROVINCE_PERIOD_S
  ) {
    return null;
  }

  if (
    !prepareTileAxesV2Ts(
      ctx,
      baseTs0,
      baseTuVert,
      step,
      colSNorm,
      colXB,
      colXL,
      rowYB,
      rowBands,
      rowRimScale,
      rowYL,
      rowYP,
    )
  ) {
    return null;
  }
  const builderPeriodS = ctx.builderPeriodS;
  const localPeriodS = ctx.localPeriodS;

  // 1. Builder macro + rim across 71x71 stencil.
  accumOctavesV2Ts(
    colXB,
    rowYB,
    builderPeriodS,
    BUILDER_GAIN,
    0,
    BUILDER_OCTAVE_COUNT,
    false,
    gridMacroH,
    octH0Builder,
  );
  const builderSeaOffset = ctx.builderSeaOffset;
  let idx = 0;
  for (let row = 0; row < G; row++) {
    const bands = rowBands[row] as number;
    const rimScale = rowRimScale[row] as number;
    for (let col = 0; col < G; col++) {
      const builderRaw = clampU((gridMacroH[idx] as number) / 1.75) + bands;
      let macroH = (builderRaw - builderSeaOffset) * B_H_SCALE;
      if (rimScale !== 0) macroH += rimScale * (2600 + 600 * clampU(builderRaw));
      gridMacroH[idx] = macroH;
      idx++;
    }
  }

  if (octaveEnd > 0) {
    // 2. Exact province classification / compacted Voronoi blend across 71x71 stencil.
    const pSeedH0 = ((ctx.provinceSeed | 0) + 374761401) | 0;
    const prov = fillTileProvinceV2(
      colSNorm,
      rowYP,
      ctx.provincePeriodS,
      pSeedH0,
      cachedStyleCount,
      provCdfBuf,
      styleAmp,
      styleRidge,
      styleTerrace,
      bufAmp,
      bufRidgeW,
      G,
    );

    // 3. Domain warp fields (1 separable octave per axis in bufFbm/bufRidged).
    const { hx: warpHx, hy: warpHy } = v2WarpStartH0(ctx);
    octH0Fbm[14] = warpHx;
    octH0Fbm[15] = warpHy;
    accumOctavesV2Ts(
      colXL,
      rowYL,
      localPeriodS,
      GAIN_L,
      0,
      1,
      false,
      bufFbm,
      octH0Fbm.subarray(14, 15),
    );
    accumOctavesV2Ts(
      colXL,
      rowYL,
      localPeriodS,
      GAIN_L,
      0,
      1,
      false,
      bufRidged,
      octH0Fbm.subarray(15, 16),
    );

    idx = 0;
    for (let row = 0; row < G; row++) {
      const yL = rowYL[row] as number;
      for (let col = 0; col < G; col++) {
        const xL = colXL[col] as number;
        bufFbm[idx] = wrapPos(xL + WARP_STR * (bufFbm[idx] as number), localPeriodS);
        bufRidged[idx] = yL + WARP_STR * (bufRidged[idx] as number);
        idx++;
      }
    }

    // 4. Warped octave 0 (+ envelope + optional province terracing).
    evalWarpedOctaveTs(
      0,
      octH0Fbm[0] as number,
      octH0Ridged[0] as number,
      localPeriodS,
      1,
      prov.uniform,
      prov.uniformAmp,
      prov.uniformRidgeW,
      prov.anyRidge,
    );
    if (prov.hasTerrace) applyTerraceBatchV2(prov, gridMacroH, null, G);

    // 5. Warped octave 1 weighted by octave-0 multifractal envelope.
    if (octaveEnd > 1) {
      evalWarpedOctaveTs(
        1,
        octH0Fbm[1] as number,
        octH0Ridged[1] as number,
        localPeriodS * 2,
        2,
        prov.uniform,
        prov.uniformAmp,
        prov.uniformRidgeW,
        prov.anyRidge,
      );
    }

    // 6. Separable fine octaves [2, octaveEnd) weighted by octave-0 envelope.
    if (octaveEnd > 2) {
      accumOctavesV2Ts(
        colXL,
        rowYL,
        localPeriodS,
        GAIN_L,
        2,
        octaveEnd,
        prov.anyRidge,
        bufFbm,
        octH0Fbm,
      );
      const anyR = prov.anyRidge;
      const uni = prov.uniform;
      const uRW = prov.uniformRidgeW;
      for (let i = 0; i < G2; i++) {
        const fbmV = clampU((bufFbm[i] as number) / OCT_NORM);
        const rw = uni ? uRW : (bufRidgeW[i] as number);
        const mixed =
          anyR && rw > 0
            ? (1 - rw) * fbmV + rw * clampU((bufRidged[i] as number) / OCT_NORM)
            : fbmV;
        gridMacroH[i] = (gridMacroH[i] as number) + (bufEnv[i] as number) * mixed;
      }
    }
  }

  // 7. Transfer 71x71 to f32 buffer and run 2 thermal talus + crest rounding passes:
  //    71x71 -> 69x69 (pass 1) -> 67x67 (pass 2) for exact 0.0 mismatch across all borders.
  for (let i = 0; i < G2; i++) talusA[i] = Math.fround(gridMacroH[i] as number);
  const threshold = V2_TALUS_SLOPE * step;
  runTalusPassTs(talusA, talusB, 1, G - 2, threshold);
  runTalusPassTs(talusB, talusA, STENCIL_PAD, G - 1 - STENCIL_PAD, threshold);

  // 8. Extract final 67x67 output (f64 promoted identically to f32).
  let outIdx = 0;
  for (let row = 0; row < H_SAMPLES; row++) {
    const srcOff = (row + STENCIL_PAD) * G + STENCIL_PAD;
    for (let col = 0; col < H_SAMPLES; col++) outBaseH[outIdx++] = talusA[srcOff + col] as number;
  }
  return outBaseH;
}
