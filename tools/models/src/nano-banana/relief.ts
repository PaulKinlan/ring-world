// Design 71 height/relief -> OpenGL +Y tangent normal + cavity/slope MR + BC5 KTX2 converter,
// and SDF/subdivision relief-stamp grayscale height-mask converter (zero external deps).
import {
  addUpsampledGrad,
  type Bc4RdoConfig,
  boxDownsampleFloat,
  downsampleRgPlanes,
  encodeBc5Plane,
  FAUNA_EXACT_RDO,
  FAUNA_MR_RDO,
  FAUNA_NORMAL_RDO,
  FAUNA_SEAM_RATIO_MAX,
  FAUNA_TILT_MAX,
  measureSkinSeamless,
  repairSkinSeam,
  rgb24ToLinearLuma,
  round4,
  scharrGrad,
  toroidalGaussianBlur,
  writeBc5Ktx2,
  writeRgbPng,
} from '../fauna-skin-codec.ts';
import type { FaunaRoughnessProfile } from '../fauna-skins.ts';
import { decodeImageToSquareRgb24 } from './png-decode.ts';
import {
  NanoBananaError,
  type PbrReliefConversionOptions,
  type PbrReliefConversionResult,
  type ReliefStampConversionOptions,
  type ReliefStampConversionResult,
} from './types.ts';

const DEFAULT_RELIEF_SIZE = 512;
const DEFAULT_STAMP_SIZE = 256;
const RELIEF_RAW_TILT_MAX = 0.16;
const RELIEF_CROSS_ENERGY_MAX = 1.5;

const DEFAULT_RELIEF_ROUGHNESS_PROFILE: FaunaRoughnessProfile = {
  baseRoughness: 0.48,
  cavityBoost: 0.28,
  slopeRoughen: 0.14,
  microDetailWeight: 0.06,
  minRoughness: 0.14,
  maxRoughness: 0.94,
};

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

function computePlaneTilt(plane: Float32Array, size: number): number {
  let u2 = 0;
  let su = 0;
  let sv = 0;
  for (let y = 0; y < size; y++) {
    const fy = (y + 0.5) / size - 0.5;
    u2 += fy * fy;
    let rowSum = 0;
    const rowOff = y * size;
    for (let x = 0; x < size; x++) {
      const v = plane[rowOff + x] ?? 0;
      su += ((x + 0.5) / size - 0.5) * v;
      rowSum += v;
    }
    sv += fy * rowSum;
  }
  return u2 > 0 ? round4(Math.hypot(su / (size * u2), sv / (size * u2))) : 0;
}

function assertPowerOfTwoSize(size: number, minSize: number, maxSize: number, label: string): void {
  if (
    !Number.isSafeInteger(size) ||
    size < minSize ||
    size > maxSize ||
    (size & (size - 1)) !== 0
  ) {
    throw new NanoBananaError(
      'INVALID_INPUT',
      `${label} must be a power of 2 in [${minSize}, ${maxSize}], got ${size}`,
    );
  }
}

/**
 * Converts a colour-free (or colour-stripped) relief plate into Design 71 deterministic
 * OpenGL `+Y` tangent-space normals, cavity/slope linear roughness + tintable pattern mask (`MR`),
 * BC5 ZLIB `KTX2` mip chains, and RGB8 PNG fallbacks.
 */
export function convertReliefPlateToPbr(
  imageBytes: Uint8Array,
  opts: PbrReliefConversionOptions = {},
): PbrReliefConversionResult {
  const size = opts.size ?? DEFAULT_RELIEF_SIZE;
  assertPowerOfTwoSize(size, 64, 2048, 'pbr-relief size');
  const fallbackSize = Math.min(size, 256);
  const normalStrength = opts.normalStrength ?? 3.2;
  if (!Number.isFinite(normalStrength) || normalStrength <= 0 || normalStrength > 20) {
    throw new NanoBananaError('INVALID_INPUT', `invalid normalStrength ${normalStrength}`);
  }

  const rgb24 = decodeImageToSquareRgb24(imageBytes, size, {
    mimeType: opts.sourceMimeType,
    alphaBackgroundRgb: [128, 128, 128],
  });

  const luma = rgb24ToLinearLuma(rgb24, size);
  const rawTilt = computePlaneTilt(luma, size);
  if (opts.enforceTiltGate && rawTilt > RELIEF_RAW_TILT_MAX) {
    throw new NanoBananaError(
      'TILT_GATE',
      `raw plate tiltMagnitude ${rawTilt} exceeds ${RELIEF_RAW_TILT_MAX}`,
    );
  }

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
  if (opts.repairSeam) {
    h = repairSkinSeam(h, size);
    repaired = true;
    seamless = measureSkinSeamless(h, size);
  }
  const postTilt = seamless.tiltMagnitude;
  if (opts.enforceTiltGate && postTilt > FAUNA_TILT_MAX) {
    throw new NanoBananaError(
      'TILT_GATE',
      `detrended plate tiltMagnitude ${postTilt} exceeds ${FAUNA_TILT_MAX}`,
    );
  }

  const seamOk =
    seamless.seamRatioH <= FAUNA_SEAM_RATIO_MAX &&
    seamless.seamRatioV <= FAUNA_SEAM_RATIO_MAX &&
    seamless.crossEnergyRatio <= RELIEF_CROSS_ENERGY_MAX &&
    seamless.tiltMagnitude <= FAUNA_TILT_MAX;
  if (!seamOk && !opts.allowSeamFailure) {
    throw new NanoBananaError(
      'SEAM_GATE',
      `relief plate failed Design 71 seamlessness gate: ${JSON.stringify(seamless)}`,
    );
  }

  // Percentile stretch [p02, p98] -> [0.04, 0.96] per Design 71 §2.4.
  const sorted = Float32Array.from(h).sort();
  const lo = sorted[Math.floor(n * 0.02)] ?? 0;
  const hi = sorted[Math.min(n - 1, Math.floor(n * 0.98))] ?? 1;
  const invSpan = hi > lo + 1e-6 ? 0.92 / (hi - lo) : 0;
  for (let i = 0; i < n; i++) {
    const v = invSpan > 0 ? clamp01(0.04 + ((h[i] ?? 0) - lo) * invSpan) : 0.5;
    h[i] = opts.heightInvert ? 1 - v : v;
  }

  const heightU8 = new Uint8Array(n);
  const heightRgb = new Uint8Array(n * 3);
  for (let i = 0; i < n; i++) {
    const q = Math.max(0, Math.min(255, Math.round((h[i] ?? 0.5) * 255)));
    heightU8[i] = q;
    heightRgb[i * 3] = q;
    heightRgb[i * 3 + 1] = q;
    heightRgb[i * 3 + 2] = q;
  }

  // Multi-scale 3-octave Scharr derivative pyramid -> OpenGL +Y tangent-space normals.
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

  const [normR, normG] = [new Uint8Array(n), new Uint8Array(n)];
  let [sumNx, sumNy] = [0, 0];
  for (let i = 0; i < n; i++) {
    let [nx, ny, nz] = [-(gx[i] ?? 0) * normalStrength, (gy[i] ?? 0) * normalStrength, 1];
    const inv = 1 / Math.hypot(nx, ny, nz);
    [nx, ny, nz] = [nx * inv, ny * inv, nz * inv];
    if (nz < 0.05) {
      const s = Math.sqrt(0.9975) / Math.max(1e-6, Math.hypot(nx, ny));
      [nx, ny] = [nx * s, ny * s];
    }
    sumNx += nx;
    sumNy += ny;
    normR[i] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
    normG[i] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
  }

  // Cavity-AO & slope-aware linear roughness (`R = accent/height mask, G = roughness`).
  const [hMeso, hBlur] = [
    toroidalGaussianBlur(h, size, Math.max(1, size / 240)),
    toroidalGaussianBlur(h, size, Math.max(2, size / 64)),
  ];
  const [mgx, mgy] = scharrGrad(hMeso, size);
  const rp = opts.roughnessProfile ?? DEFAULT_RELIEF_ROUGHNESS_PROFILE;
  const [mrR, mrG] = [new Uint8Array(n), new Uint8Array(n)];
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

  const buildChain = (r0: Uint8Array, g0: Uint8Array, isNormal: boolean, rdo: Bc4RdoConfig) => {
    const levels: Uint8Array[] = [];
    let [cR, cG, s, fbR, fbG, psnr0] = [r0, g0, size, r0, g0, 99];
    while (true) {
      const enc = encodeBc5Plane(cR, cG, s, s >= 32 ? rdo : FAUNA_EXACT_RDO);
      if (s === size) psnr0 = enc.psnrDb;
      if (s === fallbackSize) [fbR, fbG] = [cR, cG];
      levels.push(enc.bytes);
      if (s === 1) break;
      [cR, cG] = downsampleRgPlanes(cR, cG, s, isNormal);
      s >>= 1;
    }
    return {
      ktx2: writeBc5Ktx2(size, levels, isNormal ? 'sculpt-relief-normal' : 'sculpt-relief-mr'),
      fbR,
      fbG,
      psnr0,
    };
  };

  const nC = buildChain(normR, normG, true, FAUNA_NORMAL_RDO);
  const mC = buildChain(mrR, mrG, false, FAUNA_MR_RDO);

  const fbN = fallbackSize * fallbackSize;
  const nRgb = new Uint8Array(fbN * 3);
  const mRgb = new Uint8Array(fbN * 3);
  for (let i = 0; i < fbN; i++) {
    const rx = nC.fbR[i] ?? 128;
    const ry = nC.fbG[i] ?? 128;
    const nx = (rx / 255) * 2 - 1;
    const ny = (ry / 255) * 2 - 1;
    nRgb[i * 3] = rx;
    nRgb[i * 3 + 1] = ry;
    nRgb[i * 3 + 2] = Math.round(
      (Math.sqrt(Math.max(0.0025, 1 - nx * nx - ny * ny)) * 0.5 + 0.5) * 255,
    );
    mRgb[i * 3] = mC.fbR[i] ?? 0;
    mRgb[i * 3 + 1] = mC.fbG[i] ?? 128;
  }

  return {
    size,
    fallbackSize,
    heightU8,
    heightPng: writeRgbPng(size, heightRgb),
    normalPng: writeRgbPng(fallbackSize, nRgb),
    mrPng: writeRgbPng(fallbackSize, mRgb),
    normalKtx2: nC.ktx2,
    mrKtx2: mC.ktx2,
    seamless,
    rawTilt,
    postTilt,
    repaired,
    normalPsnrDb: nC.psnr0,
    mrPsnrDb: mC.psnr0,
    meanNx: round4(sumNx / n),
    meanNy: round4(sumNy / n),
  };
}

/**
 * Converts a Nano Banana 3 image or offline PNG into a normalized grayscale displacement
 * carving stamp mask (`heightF32` `[0..1]`, `heightU8` `[0..255]`, and deterministic PNG).
 * Borders fade smoothly to `0` across `featherFraction` so stamps never imprint square seams.
 */
export function convertImageToReliefStamp(
  imageBytes: Uint8Array,
  opts: ReliefStampConversionOptions = {},
): ReliefStampConversionResult {
  const size = opts.size ?? DEFAULT_STAMP_SIZE;
  assertPowerOfTwoSize(size, 16, 2048, 'relief-stamp size');
  const feather = opts.featherFraction ?? 0.1;
  if (!Number.isFinite(feather) || feather < 0 || feather >= 0.5) {
    throw new NanoBananaError('INVALID_INPUT', `invalid featherFraction ${feather}`);
  }

  const rgb24 = decodeImageToSquareRgb24(imageBytes, size, {
    mimeType: opts.sourceMimeType,
    alphaBackgroundRgb: [0, 0, 0],
  });
  const luma = rgb24ToLinearLuma(rgb24, size);
  const n = size * size;

  const sorted = Float32Array.from(luma).sort();
  const lo = sorted[Math.floor(n * 0.02)] ?? 0;
  const hi = sorted[Math.min(n - 1, Math.floor(n * 0.99))] ?? 1;
  const invSpan = hi > lo + 1e-6 ? 1 / (hi - lo) : 0;

  const heightF32 = new Float32Array(n);
  const heightU8 = new Uint8Array(n);
  const stampRgb = new Uint8Array(n * 3);

  let min = 1;
  let max = 0;
  let sum = 0;

  for (let y = 0; y < size; y++) {
    const vNorm = Math.min(y + 0.5, size - y - 0.5) / size;
    const wy =
      feather <= 0 || vNorm >= feather
        ? 1
        : 0.5 - 0.5 * Math.cos((Math.PI * vNorm) / Math.max(1e-6, feather));
    for (let x = 0; x < size; x++) {
      const uNorm = Math.min(x + 0.5, size - x - 0.5) / size;
      const wx =
        feather <= 0 || uNorm >= feather
          ? 1
          : 0.5 - 0.5 * Math.cos((Math.PI * uNorm) / Math.max(1e-6, feather));
      const idx = y * size + x;
      let val = invSpan > 0 ? clamp01(((luma[idx] ?? 0) - lo) * invSpan) : 0;
      if (opts.heightInvert) val = 1 - val;
      val *= wx * wy;
      heightF32[idx] = val;
      const q = Math.max(0, Math.min(255, Math.round(val * 255)));
      heightU8[idx] = q;
      stampRgb[idx * 3] = q;
      stampRgb[idx * 3 + 1] = q;
      stampRgb[idx * 3 + 2] = q;
      if (val < min) min = val;
      if (val > max) max = val;
      sum += val;
    }
  }

  return {
    size,
    heightU8,
    heightF32,
    stampPng: writeRgbPng(size, stampRgb),
    min: round4(min),
    max: round4(max),
    mean: round4(sum / n),
  };
}
