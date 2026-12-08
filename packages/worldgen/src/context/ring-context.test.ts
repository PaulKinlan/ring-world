import { presets, ringSpecFromName } from '@arcward/ringspec';
import { Pcg32, seedFromName } from '@arcward/rng';
import { describe, expect, it } from 'vitest';
import {
  createProvinceBlend,
  evalBuilderRaw,
  provinceBlendAt,
  ringContext,
  SEA_LEVEL_M,
  sampleProvinceInto,
} from './ring-context.ts';

describe('ringContext & provinces', () => {
  it('builds deterministically for every preset with valid sea level and bounds', () => {
    for (const [name, overrides] of Object.entries(presets)) {
      const { spec } = ringSpecFromName(`ctx-${name}`, overrides);
      const a = ringContext(spec);
      const b = ringContext(spec);
      expect(a.ringKey).toBe(b.ringKey);
      expect(a.waterLevelM).toBe(SEA_LEVEL_M);
      expect(a.builderSeaOffset).toBe(b.builderSeaOffset);
      expect(a.maxPossibleHeightM).toBeGreaterThan(a.minPossibleHeightM);
      expect(a.provinceStyles.length).toBeGreaterThanOrEqual(6);
      expect(Number.isInteger(a.localPeriodS)).toBe(true);
    }
  });

  it('calibrates builder sea level on independent points including at max builderPeriodS = 4096', () => {
    const dry = ringContext(
      ringSpecFromName('dry-ring', { ...presets.small, oceanFraction: 0 }).spec,
    );
    const half = ringContext(
      ringSpecFromName('half-ring', { ...presets.small, oceanFraction: 0.5 }).spec,
    );
    const wet = ringContext(
      ringSpecFromName('wet-ring', { ...presets.small, oceanFraction: 1 }).spec,
    );
    // Max-period ring (C / (W/2) > 4096 so builderPeriodS hits the 4096 cap).
    const maxPeriod = ringContext(
      ringSpecFromName('orbital-max-period', {
        ringClass: 'orbital',
        radiusM: 4.0e9,
        widthM: 2.0e6,
        oceanFraction: 0.5,
      }).spec,
    );
    expect(maxPeriod.builderPeriodS).toBe(4096);

    // Sample independent random positions (not the calibration grid) to detect any lattice bias.
    const oceanShare = (ctx: ReturnType<typeof ringContext>): number => {
      const rng = new Pcg32(seedFromName(`ocean-check-${ctx.ringKey}`));
      let below = 0;
      const total = 4000;
      for (let i = 0; i < total; i++) {
        const sNorm = rng.nextFloat();
        const uNorm = -0.8 + rng.nextFloat() * 1.6;
        const v = evalBuilderRaw(
          ctx.builderSeed,
          ctx.builderPeriodS,
          ctx.builderSkew,
          ctx.builderBandPhase,
          ctx.builderBandAmp,
          ctx.builderOctaves,
          sNorm,
          uNorm,
        );
        if (v <= ctx.builderSeaOffset) below++;
      }
      return below / total;
    };

    expect(oceanShare(dry)).toBe(0);
    expect(oceanShare(half)).toBeGreaterThan(0.45);
    expect(oceanShare(half)).toBeLessThan(0.55);
    expect(oceanShare(wet)).toBe(1);
    expect(oceanShare(maxPeriod)).toBeGreaterThan(0.45);
    expect(oceanShare(maxPeriod)).toBeLessThan(0.55);
  });

  it('wraps provinces seamlessly across sNorm = 0 and keeps weights normalised and continuous', () => {
    const { spec } = ringSpecFromName('prov-wrap', presets.small);
    const ctx = ringContext(spec);
    const a = createProvinceBlend();
    const b = createProvinceBlend();

    for (const uNorm of [-0.9, -0.3, 0, 0.3, 0.9]) {
      sampleProvinceInto(ctx, 0, uNorm, a);
      sampleProvinceInto(ctx, 1, uNorm, b);
      expect(a.dominantIndex).toBe(b.dominantIndex);
      expect(a.heightAmplitudeM).toBe(b.heightAmplitudeM);
      expect(a.ridgeWeight).toBe(b.ridgeWeight);
    }

    // Sweep densely across multiple province cell boundaries and verify smooth continuity
    // (no jumps when crossing integer cell edges or Voronoi triple junctions).
    const samples = 2000;
    let prevAmp = 0;
    let prevRidge = 0;
    for (let i = 0; i <= samples; i++) {
      const sNorm = i / samples;
      sampleProvinceInto(ctx, sNorm, 0.17, a);
      let sumW = 0;
      for (let k = 0; k < a.count; k++) {
        expect(a.weights[k]).toBeGreaterThan(0);
        sumW += a.weights[k] as number;
      }
      expect(sumW).toBeCloseTo(1, 12);
      if (i > 0) {
        // With provincePeriodS = 392 and step = 1/2000 (~0.2 cell), changes are bounded smoothly.
        expect(Math.abs(a.ridgeWeight - prevRidge)).toBeLessThan(0.95);
      }
      prevAmp = a.heightAmplitudeM;
      prevRidge = a.ridgeWeight;
    }

    // Fine-step continuity check across a cell boundary at tiny epsilon (1e-5 cell).
    const eps = 1e-5 / ctx.provincePeriodS;
    const xCellEdge = 3 / ctx.provincePeriodS;
    sampleProvinceInto(ctx, xCellEdge - eps, 0.25, a);
    sampleProvinceInto(ctx, xCellEdge + eps, 0.25, b);
    expect(Math.abs(a.heightAmplitudeM - b.heightAmplitudeM)).toBeLessThan(1);
    expect(Math.abs(a.ridgeWeight - b.ridgeWeight)).toBeLessThan(1e-3);

    // Check provinceBlendAt convenience wrapper matches at ts0 = 0.
    const pb = provinceBlendAt(ctx, 0, 0, 0);
    sampleProvinceInto(ctx, 0, 0, a);
    expect(pb.dominantIndex).toBe(a.dominantIndex);
    expect(pb.heightAmplitudeM).toBe(a.heightAmplitudeM);
    expect(prevAmp).toBeGreaterThan(0);
  });

  it('rejects non-quantised circumference, non-finite/non-positive width, or non-finite oceanFraction', () => {
    const { spec } = ringSpecFromName('bad-ring', presets.small);
    expect(() => ringContext({ ...spec, circumferenceM: spec.circumferenceM + 100 })).toThrow();
    expect(() => ringContext({ ...spec, widthM: 0 })).toThrow();
    expect(() => ringContext({ ...spec, widthM: Number.NaN })).toThrow(RangeError);
    expect(() => ringContext({ ...spec, widthM: Number.POSITIVE_INFINITY })).toThrow(RangeError);
    expect(() => ringContext({ ...spec, oceanFraction: Number.NaN })).toThrow(RangeError);
    expect(() => ringContext({ ...spec, oceanFraction: Number.POSITIVE_INFINITY })).toThrow(
      RangeError,
    );
  });
});
