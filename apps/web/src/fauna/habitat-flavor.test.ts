import type { RingPos, RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { FAUNA_GUIDE_EVENT, type FaunaGuideDetail } from '@arcward/ui';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachFaunaExperience } from './boot.ts';
import { ECOLOGY_MIGRATION_EVENT } from './calls.ts';
import { shouldIgnoreFaunaGuideHotkey } from './guide.ts';
import {
  classifyFaunaHabitatStrip,
  FAUNA_GUIDE_HYGIENE_CSS,
  hasCuratedFaunaBiomeFlavor,
  isFaunaCleanViewActive,
  NO_ACTIVE_DOC,
  resolveFaunaBiomeFlavor,
  resolveFaunaHabitatContext,
  shouldCloseFaunaGuideOnEscape,
} from './habitat-flavor.ts';

function makeSpec(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
  return {
    ...base,
    ...overrides,
  } as unknown as RingSpec;
}

class TrackedTarget extends EventTarget {
  readonly counts = new Map<string, number>();
  override addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const key = `${type}:${capture}`;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    super.addEventListener(type, listener, options);
  }
  override removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const key = `${type}:${capture}`;
    this.counts.set(key, Math.max(0, (this.counts.get(key) ?? 0) - 1));
    super.removeEventListener(type, listener, options);
  }
}

describe('apps/web/src/fauna/habitat-flavor (M3/M4 Fauna v3)', () => {
  it('resolves curated non-fallback fauna habitat flavor across all 24+ live generators, bioluminescent-fjords-v1, redwood-calderas-v1, and future slugs', () => {
    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(24);
    const defaultNote = resolveFaunaBiomeFlavor(makeSpec({ generator: 'ring-v1' })).faunaNote;
    for (const g of live) {
      const flavor = resolveFaunaBiomeFlavor(makeSpec({ generator: g.id }));
      expect(flavor.label.length).toBeGreaterThan(2);
      expect(flavor.habitatNoun.length).toBeGreaterThan(4);
      expect(flavor.habitatNoun.endsWith(' habitats')).toBe(false);
      expect(flavor.faunaNote.length).toBeGreaterThan(10);
      if (g.id !== 'ring-v1') {
        expect(flavor.faunaNote).not.toBe(defaultNote);
      }
    }

    expect(
      resolveFaunaBiomeFlavor(makeSpec({ generator: 'cloud-forest-v1' })).habitatNoun,
    ).toContain('tepui');
    expect(
      resolveFaunaBiomeFlavor(makeSpec({ generator: 'bioluminescent-fjords-v1' })).habitatNoun,
    ).toContain('fjord');
    expect(
      resolveFaunaBiomeFlavor(makeSpec({ generator: 'redwood-calderas-v1' })).habitatNoun,
    ).toContain('canopies');
    expect(
      resolveFaunaBiomeFlavor(makeSpec({ generator: 'mangrove-deltas-v1' })).habitatNoun,
    ).toContain('mangrove');
    expect(
      resolveFaunaBiomeFlavor(makeSpec({ generator: 'obsidian-steppes-v1' })).habitatNoun,
    ).toContain('steppes');

    const future = resolveFaunaBiomeFlavor(makeSpec({ generator: 'crystalline-steppe-v2' }));
    expect(future.label).toBe('Crystalline Steppe');
    expect(future.habitatNoun).toContain('crystalline steppe');
  });

  it('classifies O’Neill Option B 3L+3W glass vs land strips across even (6), odd (3), and defaulted oneill-banded-v1 specs', () => {
    const openRing = makeSpec({ ends: 'rim', bands: 6, circumferenceM: 24_576 });
    const solidOneill = makeSpec({
      ends: 'caps',
      bands: 1,
      generator: 'oneill-habitat-v1',
      circumferenceM: 24_576,
    });
    const evenSix = makeSpec({
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
      circumferenceM: 24_576,
    });
    const oddThree = makeSpec({
      ends: 'caps',
      bands: 3,
      generator: 'oneill-banded-v1',
      circumferenceM: 24_576,
    });
    const defaulted = makeSpec({
      ends: 'caps',
      bands: undefined,
      generator: 'oneill-banded-v1',
      circumferenceM: 24_576,
    });

    // 24_576 / 6 = 4_096 m per strip -> Land 0: [0, 4096), Glass 1: [4096, 8192)
    const landPos: RingPos = { ts0: 0, s: 2_000, u: 0, h: 10 };
    const glassPos: RingPos = { ts0: 0, s: 6_000, u: 0, h: 10 };

    expect(classifyFaunaHabitatStrip(openRing, glassPos).kind).toBe('open-ring');
    expect(classifyFaunaHabitatStrip(solidOneill, glassPos).kind).toBe('oneill-solid');

    for (const spec of [evenSix, oddThree, defaulted]) {
      const landInfo = classifyFaunaHabitatStrip(spec, landPos);
      const glassInfo = classifyFaunaHabitatStrip(spec, glassPos);
      expect(landInfo.pairCount).toBe(3);
      expect(landInfo.onOptionBGlass).toBe(false);
      expect(landInfo.label).toBe("O'Neill 3+3 · Land Strip");
      expect(glassInfo.pairCount).toBe(3);
      expect(glassInfo.onOptionBGlass).toBe(true);
      expect(glassInfo.label).toBe("O'Neill 3+3 · Glass Window");
    }

    const ctx = resolveFaunaHabitatContext(defaulted, glassPos);
    expect(ctx.biomeGeneratorId).toBe('oneill-banded-v1');
    expect(ctx.onOptionBGlass).toBe(true);
  });

  it('guards Shift+K against body.aw-clean & keyCode 229, isolates NO_ACTIVE_DOC Escape, and enforces zero-!important hygiene CSS', () => {
    let bodyClean = false;
    const fguideDialog = {
      classList: { contains: (c: string) => c === 'aw-fguide-dialog' },
    } as unknown as Element;
    const foreignDialog = {
      classList: { contains: () => false },
    } as unknown as Element;
    let dialogs: Element[] = [];
    const doc = {
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (c: string) => c === 'aw-clean' && bodyClean } },
      activeElement: null,
      querySelector: (sel: string) => {
        if (sel.includes('aw-clean') && bodyClean) return {} as Element;
        return null;
      },
      querySelectorAll: (sel: string) => (sel.includes('dialog[open]') ? [...dialogs] : []),
    } as unknown as Document;

    const shiftK = {
      code: 'KeyK',
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 75,
      defaultPrevented: false,
      target: { tagName: 'DIV' },
    } as unknown as KeyboardEvent;

    expect(shouldIgnoreFaunaGuideHotkey(shiftK, doc)).toBe(false);
    bodyClean = true;
    expect(isFaunaCleanViewActive(doc)).toBe(true);
    expect(shouldIgnoreFaunaGuideHotkey(shiftK, doc)).toBe(true);
    bodyClean = false;
    expect(
      shouldIgnoreFaunaGuideHotkey({ ...shiftK, keyCode: 229 } as unknown as KeyboardEvent, doc),
    ).toBe(true);

    const esc = {
      code: 'Escape',
      key: 'Escape',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 27,
      defaultPrevented: false,
    } as unknown as KeyboardEvent;

    dialogs = [fguideDialog];
    expect(shouldCloseFaunaGuideOnEscape(esc, doc, NO_ACTIVE_DOC)).toBeNull();
    expect(shouldCloseFaunaGuideOnEscape(esc, doc, {})).toBeNull();
    expect(shouldCloseFaunaGuideOnEscape(esc, doc, doc)).toBe(fguideDialog);

    dialogs = [fguideDialog, foreignDialog];
    expect(shouldCloseFaunaGuideOnEscape(esc, doc, doc)).toBeNull();

    expect(FAUNA_GUIDE_HYGIENE_CSS).not.toContain('!important');
    expect(FAUNA_GUIDE_HYGIENE_CSS).not.toContain('.aw-ui[hidden]');
    expect(FAUNA_GUIDE_HYGIENE_CSS).toContain('body.aw-clean dialog.aw-fguide-dialog');
    expect(FAUNA_GUIDE_HYGIENE_CSS).toContain('overscroll-behavior: contain;');
    expect(FAUNA_GUIDE_HYGIENE_CSS).toContain('@media (forced-colors: active)');
    expect(FAUNA_GUIDE_HYGIENE_CSS).toContain('button.aw-fguide-card');
    expect(FAUNA_GUIDE_HYGIENE_CSS).toContain('background: ButtonFace;');
    expect(FAUNA_GUIDE_HYGIENE_CSS).toContain('color: GrayText;');
  });

  it('surfaces live Option B & biome flavor on attachFaunaExperience, dedupes ecology doc->win, and detaches all listeners on stop()', () => {
    const doc = new TrackedTarget() as TrackedTarget & {
      documentElement: { classList: { contains: () => boolean } };
      body: { classList: { contains: () => boolean } };
      activeElement: null;
      querySelector: () => null;
      querySelectorAll: () => [];
    };
    doc.documentElement = { classList: { contains: () => false } };
    doc.body = { classList: { contains: () => false } };
    doc.activeElement = null;
    doc.querySelector = () => null;
    doc.querySelectorAll = () => [];
    const win = new TrackedTarget();

    const spec = makeSpec({
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
      circumferenceM: 24_576,
    });
    const pos: RingPos = { ts0: 0, s: 6_000, u: 0, h: 10 };
    const app = {
      spec,
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
      readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 43_200, mode: 'walk' as const }),
      onRingChange: () => () => {},
    } as unknown as App;

    const guideEvents: FaunaGuideDetail[] = [];
    doc.addEventListener(FAUNA_GUIDE_EVENT, (ev) => {
      guideEvents.push((ev as CustomEvent<FaunaGuideDetail>).detail);
    });

    const ctrl = attachFaunaExperience(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      intervalMs: 0,
      guideStorage: null,
    });

    const snap = ctrl.snapshot;
    expect(snap?.onOptionBGlass).toBe(true);
    expect(snap?.habitatLabel).toBe("O'Neill 3+3 · Glass Window");
    expect(snap?.biomeGeneratorId).toBe('oneill-banded-v1');
    expect((snap?.biomeFaunaFlavor ?? '').length).toBeGreaterThan(10);
    expect(guideEvents.at(-1)?.species?.[0]?.habitatHint).toContain('land-strip pastures');

    // Ecology event dispatched on doc & win with same Event instance is deduplicated
    const ecoEv = new CustomEvent(ECOLOGY_MIGRATION_EVENT, {
      detail: {
        ringKey: snap?.ringKey,
        seasonKind: 'orbital',
        seasonPhaseDeg: 95,
        tempDeltaC: 4,
        wetnessScale: 1.2,
        growthScale: 1.1,
        totalProducer: 0.9,
        totalConsumer: 0.4,
        damage: 0,
      },
    });
    win.dispatchEvent(ecoEv);
    doc.dispatchEvent(ecoEv);
    expect(ctrl.seasonalMigration.active).toBe(true);

    ctrl.stop();
    expect(win.counts.get(`${ECOLOGY_MIGRATION_EVENT}:false`) ?? 0).toBe(0);
    expect(doc.counts.get(`${ECOLOGY_MIGRATION_EVENT}:false`) ?? 0).toBe(0);
    expect(win.counts.get('keydown:false') ?? 0).toBe(0);
    expect(win.counts.get('keydown:true') ?? 0).toBe(0);
  });

  it('blocks prototype-key lookup in resolveFaunaBiomeFlavor, strips control chars, and rejects array specs', () => {
    for (const key of ['toString', 'constructor', '__proto__', 'valueOf']) {
      expect(hasCuratedFaunaBiomeFlavor(key)).toBe(false);
      const flavor = resolveFaunaBiomeFlavor(makeSpec({ generator: key }));
      expect(typeof flavor).toBe('object');
      expect(flavor.id).toBe(key.toLowerCase());
      expect(flavor.faunaNote.length).toBeGreaterThan(10);
    }
    expect(hasCuratedFaunaBiomeFlavor(' \x07REDWOOD-CALDERAS-V1\x1b ')).toBe(true);
    expect(
      resolveFaunaBiomeFlavor(makeSpec({ generator: ' \x07REDWOOD-CALDERAS-V1\x1b ' })).id,
    ).toBe('redwood-calderas-v1');
    expect(resolveFaunaBiomeFlavor([] as unknown as RingSpec).id).toBe('ring-v1');
  });
});
