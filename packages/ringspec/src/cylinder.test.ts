import { CIRC_QUANTUM_M, CYLINDER_CIRC_QUANTUM_M } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { ringSpecFromName } from './generate.ts';
import { ringKey, specFingerprint } from './key.ts';
import { cylinderPresets, presets } from './presets.ts';
import { specProblems } from './validate.ts';

describe("parametric O'Neill cylinder ringspec & presets (#2219)", () => {
  it('leaves open rings 100% unchanged and omits default ends/bands/generator fields', () => {
    const { spec, corrected } = ringSpecFromName('amber-hollow', presets.small);
    expect(spec.ends).toBeUndefined();
    expect(spec.bands).toBeUndefined();
    expect(spec.generator).toBeUndefined();
    expect(corrected.ends).toBeUndefined();
    expect(spec.circumferenceM % CIRC_QUANTUM_M).toBe(0);
    expect(specProblems(spec)).toEqual([]);

    // Explicit default overrides produce the exact same spec fingerprint & ringKey as omitted.
    const explicit = ringSpecFromName('amber-hollow', {
      ...presets.small,
      ends: 'rim',
      bands: 1,
      generator: 'ring-v1',
    });
    expect(specFingerprint(explicit.spec)).toBe(specFingerprint(spec));
    expect(ringKey(explicit.spec)).toBe(ringKey(spec));
  });

  it('builds valid Island Three and Rama closed-cylinder presets on 4,096 m quantum', () => {
    const island = ringSpecFromName('island-three-alpha', cylinderPresets.islandThree);
    expect(specProblems(island.spec)).toEqual([]);
    expect(island.spec.ends).toBe('caps');
    expect(island.spec.generator).toBe('oneill-habitat-v1');
    expect(island.spec.circumferenceM).toBe(5 * CYLINDER_CIRC_QUANTUM_M); // 20,480 m
    expect(island.spec.radiusM).toBeCloseTo(3259.49, 1);
    expect(island.spec.widthM).toBe(32_000);
    expect(island.spec.rimWallHeightM).toBeCloseTo(island.spec.radiusM, 6);

    const banded = ringSpecFromName('island-three-banded', cylinderPresets.islandThreeBanded);
    expect(specProblems(banded.spec)).toEqual([]);
    expect(banded.spec.ends).toBe('caps');
    expect(banded.spec.bands).toBe(6);
    expect(banded.spec.generator).toBe('oneill-banded-v1');
    expect(banded.spec.circumferenceM).toBe(5 * CYLINDER_CIRC_QUANTUM_M);

    const rama = ringSpecFromName('rama-prime', cylinderPresets.rama);
    expect(specProblems(rama.spec)).toEqual([]);
    expect(rama.spec.ends).toBe('caps');
    expect(rama.spec.circumferenceM).toBe(12 * CYLINDER_CIRC_QUANTUM_M); // 49,152 m
    expect(rama.spec.radiusM).toBeCloseTo(7822.78, 1);
    expect(rama.spec.widthM).toBe(50_000);
    expect(rama.spec.gravityG).toBe(0.7);
  });

  it('idempotently round-trips corrected overrides and normalises bands / starInside classes', () => {
    const first = ringSpecFromName('cyl-test', {
      ringClass: 'great', // starInside: automatically swaps to non-starInside class for caps
      ends: 'caps',
      bands: 5, // odd -> rounds up to 6 (3 land + 3 window 60-degree strips per ring-spec.ts)
      radiusM: 4_000,
      widthM: 32_000,
      generator: 'oneill-banded-v1',
    });
    expect(specProblems(first.spec)).toEqual([]);
    expect(first.spec.ends).toBe('caps');
    expect(first.spec.bands).toBe(6);
    expect(first.spec.generator).toBe('oneill-banded-v1');
    expect(first.spec.circumferenceM % CYLINDER_CIRC_QUANTUM_M).toBe(0);

    const second = ringSpecFromName('cyl-test', first.corrected);
    expect(second.corrected).toEqual(first.corrected);
    expect(specFingerprint(second.spec)).toBe(specFingerprint(first.spec));

    // Mixed-case / whitespace generator overrides normalize cleanly to lowercase matching @arcward/address.
    const upper = ringSpecFromName('cyl-case', {
      ends: 'caps',
      bands: 6,
      generator: '  ONEILL-BANDED-V1  ',
    });
    expect(upper.spec.generator).toBe('oneill-banded-v1');
    expect(upper.corrected.generator).toBe('oneill-banded-v1');

    const upperDefault = ringSpecFromName('amber-hollow', {
      ...presets.small,
      generator: '  RING-V1 ',
    });
    expect(upperDefault.spec.generator).toBeUndefined();
    expect(upperDefault.corrected.generator).toBe('ring-v1');
  });
});
