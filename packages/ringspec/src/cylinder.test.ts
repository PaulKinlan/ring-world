import { CIRC_QUANTUM_M, CYLINDER_CIRC_QUANTUM_M } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { cylinderSourcesFor } from './cylinder.ts';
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

  it('gives a bare capped link the generator and light sources its strips need (design 36)', () => {
    const banded = ringSpecFromName('glasshouse', { ends: 'caps', bands: 6 }).spec;
    expect(banded.generator).toBe('oneill-banded-v1');
    expect(banded.light.kind).toBe('artificial');
    expect(banded.lightSources).toHaveLength(1);
    const sun = banded.lightSources?.[0];
    expect(sun?.kind).toBe('sun-through-windows');
    if (sun?.kind === 'sun-through-windows' && banded.light.kind === 'artificial') {
      expect(sun.bands).toBe(6);
      expect(sun.maxTiltRad).toBeCloseTo(Math.PI / 4, 12);
      // The mirror cycle is the habitat's built day, not one spin.
      expect(sun.dayLengthS).toBe(banded.light.artificial.dayLengthS);
      expect(sun.phase).toBeGreaterThanOrEqual(0);
      expect(sun.phase).toBeLessThan(1);
    }
    expect(specProblems(banded)).toEqual([]);

    const continuous = ringSpecFromName('glasshouse', { ends: 'caps' }).spec;
    expect(continuous.generator).toBe('oneill-habitat-v1');
    const lamp = continuous.lightSources?.[0];
    expect(lamp?.kind).toBe('axial-line');
    if (lamp?.kind === 'axial-line') {
      expect(lamp.powerWPerM).toBeCloseTo(1_000 * 2 * Math.PI * continuous.radiusM, 6);
    }
    expect(specProblems(continuous)).toEqual([]);
  });

  it('keeps explicit generator and light overrides on capped links', () => {
    const { spec } = ringSpecFromName('glasshouse', {
      ends: 'caps',
      bands: 6,
      generator: 'ring-v1',
      light: 'orbital',
    });
    expect(spec.generator).toBe('ring-v1');
    expect(spec.light.kind).toBe('orbital');
    // Light sources still follow the strips, on the orbital clock.
    expect(spec.lightSources?.[0]?.kind).toBe('sun-through-windows');
  });

  it('never adds light sources to open rings', () => {
    for (const p of Object.values(presets)) {
      expect(ringSpecFromName('amber-hollow', p).spec.lightSources).toBeUndefined();
    }
  });

  it('presets build the same sources as the render switcher for their strips', () => {
    for (const p of Object.values(cylinderPresets)) {
      const spec = ringSpecFromName('glasshouse', p).spec;
      const clock =
        spec.light.kind === 'artificial'
          ? {
              dayLengthS: spec.light.artificial.dayLengthS,
              phase: spec.light.artificial.phase / (2 * Math.PI),
            }
          : null;
      if (!clock) continue;
      expect(spec.lightSources).toEqual(cylinderSourcesFor(spec.radiusM, clock, spec.bands ?? 1));
    }
  });

  it('round-trips capped links through corrected overrides, explicit ring-v1 included', () => {
    const cases = [
      { ends: 'caps', bands: 6 },
      { ends: 'caps' },
      { ends: 'caps', bands: 6, generator: 'ring-v1' },
      { ends: 'caps', generator: 'ring-v1' },
    ] as const;
    for (const o of cases) {
      const first = ringSpecFromName('glasshouse', o);
      const reopened = ringSpecFromName('glasshouse', first.corrected);
      expect(reopened.spec).toEqual(first.spec);
      expect(ringKey(reopened.spec)).toBe(ringKey(first.spec));
      // Cloned as a save or worker message would, the spec still names its generator.
      const parsed = structuredClone(first.spec);
      expect(parsed.generator).toBe(first.spec.generator);
      expect(specFingerprint(parsed)).toBe(specFingerprint(first.spec));
    }
    const explicit = ringSpecFromName('glasshouse', {
      ends: 'caps',
      bands: 6,
      generator: 'ring-v1',
    });
    const implicit = ringSpecFromName('glasshouse', { ends: 'caps', bands: 6 });
    expect(explicit.spec.generator).toBe('ring-v1');
    expect(explicit.corrected.generator).toBe('ring-v1');
    expect(implicit.spec.generator).toBe('oneill-banded-v1');
    expect(ringKey(explicit.spec)).not.toBe(ringKey(implicit.spec));
  });
});
