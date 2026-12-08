import { describe, expect, it } from 'vitest';
import { skyPresetById } from '../sky/presets.ts';
import {
  buildWaterfallPreset,
  createRapidsBoostAt,
  networkFeaturesToWaterfalls,
  normaliseFlowDir,
  RAPIDS_SLOPE_THRESHOLD,
  WATERFALL_DROP_THRESHOLD_M,
  WATERFALL_FEATURE_KIND,
  WATERFALL_RAPIDS_TUNING,
  waterfallChuteRunM,
  waterfallWidthM,
  wrapFeaturePosition,
} from './features.ts';

describe('waterfall feature conversion, hydraulic scaling, and rapids hook', () => {
  const ring = skyPresetById('tuned').spec;

  it('scales ribbon width monotonically with discharge and keeps reasonable minimums', () => {
    const qValues = [0.5, 4, 24, 120, 400, 1500];
    const widths = qValues.map((q) => waterfallWidthM(q, 'waterfall'));
    for (let i = 1; i < widths.length; i++) {
      expect(widths[i]).toBeGreaterThan(widths[i - 1] ?? 0);
    }
    expect(widths[0]).toBeGreaterThanOrEqual(3);
    expect(waterfallWidthM(300, 'rimCascade')).toBeGreaterThan(waterfallWidthM(24, 'rimCascade'));
    expect(waterfallWidthM(0, 'dryCascade')).toBeGreaterThan(10);
  });

  it('computes forward ballistic chute runs scaling with drop and discharge', () => {
    expect(waterfallChuteRunM(10, 24, 'waterfall')).toBeGreaterThan(3);
    expect(waterfallChuteRunM(300, 260, 'waterfall')).toBeGreaterThan(
      waterfallChuteRunM(10, 24, 'waterfall'),
    );
    expect(waterfallChuteRunM(5000, 360, 'rimCascade')).toBeGreaterThan(150);
    expect(waterfallChuteRunM(10, 40, 'rapids')).toBeCloseTo(10 / RAPIDS_SLOPE_THRESHOLD, 1);
  });

  it('converts worldgen NetworkFeatureInput across ring wrap boundary and rim walls', () => {
    const c = ring.circumferenceM;
    const halfW = ring.widthM * 0.5;
    const features = networkFeaturesToWaterfalls({
      provinceId: 12,
      originS: c - 200,
      originU: 0,
      ringCircumferenceM: c,
      halfWidthM: halfW,
      features: [
        {
          kind: WATERFALL_FEATURE_KIND.waterfall,
          cell: 10,
          sRelM: 350,
          uRelM: 420,
          dropM: WATERFALL_DROP_THRESHOLD_M + 80,
          dischargeM3s: 95,
        },
        {
          kind: WATERFALL_FEATURE_KIND.rapids,
          cell: 11,
          sRelM: 120,
          uRelM: -100,
          dropM: 12,
          dischargeM3s: 95,
        },
        {
          kind: WATERFALL_FEATURE_KIND.rimCascade,
          cell: 19,
          sRelM: 600,
          uRelM: halfW,
          dropM: 4500,
          dischargeM3s: 280,
        },
        {
          kind: WATERFALL_FEATURE_KIND.dryCascade,
          cell: 20,
          sRelM: 900,
          uRelM: -halfW,
          dropM: 3100,
          dischargeM3s: 0,
        },
        {
          kind: WATERFALL_FEATURE_KIND.waterfall,
          cell: 21,
          sRelM: 50,
          uRelM: 0,
          dropM: 30,
          dischargeM3s: 0,
        },
      ],
    });

    expect(features).toHaveLength(4);
    const f0 = features[0];
    const f2 = features[2];
    const f3 = features[3];
    if (!f0 || !f2 || !f3) throw new Error('expected converted features');
    expect(f0.ts0).toBe(Math.floor(150 / 64));
    expect(f0.s).toBeCloseTo(150 - f0.ts0 * 64, 6);
    expect(f2.kind).toBe('rimCascade');
    expect(f2.flowDirS).toBe(0);
    expect(f2.flowDirU).toBe(-1);
    expect(f3.kind).toBe('dryCascade');
    expect(f3.flowDirU).toBe(1);
  });

  it('produces synthetic presets matching 10 m, 300 m, and 5 km requirements', () => {
    const p10 = buildWaterfallPreset('cascade-10m', ring);
    const p300 = buildWaterfallPreset('cataract-300m', ring);
    const p5k = buildWaterfallPreset('rim-cascade-5km', ring);

    expect(p10.features.find((f) => f.kind === 'waterfall')?.dropM).toBe(10);
    expect(p10.features.find((f) => f.kind === 'rapids')).toBeDefined();
    expect(p300.features[0]?.dropM).toBe(300);
    const rim = p5k.features[0];
    if (!rim) throw new Error('missing rim feature');
    expect(rim.kind).toBe('rimCascade');
    expect(rim.dropM).toBe(5000);
    expect(Math.abs(rim.u - ring.widthM * 0.5)).toBeLessThan(5);
  });

  it('provides spatial rapidsBoostAt for steep reaches and waterfall plunge pools', () => {
    const p10 = buildWaterfallPreset('cascade-10m', ring);
    const boostAt = createRapidsBoostAt(p10.features, ring.circumferenceM);
    const fall = p10.features[0];
    const rapids = p10.features[1];
    if (!fall || !rapids) throw new Error('missing fall/rapids feature');
    const footS = fall.ts0 * 64 + fall.s + fall.flowDirS * fall.chuteRunM;
    const footU = fall.u + fall.flowDirU * fall.chuteRunM;
    const rapS = rapids.ts0 * 64 + rapids.s + 30;

    expect(boostAt(footS, footU)).toBeGreaterThan(0.75);
    expect(boostAt(rapS, 0)).toBeGreaterThan(0.9);
    expect(boostAt(rapS, 600)).toBe(0);
    expect(WATERFALL_RAPIDS_TUNING.foamGain).toBeGreaterThan(1);
    expect(WATERFALL_RAPIDS_TUNING.foamBrightness).toBeGreaterThan(1);
  });

  it('guards non-finite feature inputs, zero circumference, and normaliseFlowDir (#863)', () => {
    expect(Number.isFinite(waterfallWidthM(Number.NaN, 'waterfall'))).toBe(true);
    expect(
      Number.isFinite(waterfallChuteRunM(Number.NaN, Number.POSITIVE_INFINITY, 'waterfall')),
    ).toBe(true);
    expect(wrapFeaturePosition(Number.NaN, Number.POSITIVE_INFINITY, 0)).toEqual({
      ts0: 0,
      s: 0,
      u: 0,
    });
    expect(normaliseFlowDir(Number.NaN, 0)).toEqual([1, 0]);
    expect(normaliseFlowDir(0, Number.POSITIVE_INFINITY)).toEqual([1, 0]);

    const empty = networkFeaturesToWaterfalls({
      provinceId: 1,
      originS: 0,
      originU: 0,
      ringCircumferenceM: 0,
      halfWidthM: 1000,
      features: [
        {
          kind: WATERFALL_FEATURE_KIND.waterfall,
          cell: 1,
          sRelM: 10,
          uRelM: 10,
          dropM: 50,
          dischargeM3s: 20,
        },
      ],
    });
    expect(empty).toEqual([]);

    const converted = networkFeaturesToWaterfalls({
      provinceId: 2,
      originS: 0,
      originU: 0,
      ringCircumferenceM: ring.circumferenceM,
      halfWidthM: ring.widthM * 0.5,
      features: [
        {
          kind: WATERFALL_FEATURE_KIND.waterfall,
          cell: 1,
          sRelM: Number.NaN,
          uRelM: 0,
          dropM: 50,
          dischargeM3s: 20,
        },
        {
          kind: WATERFALL_FEATURE_KIND.waterfall,
          cell: 2,
          sRelM: 20,
          uRelM: 0,
          dropM: Number.NaN,
          dischargeM3s: 20,
        },
      ],
      resolveLipH: () => Number.NaN,
      resolveFlowDir: () => [Number.NaN, Number.POSITIVE_INFINITY],
    });
    expect(converted).toHaveLength(1);
    const item = converted[0];
    if (!item) throw new Error('expected sanitized feature');
    expect(Number.isFinite(item.lipH)).toBe(true);
    expect(Number.isFinite(item.dropM)).toBe(true);
    expect(item.flowDirS).toBe(1);
    expect(item.flowDirU).toBe(0);

    const zeroBoost = createRapidsBoostAt(converted, 0);
    expect(zeroBoost(10, 10)).toBe(0);
    const validBoost = createRapidsBoostAt(converted, ring.circumferenceM);
    expect(validBoost(Number.NaN, 0)).toBe(0);
    expect(validBoost(0, Number.POSITIVE_INFINITY)).toBe(0);
  });
});
