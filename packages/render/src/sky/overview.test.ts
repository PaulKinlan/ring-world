import { describe, expect, it } from 'vitest';
import { float32ToFloat16, generateStandInOverview, prepareOverviewBand } from './overview.ts';
import { skyPresetById } from './presets.ts';

describe('sky stand-in overview & texture helpers', () => {
  it('generates seamless ring-seeded overview data matching ring oceanFraction', () => {
    const great = skyPresetById('great').spec;
    const ov = generateStandInOverview(great, 256, 32);
    expect(ov.width).toBe(256);
    expect(ov.height).toBe(32);
    expect(ov.rows).toEqual([0, 32]);
    expect(ov.albedo.length).toBe(256 * 32 * 4);
    expect(ov.heights.length).toBe(256 * 32);

    // Deterministic: same ring produces identical bytes.
    const ov2 = generateStandInOverview(great, 256, 32);
    expect(ov2.albedo).toEqual(ov.albedo);

    // Contains both water (alpha > 128) and land (alpha === 0).
    let water = 0;
    let land = 0;
    for (let i = 0; i < 256 * 32; i++) {
      if ((ov.albedo[i * 4 + 3] ?? 0) > 128) water++;
      else land++;
    }
    expect(water).toBeGreaterThan(200);
    expect(land).toBeGreaterThan(200);
  });

  it('downsamples oversized overviews cleanly and encodes finite float16 heights', () => {
    const band = prepareOverviewBand(
      {
        ringKey: 'test',
        width: 16,
        height: 4,
        rows: [1, 3],
        albedo: new Uint8Array(16 * 2 * 4).fill(120),
        heights: new Float32Array(16 * 2).fill(1250),
      },
      8,
    );
    expect(band.width).toBe(8);
    expect(band.rowStart).toBe(1);
    expect(band.rowCount).toBe(2);
    expect(band.albedo.length).toBe(8 * 2 * 4);
    expect(band.albedo[0]).toBe(120);
    expect(band.heightsF16.length).toBe(8 * 2);

    // Known IEEE 754 binary16 bit patterns: 0 -> 0x0000, 1.0 -> 0x3c00, -2.0 -> 0xc000
    expect(float32ToFloat16(0)).toBe(0x0000);
    expect(float32ToFloat16(1)).toBe(0x3c00);
    expect(float32ToFloat16(-2)).toBe(0xc000);
    // Mantissa rounding carry into exponent: 2047.75 rounds to 2048 (exp=26, mant=0 -> 0x6800)
    expect(float32ToFloat16(2047.75)).toBe(0x6800);
    expect(float32ToFloat16(-2047.75)).toBe(0xe800);
    expect(float32ToFloat16(1.9999)).toBe(0x4000);
    // Rounding overflow past 65504 clamps to max finite (0x7bff) rather than Inf (0x7c00)
    expect(float32ToFloat16(65520)).toBe(0x7bff);
    expect(float32ToFloat16(1e9)).toBe(0x7bff);
    expect(float32ToFloat16(Number.NaN)).toBe(0x0000);
  });

  it('guards non-positive or non-finite dimensions, rows, and maxWidth without looping (#707)', () => {
    const base = {
      ringKey: 'bad',
      width: 16,
      height: 4,
      rows: [0, 4] as [number, number],
      albedo: new Uint8Array(16 * 4 * 4),
      heights: new Float32Array(16 * 4),
    };
    for (const badMax of [0, -1, -64, Number.NaN, Number.NEGATIVE_INFINITY]) {
      const band = prepareOverviewBand(base, badMax);
      expect(band.rowCount).toBe(0);
      expect(band.albedo.length).toBe(0);
      expect(band.heightsF16.length).toBe(0);
    }
    expect(prepareOverviewBand({ ...base, width: 0 }, 64).rowCount).toBe(0);
    expect(prepareOverviewBand({ ...base, height: Number.NaN }, 64).rowCount).toBe(0);
    expect(prepareOverviewBand({ ...base, rows: [Number.NaN, 2] }, 64).rowCount).toBe(2);
    expect(prepareOverviewBand({ ...base, rows: [2, Number.NaN] }, 64).rowCount).toBe(0);
  });
});
