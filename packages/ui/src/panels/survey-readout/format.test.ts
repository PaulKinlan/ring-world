import { featureName } from '@arcward/address';
import { describe, expect, it } from 'vitest';
import {
  formatMaterial,
  formatSurveyDistance,
  formatSurveyKind,
  formatSurveyReadout,
  MAX_SURVEY_TEXT_LEN,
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
      depth: null,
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
      depth: null,
      distance: '306 million km',
      announcement: 'Survey (Arch): kela-vorn, Water, 306 million km',
    });

    expect(formatSurveyReadout({ kind: 'sky' })).toEqual({
      title: 'Open sky',
      kindLabel: 'Sky',
      material: null,
      depth: null,
      distance: null,
      announcement: 'Survey: Open sky',
    });
  });

  it('formats water survey hits with kindLabel, Water material, depth and announcement (#375)', () => {
    for (const kind of ['stream', 'river', 'lake', 'sea'] as const) {
      expect(formatSurveyKind('ground', { kind, depthM: 2.4 })).toBe(`Water (${kind})`);
    }
    expect(
      formatSurveyReadout({
        kind: 'ground',
        sector: 'tavu-mirel',
        material: 2,
        distanceM: 12,
        water: { kind: 'river', depthM: 2.4 },
      }),
    ).toEqual({
      title: 'tavu-mirel',
      kindLabel: 'Water (river)',
      material: 'Water',
      depth: '2.4 m',
      distance: '12 m',
      announcement: 'Survey (Water (river)): tavu-mirel, Water, depth 2.4 m, 12 m',
    });
    expect(
      formatSurveyReadout({
        kind: 'ground',
        water: { kind: 'sea', depthM: -1 },
      }),
    ).toEqual({
      title: 'Water (sea)',
      kindLabel: 'Water (sea)',
      material: 'Water',
      depth: null,
      distance: null,
      announcement: 'Survey (Water (sea)): Water (sea), Water',
    });
    expect(formatSurveyReadout({ kind: 'sky', water: { kind: 'lake', depthM: 5 } }).kindLabel).toBe(
      'Sky',
    );
  });

  it('includes generated feature name, kind and new status when a notable feature is snapped', () => {
    const expected = featureName('peak', 42);
    const fresh = formatSurveyReadout({
      kind: 'ground',
      sector: 'tavu-mirel',
      material: 3,
      distanceM: 640,
      feature: { ref: { i: 1, j: -2, id: 7 }, kind: 'peak', nameSeed: 42, discovered: false },
    });
    expect(fresh.feature).toEqual({ name: expected, kindLabel: 'Peak', isNew: true });
    expect(fresh.announcement).toContain(expected);
    expect(fresh.announcement).toContain('new');

    const known = formatSurveyReadout({
      kind: 'ground',
      sector: 'tavu-mirel',
      material: 3,
      distanceM: 640,
      feature: { ref: { i: 1, j: -2, id: 7 }, kind: 'peak', nameSeed: 42, discovered: true },
    });
    expect(known.feature?.isNew).toBe(false);
    expect(known.announcement).not.toContain(', new');
  });

  it('formats artificial light spine segment hits across faulted and repaired states', () => {
    const faulted = formatSurveyReadout({
      kind: 'sky',
      distanceM: 120_000_000,
      artificial: {
        segmentIndex: 6,
        segmentNumber: 7,
        fault: 'dead',
        health: 0.12,
        conditionPct: 25,
        offAxisM: 120,
        repaired: false,
      },
    });
    expect(faulted).toEqual({
      title: 'Relay Segment 7/24',
      kindLabel: 'Light Spine',
      material: 'Dead Segment · 25% ring',
      depth: null,
      distance: '120,000 km',
      announcement: 'Survey (Light Spine): Relay Segment 7/24, Dead Segment, 25% ring, 120,000 km',
    });

    const repaired = formatSurveyReadout({
      kind: 'sky',
      distanceM: 120_000_000,
      artificial: {
        segmentIndex: 6,
        segmentNumber: 7,
        fault: 'nominal',
        health: 1,
        conditionPct: 25,
        offAxisM: 120,
        repaired: true,
      },
    });
    expect(repaired.material).toBe('Nominal (Repaired) · 25% ring');
    expect(repaired.announcement).toContain('Nominal (Repaired)');
  });

  it('guards prototype keys, non-finite ids/metrics, and control-char/oversized sector strings', () => {
    expect(formatMaterial('toString' as unknown as number)).toBe('Unknown');
    expect(formatMaterial(Number.NaN)).toBe('Unknown');
    expect(formatMaterial(Number.POSITIVE_INFINITY)).toBe('Unknown');

    const pollutedFault = formatSurveyReadout({
      kind: 'sky',
      artificial: {
        segmentIndex: 0,
        segmentNumber: Number.NaN,
        fault: 'toString' as unknown as 'nominal',
        health: 0,
        conditionPct: Number.POSITIVE_INFINITY,
        offAxisM: 0,
        repaired: false,
      },
    });
    expect(pollutedFault.title).toBe('Relay Segment ?/24');
    expect(pollutedFault.material).toBe('toString');
    expect(pollutedFault.announcement).toBe('Survey (Light Spine): Relay Segment ?/24, toString');

    const ctrlSector = formatSurveyReadout({
      kind: 'ground',
      sector: `  tavu\u0000-mirel\n\u007f${'x'.repeat(200)}  `,
      water: { kind: 'river\u0007\n' as unknown as 'river', depthM: 1.5 },
    });
    expect(ctrlSector.title.length).toBeLessThanOrEqual(MAX_SURVEY_TEXT_LEN);
    expect(
      [...ctrlSector.title].every((ch) => {
        const code = ch.charCodeAt(0);
        return code >= 0x20 && (code < 0x7f || code > 0x9f);
      }),
    ).toBe(true);
    expect(ctrlSector.kindLabel).toBe('Water (river)');
  });
});
