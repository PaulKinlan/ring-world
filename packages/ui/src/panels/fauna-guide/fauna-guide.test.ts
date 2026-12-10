import { describe, expect, it } from 'vitest';
import { FAUNA_GUIDE_CSS } from './panel.ts';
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

  it('ignores array payloads, normalizes -0 species ids, and guards NaN counters in labels', () => {
    const fromArray = normalizeFaunaGuideDetail([]);
    expect(fromArray.active).toBe(false);
    expect(fromArray.species).toEqual([]);

    const withNegZeroAndArrayItem = normalizeFaunaGuideDetail({
      active: true,
      strangeness: -0,
      species: [
        [] as unknown as never,
        {
          id: -0,
          name: 'Ring Runner',
          lineageLabel: 'Clade A',
          bodyPlan: 'grazer',
          diet: 'herbivore',
          activityCycle: 'diurnal',
          behavior: 'roam',
          herdCount: 1,
          creatureCount: 3,
          scattered: false,
          discovered: true,
          cruiseSpeedMps: -0,
        },
      ],
    });
    expect(Object.is(withNegZeroAndArrayItem.strangeness, 0)).toBe(true);
    expect(withNegZeroAndArrayItem.species).toHaveLength(1);
    expect(Object.is(withNegZeroAndArrayItem.species[0]?.id, 0)).toBe(true);

    expect(
      formatFaunaGuidePillLabel({
        ...withNegZeroAndArrayItem,
        discoveredCount: Number.NaN,
        totalSpeciesCount: Number.POSITIVE_INFINITY,
        scatterCount: Number.NaN,
      }),
    ).toBe('Fauna Guide');
    expect(summarizeScatterStatus({ ...withNegZeroAndArrayItem, scatterCount: Number.NaN })).toBe(
      'Herds calm',
    );
  });

  it('ships complete forced-colors ButtonFace/Highlight/GrayText specificity, Clean View & #3053/#3088 HUD-yield CSS', () => {
    expect(FAUNA_GUIDE_CSS).not.toContain('!important');
    expect(FAUNA_GUIDE_CSS).toContain('body.aw-clean .aw-panel.aw-p-fauna-guide');
    expect(FAUNA_GUIDE_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-fauna-guide');
    expect(FAUNA_GUIDE_CSS).toContain(
      ':where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-fguide-dialog',
    );
    expect(FAUNA_GUIDE_CSS).toContain(
      ':where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-fguide-dialog',
    );
    const fcBlock = FAUNA_GUIDE_CSS.slice(
      FAUNA_GUIDE_CSS.indexOf('@media (forced-colors: active)'),
    );
    expect(fcBlock).toContain('.aw-ui button.aw-fguide-open:hover:not(:disabled)');
    expect(fcBlock).toContain('.aw-ui button.aw-fguide-open[data-fguide-alert="true"]');
    expect(fcBlock).toContain('background: ButtonFace;');
    expect(fcBlock).toContain('color: ButtonText;');
    expect(fcBlock).toContain('button.aw-fguide-card[aria-pressed="true"]');
    expect(fcBlock).toContain('.aw-ui button.aw-fguide-action:disabled');
    expect(fcBlock).toContain('color: GrayText;');
    expect(fcBlock).toContain('button.aw-fguide-open:focus-visible');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });
});
