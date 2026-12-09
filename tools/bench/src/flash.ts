// WCAG 2.2 SC 2.3.1 Three Flashes or Below Threshold (3 Hz) analyzer for @arcward/tool-bench (#184).
// Zero external dependencies: computes sRGB relative luminance + saturated-red thresholds over
// whole-frame and 8x6 spatial grid blocks across sliding 1-second windows.

/** Maximum general or red flashes allowed in any 1-second window (WCAG 2.2 SC 2.3.1). */
export const WCAG_MAX_FLASHES_PER_S = 3;
/** Sliding window duration in milliseconds. */
export const WCAG_FLASH_WINDOW_MS = 1_000;
/** Minimum opposing relative-luminance swing (`|L_high - L_low| >= 0.10`). */
export const WCAG_GENERAL_DELTA_L = 0.1;
/** Darker state must fall below 0.80 relative luminance to count as a general flash. */
export const WCAG_GENERAL_DARK_MAX_L = 0.8;
/** Minimum fraction of grid cells flashing simultaneously to fail combined-area threshold (25%). */
export const WCAG_AREA_FRACTION = 0.25;
/** Saturated-red criterion: R / (R + G + B) >= 0.80 in linear RGB. */
export const WCAG_RED_SAT_RATIO = 0.8;
/** Saturated-red change threshold (`|delta((R - G - B) * 320)| > 20`). */
export const WCAG_RED_DELTA_SCALE = 320;
export const WCAG_RED_THRESHOLD = 20;

export const DEFAULT_FLASH_GRID_COLS = 8;
export const DEFAULT_FLASH_GRID_ROWS = 6;
const MAX_FLASH_GRID_DIM = 256;

export interface RgbaFlashFrame {
  readonly atMs: number;
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

export interface FlashSample {
  readonly atMs: number;
  readonly frameLuminance: number;
  readonly cellLuminance: readonly number[];
  readonly frameRedValue?: number;
  readonly cellRedValues?: readonly number[];
}

export interface FlashCheckOptions {
  /** Sliding window in ms (default `1000`). */
  windowMs?: number;
  /** Maximum flashes allowed inside `windowMs` (default `3`). */
  maxFlashesPerSecond?: number;
  /** Minimum opposing luminance delta (default `0.1`). */
  minLuminanceDelta?: number;
  /** Maximum darker-state relative luminance (default `0.8`). */
  darkMaxLuminance?: number;
  /** Minimum cell fraction for regional flash failure (default `0.25`). */
  areaFraction?: number;
}

export interface FlashSequenceResult {
  readonly frameCount: number;
  readonly durationMs: number;
  readonly maxFrameGeneralFlashesPerS: number;
  readonly maxRegionalGeneralFlashesPerS: number;
  readonly peakGeneralRegionFraction: number;
  readonly maxFrameRedFlashesPerS: number;
  readonly maxRegionalRedFlashesPerS: number;
  readonly peakRedRegionFraction: number;
  readonly maxDeltaL: number;
  readonly passed: boolean;
  readonly reason?: string;
}

export interface FlashSceneCheckResult extends FlashSequenceResult {
  readonly scene: string;
  readonly address: string;
}

export interface FlashCheckReport {
  readonly v: 1;
  readonly timestamp: string;
  readonly passed: boolean;
  readonly scenes: readonly FlashSceneCheckResult[];
}

const SRGB_TO_LINEAR = (() => {
  const lut = new Float64Array(256);
  for (let i = 0; i < 256; i++) {
    const s = i / 255;
    lut[i] = s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }
  return lut;
})();

function clampByte(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.min(255, Math.round(v));
}

/** WCAG 2.2 relative luminance for an 8-bit sRGB triplet (`[0, 1]`). */
export function srgbByteToRelativeLuminance(r: number, g: number, b: number): number {
  const rl = SRGB_TO_LINEAR[clampByte(r)] ?? 0;
  const gl = SRGB_TO_LINEAR[clampByte(g)] ?? 0;
  const bl = SRGB_TO_LINEAR[clampByte(b)] ?? 0;
  return 0.2126 * rl + 0.7152 * gl + 0.0722 * bl;
}

/** WCAG 2.2 red-flash metric (`0` unless `R / (R + G + B) >= 0.80` in linear space). */
export function srgbByteToRedFlashValue(r: number, g: number, b: number): number {
  const rl = SRGB_TO_LINEAR[clampByte(r)] ?? 0;
  const gl = SRGB_TO_LINEAR[clampByte(g)] ?? 0;
  const bl = SRGB_TO_LINEAR[clampByte(b)] ?? 0;
  const sum = rl + gl + bl;
  if (sum <= 0 || rl / sum < WCAG_RED_SAT_RATIO) return 0;
  return Math.max(0, rl - gl - bl) * WCAG_RED_DELTA_SCALE;
}

/** Summarises whole-frame and `cols x rows` cell mean relative luminance & saturated-red values. */
export function summarizeRgbaFrameGrid(
  frame: RgbaFlashFrame,
  cols = DEFAULT_FLASH_GRID_COLS,
  rows = DEFAULT_FLASH_GRID_ROWS,
): FlashSample {
  const safeCols =
    Number.isFinite(cols) && cols >= 1
      ? Math.min(MAX_FLASH_GRID_DIM, Math.floor(cols))
      : DEFAULT_FLASH_GRID_COLS;
  const safeRows =
    Number.isFinite(rows) && rows >= 1
      ? Math.min(MAX_FLASH_GRID_DIM, Math.floor(rows))
      : DEFAULT_FLASH_GRID_ROWS;
  const safeW =
    frame && typeof frame === 'object' && Number.isSafeInteger(frame.width) && frame.width > 0
      ? frame.width
      : 0;
  const safeH =
    frame && typeof frame === 'object' && Number.isSafeInteger(frame.height) && frame.height > 0
      ? frame.height
      : 0;
  const atMs = frame && typeof frame === 'object' && Number.isFinite(frame.atMs) ? frame.atMs : 0;
  const data = frame && typeof frame === 'object' ? frame.data : undefined;
  const cellCount = safeCols * safeRows;
  const lumSums = new Float64Array(cellCount);
  const redSums = new Float64Array(cellCount);
  const cellCounts = new Uint32Array(cellCount);
  let totalLum = 0;
  let totalRed = 0;
  let totalPx = 0;

  if (
    safeW > 0 &&
    safeH > 0 &&
    data &&
    typeof data.length === 'number' &&
    data.length >= safeW * safeH * 4
  ) {
    for (let y = 0; y < safeH; y++) {
      const cy = Math.min(safeRows - 1, Math.floor((y * safeRows) / safeH));
      const rowCellBase = cy * safeCols;
      const rowPxBase = y * safeW * 4;
      for (let x = 0; x < safeW; x++) {
        const px = rowPxBase + x * 4;
        const rl = SRGB_TO_LINEAR[data[px] ?? 0] ?? 0;
        const gl = SRGB_TO_LINEAR[data[px + 1] ?? 0] ?? 0;
        const bl = SRGB_TO_LINEAR[data[px + 2] ?? 0] ?? 0;
        const lum = 0.2126 * rl + 0.7152 * gl + 0.0722 * bl;
        const sum = rl + gl + bl;
        const red =
          sum > 0 && rl / sum >= WCAG_RED_SAT_RATIO
            ? Math.max(0, rl - gl - bl) * WCAG_RED_DELTA_SCALE
            : 0;
        const cx = Math.min(safeCols - 1, Math.floor((x * safeCols) / safeW));
        const cell = rowCellBase + cx;
        lumSums[cell] = (lumSums[cell] ?? 0) + lum;
        redSums[cell] = (redSums[cell] ?? 0) + red;
        cellCounts[cell] = (cellCounts[cell] ?? 0) + 1;
        totalLum += lum;
        totalRed += red;
        totalPx++;
      }
    }
  }

  const cellLuminance: number[] = new Array(cellCount);
  const cellRedValues: number[] = new Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    const n = cellCounts[i] ?? 0;
    cellLuminance[i] = n > 0 ? (lumSums[i] ?? 0) / n : 0;
    cellRedValues[i] = n > 0 ? (redSums[i] ?? 0) / n : 0;
  }
  return {
    atMs,
    frameLuminance: totalPx > 0 ? totalLum / totalPx : 0,
    cellLuminance,
    frameRedValue: totalPx > 0 ? totalRed / totalPx : 0,
    cellRedValues,
  };
}

/**
 * Extracts completed flash timestamps for one 1-D scalar track.
 * An opposing pair of transitions exceeding `minDelta` (with darker extrema `< darkMax`,
 * when `darkMax < Infinity`) completes one flash at the second transition's timestamp.
 */
function extractFlashTimestamps(
  times: readonly number[],
  values: readonly number[],
  minDelta: number,
  darkMax: number,
  exclusiveDelta = false,
): { flashTimes: number[]; maxDelta: number } {
  const flashTimes: number[] = [];
  if (values.length < 2) return { flashTimes, maxDelta: 0 };

  let maxDelta = 0;
  let extremaVal = values[0] ?? 0;
  let pendingDir: -1 | 0 | 1 = 0;
  let lastArmedDir: -1 | 0 | 1 = 0;

  const exceeds = (d: number) => (exclusiveDelta ? d > minDelta : d >= minDelta);

  for (let i = 1; i < values.length; i++) {
    const prev = values[i - 1] ?? 0;
    const cur = values[i] ?? 0;
    const step = cur - prev;
    if (step === 0) continue;
    const stepDir: -1 | 1 = step > 0 ? 1 : -1;

    if (pendingDir === 0) {
      pendingDir = stepDir;
      extremaVal = prev;
    } else if (stepDir !== pendingDir) {
      // Direction reversed at `prev`: check if [extremaVal -> prev] formed a qualifying edge.
      const swing = Math.abs(prev - extremaVal);
      if (swing > maxDelta) maxDelta = swing;
      const dark = Math.min(extremaVal, prev);
      if (exceeds(swing) && dark < darkMax) {
        if (lastArmedDir !== 0 && lastArmedDir !== pendingDir) {
          flashTimes.push(times[i - 1] ?? 0);
          lastArmedDir = 0;
        } else {
          lastArmedDir = pendingDir;
        }
      }
      pendingDir = stepDir;
      extremaVal = prev;
    }
  }

  // Final monotonic segment up to the last sample.
  if (pendingDir !== 0) {
    const last = values[values.length - 1] ?? 0;
    const swing = Math.abs(last - extremaVal);
    if (swing > maxDelta) maxDelta = swing;
    const dark = Math.min(extremaVal, last);
    if (exceeds(swing) && dark < darkMax && lastArmedDir !== 0 && lastArmedDir !== pendingDir) {
      flashTimes.push(times[values.length - 1] ?? 0);
    }
  }

  return { flashTimes, maxDelta };
}

function maxCountInWindow(sortedTimes: readonly number[], windowMs: number): number {
  let left = 0;
  let best = 0;
  for (let right = 0; right < sortedTimes.length; right++) {
    const tr = sortedTimes[right] ?? 0;
    while (left <= right && tr - (sortedTimes[left] ?? 0) >= windowMs) {
      left++;
    }
    const count = right - left + 1;
    if (count > best) best = count;
  }
  return best;
}

function evaluateRegionalFlashes(
  cellFlashTimes: readonly (readonly number[])[],
  windowMs: number,
  maxFlashesPerSecond: number,
  areaFraction: number,
): { maxRegionalFlashes: number; peakFraction: number; regionalFailed: boolean } {
  const cellCount = cellFlashTimes.length;
  if (cellCount === 0) {
    return { maxRegionalFlashes: 0, peakFraction: 0, regionalFailed: false };
  }

  const allEvents: Array<{ atMs: number; cell: number }> = [];
  for (let c = 0; c < cellCount; c++) {
    for (const t of cellFlashTimes[c] ?? []) {
      allEvents.push({ atMs: t, cell: c });
    }
  }
  allEvents.sort((a, b) => a.atMs - b.atMs);
  if (allEvents.length === 0) {
    return { maxRegionalFlashes: 0, peakFraction: 0, regionalFailed: false };
  }

  const counts = new Uint32Array(cellCount);
  const overLimitThreshold = Math.floor(maxFlashesPerSecond) + 1;
  let left = 0;
  let overLimitCells = 0;
  let maxRegionalFlashes = 0;
  let peakFraction = 0;
  let regionalFailed = false;

  for (let right = 0; right < allEvents.length; right++) {
    const ev = allEvents[right] as { atMs: number; cell: number };
    while (left < right && ev.atMs - (allEvents[left]?.atMs ?? 0) >= windowMs) {
      const old = allEvents[left] as { atMs: number; cell: number };
      const c = counts[old.cell] ?? 0;
      if (c === overLimitThreshold) overLimitCells--;
      counts[old.cell] = Math.max(0, c - 1);
      left++;
    }

    const nextCount = (counts[ev.cell] ?? 0) + 1;
    counts[ev.cell] = nextCount;
    if (nextCount > maxRegionalFlashes) maxRegionalFlashes = nextCount;
    if (nextCount === overLimitThreshold) overLimitCells++;

    const frac = overLimitCells / cellCount;
    if (frac > peakFraction) peakFraction = frac;
    if (overLimitCells > 0 && frac >= areaFraction) regionalFailed = true;
  }

  return { maxRegionalFlashes, peakFraction, regionalFailed };
}

/**
 * Evaluates a sequence of frame & spatial-cell luminance samples against WCAG 2.2 SC 2.3.1
 * (<= 3 general or saturated-red flashes in any 1-second window across the viewport or
 * across >= 25% of spatial grid cells).
 */
export function analyzeFlashSequence(
  frames: readonly FlashSample[],
  opts: FlashCheckOptions = {},
): FlashSequenceResult {
  if (!Array.isArray(frames) || frames.length === 0) {
    return {
      frameCount: 0,
      durationMs: 0,
      maxFrameGeneralFlashesPerS: 0,
      maxRegionalGeneralFlashesPerS: 0,
      peakGeneralRegionFraction: 0,
      maxFrameRedFlashesPerS: 0,
      maxRegionalRedFlashesPerS: 0,
      peakRedRegionFraction: 0,
      maxDeltaL: 0,
      passed: true,
    };
  }

  const sorted = frames
    .filter((f) => Boolean(f) && typeof f === 'object' && Number.isFinite(f.atMs))
    .sort((a, b) => a.atMs - b.atMs);
  if (sorted.length === 0) {
    return {
      frameCount: 0,
      durationMs: 0,
      maxFrameGeneralFlashesPerS: 0,
      maxRegionalGeneralFlashesPerS: 0,
      peakGeneralRegionFraction: 0,
      maxFrameRedFlashesPerS: 0,
      maxRegionalRedFlashesPerS: 0,
      peakRedRegionFraction: 0,
      maxDeltaL: 0,
      passed: true,
    };
  }
  const windowMs =
    opts.windowMs !== undefined && Number.isFinite(opts.windowMs) && opts.windowMs > 0
      ? opts.windowMs
      : WCAG_FLASH_WINDOW_MS;
  const maxFlashesPerSecond =
    opts.maxFlashesPerSecond !== undefined &&
    Number.isFinite(opts.maxFlashesPerSecond) &&
    opts.maxFlashesPerSecond >= 0
      ? opts.maxFlashesPerSecond
      : WCAG_MAX_FLASHES_PER_S;
  const minDeltaL =
    opts.minLuminanceDelta !== undefined &&
    Number.isFinite(opts.minLuminanceDelta) &&
    opts.minLuminanceDelta >= 0
      ? opts.minLuminanceDelta
      : WCAG_GENERAL_DELTA_L;
  const darkMaxL =
    opts.darkMaxLuminance !== undefined && !Number.isNaN(opts.darkMaxLuminance)
      ? opts.darkMaxLuminance
      : WCAG_GENERAL_DARK_MAX_L;
  const areaFraction =
    opts.areaFraction !== undefined && Number.isFinite(opts.areaFraction)
      ? Math.max(0, Math.min(1, opts.areaFraction))
      : WCAG_AREA_FRACTION;

  const finite0 = (v: number | undefined): number =>
    v !== undefined && Number.isFinite(v) ? v : 0;
  const times = sorted.map((f) => f.atMs);
  const durationMs = Math.max(0, (times[times.length - 1] ?? 0) - (times[0] ?? 0));

  const frameLumSeries = sorted.map((f) => finite0(f.frameLuminance));
  const frameGeneral = extractFlashTimestamps(times, frameLumSeries, minDeltaL, darkMaxL, false);
  const maxFrameGeneralFlashesPerS = maxCountInWindow(frameGeneral.flashTimes, windowMs);

  let cellCount = 0;
  for (const f of sorted) {
    if (Array.isArray(f.cellLuminance) && f.cellLuminance.length > cellCount) {
      cellCount = f.cellLuminance.length;
    }
  }
  const cellGenTimes: number[][] = [];
  let maxDeltaL = frameGeneral.maxDelta;
  for (let c = 0; c < cellCount; c++) {
    const series = sorted.map((f) =>
      finite0(Array.isArray(f.cellLuminance) ? f.cellLuminance[c] : undefined),
    );
    const res = extractFlashTimestamps(times, series, minDeltaL, darkMaxL, false);
    if (res.maxDelta > maxDeltaL) maxDeltaL = res.maxDelta;
    cellGenTimes.push(res.flashTimes);
  }
  const genRegion = evaluateRegionalFlashes(
    cellGenTimes,
    windowMs,
    maxFlashesPerSecond,
    areaFraction,
  );

  const frameRedSeries = sorted.map((f) => finite0(f.frameRedValue));
  const frameRed = extractFlashTimestamps(
    times,
    frameRedSeries,
    WCAG_RED_THRESHOLD,
    Number.POSITIVE_INFINITY,
    true,
  );
  const maxFrameRedFlashesPerS = maxCountInWindow(frameRed.flashTimes, windowMs);

  const cellRedTimes: number[][] = [];
  for (let c = 0; c < cellCount; c++) {
    const series = sorted.map((f) => finite0(f.cellRedValues?.[c]));
    const res = extractFlashTimestamps(
      times,
      series,
      WCAG_RED_THRESHOLD,
      Number.POSITIVE_INFINITY,
      true,
    );
    cellRedTimes.push(res.flashTimes);
  }
  const redRegion = evaluateRegionalFlashes(
    cellRedTimes,
    windowMs,
    maxFlashesPerSecond,
    areaFraction,
  );

  const reasons: string[] = [];
  if (maxFrameGeneralFlashesPerS > maxFlashesPerSecond) {
    reasons.push(
      `full-frame general flash rate ${maxFrameGeneralFlashesPerS}/s exceeds ${maxFlashesPerSecond}/s`,
    );
  }
  if (genRegion.regionalFailed) {
    reasons.push(
      `${(genRegion.peakFraction * 100).toFixed(1)}% of viewport exceeded ${maxFlashesPerSecond}/s general flashes (max ${genRegion.maxRegionalFlashes}/s)`,
    );
  }
  if (maxFrameRedFlashesPerS > maxFlashesPerSecond) {
    reasons.push(
      `full-frame saturated-red flash rate ${maxFrameRedFlashesPerS}/s exceeds ${maxFlashesPerSecond}/s`,
    );
  }
  if (redRegion.regionalFailed) {
    reasons.push(
      `${(redRegion.peakFraction * 100).toFixed(1)}% of viewport exceeded ${maxFlashesPerSecond}/s red flashes (max ${redRegion.maxRegionalFlashes}/s)`,
    );
  }

  return {
    frameCount: sorted.length,
    durationMs,
    maxFrameGeneralFlashesPerS,
    maxRegionalGeneralFlashesPerS: genRegion.maxRegionalFlashes,
    peakGeneralRegionFraction: genRegion.peakFraction,
    maxFrameRedFlashesPerS,
    maxRegionalRedFlashesPerS: redRegion.maxRegionalFlashes,
    peakRedRegionFraction: redRegion.peakFraction,
    maxDeltaL,
    passed: reasons.length === 0,
    ...(reasons.length > 0 ? { reason: reasons.join('; ') } : {}),
  };
}

/** Convenience entry point converting raw captured RGBA frames into a WCAG SC 2.3.1 flash verdict. */
export function analyzeRgbaFlashFrames(
  frames: readonly RgbaFlashFrame[],
  opts: FlashCheckOptions & { cols?: number; rows?: number } = {},
): FlashSequenceResult {
  const safeFrames = Array.isArray(frames) ? frames : [];
  const cols = opts.cols ?? DEFAULT_FLASH_GRID_COLS;
  const rows = opts.rows ?? DEFAULT_FLASH_GRID_ROWS;
  const samples = safeFrames.map((f) => summarizeRgbaFrameGrid(f, cols, rows));
  return analyzeFlashSequence(samples, opts);
}

/** Formats a compact terminal summary table for `pnpm bench --flash-check`. */
export function formatFlashCheckTable(report: FlashCheckReport): string {
  const lines = [
    `WCAG 2.2 SC 2.3.1 Flash-Rate Check (limit <= ${WCAG_MAX_FLASHES_PER_S}/s): ${report.passed ? 'PASS' : 'FAIL'}`,
    '',
    'scene                   | frames | span s | frame /s | area /s | peak area | max ΔL | status',
    '------------------------|--------|--------|----------|---------|-----------|--------|-------',
  ];
  for (const s of report.scenes) {
    const maxFrame = Math.max(s.maxFrameGeneralFlashesPerS, s.maxFrameRedFlashesPerS);
    const maxReg = Math.max(s.maxRegionalGeneralFlashesPerS, s.maxRegionalRedFlashesPerS);
    const peakPct = Math.max(s.peakGeneralRegionFraction, s.peakRedRegionFraction) * 100;
    lines.push(
      `${s.scene.padEnd(23)} | ${String(s.frameCount).padStart(6)} | ${(s.durationMs / 1_000).toFixed(1).padStart(6)} | ${String(maxFrame).padStart(8)} | ${String(maxReg).padStart(7)} | ${`${peakPct.toFixed(1)}%`.padStart(9)} | ${s.maxDeltaL.toFixed(2).padStart(6)} | ${s.passed ? 'PASS' : 'FAIL'}`,
    );
    if (!s.passed && s.reason) lines.push(`  -> ${s.reason}`);
  }
  return lines.join('\n');
}
