import { CIRC_QUANTUM_M, CYLINDER_CIRC_QUANTUM_M } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  cylinderDayClock,
  cylinderGeneratorFor,
  cylinderLightSourcesFor,
  cylinderSourcesFor,
} from './cylinder.ts';
import { ringSpecFromName } from './generate.ts';
import { ringKey, specFingerprint } from './key.ts';
import { cylinderPresets, presets } from './presets.ts';
import { specProblems } from './validate.ts';

describe("parametric O'Neill cylinder ringspec & presets (#2219)", () => {
  it('leaves open rings 100% unchanged and omits default ends/bands/generator/lightSources fields', () => {
    const { spec, corrected } = ringSpecFromName('amber-hollow', presets.small);
    expect(spec.ends).toBeUndefined();
    expect(spec.bands).toBeUndefined();
    expect(spec.generator).toBeUndefined();
    expect(spec.lightSources).toBeUndefined();
    expect(cylinderLightSourcesFor(spec)).toBeUndefined();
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

  it('builds valid neutral closed-cylinder presets on 4,096 m quantum and keeps legacy key aliases (#2219, #4855)', () => {
    const closed = ringSpecFromName('closed-cylinder-alpha', cylinderPresets.closedCylinder);
    expect(specProblems(closed.spec)).toEqual([]);
    expect(closed.spec.ends).toBe('caps');
    expect(closed.spec.generator).toBe('oneill-habitat-v1');
    expect(closed.spec.circumferenceM).toBe(5 * CYLINDER_CIRC_QUANTUM_M); // 20,480 m
    expect(closed.spec.radiusM).toBeCloseTo(3259.49, 1);
    expect(closed.spec.widthM).toBe(32_000);
    expect(closed.spec.rimWallHeightM).toBeCloseTo(closed.spec.radiusM, 6);

    const banded = ringSpecFromName('banded-cylinder', cylinderPresets.bandedCylinder);
    expect(specProblems(banded.spec)).toEqual([]);
    expect(banded.spec.ends).toBe('caps');
    expect(banded.spec.bands).toBe(6);
    expect(banded.spec.generator).toBe('oneill-banded-v1');
    expect(banded.spec.circumferenceM).toBe(5 * CYLINDER_CIRC_QUANTUM_M);

    const deep = ringSpecFromName('deep-cylinder-prime', cylinderPresets.deepCylinder);
    expect(specProblems(deep.spec)).toEqual([]);
    expect(deep.spec.ends).toBe('caps');
    expect(deep.spec.circumferenceM).toBe(12 * CYLINDER_CIRC_QUANTUM_M); // 49,152 m
    expect(deep.spec.radiusM).toBeCloseTo(7822.78, 1);
    expect(deep.spec.widthM).toBe(50_000);
    expect(deep.spec.gravityG).toBe(0.7);

    // Decision 0008 / #4855: legacy keys resolve cleanly to identical specs without inflating enumeration.
    expect(Object.keys(cylinderPresets)).toEqual([
      'closedCylinder',
      'bandedCylinder',
      'deepCylinder',
      'topopolis',
    ]);
    expect(cylinderPresets.islandThree).toBe(cylinderPresets.closedCylinder);
    expect(cylinderPresets.islandThreeBanded).toBe(cylinderPresets.bandedCylinder);
    expect(cylinderPresets.rama).toBe(cylinderPresets.deepCylinder);
    expect(cylinderPresets.heavensRiver).toBe(cylinderPresets.topopolis);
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

  it('gives capped links shared generator, built artificial light, and physical lightSources (#5944)', () => {
    expect(cylinderGeneratorFor(undefined)).toBe('oneill-habitat-v1');
    expect(cylinderGeneratorFor(1)).toBe('oneill-habitat-v1');
    expect(cylinderGeneratorFor(2)).toBe('oneill-banded-v1');
    expect(cylinderGeneratorFor(6)).toBe('oneill-banded-v1');

    // Bare continuous closed link: oneill-habitat-v1, artificial light, one axial lamp.
    const continuous = ringSpecFromName('glasshouse', { ends: 'caps' });
    expect(specProblems(continuous.spec)).toEqual([]);
    expect(continuous.spec.generator).toBe('oneill-habitat-v1');
    expect(continuous.spec.light.kind).toBe('artificial');
    expect(continuous.spec.lightSources).toEqual([
      {
        kind: 'axial-line',
        powerWPerM: 1_000 * 2 * Math.PI * continuous.spec.radiusM,
        ...cylinderDayClock(continuous.spec),
      },
    ]);
    expect(continuous.spec.lightSources).toEqual(cylinderLightSourcesFor(continuous.spec));
    expect(continuous.corrected).toEqual({ ends: 'caps' });
    const continuousRoundTrip = ringSpecFromName('glasshouse', continuous.corrected);
    expect(ringKey(continuousRoundTrip.spec)).toBe(ringKey(continuous.spec));
    expect(structuredClone(continuous.spec)).toEqual(continuous.spec);

    // Bare banded link: oneill-banded-v1, artificial light, sun through 6 windows.
    const banded = ringSpecFromName('glasshouse', { ends: 'caps', bands: 6 });
    expect(specProblems(banded.spec)).toEqual([]);
    expect(banded.spec.generator).toBe('oneill-banded-v1');
    expect(banded.spec.light.kind).toBe('artificial');
    expect(banded.spec.lightSources).toEqual([
      {
        kind: 'sun-through-windows',
        bands: 6,
        ...cylinderDayClock(banded.spec),
        maxTiltRad: Math.PI / 4,
      },
    ]);
    expect(banded.spec.lightSources).toEqual(
      cylinderSourcesFor(banded.spec.radiusM, cylinderDayClock(banded.spec), 6),
    );
    expect(banded.corrected).toEqual({ ends: 'caps', bands: 6 });
    const bandedRoundTrip = ringSpecFromName('glasshouse', banded.corrected);
    expect(ringKey(bandedRoundTrip.spec)).toBe(ringKey(banded.spec));

    // Presets carry matching lightSources from the same rule.
    const closedPreset = ringSpecFromName('closed-cyl', cylinderPresets.closedCylinder).spec;
    expect(closedPreset.lightSources).toEqual(cylinderLightSourcesFor(closedPreset));
    const bandedPreset = ringSpecFromName('banded-cyl', cylinderPresets.bandedCylinder).spec;
    expect(bandedPreset.lightSources).toEqual(cylinderLightSourcesFor(bandedPreset));
    const deepPreset = ringSpecFromName('deep-cyl', cylinderPresets.deepCylinder).spec;
    expect(deepPreset.lightSources).toEqual(cylinderLightSourcesFor(deepPreset));
    const topoPreset = ringSpecFromName('topo-cyl', cylinderPresets.topopolis).spec;
    expect(topoPreset.lightSources).toEqual(cylinderLightSourcesFor(topoPreset));

    // Explicit overrides win (`generator: 'ring-v1'` and `light: 'orbital'`), and round-trip cleanly.
    const explicitRingV1 = ringSpecFromName('glasshouse', {
      ends: 'caps',
      bands: 6,
      generator: 'ring-v1',
      light: 'orbital',
    });
    expect(specProblems(explicitRingV1.spec)).toEqual([]);
    expect(explicitRingV1.spec.generator).toBeUndefined();
    expect(explicitRingV1.spec.light.kind).toBe('orbital');
    expect(explicitRingV1.spec.lightSources).toEqual([
      {
        kind: 'sun-through-windows',
        bands: 6,
        ...cylinderDayClock(explicitRingV1.spec),
        maxTiltRad: Math.PI / 4,
      },
    ]);
    expect(explicitRingV1.corrected).toEqual({
      light: 'orbital',
      ends: 'caps',
      bands: 6,
      generator: 'ring-v1',
    });
    const regenerated = ringSpecFromName('glasshouse', explicitRingV1.corrected);
    expect(regenerated.corrected).toEqual(explicitRingV1.corrected);
    expect(specFingerprint(regenerated.spec)).toBe(specFingerprint(explicitRingV1.spec));
    expect(ringKey(regenerated.spec)).toBe(ringKey(explicitRingV1.spec));
    expect(structuredClone(explicitRingV1.spec)).toEqual(explicitRingV1.spec);
  });
});
