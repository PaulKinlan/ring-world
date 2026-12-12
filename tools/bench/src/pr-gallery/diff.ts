import {
  compareRgba,
  decodePng,
  encodePng,
  inspectUniformFrame,
  type RgbaImage,
} from '../../visual/png.ts';

/** Default per-channel byte delta (`0..255`) tolerated before counting a pixel as changed. */
export const DEFAULT_GALLERY_CHANNEL_THRESHOLD = 4;

/** Default maximum fraction of pixels (`0..1`) allowed above `channelThreshold`. */
export const DEFAULT_GALLERY_MAX_DIFF_RATIO = 0.015;

/** Outcome classification for a single PR gallery view comparison. */
export type PrGalleryViewDiffStatus =
  | 'pass'
  | 'changed'
  | 'no-baseline'
  | 'uniform-frame'
  | 'dimension-mismatch';

/** Inputs for `compareGalleryImages`. */
export interface PrGalleryCompareInput {
  readonly candidatePng: Uint8Array;
  readonly baselinePng?: Uint8Array | null;
  readonly channelThreshold?: number;
  readonly maxDiffRatio?: number;
}

/** Structured comparison metrics and optional heatmap diff PNG for one gallery view. */
export interface PrGalleryViewDiff {
  readonly status: PrGalleryViewDiffStatus;
  readonly passed: boolean;
  readonly uniformFrameRejected: boolean;
  readonly uniformRgb?: readonly [number, number, number];
  readonly dimensionMismatch: boolean;
  readonly width: number;
  readonly height: number;
  readonly baselineWidth?: number;
  readonly baselineHeight?: number;
  readonly diffPixels: number;
  readonly totalPixels: number;
  readonly diffRatio: number;
  readonly meanAbsDiff: number;
  readonly meanLumaDelta: number;
  readonly maxChannelDelta: number;
  readonly diffPng?: Uint8Array;
  readonly message?: string;
}

function validateThreshold(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < 0 || value > 255) {
    throw new RangeError(`channelThreshold must be a finite number in [0, 255]; got ${value}`);
  }
  return value;
}

function validateMaxDiffRatio(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError(`maxDiffRatio must be a finite number in [0, 1]; got ${value}`);
  }
  return value;
}

function computeMeanLumaDelta(candidate: RgbaImage, baseline: RgbaImage): number {
  const pixelCount = candidate.width * candidate.height;
  if (pixelCount === 0) return 0;
  let sum = 0;
  for (let i = 0; i < candidate.data.length; i += 4) {
    const cLuma =
      0.2126 * (candidate.data[i] ?? 0) +
      0.7152 * (candidate.data[i + 1] ?? 0) +
      0.0722 * (candidate.data[i + 2] ?? 0);
    const bLuma =
      0.2126 * (baseline.data[i] ?? 0) +
      0.7152 * (baseline.data[i + 1] ?? 0) +
      0.0722 * (baseline.data[i + 2] ?? 0);
    sum += Math.abs(cLuma - bLuma);
  }
  return sum / pixelCount;
}

/**
 * Decodes candidate (and optional baseline) PNG buffers, rejects uniform/solid-color
 * blank frames before diffing, handles dimension mismatches cleanly, and produces
 * pixel-diff metrics plus an encoded heatmap `diffPng`.
 */
export function compareGalleryImages(input: PrGalleryCompareInput): PrGalleryViewDiff {
  const channelThreshold = validateThreshold(
    input.channelThreshold,
    DEFAULT_GALLERY_CHANNEL_THRESHOLD,
  );
  const maxDiffRatio = validateMaxDiffRatio(input.maxDiffRatio, DEFAULT_GALLERY_MAX_DIFF_RATIO);

  const candidate = decodePng(input.candidatePng);
  const totalPixels = candidate.width * candidate.height;

  const uniform = inspectUniformFrame(candidate);
  if (uniform.uniform) {
    return {
      status: 'uniform-frame',
      passed: false,
      uniformFrameRejected: true,
      uniformRgb: uniform.rgb,
      dimensionMismatch: false,
      width: candidate.width,
      height: candidate.height,
      diffPixels: 0,
      totalPixels,
      diffRatio: 0,
      meanAbsDiff: 0,
      meanLumaDelta: 0,
      maxChannelDelta: 0,
      message: `Rejected uniform frame rgb(${uniform.rgb.join(', ')}) before diff comparison.`,
    };
  }

  if (!input.baselinePng) {
    return {
      status: 'no-baseline',
      passed: true,
      uniformFrameRejected: false,
      dimensionMismatch: false,
      width: candidate.width,
      height: candidate.height,
      diffPixels: 0,
      totalPixels,
      diffRatio: 0,
      meanAbsDiff: 0,
      meanLumaDelta: 0,
      maxChannelDelta: 0,
      message: 'No baseline PNG provided (first-time capture).',
    };
  }

  const baseline = decodePng(input.baselinePng);
  if (candidate.width !== baseline.width || candidate.height !== baseline.height) {
    return {
      status: 'dimension-mismatch',
      passed: false,
      uniformFrameRejected: false,
      dimensionMismatch: true,
      width: candidate.width,
      height: candidate.height,
      baselineWidth: baseline.width,
      baselineHeight: baseline.height,
      diffPixels: totalPixels,
      totalPixels,
      diffRatio: 1,
      meanAbsDiff: 255,
      meanLumaDelta: 255,
      maxChannelDelta: 255,
      message: `Image dimensions mismatch: candidate ${candidate.width}x${candidate.height} vs baseline ${baseline.width}x${baseline.height}.`,
    };
  }

  const cmp = compareRgba(candidate, baseline, { channelThreshold, maxDiffRatio });
  const meanLumaDelta = computeMeanLumaDelta(candidate, baseline);
  const diffPng = encodePng(cmp.diffImage);

  return {
    status: cmp.passed ? 'pass' : 'changed',
    passed: cmp.passed,
    uniformFrameRejected: false,
    dimensionMismatch: false,
    width: candidate.width,
    height: candidate.height,
    baselineWidth: baseline.width,
    baselineHeight: baseline.height,
    diffPixels: cmp.diffPixels,
    totalPixels,
    diffRatio: cmp.diffRatio,
    meanAbsDiff: cmp.meanAbsDiff,
    meanLumaDelta,
    maxChannelDelta: cmp.maxChannelDiff,
    diffPng,
  };
}
