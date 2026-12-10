import { describe, expect, it } from 'vitest';
import {
  analyzeFlashSequence,
  analyzeRgbaFlashFrames,
  type FlashSample,
  formatFlashCheckTable,
  type RgbaFlashFrame,
  srgbByteToRedFlashValue,
  srgbByteToRelativeLuminance,
  summarizeRgbaFrameGrid,
} from './flash.ts';

function solidRgbaFrame(
  atMs: number,
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
): RgbaFlashFrame {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return { atMs, width, height, data };
}

function splitQuadrantFrame(
  atMs: number,
  width: number,
  height: number,
  topLeftRgb: readonly [number, number, number],
  restRgb: readonly [number, number, number],
): RgbaFlashFrame {
  const data = new Uint8Array(width * height * 4);
  const halfW = Math.floor(width / 2);
  const halfH = Math.floor(height / 2);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inTl = x < halfW && y < halfH;
      const [r, g, b] = inTl ? topLeftRgb : restRgb;
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  }
  return { atMs, width, height, data };
}

describe('WCAG 2.2 SC 2.3.1 3 Hz flash-rate gate (#184)', () => {
  it('computes sRGB relative luminance and saturated-red flash metrics cleanly', () => {
    expect(srgbByteToRelativeLuminance(0, 0, 0)).toBe(0);
    expect(srgbByteToRelativeLuminance(255, 255, 255)).toBeCloseTo(1, 6);
    expect(srgbByteToRedFlashValue(255, 0, 0)).toBe(320);
    expect(srgbByteToRedFlashValue(255, 255, 255)).toBe(0);
  });

  it('passes steady scenes, bright-only >0.80 shimmer, and <= 3 Hz eclipse crossings', () => {
    // 1. Steady luminance -> 0 flashes.
    const steady: RgbaFlashFrame[] = [0, 100, 200, 300, 400, 500].map((t) =>
      solidRgbaFrame(t, 16, 12, 128, 128, 128),
    );
    expect(analyzeRgbaFlashFrames(steady).passed).toBe(true);
    expect(analyzeRgbaFlashFrames(steady).maxFrameGeneralFlashesPerS).toBe(0);

    // 2. High-luminance shimmer (both states >= 0.80 L) -> 0 qualifying general flashes per WCAG 2.2.
    const brightShimmer: FlashSample[] = [0, 100, 200, 300, 400, 500, 600, 700, 800].map(
      (atMs, i) => ({
        atMs,
        frameLuminance: i % 2 === 0 ? 0.82 : 0.98,
        cellLuminance: [i % 2 === 0 ? 0.82 : 0.98],
      }),
    );
    const brightRes = analyzeFlashSequence(brightShimmer);
    expect(brightRes.passed).toBe(true);
    expect(brightRes.maxFrameGeneralFlashesPerS).toBe(0);

    // 3. Exact 3 Hz oscillation completing at t = [0, 333, 666, 1000] across the 1 s boundary:
    // expires t = 0 before counting t = 1000 so both frame and regional counts stay <= 3.
    const boundaryThreeHz: FlashSample[] = [
      { atMs: -333, lum: 0.05 },
      { atMs: -166, lum: 0.85 },
      { atMs: 0, lum: 0.05 },
      { atMs: 166, lum: 0.85 },
      { atMs: 333, lum: 0.05 },
      { atMs: 500, lum: 0.85 },
      { atMs: 666, lum: 0.05 },
      { atMs: 833, lum: 0.85 },
      { atMs: 1000, lum: 0.05 },
      { atMs: 1166, lum: 0.85 },
    ].map(({ atMs, lum }) => ({
      atMs,
      frameLuminance: lum,
      cellLuminance: [lum, lum, lum, lum],
    }));
    const threeRes = analyzeFlashSequence(boundaryThreeHz);
    expect(threeRes.passed).toBe(true);
    expect(threeRes.maxFrameGeneralFlashesPerS).toBe(3);
    expect(threeRes.maxRegionalGeneralFlashesPerS).toBe(3);
  });

  it('fails full-frame 4 Hz general flashes and formats the summary table cleanly', () => {
    // 4 Hz dark/bright alternation over 1 second: peaks/troughs every 125 ms -> 4 cycles in <1000 ms.
    const fourHz: RgbaFlashFrame[] = Array.from({ length: 10 }, (_, i) =>
      i % 2 === 0
        ? solidRgbaFrame(i * 125, 16, 12, 20, 20, 20)
        : solidRgbaFrame(i * 125, 16, 12, 240, 240, 240),
    );
    const res = analyzeRgbaFlashFrames(fourHz);
    expect(res.passed).toBe(false);
    expect(res.maxFrameGeneralFlashesPerS).toBeGreaterThan(3);
    expect(res.maxDeltaL).toBeGreaterThan(0.7);
    expect(res.reason).toContain('general flash rate');

    const table = formatFlashCheckTable({
      v: 1,
      timestamp: '2026-12-08T19:00:00.000Z',
      passed: false,
      scenes: [{ scene: 'strobe-test', address: '/r/a', ...res }],
    });
    expect(table).toContain('FAIL');
    expect(table).toContain('strobe-test');
  });

  it('catches localized 25%-area strobe and saturated-red > 3 Hz flashes even if global mean is mild', () => {
    // Top-left quadrant (exactly 25% of pixels on 16x12 grid = 12/48 cells) strobes at 5 Hz.
    // Rest of frame stays near 0.35 so full-frame mean barely moves (~0.10), while region fails.
    const regional: RgbaFlashFrame[] = Array.from({ length: 12 }, (_, i) =>
      splitQuadrantFrame(
        i * 100,
        16,
        12,
        i % 2 === 0 ? [10, 10, 10] : [255, 255, 255],
        [158, 158, 158],
      ),
    );
    const grid0 = summarizeRgbaFrameGrid(regional[0] as RgbaFlashFrame);
    expect(grid0.cellLuminance).toHaveLength(48);
    const res = analyzeRgbaFlashFrames(regional);
    expect(res.passed).toBe(false);
    expect(res.peakGeneralRegionFraction).toBeGreaterThanOrEqual(0.25);
    expect(res.maxRegionalGeneralFlashesPerS).toBeGreaterThan(3);

    // Saturated-red 4 Hz pulse (dark red <-> bright red; passes low luminance delta if small,
    // fails specifically on WCAG saturated-red threshold > 20 at > 3 Hz).
    const redStrobe: RgbaFlashFrame[] = Array.from({ length: 10 }, (_, i) =>
      i % 2 === 0
        ? solidRgbaFrame(i * 125, 16, 12, 0, 0, 0)
        : solidRgbaFrame(i * 125, 16, 12, 200, 0, 0),
    );
    const redRes = analyzeRgbaFlashFrames(redStrobe);
    expect(redRes.passed).toBe(false);
    expect(redRes.maxFrameRedFlashesPerS).toBeGreaterThan(3);
  });

  it('guards non-finite grid dims, invalid windowMs, and NaN timestamps/options (#727)', () => {
    expect(srgbByteToRelativeLuminance(Number.NaN, Number.POSITIVE_INFINITY, -5)).toBe(0);
    expect(srgbByteToRedFlashValue(Number.NaN, 0, 0)).toBe(0);

    const frame = solidRgbaFrame(Number.NaN, 8, 8, 200, 200, 200);
    const sample = summarizeRgbaFrameGrid(frame, 0, Number.NaN);
    expect(sample.atMs).toBe(0);
    expect(sample.cellLuminance.length).toBe(48);

    const fourHz: RgbaFlashFrame[] = Array.from({ length: 10 }, (_, i) =>
      i % 2 === 0
        ? solidRgbaFrame(i * 125, 8, 8, 20, 20, 20)
        : solidRgbaFrame(i * 125, 8, 8, 240, 240, 240),
    );
    const badOptsRes = analyzeRgbaFlashFrames(fourHz, {
      windowMs: 0,
      maxFlashesPerSecond: Number.NaN,
      minLuminanceDelta: Number.NaN,
      darkMaxLuminance: Number.NaN,
      areaFraction: Number.NaN,
    });
    expect(badOptsRes.passed).toBe(false);
    expect(badOptsRes.maxFrameGeneralFlashesPerS).toBeGreaterThan(3);

    // Frames with non-finite timestamps are dropped cleanly without poisoning sort order.
    const withNaN: FlashSample[] = [
      { atMs: Number.NaN, frameLuminance: 0.9, cellLuminance: [0.9] },
      { atMs: 0, frameLuminance: Number.NaN, cellLuminance: [Number.NaN] },
      { atMs: 500, frameLuminance: 0.2, cellLuminance: [0.2] },
    ];
    const cleanRes = analyzeFlashSequence(withNaN);
    expect(cleanRes.frameCount).toBe(2);
    expect(Number.isFinite(cleanRes.durationMs)).toBe(true);
    expect(Number.isFinite(cleanRes.maxDeltaL)).toBe(true);
  });

  it('handles fractional maxFlashesPerSecond, areaFraction=0 on safe scenes, and leading empty cellLuminance (#1034)', () => {
    // 1. Fractional maxFlashesPerSecond = 2.5: 3 flashes/s in 1/2 of cells must fail regional check.
    const threeHzRegion: FlashSample[] = Array.from({ length: 8 }, (_, i) => {
      const lum = i % 2 === 0 ? 0.05 : 0.85;
      return {
        atMs: i * 150,
        frameLuminance: 0.4,
        cellLuminance: [lum, 0.4],
      };
    });
    const fracRes = analyzeFlashSequence(threeHzRegion, {
      maxFlashesPerSecond: 2.5,
      areaFraction: 0.25,
    });
    expect(fracRes.maxRegionalGeneralFlashesPerS).toBe(3);
    expect(fracRes.peakGeneralRegionFraction).toBe(0.5);
    expect(fracRes.passed).toBe(false);

    // 2. areaFraction = 0 must not falsely fail a scene where zero cells exceeded the flash limit.
    const safeSingleFlash: FlashSample[] = [
      { atMs: 0, frameLuminance: 0.1, cellLuminance: [0.1, 0.1] },
      { atMs: 200, frameLuminance: 0.7, cellLuminance: [0.7, 0.7] },
      { atMs: 400, frameLuminance: 0.1, cellLuminance: [0.1, 0.1] },
    ];
    const zeroAreaSafe = analyzeFlashSequence(safeSingleFlash, { areaFraction: 0 });
    expect(zeroAreaSafe.maxRegionalGeneralFlashesPerS).toBe(1);
    expect(zeroAreaSafe.peakGeneralRegionFraction).toBe(0);
    expect(zeroAreaSafe.passed).toBe(true);

    // 3. Leading frame with empty cellLuminance must not silence regional detection on later frames.
    const leadingEmpty: FlashSample[] = [
      { atMs: 0, frameLuminance: 0.4, cellLuminance: [] },
      ...Array.from({ length: 10 }, (_, i) => {
        const lum = i % 2 === 0 ? 0.05 : 0.85;
        return {
          atMs: (i + 1) * 100,
          frameLuminance: 0.4,
          cellLuminance: [lum, 0.4],
        };
      }),
    ];
    const emptyLeadRes = analyzeFlashSequence(leadingEmpty);
    expect(emptyLeadRes.maxRegionalGeneralFlashesPerS).toBeGreaterThan(3);
    expect(emptyLeadRes.passed).toBe(false);
  });

  it('guards nullish frames/data/options/reports, huge grid dimensions, and extreme atMs span overflow', () => {
    const nullSample = summarizeRgbaFrameGrid(null as never, 1e9, 1e9);
    expect(nullSample.cellLuminance).toHaveLength(48);
    expect(nullSample.frameLuminance).toBe(0);

    const missingDataSample = summarizeRgbaFrameGrid({
      atMs: 100,
      width: 4,
      height: 4,
      data: null as never,
    });
    expect(missingDataSample.atMs).toBe(100);
    expect(missingDataSample.frameLuminance).toBe(0);

    expect(analyzeFlashSequence(null as never, null as never).passed).toBe(true);
    expect(analyzeRgbaFlashFrames(null as never, null as never).passed).toBe(true);

    // Nullish elements, missing cellLuminance, and extreme atMs span (-1e308..1e308) stay finite.
    const extremeRes = analyzeFlashSequence(
      [
        null as never,
        { atMs: -1e308, frameLuminance: 0.1, cellLuminance: null as never },
        { atMs: 1e308, frameLuminance: 0.9, cellLuminance: [0.9] },
      ],
      null as never,
    );
    expect(extremeRes.frameCount).toBe(2);
    expect(Number.isFinite(extremeRes.durationMs)).toBe(true);
    expect(extremeRes.passed).toBe(true);

    const nullTable = formatFlashCheckTable(null as never);
    expect(nullTable).toContain('FAIL');
    const messyTable = formatFlashCheckTable({
      v: 1,
      timestamp: '',
      passed: true,
      scenes: [
        null as never,
        {
          scene: null as never,
          address: '',
          frameCount: Number.NaN,
          durationMs: Number.POSITIVE_INFINITY,
          maxFrameGeneralFlashesPerS: Number.NaN,
          maxRegionalGeneralFlashesPerS: Number.NaN,
          peakGeneralRegionFraction: Number.NaN,
          maxFrameRedFlashesPerS: 0,
          maxRegionalRedFlashesPerS: 0,
          peakRedRegionFraction: 0,
          maxDeltaL: Number.NaN,
          passed: true,
        },
      ],
    });
    expect(messyTable).toContain('unknown');
    expect(messyTable).not.toContain('NaN');
    expect(messyTable).not.toContain('Infinity');

    // Huge width*height*4 overflow in summarizeRgbaFrameGrid must safely return zeros.
    const overflowFrame = summarizeRgbaFrameGrid({
      atMs: 50,
      width: 1e9,
      height: 1e9,
      data: new Uint8Array(16),
    });
    expect(overflowFrame.frameLuminance).toBe(0);

    // Regional red flashes are still detected when cellRedValues is populated with empty cellLuminance.
    const redOnlyFrames = Array.from({ length: 10 }, (_, i) => ({
      atMs: i * 100,
      frameLuminance: 0.2,
      cellLuminance: [],
      frameRedValue: 0,
      cellRedValues: i % 2 === 0 ? [0, 0, 0, 0] : [200, 200, 0, 0],
    }));
    const redOnlyRes = analyzeFlashSequence(redOnlyFrames);
    expect(redOnlyRes.passed).toBe(false);
    expect(redOnlyRes.maxRegionalRedFlashesPerS).toBeGreaterThan(3);
  });
});
