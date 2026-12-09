import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from './context/ring-context.ts';
import { createSeasonForcing, deriveSeasonCycle, evalSeasonForcing } from './ecology/season.ts';
import { growTree } from './life/shapes/grow.ts';
import { decodeVolumeChunk, encodeVolumeChunk } from './volume/codec.ts';
import { VOLUME_CHUNK_CELL_COUNT } from './volume/types.ts';
import { sampleWeatherBand, weatherInto } from './weather/field.ts';
import { createWeatherSample } from './weather/types.ts';

function sampleSpec() {
  return ringSpecFromName('amber-reach', presets.small).spec;
}

describe('worldgen remaining runtime guards', () => {
  it('validates spec/cycle/out and normalizes -0 stepIndex in ecology/season.ts', () => {
    expect(() => deriveSeasonCycle(null as never)).toThrow(RangeError);

    const spec = sampleSpec();
    const specNoLight = { ...spec, light: null as never };
    expect(() => deriveSeasonCycle(specNoLight)).toThrow(RangeError);

    // Partial lighting sub-objects should fall back cleanly without TypeError.
    const partialLightSpec = {
      ...spec,
      light: {
        ...spec.light,
        orbit: undefined as never,
        plates: undefined as never,
        artificial: undefined as never,
      },
    };
    const cycle = deriveSeasonCycle(partialLightSpec);
    expect(Number.isFinite(cycle.periodGameS)).toBe(true);
    expect(cycle.periodGameS).toBeGreaterThan(0);
    expect(Number.isFinite(cycle.tempAmplitudeC)).toBe(true);

    const out = createSeasonForcing();
    expect(() => evalSeasonForcing(null as never, 0, 10, out)).toThrow(RangeError);
    expect(() => evalSeasonForcing(cycle, 0, 10, null as never)).toThrow(RangeError);

    evalSeasonForcing(cycle, -0, 10, out);
    expect(Object.is(out.stepIndex, 0)).toBe(true);

    evalSeasonForcing(cycle, Number.NaN, Number.POSITIVE_INFINITY, out);
    expect(Object.is(out.stepIndex, 0)).toBe(true);
    expect(Number.isFinite(out.phaseQ16)).toBe(true);
    expect(Number.isFinite(out.tempDeltaC)).toBe(true);
    expect(Number.isFinite(out.growthScaleQ16)).toBe(true);
  });

  it('guards malformed RingContext, gravityG, atmosphere, and buffers in weather/field.ts', () => {
    const out = createWeatherSample();
    expect(() => weatherInto(null as never, { s: 0, ts0: 0, u: 0, h: 0 }, 0, out)).toThrow(
      RangeError,
    );

    const baseCtx = ringContext(sampleSpec());
    const badGravityCtx = {
      ...baseCtx,
      spec: {
        ...baseCtx.spec,
        gravityG: Number.NaN,
        atmosphere: null as never,
      },
    };
    const safeOut = weatherInto(badGravityCtx, { s: 0, ts0: 0, u: 0, h: 0 }, 12, out);
    expect(Number.isFinite(safeOut.cloudCover)).toBe(true);
    expect(Number.isFinite(safeOut.precipRate)).toBe(true);
    expect(Number.isFinite(safeOut.tempC)).toBe(true);

    // Nullish pos, out, and light hints must not throw.
    const fallbackOut = weatherInto(baseCtx, null as never, 1e308, null as never, null as never);
    expect(Number.isFinite(fallbackOut.cloudCover)).toBe(true);
    expect(Number.isFinite(fallbackOut.windS_mps)).toBe(true);

    const validBuf = new Uint8Array(16);
    expect(() => sampleWeatherBand(baseCtx, 4, 4, 0, null as never, validBuf)).toThrow(RangeError);
    expect(() => sampleWeatherBand(baseCtx, 4, 4, 0, validBuf, [] as never)).toThrow(RangeError);
    expect(() => sampleWeatherBand(baseCtx, 4, 4, 0, new Uint8Array(8), validBuf)).toThrow(
      RangeError,
    );
  });

  it('validates growTree inputs in life/shapes/grow.ts', () => {
    expect(() => growTree(null as never, 0, 1n, 0)).toThrow(RangeError);
    expect(() => growTree({ kind: 'tree', heightM: [5, 10] } as never, 0, 123 as never, 0)).toThrow(
      RangeError,
    );
    expect(() => growTree({ kind: 'tree', heightM: null } as never, 0, 1n, 0)).toThrow(RangeError);
    expect(() => growTree({ kind: 'tree', heightM: [5] } as never, 0, 1n, 0)).toThrow(RangeError);
  });

  it('normalizes -0 chunk cs coordinate in volume/codec.ts', () => {
    const sdf = new Int8Array(VOLUME_CHUNK_CELL_COUNT);
    const material = new Uint8Array(VOLUME_CHUNK_CELL_COUNT);
    const encoded = encodeVolumeChunk(-0, 1, -2, sdf, material);
    const decoded = decodeVolumeChunk(encoded);
    expect(Object.is(decoded.cs, 0)).toBe(true);
    expect(decoded.cu).toBe(1);
    expect(decoded.ch).toBe(-2);
  });
});
