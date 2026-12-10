import { describe, expect, it } from 'vitest';
import type { UiPreset } from '../../types.ts';
import {
  activeTourTimeId,
  adjacentTourPreset,
  detectTourView,
  formatTourPath,
  isTourInSearch,
  orderedTourPresets,
  tourStepLabel,
} from './tour.ts';

const PRESETS: readonly UiPreset[] = [
  { id: 'small', name: 'Small' },
  { id: 'bishop', name: 'Bishop' },
  { id: 'great', name: 'Great' },
  { id: 'tuned', name: 'Tuned' },
  { id: 'orbital', name: 'Orbital' },
];

describe('ring-picker guided tour helpers', () => {
  it('orders presets canonically and wraps next/prev cleanly', () => {
    expect(orderedTourPresets(PRESETS).map((p) => p.id)).toEqual([
      'great',
      'orbital',
      'tuned',
      'small',
      'bishop',
    ]);
    expect(adjacentTourPreset(PRESETS, 'great', 1)?.id).toBe('orbital');
    expect(adjacentTourPreset(PRESETS, 'bishop', 1)?.id).toBe('great');
    expect(adjacentTourPreset(PRESETS, 'great', -1)?.id).toBe('bishop');
    expect(adjacentTourPreset([], 'great', 1)).toBeNull();
  });

  it('detects ground vs arch view, step labels, and time bookmarks', () => {
    expect(detectTourView([0, 40])).toBe('arch');
    expect(detectTourView([20, -5])).toBe('ground');
    expect(detectTourView(undefined)).toBe('ground');

    expect(tourStepLabel(PRESETS, 'orbital', [0, 40])).toBe('2/5 · Orbital · Arch');
    expect(tourStepLabel(PRESETS, 'great', [20, -5])).toBe('1/5 · Great · Ground');

    expect(activeTourTimeId(0.4)).toBe('morning');
    expect(activeTourTimeId(0.5)).toBe('noon');
    expect(activeTourTimeId(0.72)).toBe('dusk');
    expect(activeTourTimeId(0.0)).toBe('night');
    expect(activeTourTimeId(0.99)).toBe('night');
    expect(activeTourTimeId(0.25)).toBeNull();
    expect(activeTourTimeId(Number.NaN)).toBeNull();
    expect(activeTourTimeId(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('parses ?tour=1 search param and formats tour navigation URLs', () => {
    expect(isTourInSearch('?class=great&tour=1')).toBe(true);
    expect(isTourInSearch('?class=great')).toBe(false);
    expect(isTourInSearch(null as unknown as string)).toBe(false);
    expect(orderedTourPresets(null as unknown as readonly UiPreset[])).toEqual([]);
    expect(
      orderedTourPresets([null as unknown as UiPreset, { id: 'great', name: 'Great' }]).map(
        (p) => p.id,
      ),
    ).toEqual(['great']);
    expect(adjacentTourPreset(null as unknown as readonly UiPreset[], 'great', 1)).toBeNull();
    expect(
      formatTourPath({
        ring: 'amber-hollow',
        overrides: { ringClass: 'orbital' },
        look: [0, 40],
        t: 0.4,
        flags: [],
      }),
    ).toBe('/r/amber-hollow?t=0.4&look=0,40&class=orbital&tour=1');
  });

  it('guards multi-step negative/NaN deltas, non-array look, nullish ringClass, and /w/ shared-world tour URLs', () => {
    expect(adjacentTourPreset(PRESETS, 'great', -7 as unknown as -1)?.id).toBe('small');
    expect(adjacentTourPreset(PRESETS, 'great', Number.NaN as unknown as 1)?.id).toBe('orbital');
    expect(detectTourView('40' as unknown as [number, number])).toBe('ground');
    expect(detectTourView([0, Number.POSITIVE_INFINITY])).toBe('ground');
    expect(tourStepLabel(PRESETS, null as unknown as string, [0, 40])).toBe(' · Arch');
    expect(
      formatTourPath({
        ring: 'amber-hollow',
        shared: true,
        gen: 'oneill-banded-v1',
        overrides: { ringClass: 'orbital', ends: 'caps', bands: 6 },
        look: [0, 40],
        t: 0.5,
        flags: ['hud'],
      }),
    ).toBe(
      '/w/amber-hollow?t=0.5&look=0,40&gen=oneill-banded-v1&class=orbital&ends=caps&bands=6&flags=hud&tour=1',
    );

    // Rejects prototype-inherited & array presets, oversized search strings, and malformed addresses.
    const inheritedPreset = Object.create({ id: 'great', name: 'Great' }) as UiPreset;
    const arrayPreset = Object.assign([], { id: 'small', name: 'Small' }) as unknown as UiPreset;
    expect(orderedTourPresets([inheritedPreset, arrayPreset])).toEqual([]);
    expect(isTourInSearch(`?${'a=1&'.repeat(1200)}tour=1`)).toBe(false);
    expect(formatTourPath(null as never)).toBe('/r/?tour=1');
    expect(formatTourPath([] as never)).toBe('/r/?tour=1');
  });
});
