import { describe, expect, it } from 'vitest';
import {
  FAUNA_GUIDE_FLAG,
  formatFaunaGuidePillLabel,
  normalizeFaunaGuideDetail,
  summarizeScatterStatus,
} from './types.ts';

describe('ui-fauna-guide types & normalization helpers', () => {
  it('normalizes malformed payloads safely and preserves default dormant state', () => {
    const empty = normalizeFaunaGuideDetail(null);
    expect(empty.active).toBe(false);
    expect(empty.openDialog).toBeUndefined();
    expect(empty.species).toEqual([]);
    expect(empty.selectedSpeciesId).toBeNull();
    expect(formatFaunaGuidePillLabel(empty)).toBe('Fauna Guide');
    expect(summarizeScatterStatus(empty)).toBe('Herds calm');
    expect(FAUNA_GUIDE_FLAG).toBe('fauna');

    const normalized = normalizeFaunaGuideDetail({
      active: true,
      visible: true,
      ringLabel: ' Amber Reach ',
      strangeness: 2.5,
      sunPhaseLabel: ' Dusk Terminator ',
      quietObserve: true,
      species: [
        {
          id: 4,
          name: 'Spire Strider',
          lineageLabel: 'Clade III',
          bodyPlan: 'grazer',
          diet: 'herbivore',
          activityCycle: 'crepuscular',
          behavior: 'flee',
          herdCount: 2,
          creatureCount: 11,
          scattered: false,
          discovered: true,
          cruiseSpeedMps: 4.5,
        },
        {
          id: 4,
          name: 'Duplicate',
        },
        {
          id: 7,
          name: 'Thermal Kite',
          lineageLabel: 'Clade V',
          bodyPlan: 'invalid-plan',
          diet: 'invalid-diet',
          activityCycle: 'nocturnal',
          behavior: 'glide',
          herdCount: -3,
          creatureCount: 6,
          scattered: false,
          discovered: false,
        },
      ],
    });

    expect(normalized.active).toBe(true);
    expect(normalized.openDialog).toBe(true);
    expect(normalized.ringLabel).toBe('Amber Reach');
    expect(normalized.strangeness).toBe(1);
    expect(normalized.sunPhaseLabel).toBe('Dusk Terminator');
    expect(normalized.quietObserve).toBe(true);
    expect(normalized.species).toHaveLength(2);
    expect(normalized.selectedSpeciesId).toBe(4);
    expect(normalized.discoveredCount).toBe(1);
    expect(normalized.totalSpeciesCount).toBe(2);
    expect(normalized.activeHerdCount).toBe(2);
    expect(normalized.creatureCount).toBe(17);
    expect(normalized.scatterCount).toBe(1);
    expect(normalized.species[0]?.scattered).toBe(true);
    expect(normalized.species[1]?.bodyPlan).toBe('grazer');
    expect(normalized.species[1]?.diet).toBe('herbivore');
    expect(normalized.species[1]?.herdCount).toBe(0);
    expect(formatFaunaGuidePillLabel(normalized)).toBe('Fauna 1/2 · ! 1 scatter');
    expect(summarizeScatterStatus(normalized)).toBe('1 herd scatter alert');
  });
});
