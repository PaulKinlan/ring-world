// Colour-free woven fabric + brushed aerospace alloy PBR relief plate generator & BC5/PNG
// packer for the Wave 44-B Arcward Explorer Suit (Design 71 §2-3, Node built-ins only).
import { createHash } from 'node:crypto';
import {
  addUpsampledGrad,
  type Bc4RdoConfig,
  boxDownsampleFloat,
  downsampleRgPlanes,
  encodeBc5Plane,
  FAUNA_EXACT_RDO,
  FAUNA_MR_RDO,
  FAUNA_NORMAL_RDO,
  type FaunaSkinSeamlessMetrics,
  measureSkinSeamless,
  repairSkinSeam,
  rgb24ToLinearLuma,
  round4,
  scharrGrad,
  toroidalGaussianBlur,
  writeBc5Ktx2,
  writeRgbPng,
} from '../fauna-skin-codec.ts';

export const EXPLORER_RELIEF_BC5_SIZE = 512;
export const EXPLORER_RELIEF_FALLBACK_SIZE = 256;
export const EXPLORER_RELIEF_RUNTIME_SIZE = 256;
export const EXPLORER_RELIEF_PROMPT =
  'Seamless dual-zone sci-fi explorer suit surface relief texture combining fine ballistic ripstop woven fabric weave with precision-milled brushed titanium-alloy armor micro-panels, subtle beveled harness seam channels, micro-stitch ribs, and recessed hex fastener ports. Strictly top-down 90-degree orthographic macro view, flat shadowless diffuse overhead laboratory illumination, neutral mid-grey clay-like albedo with zero painted colours, height encoded purely in subtle tonal relief, seamlessly tileable horizontally and vertically with matching opposite borders, ultra-crisp micro-detail, zero perspective distortion, zero vignette, zero text, zero watermarks.';

export interface ExplorerReliefRoughnessProfile {
  readonly baseRoughness: number;
  readonly cavityBoost: number;
  readonly slopeRoughen: number;
  readonly microDetailWeight: number;
  readonly minRoughness: number;
  readonly maxRoughness: number;
}

export const EXPLORER_RELIEF_ROUGHNESS: ExplorerReliefRoughnessProfile = {
  baseRoughness: 0.42,
  cavityBoost: 0.24,
  slopeRoughen: 0.11,
  microDetailWeight: 0.06,
  minRoughness: 0.24,
  maxRoughness: 0.78,
};

export interface PackedExplorerRelief {
  readonly size: number;
  readonly fallbackSize: number;
  readonly runtimeSize: number;
  readonly sourceSha256: string;
  readonly normalKtx2: Uint8Array;
  readonly mrKtx2: Uint8Array;
  readonly normalPng: Uint8Array;
  readonly mrPng: Uint8Array;
  readonly runtimeNormalKtx2: Uint8Array;
  readonly runtimeMrKtx2: Uint8Array;
  readonly seamless: FaunaSkinSeamlessMetrics;
  readonly repaired: boolean;
  readonly normalPsnrDb: number;
  readonly mrPsnrDb: number;
  readonly meanNx: number;
  readonly meanNy: number;
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

function periodicHash(ix: number, iy: number, period: number, seed: number): number {
  const x = ((ix % period) + period) % period;
  const y = ((iy % period) + period) % period;
  let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

function periodicValueNoise(u: number, v: number, period: number, seed: number): number {
  const fx = u * period;
  const fy = v * period;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const tx = fx - ix;
  const ty = fy - iy;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const a = periodicHash(ix, iy, period, seed);
  const b = periodicHash(ix + 1, iy, period, seed);
  const c = periodicHash(ix, iy + 1, period, seed);
  const d = periodicHash(ix + 1, iy + 1, period, seed);
  return a + (b - a) * sx + (c + (d - c) * sx - (a + (b - a) * sx)) * sy;
}

/**
 * Generates a deterministic, strictly toroidal-seamless, colour-free grayscale RGB24 relief plate
 * blending woven ballistic suit fabric and brushed aerospace titanium armor micro-panels.
 */
export function generateExplorerReliefPlate(size = EXPLORER_RELIEF_BC5_SIZE): {
  readonly rgb24: Uint8Array;
  readonly size: number;
  readonly sourceSha256: string;
} {
  if (!Number.isInteger(size) || size < 128 || (size & (size - 1)) !== 0) {
    throw new RangeError(`generateExplorerReliefPlate: invalid pow2 size ${size}`);
  }
  const rgb24 = new Uint8Array(size * size * 3);
  const twoPi = Math.PI * 2;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const ay = v * twoPi;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const ax = u * twoPi;

      // 1. Toroidal ballistic ripstop + diagonal twill fabric weave.
      const warp = Math.sin(ax * 32 + Math.sin(ay * 16) * 0.45);
      const weft = Math.sin(ay * 32 + Math.cos(ax * 16) * 0.45);
      const twill = Math.sin((u + v) * twoPi * 24) * 0.35;
      const rx = Math.max(0, 1 - Math.abs(Math.cos(ax * 8)) / 0.08);
      const ry = Math.max(0, 1 - Math.abs(Math.cos(ay * 8)) / 0.08);
      const ripstop = Math.max(rx, ry) * 0.24;
      const weave = 0.5 + 0.14 * (warp * 0.65 + weft * 0.65 + twill) + ripstop * 0.45;

      // 2. Brushed aerospace alloy + crisp recessed toroidal panel seams (centered off borders).
      const brushFine =
        (periodicValueNoise(u, v * 4, 32, 11) - 0.5) * 0.16 +
        (periodicValueNoise(u, v * 8, 64, 29) - 0.5) * 0.1;
      const seamDistU = Math.min(Math.abs(Math.cos(ax * 2)), Math.abs(Math.cos(ay * 2)));
      const bevelSeam = seamDistU < 0.08 ? -0.34 * (1 - seamDistU / 0.08) : 0;

      // 3. Smooth toroidal mask transitioning between armor panel zones and woven fabric zones.
      const panelWave =
        Math.cos(ax * 2) * 0.45 +
        Math.cos(ay * 2) * 0.45 +
        (periodicValueNoise(u, v, 8, 7) - 0.5) * 0.4;
      const armorMask = clamp01(0.5 + panelWave * 1.4);

      const microGrain =
        (periodicValueNoise(u, v, 16, 3) - 0.5) * 0.08 +
        (periodicValueNoise(u, v, 48, 19) - 0.5) * 0.06;
      const armorHeight = 0.58 + brushFine + bevelSeam;
      const rawH = weave * (1 - armorMask) + armorHeight * armorMask + microGrain;
      const byteVal = Math.max(0, Math.min(255, Math.round(clamp01(rawH) * 255)));

      const o = (y * size + x) * 3;
      rgb24[o] = byteVal;
      rgb24[o + 1] = byteVal;
      rgb24[o + 2] = byteVal;
    }
  }

  return {
    rgb24,
    size,
    sourceSha256: createHash('sha256').update(rgb24).digest('hex'),
  };
}

function buildKtx2MipChain(
  r0: Uint8Array,
  g0: Uint8Array,
  size: number,
  fbSize: number,
  isNormal: boolean,
  rdo: Bc4RdoConfig,
): {
  ktx2: Uint8Array;
  fbR: Uint8Array;
  fbG: Uint8Array;
  psnr0: number;
} {
  const levels: Uint8Array[] = [];
  let curR = r0;
  let curG = g0;
  let curSize = size;
  let fbR = r0;
  let fbG = g0;
  let psnr0 = 99;
  while (true) {
    const enc = encodeBc5Plane(curR, curG, curSize, curSize >= 32 ? rdo : FAUNA_EXACT_RDO);
    if (curSize === size) psnr0 = enc.psnrDb;
    if (curSize === fbSize) {
      fbR = curR;
      fbG = curG;
    }
    levels.push(enc.bytes);
    if (curSize === 1) break;
    [curR, curG] = downsampleRgPlanes(curR, curG, curSize, isNormal);
    curSize >>= 1;
  }
  return {
    ktx2: writeBc5Ktx2(size, levels, isNormal ? 'explorer-suit-normal' : 'explorer-suit-mr'),
    fbR,
    fbG,
    psnr0,
  };
}

/**
 * Converts a colour-free RGB24 relief plate into BC5 KTX2 (`512px` + compact `256px` runtime)
 * and RGB8 PNG fallback (`256px`) normal + metallic/roughness PBR textures.
 */
export function packExplorerSuitRelief(
  rgbPlate: Uint8Array,
  plateSize: number,
  opts: {
    readonly normalStrength?: number;
    readonly repairSeam?: boolean;
    readonly sourceSha256?: string;
  } = {},
): PackedExplorerRelief {
  if (!Number.isSafeInteger(plateSize) || plateSize < 256 || (plateSize & (plateSize - 1)) !== 0) {
    throw new RangeError(`packExplorerSuitRelief: invalid plateSize ${plateSize}`);
  }
  if (!(rgbPlate instanceof Uint8Array) || rgbPlate.byteLength !== plateSize * plateSize * 3) {
    throw new RangeError(
      `packExplorerSuitRelief: expected ${plateSize * plateSize * 3} RGB24 bytes`,
    );
  }

  const size = Math.min(plateSize, EXPLORER_RELIEF_BC5_SIZE);
  const fbSize = Math.min(size, EXPLORER_RELIEF_FALLBACK_SIZE);
  const runtimeSize = Math.min(size, EXPLORER_RELIEF_RUNTIME_SIZE);
  const sourceSha256 = opts.sourceSha256 ?? createHash('sha256').update(rgbPlate).digest('hex');

  const luma = boxDownsampleFloat(rgb24ToLinearLuma(rgbPlate, plateSize), plateSize, size);
  const n = size * size;
  let sumL = 0;
  for (let i = 0; i < n; i++) sumL += luma[i] ?? 0;
  const meanL = sumL / n;
  const macro = toroidalGaussianBlur(luma, size, Math.max(1, size / 10));
  let h: Float32Array = Float32Array.from(
    { length: n },
    (_, i) => (luma[i] ?? 0) - ((macro[i] ?? meanL) - meanL),
  );
  let repaired = false;
  let seamless = measureSkinSeamless(h, size);
  if (opts.repairSeam && !seamless.passed) {
    h = repairSkinSeam(h, size);
    repaired = true;
    seamless = measureSkinSeamless(h, size);
  }
  if (!seamless.passed) {
    throw new Error(`explorer suit relief failed seamlessness gate: ${JSON.stringify(seamless)}`);
  }

  const sorted = Float32Array.from(h).sort();
  const lo = sorted[Math.floor(n * 0.02)] ?? 0;
  const hi = sorted[Math.min(n - 1, Math.floor(n * 0.98))] ?? 1;
  const invSpan = hi > lo + 1e-6 ? 1 / (hi - lo) : 1;
  for (let i = 0; i < n; i++) h[i] = clamp01(((h[i] ?? 0) - lo) * invSpan);

  const [gx0, gy0] = scharrGrad(h, size);
  const gx = gx0.map((v) => v * 0.5);
  const gy = gy0.map((v) => v * 0.5);
  const h1 = boxDownsampleFloat(h, size, size >> 1);
  const [gx1, gy1] = scharrGrad(h1, size >> 1);
  const [gx2, gy2] = scharrGrad(boxDownsampleFloat(h1, size >> 1, size >> 2), size >> 2);
  addUpsampledGrad(gx, gx1, size >> 1, size, 0.35);
  addUpsampledGrad(gy, gy1, size >> 1, size, 0.35);
  addUpsampledGrad(gx, gx2, size >> 2, size, 0.15);
  addUpsampledGrad(gy, gy2, size >> 2, size, 0.15);

  const str = opts.normalStrength ?? 2.8;
  const normR = new Uint8Array(n);
  const normG = new Uint8Array(n);
  let sumNx = 0;
  let sumNy = 0;
  for (let i = 0; i < n; i++) {
    let nx = -(gx[i] ?? 0) * str;
    let ny = (gy[i] ?? 0) * str;
    let nz = 1;
    const inv = 1 / Math.hypot(nx, ny, nz);
    nx *= inv;
    ny *= inv;
    nz *= inv;
    if (nz < 0.05) {
      const s = Math.sqrt(0.9975) / Math.max(1e-6, Math.hypot(nx, ny));
      nx *= s;
      ny *= s;
    }
    sumNx += nx;
    sumNy += ny;
    normR[i] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
    normG[i] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
  }

  const hMeso = toroidalGaussianBlur(h, size, Math.max(1, size / 240));
  const hBlur = toroidalGaussianBlur(h, size, Math.max(2, size / 64));
  const [mgx, mgy] = scharrGrad(hMeso, size);
  const rp = EXPLORER_RELIEF_ROUGHNESS;
  const mrR = new Uint8Array(n);
  const mrG = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const hm = hMeso[i] ?? 0.5;
    const cav = clamp01(((hBlur[i] ?? hm) - hm) * 3);
    const gm = clamp01(Math.hypot(mgx[i] ?? 0, mgy[i] ?? 0) * 4);
    mrR[i] = Math.round(clamp01(0.5 + (hm - 0.5) * 1.35 - cav * 0.35) * 255);
    const rough =
      rp.baseRoughness +
      cav * rp.cavityBoost +
      gm * rp.slopeRoughen +
      (0.5 - hm) * rp.microDetailWeight;
    mrG[i] = Math.round(Math.max(rp.minRoughness, Math.min(rp.maxRoughness, rough)) * 255);
  }

  const nChain = buildKtx2MipChain(normR, normG, size, fbSize, true, FAUNA_NORMAL_RDO);
  const mChain = buildKtx2MipChain(mrR, mrG, size, fbSize, false, FAUNA_MR_RDO);

  let rtNormR: Uint8Array = normR;
  let rtNormG: Uint8Array = normG;
  let rtMrR: Uint8Array = mrR;
  let rtMrG: Uint8Array = mrG;
  let rtCur = size;
  while (rtCur > runtimeSize) {
    [rtNormR, rtNormG] = downsampleRgPlanes(rtNormR, rtNormG, rtCur, true);
    [rtMrR, rtMrG] = downsampleRgPlanes(rtMrR, rtMrG, rtCur, false);
    rtCur >>= 1;
  }
  const rtN = buildKtx2MipChain(rtNormR, rtNormG, runtimeSize, runtimeSize, true, FAUNA_NORMAL_RDO);
  const rtM = buildKtx2MipChain(rtMrR, rtMrG, runtimeSize, runtimeSize, false, FAUNA_MR_RDO);

  const fbN = fbSize * fbSize;
  const nRgb = new Uint8Array(fbN * 3);
  const mRgb = new Uint8Array(fbN * 3);
  for (let i = 0; i < fbN; i++) {
    const rx = nChain.fbR[i] ?? 128;
    const ry = nChain.fbG[i] ?? 128;
    const nx = (rx / 255) * 2 - 1;
    const ny = (ry / 255) * 2 - 1;
    nRgb[i * 3] = rx;
    nRgb[i * 3 + 1] = ry;
    nRgb[i * 3 + 2] = Math.round(
      (Math.sqrt(Math.max(0.0025, 1 - nx * nx - ny * ny)) * 0.5 + 0.5) * 255,
    );
    mRgb[i * 3] = mChain.fbR[i] ?? 0;
    mRgb[i * 3 + 1] = mChain.fbG[i] ?? 128;
  }

  return {
    size,
    fallbackSize: fbSize,
    runtimeSize,
    sourceSha256,
    normalKtx2: nChain.ktx2,
    mrKtx2: mChain.ktx2,
    normalPng: writeRgbPng(fbSize, nRgb),
    mrPng: writeRgbPng(fbSize, mRgb),
    runtimeNormalKtx2: rtN.ktx2,
    runtimeMrKtx2: rtM.ktx2,
    seamless,
    repaired,
    normalPsnrDb: nChain.psnr0,
    mrPsnrDb: mChain.psnr0,
    meanNx: round4(sumNx / n),
    meanNy: round4(sumNy / n),
  };
}
