import { describe, expect, it } from 'vitest';
import {
  formatMaterial,
  formatSurveyDistance,
  formatSurveyKind,
  formatSurveyReadout,
} from './format.ts';

describe('survey readout formatting', () => {
  it('formats all M1 materials and falls back safely for unknown ids', () => {
    expect(formatMaterial(0)).toBe('Water');
    expect(formatMaterial(1)).toBe('Sand');
    expect(formatMaterial(2)).toBe('Grass');
    expect(formatMaterial(3)).toBe('Rock');
    expect(formatMaterial(4)).toBe('Snow');
    expect(formatMaterial(5)).toBe('Foundation');
    expect(formatMaterial(42)).toBe('Material #42');
  });

  it('formats distances with sensible units across m, km and million km', () => {
    expect(formatSurveyDistance(42.5)).toBe('42.5 m');
    expect(formatSurveyDistance(850)).toBe('850 m');
    expect(formatSurveyDistance(12_400)).toBe('12.4 km');
    expect(formatSurveyDistance(5_000_000)).toBe('5,000 km');
    expect(formatSurveyDistance(153_000_000_000)).toBe('153 million km');
    expect(formatSurveyDistance(undefined)).toBeNull();
    expect(formatSurveyDistance(-1)).toBeNull();
    expect(formatSurveyDistance(Number.NaN)).toBeNull();
  });

  it('formats ground, arch and sky survey results cleanly', () => {
    expect(formatSurveyKind('ground')).toBe('Ground');
    expect(formatSurveyKind('arch')).toBe('Arch');
    expect(formatSurveyKind('sky')).toBe('Sky');

    expect(
      formatSurveyReadout({
        kind: 'ground',
        sector: 'tavu-mirel',
        material: 2,
        distanceM: 312,
      }),
    ).toEqual({
      title: 'tavu-mirel',
      kindLabel: 'Ground',
      material: 'Grass',
      distance: '312 m',
      announcement: 'Survey (Ground): tavu-mirel, Grass, 312 m',
    });

    expect(
      formatSurveyReadout({
        kind: 'arch',
        sector: 'kela-vorn',
        material: 0,
        distanceM: 306_000_000_000,
      }),
    ).toEqual({
      title: 'kela-vorn',
      kindLabel: 'Arch',
      material: 'Water',
      distance: '306 million km',
      announcement: 'Survey (Arch): kela-vorn, Water, 306 million km',
    });

    expect(formatSurveyReadout({ kind: 'sky' })).toEqual({
      title: 'Open sky',
      kindLabel: 'Sky',
      material: null,
      distance: null,
      announcement: 'Survey: Open sky',
    });
  });
});
