import { describe, expect, it } from 'vitest';
import { skyPresetById } from '../sky/presets.ts';
import { cylinderCamRelPos } from '../wgsl/cylinder.ts';
import {
  cameraStateFromAbsS,
  cullWaterfallsInto,
  evaluateWaterfallVisibility,
  MAX_HERO_MIST_VOLUMES,
  type VisibleWaterfall,
  writeCylinderCamRelPos,
} from './cull.ts';
import { buildWaterfallPreset, type WaterfallFeature, wrapFeaturePosition } from './features.ts';

describe('waterfall culling, screen-size threshold, and mist tier selection', () => {
  const tuned = skyPresetById('tuned').spec;
  const small = skyPresetById('small').spec;

  it('culls out-of-frustum falls and tiny sub-pixel distant falls while keeping near falls', () => {
    const f10 = buildWaterfallPreset('cascade-10m', tuned).features[0];
    if (!f10) throw new Error('missing cascade-10m');
    const absS = f10.ts0 * 64 + f10.s;

    const camNear = cameraStateFromAbsS(
      absS - 120,
      f10.u,
      f10.lipH - 4,
      0,
      0,
      Math.PI / 3,
      16 / 9,
      1080,
      tuned.circumferenceM,
    );
    const visNear = evaluateWaterfallVisibility(
      f10,
      camNear,
      tuned.circumferenceM,
      tuned.radiusM,
      false,
    );
    if (!visNear) throw new Error('expected visNear');
    expect(visNear.projectedHeightPx).toBeGreaterThan(50);
    expect(visNear.mistMode).toBe('billboards');

    const camAway = { ...camNear, yaw: Math.PI };
    expect(
      evaluateWaterfallVisibility(f10, camAway, tuned.circumferenceM, tuned.radiusM, false),
    ).toBeNull();

    const camFar = cameraStateFromAbsS(
      absS - 15_000,
      f10.u,
      f10.lipH - 4,
      0,
      0,
      Math.PI / 3,
      16 / 9,
      1080,
      tuned.circumferenceM,
    );
    expect(
      evaluateWaterfallVisibility(f10, camFar, tuned.circumferenceM, tuned.radiusM, false),
    ).toBeNull();
  });

  it('keeps the 5 km rim cascade visible at 200 km on both laptop and hero tiers', () => {
    const rim = buildWaterfallPreset('rim-cascade-5km', small).features[0];
    if (!rim) throw new Error('missing rim-cascade-5km');
    const rimS = rim.ts0 * 64 + rim.s;
    const camU = rim.u - 200_000;
    const yaw = Math.atan2(rim.u - camU, 0);
    const cam = cameraStateFromAbsS(
      rimS,
      camU,
      1200,
      yaw,
      0.02,
      Math.PI / 3,
      16 / 9,
      1080,
      small.circumferenceM,
    );

    const laptopVis = evaluateWaterfallVisibility(
      rim,
      cam,
      small.circumferenceM,
      small.radiusM,
      false,
    );
    const heroVis = evaluateWaterfallVisibility(
      rim,
      cam,
      small.circumferenceM,
      small.radiusM,
      true,
    );
    if (!laptopVis || !heroVis) throw new Error('expected visible rim cascade at 200 km');
    expect(laptopVis.distanceM).toBeGreaterThan(195_000);
    expect(laptopVis.distanceM).toBeLessThan(205_000);
    expect(laptopVis.projectedHeightPx).toBeGreaterThan(20);
    expect(laptopVis.mistMode).toBe('billboards');
  });

  it('assigns volumetric mist to nearby large hero falls and smoothly caps at MAX_HERO_MIST_VOLUMES', () => {
    const base = buildWaterfallPreset('cataract-300m', tuned).features[0];
    if (!base) throw new Error('missing cataract-300m');
    const many: WaterfallFeature[] = [];
    for (let i = 0; i < 14; i++) {
      const p = wrapFeaturePosition(300 + i * 250, (i - 7) * 40, tuned.circumferenceM);
      many.push({ ...base, id: `cat-${i}`, ts0: p.ts0, s: p.s, u: p.u });
    }
    const cam = cameraStateFromAbsS(
      0,
      0,
      80,
      0,
      0.05,
      Math.PI / 3,
      16 / 9,
      1440,
      tuned.circumferenceM,
    );
    const pool: VisibleWaterfall[] = [];
    const out: VisibleWaterfall[] = [];
    const count = cullWaterfallsInto(
      many,
      cam,
      tuned.circumferenceM,
      tuned.radiusM,
      true,
      64,
      pool,
      out,
    );
    expect(count).toBeGreaterThan(8);

    const volCount = out.filter((v) => v.mistMode === 'volume').length;
    const bbCount = out.filter((v) => v.mistMode === 'billboards').length;
    expect(volCount).toBe(MAX_HERO_MIST_VOLUMES);
    expect(bbCount).toBeGreaterThan(0);

    for (let i = 1; i < out.length; i++) {
      const prev = out[i - 1];
      const cur = out[i];
      if (!prev || !cur) throw new Error('missing out item');
      expect(prev.distanceM).toBeGreaterThanOrEqual(cur.distanceM);
    }
  });

  it('rejects non-finite/negative dischargeM3s and zero flow vectors, and matches cylinderCamRelPos', () => {
    const base = buildWaterfallPreset('cascade-10m', tuned).features[0];
    if (!base) throw new Error('missing cascade-10m');
    const absS = base.ts0 * 64 + base.s;
    const cam = cameraStateFromAbsS(
      absS - 120,
      base.u,
      base.lipH - 4,
      0,
      0,
      Math.PI / 3,
      16 / 9,
      1080,
      tuned.circumferenceM,
    );

    for (const bad of [
      { ...base, dischargeM3s: Number.NaN },
      { ...base, dischargeM3s: Number.POSITIVE_INFINITY },
      { ...base, dischargeM3s: -5 },
      { ...base, flowDirS: 0, flowDirU: 0 },
    ]) {
      expect(
        evaluateWaterfallVisibility(bad, cam, tuned.circumferenceM, tuned.radiusM, false),
      ).toBeNull();
    }

    const out = new Float64Array(6);
    for (const ds of [-120_000, -12, 0, 500, 250_000]) {
      const ref = cylinderCamRelPos(ds, 142, 85, 12, tuned.radiusM);
      writeCylinderCamRelPos(ds, 142, 85, 12, tuned.radiusM, out, 3);
      expect(out[3]).toBeCloseTo(ref[0], 10);
      expect(out[4]).toBeCloseTo(ref[1], 10);
      expect(out[5]).toBeCloseTo(ref[2], 10);
    }
  });
});
