import { timeForDayFraction } from '@arcward/light';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  createTerminatorVisualState,
  evaluateTerminatorVisualInto,
  packTerminatorVisualUniforms,
  seedToUnit,
  TERMINATOR_WEATHER_UNIFORM_FLOATS,
} from './config.ts';

describe('weather-terminator render config (#1106 PR 2/2)', () => {
  it('evaluates warm dawn mist/dew vs cool dusk gusts, zeroes at noon/midnight/vacuum, and packs finite uniforms', () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const absS = 8_000;
    const dawnT = timeForDayFraction(spec, absS, 0.25);
    const duskT = timeForDayFraction(spec, absS, 0.75);
    const noonT = timeForDayFraction(spec, absS, 0.5);

    const dawn = evaluateTerminatorVisualInto(
      spec,
      absS,
      0,
      12,
      dawnT,
      false,
      0,
      createTerminatorVisualState(),
    );
    const dusk = evaluateTerminatorVisualInto(
      spec,
      absS,
      0,
      12,
      duskT,
      false,
      0,
      createTerminatorVisualState(),
    );
    const noon = evaluateTerminatorVisualInto(
      spec,
      absS,
      0,
      12,
      noonT,
      false,
      0,
      createTerminatorVisualState(),
    );

    expect(dawn.phase).toBe('dawn');
    expect(dawn.phaseSign).toBe(1);
    expect(dawn.mistDensity).toBeGreaterThan(0.2);
    expect(dawn.dewGlint).toBeGreaterThan(0.2);
    expect(dawn.mistColorR).toBeGreaterThan(dawn.mistColorB);

    expect(dusk.phase).toBe('dusk');
    expect(dusk.phaseSign).toBe(-1);
    expect(dusk.gustLevel).toBeGreaterThan(dawn.gustLevel);
    expect(dawn.mistDensity).toBeGreaterThan(dusk.mistDensity);
    expect(dusk.mistColorB).toBeGreaterThan(dusk.mistColorR);

    expect(noon.phase).toBe('none');
    expect(noon.mistDensity).toBe(0);
    expect(noon.dewGlint).toBe(0);
    expect(noon.gustLevel).toBe(0);

    // Vacuum ring -> exact zero.
    const vac = structuredClone(spec);
    vac.atmosphere = { ...vac.atmosphere, density: 0 };
    const vacOut = evaluateTerminatorVisualInto(
      vac,
      absS,
      0,
      12,
      dawnT,
      false,
      0,
      createTerminatorVisualState(),
    );
    expect(vacOut.phase).toBe('none');
    expect(vacOut.mistDensity).toBe(0);

    // Uniform packing is strictly finite and preserves fields.
    const buf = new Float32Array(TERMINATOR_WEATHER_UNIFORM_FLOATS);
    packTerminatorVisualUniforms(buf, dawn, 12, dawnT, seedToUnit(spec.seed));
    for (let i = 0; i < buf.length; i++) {
      expect(Number.isFinite(buf[i])).toBe(true);
    }
    expect(buf[0]).toBeCloseTo(dawn.mistDensity, 5);
    expect(buf[6]).toBe(1);
  });

  it('rejects brownout flicker on degraded artificial rings and activates on repaired segments', () => {
    const base = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const spec = structuredClone(base);
    spec.light = {
      kind: 'artificial',
      artificial: { kind: 'axis-line', dayLengthS: 20_000, phase: 0, condition: 0 },
    };
    const seg0S = spec.circumferenceM * (0.5 / 24);
    const seg12S = spec.circumferenceM * (12.5 / 24);
    const dawnT = timeForDayFraction(spec, seg0S, 0.25);

    const seg0 = evaluateTerminatorVisualInto(spec, seg0S, 0, 12, dawnT, false, 1);
    const seg12 = evaluateTerminatorVisualInto(spec, seg12S, 0, 12, dawnT, false, 1);
    expect(seg0.phase).toBe('dawn');
    expect(seg0.mistDensity).toBeGreaterThan(0.2);
    expect(seg12.phase).toBe('none');
    expect(seg12.mistDensity).toBe(0);
  });
});
