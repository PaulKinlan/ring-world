import { describe, expect, it } from 'vitest';
import { FAUNA_GUIDE_CSS, mountFaunaGuidePanel } from './panel.ts';
import {
  FAUNA_GUIDE_FLAG,
  formatFaunaGuidePillLabel,
  MAX_FAUNA_SPECIES,
  MAX_FAUNA_TEXT_LEN,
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

  it('blocks prototype-inherited fields, caps species/text, strips control chars, normalizes -0 speed, ships 5th Clean View & ref-counts shared style', () => {
    const protoPayload = Object.create({
      active: true,
      ringLabel: 'Inherited Ring',
      quietObserve: true,
      species: [{ id: 1, name: 'Ghost' }],
    });
    const cleanProto = normalizeFaunaGuideDetail(protoPayload);
    expect(cleanProto.active).toBe(false);
    expect(cleanProto.ringLabel).toBe('Current Ring');
    expect(cleanProto.quietObserve).toBe(false);
    expect(cleanProto.species).toEqual([]);

    const protoLabel = Object.create({ totalSpeciesCount: 5, discoveredCount: 2, scatterCount: 3 });
    expect(formatFaunaGuidePillLabel(protoLabel)).toBe('Fauna Guide');
    expect(summarizeScatterStatus(protoLabel)).toBe('Herds calm');

    const overSpecies = Array.from({ length: MAX_FAUNA_SPECIES + 10 }, (_, i) => ({
      id: i,
      name: `Strider\u0007 ${'A'.repeat(MAX_FAUNA_TEXT_LEN + 20)}`,
      lineageLabel: `Clade\u001b ${'B'.repeat(MAX_FAUNA_TEXT_LEN + 20)}`,
      habitatHint: `Ridge\u007f ${'C'.repeat(MAX_FAUNA_TEXT_LEN + 20)}`,
      cruiseSpeedMps: -0,
    }));
    const capped = normalizeFaunaGuideDetail({
      active: true,
      ringLabel: `Amber\u0000 ${'R'.repeat(MAX_FAUNA_TEXT_LEN + 10)}`,
      sunPhaseLabel: 'Dawn\u009b',
      statusMessage: 'Quiet\u0008 mode',
      selectedSpeciesId: -0,
      species: overSpecies,
    });
    expect(capped.species).toHaveLength(MAX_FAUNA_SPECIES);
    expect(capped.species[0]?.name.length).toBe(MAX_FAUNA_TEXT_LEN);
    expect(capped.species[0]?.name).not.toContain('\u0007');
    expect(Object.is(capped.species[0]?.cruiseSpeedMps, 0)).toBe(true);
    expect(Object.is(capped.selectedSpeciesId, 0)).toBe(true);
    expect(capped.ringLabel.length).toBe(MAX_FAUNA_TEXT_LEN);
    expect(capped.sunPhaseLabel).toBe('Dawn');
    expect(capped.statusMessage).toBe('Quiet mode');

    expect(FAUNA_GUIDE_CSS).toContain('.aw-clean .aw-panel.aw-p-fauna-guide');
    expect(FAUNA_GUIDE_CSS).toContain('width: min(46rem, calc(100dvw - 2rem));');

    // Verify ref-counted style lifecycle across two mounted instances.
    const styles = new Map<string, { id: string; isConnected: boolean; remove: () => void }>();
    const makeNode = (tag: string): Record<string, unknown> => {
      const attrs = new Map<string, string>();
      const node: Record<string, unknown> = {
        tagName: tag.toUpperCase(),
        hidden: false,
        textContent: '',
        id: '',
        isConnected: true,
        open: false,
        getAttribute: (k: string) => attrs.get(k) ?? null,
        setAttribute: (k: string, v: string) => {
          attrs.set(k, v);
        },
        removeAttribute: (k: string) => {
          attrs.delete(k);
        },
        addEventListener: () => {},
        removeEventListener: () => {},
        append: () => {},
        appendChild: (child: { id?: string; isConnected?: boolean; remove?: () => void }) => {
          if (child?.id) {
            child.isConnected = true;
            child.remove = () => {
              child.isConnected = false;
              styles.delete(child.id as string);
            };
            styles.set(child.id, child as { id: string; isConnected: boolean; remove: () => void });
          }
          return child;
        },
      };
      return node;
    };
    const target = new EventTarget();
    const head = makeNode('head');
    const stubDoc = {
      head,
      documentElement: makeNode('html'),
      getElementById: (id: string) => styles.get(id) ?? null,
      createElement: (tag: string) => makeNode(tag),
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      dispatchEvent: target.dispatchEvent.bind(target),
    } as unknown as Document;

    const origDocument = globalThis.document;
    globalThis.document = stubDoc;
    try {
      const r1 = makeNode('section');
      const r2 = makeNode('section');
      r1.ownerDocument = stubDoc;
      r2.ownerDocument = stubDoc;
      const h1 = mountFaunaGuidePanel(r1 as unknown as HTMLElement, { active: true });
      const h2 = mountFaunaGuidePanel(r2 as unknown as HTMLElement, {
        active: true,
        showTrigger: false,
      });
      expect(r1.hidden).toBe(false);
      expect(r2.hidden).toBe(true);
      expect(styles.has('aw-fauna-guide-style')).toBe(true);
      h1.destroy();
      expect(styles.has('aw-fauna-guide-style')).toBe(true);
      h2.destroy();
      expect(styles.has('aw-fauna-guide-style')).toBe(false);
    } finally {
      globalThis.document = origDocument;
    }
  });
});
