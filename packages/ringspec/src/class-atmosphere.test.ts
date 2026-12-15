import { ringClasses, starClass } from '@arcward/content';
import { describe, expect, it } from 'vitest';
import { quantiseCircumference, spinFor } from './generate.ts';
import {
  CLASS_ATMOSPHERE_FLAG,
  presets,
  ringKey,
  ringSpecFromName,
  ringSpecFromSeed,
} from './index.ts';
import { specProblems } from './validate.ts';

describe('per-class stellar and atmospheric scattering signatures (#287)', () => {
  it('exports the canonical class-atmosphere flag and leaves default output untouched', () => {
    expect(CLASS_ATMOSPHERE_FLAG).toBe('class-atmosphere');
    for (const rc of ringClasses) {
      const a = ringSpecFromName('amber-hollow', { ringClass: rc.id });
      const b = ringSpecFromName('amber-hollow', { ringClass: rc.id }, { classAtmosphere: false });
      expect(a).toEqual(b);
    }
  });

  it('produces valid, idempotent, visually distinct signatures across all shipped presets', () => {
    const signatures = new Set<string>();
    const specs: Record<string, ReturnType<typeof ringSpecFromName>['spec']> = {};
    for (const [id, preset] of Object.entries(presets)) {
      const first = ringSpecFromName('amber-hollow', preset, { classAtmosphere: true });
      expect(specProblems(first.spec), id).toEqual([]);
      expect(Math.max(...first.spec.star.colorRGB)).toBe(1);
      expect(Math.max(...first.spec.atmosphere.tintRGB)).toBe(1);
      const again = ringSpecFromSeed(first.spec.seed, first.spec.name, first.corrected, {
        classAtmosphere: true,
      });
      expect(ringKey(again.spec)).toBe(ringKey(first.spec));
      expect(again.corrected).toEqual(first.corrected);
      specs[id] = first.spec;
      signatures.add(
        [
          first.spec.star.starClass,
          ...first.spec.star.colorRGB.map((v) => v.toFixed(3)),
          ...first.spec.atmosphere.tintRGB.map((v) => v.toFixed(3)),
        ].join(':'),
      );
    }
    expect(signatures.size).toBe(Object.keys(presets).length);
    // Orbital warms relative to crisp yellow-gold great and cool white high-altitude bishop.
    const must = (id: string) => {
      const s = specs[id];
      if (!s) throw new Error(`missing preset ${id}`);
      return s;
    };
    expect(must('orbital').star.starClass).toBe('orange');
    expect(must('great').star.starClass).toBe('yellow');
    expect(must('bishop').star.starClass).toBe('white');
    expect(must('orbital').star.colorRGB[2]).toBeLessThan(must('great').star.colorRGB[2]);
    expect(must('great').star.colorRGB[0]).toBeGreaterThan(must('bishop').star.colorRGB[0]);
    expect(must('bishop').atmosphere.haze).toBeLessThan(must('orbital').atmosphere.haze);
  });

  it('differentiates artificial luminaire light from natural orbital sunlight on small rings', () => {
    const orbital = ringSpecFromName(
      'amber-hollow',
      { ringClass: 'small', light: 'orbital' },
      { classAtmosphere: true },
    ).spec;
    const artificial = ringSpecFromName(
      'amber-hollow',
      { ringClass: 'small', light: 'artificial' },
      { classAtmosphere: true },
    ).spec;
    expect(specProblems(orbital)).toEqual([]);
    expect(specProblems(artificial)).toEqual([]);
    // Cool-cyan artificial luminaire spectrum carries stronger blue relative to red than orbital sunlight.
    expect(artificial.star.colorRGB[2] / artificial.star.colorRGB[0]).toBeGreaterThan(
      orbital.star.colorRGB[2] / orbital.star.colorRGB[0],
    );
  });

  it('honours explicit starClass overrides and starInside radius physics constraints', () => {
    const red = starClass('red');
    const explicit = ringSpecFromName(
      'amber-hollow',
      { ringClass: 'orbital', light: 'orbital', starClass: 'red' },
      { classAtmosphere: true },
    );
    expect(specProblems(explicit.spec)).toEqual([]);
    expect(explicit.spec.star.starClass).toBe('red');
    expect(explicit.spec.star.colorRGB).toEqual(red.colorRGB);

    // Extreme great-ring radius outside yellow star luminosity still selects a compatible star.
    const hugeGreat = ringSpecFromName(
      'amber-hollow',
      { ringClass: 'great', radiusM: 5.0e11 },
      { classAtmosphere: true },
    );
    expect(specProblems(hugeGreat.spec)).toEqual([]);
    expect(hugeGreat.spec.star.starClass).toBe('white');

    // Non-finite / negative helper inputs never leak NaN or Infinity.
    const qNan = quantiseCircumference(Number.NaN, [5e6, 1.5e7]);
    expect(Number.isFinite(qNan)).toBe(true);
    expect(qNan).toBeGreaterThan(0);
    expect(spinFor(-1000, 1)).toBe(0);
    expect(spinFor(Number.NaN, 1)).toBe(0);
    expect(spinFor(5e6, Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('unlocks all 5 star classes and star-coupled sky tints across v2 bare-/ procedural rings (#6609)', () => {
    const counts: Record<string, number> = {};
    const skyKeys = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const name = `procedural-ring-${i}`;
      const { spec, corrected } = ringSpecFromName(
        name,
        { ringClass: 'small' },
        { classAtmosphere: true, terrainVersion: 2 },
      );
      expect(specProblems(spec), name).toEqual([]);
      expect(Math.max(...spec.star.colorRGB)).toBe(1);
      expect(Math.max(...spec.atmosphere.tintRGB)).toBe(1);
      counts[spec.star.starClass] = (counts[spec.star.starClass] ?? 0) + 1;
      skyKeys.add(spec.atmosphere.tintRGB.map((v) => v.toFixed(2)).join(':'));

      // Exact round-trip determinism on seed + corrected overrides.
      const again = ringSpecFromSeed(spec.seed, spec.name, corrected, {
        classAtmosphere: true,
        terrainVersion: 2,
      });
      expect(ringKey(again.spec)).toBe(ringKey(spec));
      expect(again.corrected).toEqual(corrected);
    }

    for (const id of ['yellow', 'orange', 'red', 'binary', 'white']) {
      expect(counts[id] ?? 0, `expected star class ${id} across 100 v2 rings`).toBeGreaterThan(0);
    }
    expect(skyKeys.size).toBeGreaterThan(40);

    // Red-dwarf v2 rings carry warmer rose-violet sky scatter than white-star sapphire skies.
    const redRing = ringSpecFromName(
      'cinder-basin',
      { ringClass: 'small', starClass: 'red' },
      { classAtmosphere: true, terrainVersion: 2 },
    ).spec;
    const whiteRing = ringSpecFromName(
      'cinder-basin',
      { ringClass: 'small', starClass: 'white' },
      { classAtmosphere: true, terrainVersion: 2 },
    ).spec;
    expect(redRing.atmosphere.tintRGB[0]).toBeGreaterThan(whiteRing.atmosphere.tintRGB[0] * 2);
    expect(redRing.star.colorRGB).toEqual(starClass('red').colorRGB);

    // starInside luminosity constraint still holds on v2 great rings.
    const hugeGreatV2 = ringSpecFromName(
      'cinder-basin',
      { ringClass: 'great', radiusM: 5.0e11 },
      { classAtmosphere: true, terrainVersion: 2 },
    ).spec;
    expect(specProblems(hugeGreatV2)).toEqual([]);
    expect(hugeGreatV2.star.starClass).toBe('white');
  });
});
