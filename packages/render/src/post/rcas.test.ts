import { describe, expect, it } from 'vitest';
import {
  applyRcasSample5Tap,
  clampRcasSharpness,
  karisToneFwdRgb,
  karisToneInvRgb,
  RCAS_LOBE_LIMIT,
} from './rcas.ts';
import {
  DEFAULT_POST_DIALS,
  packTonemapParams,
  REFERENCE_STAR_RGB,
  TONEMAP_PARAMS_FLOATS,
} from './tonemap.ts';

describe('fused 5-tap RCAS sharpening (#5376)', () => {
  it('is an exact identity when sharpness <= 0 or on flat patches, and bounds lobes strictly', () => {
    expect(RCAS_LOBE_LIMIT).toBe(0.1875);
    expect(clampRcasSharpness(-1)).toBe(0);
    expect(clampRcasSharpness(Number.NaN)).toBe(0);
    expect(clampRcasSharpness(2)).toBe(1);

    const center: [number, number, number] = [0.8, 0.4, 0.2];
    expect(
      applyRcasSample5Tap(
        center,
        [0.1, 0.1, 0.1],
        [0.1, 0.1, 0.1],
        [0.1, 0.1, 0.1],
        [0.1, 0.1, 0.1],
        0,
      ),
    ).toEqual(center);

    const flat = applyRcasSample5Tap(center, center, center, center, center, 1.0);
    for (let i = 0; i < 3; i++) {
      expect(flat[i]).toBeCloseTo(center[i] ?? 0, 5);
    }
  });

  it('sharpens sub-pixel edges without dark ringing around bright HDR highlights', () => {
    // Center bright edge above neighbors -> RCAS boosts center without going negative or clipping
    const center: [number, number, number] = [12.0, 12.0, 12.0];
    const neighbor: [number, number, number] = [0.4, 0.4, 0.4];
    const out = applyRcasSample5Tap(center, neighbor, neighbor, neighbor, neighbor, 0.8);
    expect(out[0]).toBeGreaterThan(center[0]);
    expect(Number.isFinite(out[0])).toBe(true);

    // Inverted dark hole surrounded by bright HDR -> stays >= 0 (no negative ring)
    const hole = applyRcasSample5Tap([0.4, 0.4, 0.4], center, center, center, center, 1.0);
    expect(hole[0]).toBeGreaterThanOrEqual(0);
    expect(hole[0]).toBeLessThanOrEqual(0.4 + 1e-6);

    // Karis forward/inverse round-trip
    const k = karisToneFwdRgb([4.5, 1.2, 0.25]);
    const inv = karisToneInvRgb(k);
    expect(inv[0]).toBeCloseTo(4.5, 4);
    expect(inv[1]).toBeCloseTo(1.2, 4);
    expect(inv[2]).toBeCloseTo(0.25, 4);
  });

  it('packs rcasSharpness cleanly into TonemapParams slot 30 (reserved.z) defaulting to 0', () => {
    const bufDefault = new Float32Array(TONEMAP_PARAMS_FLOATS);
    packTonemapParams(bufDefault, {
      dials: DEFAULT_POST_DIALS,
      whiteBalance: REFERENCE_STAR_RGB,
      grainSeed: 0,
    });
    expect(bufDefault[30]).toBe(0);

    const bufSharp = new Float32Array(TONEMAP_PARAMS_FLOATS);
    packTonemapParams(bufSharp, {
      dials: DEFAULT_POST_DIALS,
      whiteBalance: REFERENCE_STAR_RGB,
      grainSeed: 0,
      rcasSharpness: 0.75,
    });
    expect(bufSharp[30]).toBeCloseTo(0.75, 6);
  });
});
