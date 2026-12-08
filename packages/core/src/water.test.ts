import { describe, expect, expectTypeOf, it } from 'vitest';
import { BUDGETS } from './budgets.ts';
import type { GenJob, GenResult, GenResultOf, SurveyResult } from './messages.ts';
import {
  dequantiseWaterFlow,
  quantiseWaterFlow,
  WATER_FLOW_STEP_MPS,
  WATER_KIND_IDS,
  type Water,
  type WaterKind,
  type WaterSample,
} from './water.ts';
import type { TileData } from './worldgen.ts';

describe('water kinds', () => {
  it('gives every kind its own id, with none = 0', () => {
    const ids = Object.values(WATER_KIND_IDS);
    expect(new Set(ids).size).toBe(ids.length);
    expect(WATER_KIND_IDS.none).toBe(0);
    expect(ids.every((id) => Number.isInteger(id) && id >= 0 && id <= 255)).toBe(true);
  });

  it('keeps the ids stable: saved tiles and shaders depend on them', () => {
    expect(WATER_KIND_IDS).toEqual({
      none: 0,
      sea: 1,
      lake: 2,
      river: 3,
      stream: 4,
      groundwater: 5,
    });
    expectTypeOf<keyof typeof WATER_KIND_IDS>().toEqualTypeOf<WaterKind>();
  });
});

describe('water flow quantisation', () => {
  it('uses 0.05 m/s steps', () => {
    expect(WATER_FLOW_STEP_MPS).toBe(0.05);
    expect(quantiseWaterFlow(0.05)).toBe(1);
    expect(quantiseWaterFlow(-1)).toBe(-20);
    expect(quantiseWaterFlow(0)).toBe(0);
  });

  it('round-trips through an Int8Array to within half a step', () => {
    const a = new Int8Array(1);
    for (let v = -6.35; v <= 6.35; v += 0.0173) {
      a[0] = quantiseWaterFlow(v);
      expect(Math.abs(dequantiseWaterFlow(a[0] ?? 0) - v)).toBeLessThanOrEqual(
        WATER_FLOW_STEP_MPS / 2 + 1e-9,
      );
    }
  });

  it('clamps symmetrically instead of wrapping', () => {
    const a = new Int8Array([
      quantiseWaterFlow(100),
      quantiseWaterFlow(-100),
      quantiseWaterFlow(Number.NaN),
    ]);
    expect([...a]).toEqual([127, -127, 0]);
    expect(dequantiseWaterFlow(127)).toBeCloseTo(6.35, 10);
  });
});

describe('water contracts', () => {
  it('lets a Water be asked for a sample', () => {
    const dry: WaterSample = { kind: 'none', surfaceM: 0, depthM: 0, flowS: 0, flowU: 0 };
    const water: Water = { waterAt: () => dry };
    expect(water.waterAt(0, 10, -3).depthM).toBe(0);
  });

  it('keeps old tiles valid: the water fields are optional', () => {
    expectTypeOf<TileData['waterSurface']>().toEqualTypeOf<Float32Array | undefined>();
    expectTypeOf<TileData['waterFlow']>().toEqualTypeOf<Int8Array | undefined>();
    expectTypeOf<TileData['waterKind']>().toEqualTypeOf<Uint8Array | undefined>();
  });

  it('pairs the water network job with its result', () => {
    type Job = Extract<GenJob, { kind: 'genWaterNetwork' }>;
    expectTypeOf<Job['provinceId']>().toEqualTypeOf<number>();
    expectTypeOf<GenResultOf<Job>>().toEqualTypeOf<Extract<GenResult, { kind: 'waterNetwork' }>>();
    expectTypeOf<GenResultOf<Job>['data']>().toEqualTypeOf<ArrayBuffer>();
    expectTypeOf<
      GenResultOf<Extract<GenJob, { kind: 'genTile' }>>['kind']
    >().toEqualTypeOf<'tile'>();
    expectTypeOf<
      GenResultOf<Extract<GenJob, { kind: 'genOverview' }>>['kind']
    >().toEqualTypeOf<'overview'>();
  });

  it('states the water budgets', () => {
    expect(BUDGETS).toMatchObject({ waterAtUs: 2, waterNetworkMs: 50, waterGpuMs: 0.6 });
  });

  it('lets a survey result say what water it landed on', () => {
    const hit: SurveyResult = {
      kind: 'ground',
      distanceM: 12,
      water: { kind: 'river', depthM: 1.5 },
    };
    expect(hit.water?.kind).toBe('river');
    expectTypeOf<NonNullable<SurveyResult['water']>['kind']>().toEqualTypeOf<
      Exclude<WaterKind, 'none'>
    >();
    // Dry hits carry no water field at all.
    const dry: SurveyResult = { kind: 'ground' };
    expect(dry.water).toBeUndefined();
  });
});
