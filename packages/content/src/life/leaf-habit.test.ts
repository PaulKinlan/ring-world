import { describe, expect, it } from 'vitest';
import { formatIssues, materials, plantSpecies, provinceStyles } from '../index.ts';
import { autumnColourOf, DEFAULT_AUTUMN_COLOUR, leafHabitOf } from './leaf-habit.ts';
import { loadPlantSpecies, validatePlantSpecies } from './load.ts';

const refs = { provinceStyles, materials };

const cover = (extra: Record<string, unknown>): Record<string, unknown> => ({
  id: 'test-cover',
  kind: 'groundcover',
  provinceStyles: ['redwold'],
  materials: ['grass'],
  slopeMaxDeg: 30,
  altitudeM: [0, 300],
  waterAffinity: 0.2,
  densityPerHa: 12000,
  clumping: 0.5,
  heightM: [0.2, 0.6],
  barkColour: [0.15, 0.2, 0.08],
  leafColours: [
    [0.2, 0.7, 0.1],
    [0.8, 0.2, 0.8],
  ],
  ...extra,
});

function issuesFor(data: Record<string, unknown>): string {
  const loaded = loadPlantSpecies({
    ...import.meta.glob('./plant-species/*.json', { eager: true }),
    './plant-species/test-cover.json': data,
  });
  return formatIssues(validatePlantSpecies(loaded, refs));
}

describe('leaf habit and autumn colour (design 62)', () => {
  it('accepts both habits and an autumn colour', () => {
    expect(issuesFor(cover({ leafHabit: 'deciduous', autumnColour: [0.5, 0.3, 0.1] }))).toBe('');
    expect(issuesFor(cover({ leafHabit: 'evergreen' }))).toBe('');
    expect(issuesFor(cover({}))).toBe('');
  });

  it('rejects an unknown habit and a bad colour', () => {
    expect(issuesFor(cover({ leafHabit: 'sometimes' }))).toContain('test-cover.json: /leafHabit');
    expect(issuesFor(cover({ autumnColour: [1.4, 0, 0] }))).toContain(
      'test-cover.json: /autumnColour/0: 1.4 is above the maximum 1',
    );
    expect(issuesFor(cover({ autumnColour: [0.5, 0.5] }))).toContain(
      'test-cover.json: /autumnColour',
    );
  });

  it('counts a species with no habit as evergreen and gives it a warm amber (SL3, SL5)', () => {
    expect(leafHabitOf({})).toBe('evergreen');
    expect(leafHabitOf({ leafHabit: 'deciduous' })).toBe('deciduous');
    expect(autumnColourOf({})).toBe(DEFAULT_AUTUMN_COLOUR);
    const [r, g, b] = DEFAULT_AUTUMN_COLOUR;
    expect(r).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(b);
    expect(autumnColourOf({ autumnColour: [0.1, 0.2, 0.3] })).toEqual([0.1, 0.2, 0.3]);
    expect(Object.isFrozen(DEFAULT_AUTUMN_COLOUR)).toBe(true);
  });

  it('gives every shipped species an explicit habit, and every deciduous one its own colour', () => {
    const all = plantSpecies();
    expect(all.length).toBeGreaterThan(0);
    for (const sp of all) {
      expect(sp.leafHabit, sp.id).toMatch(/^(evergreen|deciduous)$/);
      if (sp.leafHabit === 'deciduous') expect(sp.autumnColour, sp.id).toHaveLength(3);
    }
    // Both habits are present among trees and among ground cover.
    for (const kind of ['tree', 'groundcover'] as const) {
      const habits = new Set(all.filter((s) => s.kind === kind).map((s) => s.leafHabit));
      expect(habits, kind).toEqual(new Set(['evergreen', 'deciduous']));
    }
  });
});
