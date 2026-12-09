import { clamp } from '@arcward/detmath';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { sampleCoarse } from '../terrain/layers.ts';
import { discoverJobHandlers, type WorldgenJobHandler } from '../worker.ts';
import {
  generateOverview,
  overviewSize,
  overviewTexelCoords,
  splitOverviewRows,
} from './overview.ts';

describe('worldgen overview', () => {
  it('matches sampleCoarse at every texel centre across all presets (including non-power-of-two)', () => {
    const dims: readonly [number, number][] = [
      [128, 16],
      [97, 15],
    ];
    for (const [width, height] of dims) {
      for (const presetName of Object.keys(presets).sort()) {
        const { spec } = ringSpecFromName(`ov-match-${presetName}`, presets[presetName]);
        const ctx = ringContext(spec);
        const ov = generateOverview(ctx, width, height);

        expect(ov.ringKey).toBe(ctx.ringKey);
        expect(ov.width).toBe(width);
        expect(ov.height).toBe(height);
        expect(ov.rows).toEqual([0, height]);
        expect(ov.heights).toHaveLength(width * height);
        expect(ov.albedo).toHaveLength(width * height * 4);

        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const { sNorm, uNorm } = overviewTexelCoords(x, y, width, height);
            const expected = sampleCoarse(ctx, sNorm, uNorm);
            const idx = y * width + x;
            expect(Object.is(ov.heights[idx], Math.fround(expected.heightM))).toBe(true);
            const a = idx * 4;
            expect(ov.albedo[a]).toBe(Math.round(clamp(expected.albedo[0], 0, 1) * 255));
            expect(ov.albedo[a + 1]).toBe(Math.round(clamp(expected.albedo[1], 0, 1) * 255));
            expect(ov.albedo[a + 2]).toBe(Math.round(clamp(expected.albedo[2], 0, 1) * 255));
            expect(ov.albedo[a + 3]).toBe(expected.water ? 255 : 0);
          }
        }
      }
    }
  });

  it('wraps seamlessly so columns 0 and width - 1 are continuous neighbours', () => {
    const width = 2048;
    const height = 32;
    for (const presetName of Object.keys(presets).sort()) {
      const { spec } = ringSpecFromName(`ov-wrap-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const ov = generateOverview(ctx, width, height);

      // Compare wrap-seam step |h(width-1) - h(0)| against the maximum interior neighbour step
      // on each row, and verify sampleCoarse(1 - 0.5/w) agrees with column width - 1 bit for bit.
      let maxInteriorDelta = 0;
      let maxWrapDelta = 0;
      for (let y = 0; y < height; y++) {
        const rowOff = y * width;
        const left = ov.heights[rowOff] as number;
        const right = ov.heights[rowOff + width - 1] as number;
        const wrapDelta = Math.abs(left - right);
        if (wrapDelta > maxWrapDelta) maxWrapDelta = wrapDelta;
        for (let x = 1; x < width; x++) {
          const d = Math.abs(
            (ov.heights[rowOff + x] as number) - (ov.heights[rowOff + x - 1] as number),
          );
          if (d > maxInteriorDelta) maxInteriorDelta = d;
        }
        // Negative-wrapped sampleCoarse(-0.5 / width) equals column width - 1, and
        // positive-wrapped sampleCoarse(1 + 0.5 / width) equals column 0 bit for bit.
        const uNorm = ((y + 0.5) / height) * 2 - 1;
        const wrappedLeft = sampleCoarse(ctx, -0.5 / width, uNorm);
        const wrappedRight = sampleCoarse(ctx, 1 + 0.5 / width, uNorm);
        expect(Object.is(Math.fround(wrappedLeft.heightM), right)).toBe(true);
        expect(Object.is(Math.fround(wrappedRight.heightM), left)).toBe(true);
        const rightA = (rowOff + width - 1) * 4;
        const leftA = rowOff * 4;
        expect(ov.albedo[rightA + 3]).toBe(wrappedLeft.water ? 255 : 0);
        expect(ov.albedo[leftA + 3]).toBe(wrappedRight.water ? 255 : 0);
      }
      expect(maxWrapDelta).toBeLessThanOrEqual(maxInteriorDelta * 1.5 + 1e-3);
    }
  });

  it('splits into row bands that match the full overview bit for bit', () => {
    const { spec } = ringSpecFromName('ov-bands-tuned', presets.tuned);
    const ctx = ringContext(spec);
    const width = 256;
    const height = 32;
    const full = generateOverview(ctx, width, height);
    const ranges = splitOverviewRows(height, 4);
    expect(ranges).toEqual([
      [0, 8],
      [8, 16],
      [16, 24],
      [24, 32],
    ]);

    for (const [r0, r1] of ranges) {
      const band = generateOverview(ctx, width, height, [r0, r1]);
      expect(band.rows).toEqual([r0, r1]);
      expect(band.heights).toEqual(full.heights.subarray(r0 * width, r1 * width));
      expect(band.albedo).toEqual(full.albedo.subarray(r0 * width * 4, r1 * width * 4));
    }

    // Non-divisible row splits cover [0, height) contiguously without overflow.
    expect(splitOverviewRows(10, 3)).toEqual([
      [0, 4],
      [4, 7],
      [7, 10],
    ]);

    // Empty row band is valid and produces empty arrays.
    const empty = generateOverview(ctx, width, height, [10, 10]);
    expect(empty.heights).toHaveLength(0);
    expect(empty.albedo).toHaveLength(0);
  });

  it('computes default overview sizes from ring geometry and respects maxWidth', () => {
    expect(overviewSize(ringSpecFromName('sz-great', presets.great).spec)).toEqual([16384, 32]);
    expect(overviewSize(ringSpecFromName('sz-orbital', presets.orbital).spec)).toEqual([8192, 32]);
    expect(overviewSize(ringSpecFromName('sz-small', presets.small).spec)).toEqual([4096, 64]);
    expect(overviewSize(ringSpecFromName('sz-tuned', presets.tuned).spec)).toEqual([8192, 64]);
    expect(overviewSize(ringSpecFromName('sz-bishop', presets.bishop).spec)).toEqual([4096, 64]);
    // GPU texture-dimension clamping keeps power-of-two width.
    expect(overviewSize(ringSpecFromName('sz-great', presets.great).spec, 8192)).toEqual([
      8192, 32,
    ]);
  });

  it('auto-registers overview/job.ts in worker.ts and transfers both albedo and heights buffers', () => {
    const handlers = discoverJobHandlers();
    expect(handlers.has('genTile')).toBe(true);
    expect(handlers.has('genOverview')).toBe(true);

    const { spec } = ringSpecFromName('ov-handler-transfer', presets.tuned);
    const ctx = ringContext(spec);
    const handler = handlers.get('genOverview') as WorldgenJobHandler;
    const out = handler.handle(ctx, {
      kind: 'genOverview',
      ringKey: ctx.ringKey,
      width: 64,
      height: 16,
      rows: [4, 12],
    });
    if (out instanceof Promise) throw new Error('expected sync overview handler');
    expect(out.result.kind).toBe('overview');
    if (out.result.kind !== 'overview') throw new Error('unreachable');

    const direct = generateOverview(ctx, 64, 16, [4, 12]);
    expect(out.result.data.rows).toEqual([4, 12]);
    expect(out.result.data.albedo).toEqual(direct.albedo);
    expect(out.result.data.heights).toEqual(direct.heights);
    expect(out.transfer).toEqual([out.result.data.albedo.buffer, out.result.data.heights.buffer]);
  });

  it('rejects invalid dimensions, unsafe integers, and out-of-range row slices', () => {
    const { spec } = ringSpecFromName('ov-err', presets.small);
    const ctx = ringContext(spec);
    const unsafeInt = Number.MAX_SAFE_INTEGER + 1;
    expect(() => generateOverview(ctx, 0, 32)).toThrow(RangeError);
    expect(() => generateOverview(ctx, 64, 0)).toThrow(RangeError);
    expect(() => generateOverview(ctx, unsafeInt, 32)).toThrow(RangeError);
    expect(() => generateOverview(ctx, 64, unsafeInt)).toThrow(RangeError);
    expect(() => generateOverview(ctx, 64, unsafeInt, [unsafeInt - 2, unsafeInt])).toThrow(
      RangeError,
    );
    expect(() => generateOverview(ctx, 1e9, 1e9)).toThrow(RangeError);
    expect(() => generateOverview(ctx, 64, 32, [-1, 8])).toThrow(RangeError);
    expect(() => generateOverview(ctx, 64, 32, [16, 8])).toThrow(RangeError);
    expect(() => generateOverview(ctx, 64, 32, [0, 33])).toThrow(RangeError);
    expect(() => splitOverviewRows(0, 4)).toThrow(RangeError);
    expect(() => splitOverviewRows(unsafeInt, 4)).toThrow(RangeError);
    expect(() => splitOverviewRows(32, 0)).toThrow(RangeError);
    expect(() => splitOverviewRows(32, Number.NaN)).toThrow(RangeError);
    expect(() => overviewSize(spec, 0)).toThrow(RangeError);
    expect(() => overviewSize(spec, Number.NaN)).toThrow(RangeError);
    expect(() => overviewSize({ ...spec, radiusM: 0 })).toThrow(RangeError);
    expect(() => overviewSize({ ...spec, radiusM: Number.NaN })).toThrow(RangeError);
    expect(() => overviewSize({ ...spec, widthM: -1 })).toThrow(RangeError);
    expect(() => overviewTexelCoords(0, 0, 0, 32)).toThrow(RangeError);
    expect(() => overviewTexelCoords(0, 0, 64, Number.NaN)).toThrow(RangeError);
    expect(() => overviewTexelCoords(Number.NaN, 0, 64, 32)).toThrow(RangeError);
    expect(() => overviewSize(null as unknown as typeof spec)).toThrow(RangeError);
    expect(() => generateOverview(null as unknown as typeof ctx, 64, 32)).toThrow(RangeError);
    expect(() =>
      generateOverview(ctx, 64, 32, [0] as unknown as readonly [number, number]),
    ).toThrow(RangeError);
  });
});
