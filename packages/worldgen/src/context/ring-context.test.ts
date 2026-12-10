import type { RingSpec } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { Pcg32, seedFromName } from '@arcward/rng';
import { describe, expect, it } from 'vitest';
import {
  createProvinceBlend,
  evalBuilderRaw,
  evalBuilderRowTerms,
  provinceBlendAt,
  provincePeriodSOf,
  type RingContext,
  ringContext,
  SEA_LEVEL_M,
  sampleProvinceBatch,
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
    expect(() => ringContext(null as unknown as typeof spec)).toThrow(RangeError);
    expect(() => ringContext({ ...spec, seed: 42 as unknown as bigint })).toThrow(RangeError);
    expect(() => ringContext({ ...spec, gen: '' })).toThrow(RangeError);
    expect(() => ringContext({ ...spec, circumferenceM: Number.MAX_VALUE })).toThrow(RangeError);
    expect(() => ringContext({ ...spec, widthM: 1e-320 })).toThrow(RangeError);
  });

  it('guards provincePeriodSOf, builder evaluation, sampleProvinceInto, and provinceBlendAt against extreme/degenerate inputs', () => {
    const { spec } = ringSpecFromName('guard-ring', presets.small);
    const ctx = ringContext(spec);

    // provincePeriodSOf never emits NaN on malformed or overflowing specs.
    expect(provincePeriodSOf(null as unknown as typeof spec)).toBe(8);
    expect(provincePeriodSOf({ circumferenceM: Number.NaN, widthM: 1000 })).toBe(8);
    expect(provincePeriodSOf({ circumferenceM: 0, widthM: 0 })).toBe(8);
    expect(provincePeriodSOf({ circumferenceM: spec.circumferenceM, widthM: 1e-320 })).toBe(8192);

    // Builder evaluation stays finite on non-finite and extreme finite coordinates.
    const rowOut = { yB: 99, bands: 99 };
    evalBuilderRowTerms(
      ctx.builderSkew,
      ctx.builderBandPhase,
      ctx.builderBandAmp,
      Number.NaN,
      rowOut,
    );
    expect(rowOut).toEqual({ yB: 0, bands: 0 });
    evalBuilderRowTerms(ctx.builderSkew, ctx.builderBandPhase, ctx.builderBandAmp, 1e200, rowOut);
    expect(Number.isFinite(rowOut.yB)).toBe(true);
    expect(Number.isFinite(rowOut.bands)).toBe(true);
    evalBuilderRowTerms(ctx.builderSkew, ctx.builderBandPhase, ctx.builderBandAmp, 1e308, rowOut);
    expect(Number.isFinite(rowOut.yB)).toBe(true);
    expect(Number.isFinite(rowOut.bands)).toBe(true);

    for (const [sNorm, uNorm] of [
      [Number.NaN, 0],
      [0, Number.POSITIVE_INFINITY],
      [1e308, 1e200],
      [-1e308, -1e308],
    ] as const) {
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
      expect(Number.isFinite(v)).toBe(true);
    }

    // sampleProvinceInto stays finite & normalized under non-finite and extreme uNorm/sNorm.
    const blend = createProvinceBlend();
    for (const [sNorm, uNorm] of [
      [Number.NaN, Number.NaN],
      [Number.POSITIVE_INFINITY, -1e308],
      [1e308, 1e200],
      [-1e308, 1e308],
    ] as const) {
      sampleProvinceInto(ctx, sNorm, uNorm, blend);
      expect(blend.count).toBeGreaterThanOrEqual(1);
      expect(Number.isFinite(blend.heightAmplitudeM)).toBe(true);
      expect(Number.isFinite(blend.ridgeWeight)).toBe(true);
      let sumW = 0;
      for (let i = 0; i < blend.count; i++) sumW += blend.weights[i] as number;
      expect(sumW).toBeCloseTo(1, 12);
    }

    // Degenerate contexts clear stale scratch fields cleanly instead of throwing or emitting NaN.
    const badContexts: RingContext[] = [
      { ...ctx, provincePeriodS: 0 },
      { ...ctx, provincePeriodS: Number.NaN },
      { ...ctx, provinceStyles: [] },
      { ...ctx, provinceCdf: new Float64Array(0) },
    ];
    for (const bad of badContexts) {
      sampleProvinceInto(ctx, 0.25, 0.1, blend);
      expect(blend.count).toBeGreaterThan(0);
      sampleProvinceInto(bad, 0.25, 0.1, blend);
      expect(blend.count).toBe(0);
      expect(blend.heightAmplitudeM).toBe(0);
      expect(blend.ridgeWeight).toBe(0);
      expect(blend.weights[0]).toBe(0);
    }

    // Mismatched cdf longer than provinceStyles clamps style indices instead of throwing.
    const longCdfCtx: RingContext = {
      ...ctx,
      provinceStyles: ctx.provinceStyles.slice(0, 1),
    };
    sampleProvinceInto(longCdfCtx, 0.25, 0.1, blend);
    expect(blend.count).toBeGreaterThanOrEqual(1);
    expect(blend.dominantIndex).toBe(0);

    // provinceBlendAt survives extreme ts0 + s carry overflow and degenerate contexts.
    const extreme = provinceBlendAt(ctx, 1e308, 1e308, 1e308);
    expect(extreme.count).toBeGreaterThanOrEqual(1);
    expect(Number.isFinite(extreme.heightAmplitudeM)).toBe(true);
    expect(Number.isFinite(extreme.ridgeWeight)).toBe(true);

    const nanBlend = provinceBlendAt(ctx, Number.NaN, Number.POSITIVE_INFINITY, Number.NaN);
    expect(nanBlend.count).toBeGreaterThanOrEqual(1);
    expect(Number.isFinite(nanBlend.heightAmplitudeM)).toBe(true);

    const badTileBlend = provinceBlendAt(
      { ...ctx, tilesAround0: 0, invTilesAround0: Number.POSITIVE_INFINITY },
      1,
      2,
      3,
    );
    expect(badTileBlend.count).toBe(0);

    // Array/inherited specs, malformed out buffers, and nullish batch buffers guard cleanly.
    expect(() => ringContext([] as unknown as RingSpec)).toThrow(RangeError);
    expect(() => ringContext(Object.create(spec) as RingSpec)).toThrow(RangeError);
    expect(() => ringContext({ ...spec, gen: '1:bad' })).toThrow(RangeError);
    expect(provincePeriodSOf([] as unknown as RingSpec)).toBe(8);
    expect(() => evalBuilderRowTerms(0, 0, 0, 0, null as never)).not.toThrow();
    expect(() => sampleProvinceInto(ctx, 0.25, 0.1, { weights: [] } as never)).not.toThrow();
    expect(() =>
      sampleProvinceBatch(
        ctx,
        null as never,
        new Float64Array(2),
        2,
        new Int32Array(2),
        new Int32Array(2),
        new Int32Array(2),
        new Float64Array(2),
        new Float64Array(2),
      ),
    ).not.toThrow();
    const outDom = new Int32Array(2);
    const outCS = new Int32Array(2);
    const outCU = new Int32Array(2);
    const outAmp = new Float64Array(2);
    const outRidge = new Float64Array(2);
    sampleProvinceBatch(
      ctx,
      new Float64Array([0.1, 0.2]),
      new Float64Array([0, 0]),
      Number.POSITIVE_INFINITY,
      outDom,
      outCS,
      outCU,
      outAmp,
      outRidge,
    );
    expect(outAmp[0]).toBe(0);
  });
});
