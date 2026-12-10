import type { RingPos, RingSpec } from '@arcward/core';
import {
  isValidUiMarkingPigmentId,
  isValidUiMarkingStampId,
  WORLD_MARKINGS_ACTION_EVENT,
  WORLD_MARKINGS_EVENT,
  type WorldMarkingsPanelDetail,
} from '@arcward/ui';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachWorldMarkings, shouldIgnoreMarkingsHotkey } from './boot.ts';
import { createWorldMarkingStore } from './store.ts';
import {
  classifyMarkingsHabitatStrip,
  formatMarkingsDrawGuide,
  formatMarkingsGlassBayRejectMessage,
  formatMarkingsInitialDrawHint,
  hasCuratedMarkingsBiomeFlavor,
  isMarkingsCleanViewActive,
  isMarkingsOnOptionBGlassBay,
  MARKINGS_CURATED_GENERATORS,
  NO_ACTIVE_DOC,
  resolveMarkingsBiomeFlavor,
  resolveMarkingsOptionBPairCount,
  resolveMarkingsOptionBStripCount,
  resolveMarkingsSafeAbsS,
  shouldCloseMarkingsDialogOnEscape,
  shouldUndoLastMarking,
  WORLD_MARKINGS_HYGIENE_CSS,
  WORLD_MARKINGS_WAYFINDING_EVENT,
  type WorldMarkingsWayfindingSnapshot,
} from './wayfinding.ts';

function makeSpec(overrides: Partial<RingSpec> = {}): RingSpec {
  return {
    name: 'ember-mesa',
    ends: 'rim',
    bands: 1,
    circumferenceM: 12_000,
    widthM: 4_000,
    radiusM: 1_909.86,
    gravityG: 1,
    atmosphere: { density: 1, composition: 'earthlike' },
    generator: 'ring-v1',
    seed: 12345n,
    ...overrides,
  } as unknown as RingSpec;
}

class TrackedDoc extends EventTarget {
  htmlClean = false;
  bodyClean = false;
  uiClean = false;
  openDialogs: Element[] = [];
  readonly documentElement = {
    classList: {
      contains: (c: string) => c === 'aw-clean' && this.htmlClean,
    },
  };
  readonly body = {
    classList: {
      contains: (c: string) => c === 'aw-clean' && this.bodyClean,
    },
  };
  readonly activeElement = null;
  querySelector(sel: string): Element | null {
    if (sel === '.aw-ui.aw-clean' && this.uiClean) return {} as Element;
    if (sel === '.aw-clean' && (this.htmlClean || this.bodyClean || this.uiClean)) {
      return {} as Element;
    }
    if (sel === 'dialog[open]' && this.openDialogs.length > 0) return this.openDialogs[0] ?? null;
    return null;
  }
  querySelectorAll(sel: string): Element[] {
    if (sel.includes('dialog[open]')) return [...this.openDialogs];
    return [];
  }
}

class TrackedWin extends EventTarget {
  readonly counts = new Map<string, number>();
  override addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    const key = `${type}:${typeof options === 'boolean' ? options : Boolean(options?.capture)}`;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    super.addEventListener(type, listener, options);
  }
  override removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    const key = `${type}:${typeof options === 'boolean' ? options : Boolean(options?.capture)}`;
    this.counts.set(key, Math.max(0, (this.counts.get(key) ?? 0) - 1));
    super.removeEventListener(type, listener, options);
  }
}

describe('apps/web/src/world-markings/wayfinding (M4 v3)', () => {
  it('resolves curated surface & pigment flavor across all 24+ live generators, upcoming 26, and future slugs', () => {
    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(24);
    for (const g of live) {
      const flavor = resolveMarkingsBiomeFlavor(makeSpec({ generator: g.id }));
      expect(flavor.label.length).toBeGreaterThan(2);
      expect(flavor.surfaceNoun.length).toBeGreaterThan(3);
      expect(isValidUiMarkingPigmentId(flavor.recommendedPigment)).toBe(true);
      expect(isValidUiMarkingStampId(flavor.recommendedStamp)).toBe(true);
    }

    expect(
      resolveMarkingsBiomeFlavor(makeSpec({ generator: 'sea-stacks-v1' })).surfaceNoun,
    ).toContain('sea stack');
    expect(
      resolveMarkingsBiomeFlavor(makeSpec({ generator: 'limestone-cenotes-v1' }))
        .recommendedPigment,
    ).toBe('spore-ink');
    expect(resolveMarkingsBiomeFlavor(makeSpec({ generator: 'mangrove-deltas-v1' })).label).toBe(
      'Tidal Mangrove Deltas',
    );
    expect(
      resolveMarkingsBiomeFlavor(makeSpec({ generator: 'obsidian-steppes-v1' })).surfaceNoun,
    ).toContain('obsidian');
    expect(
      resolveMarkingsBiomeFlavor(makeSpec({ generator: 'bioluminescent-fjords-v1' }))
        .recommendedPigment,
    ).toBe('spore-ink');
    expect(
      resolveMarkingsBiomeFlavor(makeSpec({ generator: 'redwood-calderas-v1' })).recommendedPigment,
    ).toBe('copper-oxide');

    const future = resolveMarkingsBiomeFlavor(makeSpec({ generator: 'prismatic-caverns-v2' }));
    expect(future.label).toBe('Prismatic Caverns');
    expect(isValidUiMarkingPigmentId(future.recommendedPigment)).toBe(true);
    expect(isValidUiMarkingStampId(future.recommendedStamp)).toBe(true);
  });

  it('normalizes O’Neill Option B even (6), odd (3), and defaulted oneill-banded-v1 strips and handles huge ts0 wrap safely', () => {
    const openRing = makeSpec({ ends: 'rim', bands: 6 });
    const solidOneill = makeSpec({ ends: 'caps', bands: 1, generator: 'oneill-habitat-v1' });
    const evenSix = makeSpec({ ends: 'caps', bands: 6, circumferenceM: 12_000 });
    const oddThree = makeSpec({ ends: 'caps', bands: 3, circumferenceM: 12_000 });
    const defaulted = makeSpec({
      ends: 'caps',
      bands: undefined,
      generator: 'oneill-banded-v1',
      circumferenceM: 12_000,
    });

    expect(resolveMarkingsOptionBStripCount(openRing)).toBe(0);
    expect(resolveMarkingsOptionBPairCount(solidOneill)).toBe(0);
    expect(resolveMarkingsOptionBStripCount(evenSix)).toBe(6);
    expect(resolveMarkingsOptionBPairCount(evenSix)).toBe(3);
    expect(resolveMarkingsOptionBStripCount(oddThree)).toBe(6);
    expect(resolveMarkingsOptionBPairCount(oddThree)).toBe(3);
    expect(resolveMarkingsOptionBStripCount(defaulted)).toBe(6);
    expect(resolveMarkingsOptionBPairCount(defaulted)).toBe(3);

    // Strip width = 12_000 / 6 = 2_000 m: [0, 2000) Land 0, [2000, 4000) Glass 1
    const landPos: RingPos = { ts0: 0, s: 1_000, u: 0, h: 4 };
    const glassPos: RingPos = { ts0: 0, s: 3_000, u: 0, h: 4 };
    const wrappedGlassPos: RingPos = { ts0: 0, s: 15_000, u: 0, h: 4 };
    const hugeTs0Pos: RingPos = { ts0: 1e308, s: 3_000, u: 0, h: 4 };

    expect(isMarkingsOnOptionBGlassBay(openRing, glassPos)).toBe(false);
    expect(isMarkingsOnOptionBGlassBay(solidOneill, glassPos)).toBe(false);
    expect(isMarkingsOnOptionBGlassBay(evenSix, landPos)).toBe(false);
    expect(isMarkingsOnOptionBGlassBay(evenSix, glassPos)).toBe(true);
    expect(isMarkingsOnOptionBGlassBay(oddThree, glassPos)).toBe(true);
    expect(isMarkingsOnOptionBGlassBay(defaulted, wrappedGlassPos)).toBe(true);
    expect(classifyMarkingsHabitatStrip(defaulted, landPos).label).toBe("O'Neill 3+3 · Land Strip");
    expect(classifyMarkingsHabitatStrip(defaulted, glassPos).label).toBe(
      "O'Neill 3+3 · Glass Window",
    );
    expect(Number.isFinite(resolveMarkingsSafeAbsS(hugeTs0Pos, 12_000))).toBe(true);
    expect(formatMarkingsGlassBayRejectMessage(defaulted, glassPos)).toContain(
      "O'Neill 3+3 glass window strip",
    );
  });

  it('guards Clean View (including body.aw-clean), NO_ACTIVE_DOC Escape isolation, and zero-!important hygiene CSS', () => {
    const doc = new TrackedDoc();
    const markingsDialog = {
      classList: { contains: (c: string) => c === 'aw-markings-dialog' },
    } as unknown as Element;
    const higherDialog = {
      classList: { contains: () => false },
    } as unknown as Element;

    const keyX = {
      code: 'KeyX',
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      keyCode: 88,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      target: { tagName: 'DIV' },
    } as unknown as KeyboardEvent;
    expect(shouldIgnoreMarkingsHotkey(keyX, doc as unknown as Document)).toBe(false);

    doc.bodyClean = true;
    expect(isMarkingsCleanViewActive(doc as unknown as Document)).toBe(true);
    expect(shouldIgnoreMarkingsHotkey(keyX, doc as unknown as Document)).toBe(true);
    doc.bodyClean = false;

    const esc = {
      code: 'Escape',
      key: 'Escape',
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      keyCode: 27,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
    } as unknown as KeyboardEvent;

    doc.openDialogs = [markingsDialog];
    expect(
      shouldCloseMarkingsDialogOnEscape(esc, doc as unknown as Document, NO_ACTIVE_DOC),
    ).toBeNull();
    expect(shouldCloseMarkingsDialogOnEscape(esc, doc as unknown as Document, {})).toBeNull();
    expect(
      shouldCloseMarkingsDialogOnEscape(
        { ...esc, keyCode: 229 } as unknown as KeyboardEvent,
        doc as unknown as Document,
        doc,
      ),
    ).toBeNull();
    expect(shouldCloseMarkingsDialogOnEscape(esc, doc as unknown as Document, doc)).toBe(
      markingsDialog,
    );

    // Higher stacked dialog blocks Escape for markings dialog
    doc.openDialogs = [markingsDialog, higherDialog];
    expect(shouldCloseMarkingsDialogOnEscape(esc, doc as unknown as Document, doc)).toBeNull();

    // Hygiene stylesheet invariants
    expect(WORLD_MARKINGS_HYGIENE_CSS).not.toContain('!important');
    expect(WORLD_MARKINGS_HYGIENE_CSS).not.toContain('.aw-ui[hidden]');
    expect(WORLD_MARKINGS_HYGIENE_CSS).toContain('html.aw-clean dialog.aw-markings-dialog');
    expect(WORLD_MARKINGS_HYGIENE_CSS).toContain('body.aw-clean dialog.aw-markings-dialog');
    expect(WORLD_MARKINGS_HYGIENE_CSS).toContain('.aw-clean dialog.aw-markings-dialog');
    expect(WORLD_MARKINGS_HYGIENE_CSS).toContain(
      'body:has(.aw-ui.aw-clean) dialog.aw-markings-dialog',
    );
    expect(WORLD_MARKINGS_HYGIENE_CSS).toContain('@media (forced-colors: active)');
    expect(WORLD_MARKINGS_HYGIENE_CSS).toContain('background: ButtonFace;');
    expect(WORLD_MARKINGS_HYGIENE_CSS).toContain('color: GrayText;');
  });

  it('rejects stamping on O’Neill Option B glass bays, stamps cleanly on land strips with biome surface flavor, and detaches capture Escape on stop()', async () => {
    const doc = new TrackedDoc();
    const win = new TrackedWin();
    const spec = makeSpec({
      name: 'banded-glass-test',
      ends: 'caps',
      bands: undefined,
      generator: 'oneill-banded-v1',
      circumferenceM: 12_000,
    });
    const spawnPos: RingPos = { ts0: 0, s: 100, u: 0, h: 4 };
    // Strip 1 [2000, 4000) is glass; Strip 0 [0, 2000) is land
    let curPos: RingPos = { ts0: 0, s: 3_000, u: 0, h: 4 };
    const app = {
      spec,
      address: { ring: spec.name, overrides: {}, flags: ['world-markings'] },
      sim: { on: () => () => {} },
      readLiveView: () => ({ tick: 600, pos: curPos, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: curPos,
        look: [0, 0] as const,
        timeS: 20,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
      exitPointerLock: () => {},
    } as unknown as App;

    const panelEvents: WorldMarkingsPanelDetail[] = [];
    const wayfindingEvents: WorldMarkingsWayfindingSnapshot[] = [];
    doc.addEventListener(WORLD_MARKINGS_EVENT, (ev) => {
      panelEvents.push((ev as CustomEvent<WorldMarkingsPanelDetail>).detail);
    });
    doc.addEventListener(WORLD_MARKINGS_WAYFINDING_EVENT, (ev) => {
      wayfindingEvents.push((ev as CustomEvent<WorldMarkingsWayfindingSnapshot>).detail);
    });

    const store = createWorldMarkingStore({
      debounceMs: 0,
      getOpfsRoot: null,
      eventTarget: null,
    });
    const ctrl = attachWorldMarkings(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      store,
      initialSpawnAnchor: spawnPos,
      featureSource: { featuresNear: () => [] },
      sampleSurface: (_spec, view) => ({
        hit: true,
        pos: { ts0: view.pos.ts0, s: view.pos.s + 2, u: view.pos.u, h: view.pos.h },
        normal: [-1, 0, 0],
        tangent: [0, 1, 0],
        distM: 2,
        material: 1,
        sheltered: false,
        rejectedWater: false,
      }),
    });
    await ctrl.ready;

    // On glass bay -> context reports glass bay and stamping is rejected
    expect(ctrl.getWayfindingContext().onOptionBGlassBay).toBe(true);
    expect(ctrl.getWayfindingContext().habitatLabel).toBe("O'Neill 3+3 · Glass Window");
    doc.dispatchEvent(
      new CustomEvent(WORLD_MARKINGS_ACTION_EVENT, {
        detail: {
          type: 'stamp',
          stampId: 'glyph-plates',
          pigment: 'chalk',
          radiusM: 0.5,
          rollDeg: 0,
        },
      }),
    );
    expect(panelEvents.at(-1)?.statusMessage?.kind).toBe('error');
    expect(panelEvents.at(-1)?.statusMessage?.text).toContain('glass window strip');
    expect(panelEvents.at(-1)?.counts?.ringCount).toBe(0);

    // Move onto solid Land Strip (far from 25 m spawn anchor) -> stamping succeeds with biome surface flavor
    curPos = { ts0: 0, s: 1_000, u: 0, h: 4 };
    expect(ctrl.getWayfindingContext().onOptionBGlassBay).toBe(false);
    expect(ctrl.getWayfindingContext().habitatLabel).toBe("O'Neill 3+3 · Land Strip");
    doc.dispatchEvent(
      new CustomEvent(WORLD_MARKINGS_ACTION_EVENT, {
        detail: {
          type: 'stamp',
          stampId: 'glyph-plates',
          pigment: 'chalk',
          radiusM: 0.5,
          rollDeg: 0,
        },
      }),
    );
    expect(panelEvents.at(-1)?.statusMessage?.kind).toBe('info');
    expect(panelEvents.at(-1)?.statusMessage?.text).toContain('land-strip parapet stone');
    expect(panelEvents.at(-1)?.counts?.ringCount).toBe(1);
    expect(wayfindingEvents.at(-1)?.ringCount).toBe(1);
    expect(wayfindingEvents.at(-1)?.undoDepth).toBe(1);
    expect(wayfindingEvents.at(-1)?.drawGuideText).toContain('How to draw:');

    // Session undo removes the last stamped marking cleanly and updates undoDepth
    expect(ctrl.undoLast()).toBe(true);
    expect(panelEvents.at(-1)?.counts?.ringCount).toBe(0);
    expect(panelEvents.at(-1)?.statusMessage?.text).toContain('Undid');
    expect(wayfindingEvents.at(-1)?.undoDepth).toBe(0);
    expect(ctrl.undoLast()).toBe(false);

    // Teardown detaches bubble KeyX/Ctrl+Z and capture Escape listeners cleanly
    ctrl.stop();
    expect(win.counts.get('keydown:false') ?? 0).toBe(0);
    expect(win.counts.get('keydown:true') ?? 0).toBe(0);
    expect(wayfindingEvents.at(-1)?.active).toBe(false);
    store.dispose();
  });

  it('pins 26/26 live curated generator coverage, prototype safety, Draw guide copy, and guarded Ctrl+Z undo', () => {
    const liveIds = listWorldGenerators().map((g) => g.id);
    expect(liveIds.length).toBeGreaterThanOrEqual(26);
    expect(MARKINGS_CURATED_GENERATORS.length).toBeGreaterThanOrEqual(liveIds.length);
    for (const id of liveIds) {
      expect(hasCuratedMarkingsBiomeFlavor(id), `missing curated markings flavor for ${id}`).toBe(
        true,
      );
      const flavor = resolveMarkingsBiomeFlavor(makeSpec({ generator: id }));
      expect(isValidUiMarkingPigmentId(flavor.recommendedPigment)).toBe(true);
      expect(isValidUiMarkingStampId(flavor.recommendedStamp)).toBe(true);
    }

    // Prototype-safe lookup & deterministic 27+ fallback
    expect(hasCuratedMarkingsBiomeFlavor('toString')).toBe(false);
    expect(hasCuratedMarkingsBiomeFlavor('constructor')).toBe(false);
    const future = resolveMarkingsBiomeFlavor(makeSpec({ generator: 'crystal-spires-v1' }));
    expect(future.label).toBe('Crystal Spires');

    // Actionable first-time Draw guide & initial hint on land vs O'Neill Option B glass bay
    const landSpec = makeSpec({ generator: 'redwood-calderas-v1' });
    expect(formatMarkingsDrawGuide(landSpec, { ts0: 0, s: 100, u: 0, h: 4 })).toContain(
      'mossy caldera cliffstone',
    );
    expect(formatMarkingsInitialDrawHint(landSpec, { ts0: 0, s: 100, u: 0, h: 4 })).toContain(
      'Ready to draw',
    );

    const bandedSpec = makeSpec({ ends: 'caps', bands: undefined, generator: 'oneill-banded-v1' });
    expect(formatMarkingsDrawGuide(bandedSpec, { ts0: 0, s: 3_000, u: 0, h: 4 })).toContain(
      'glass window',
    );

    // Guarded Ctrl+Z / Cmd+Z undo checks
    const fakeDoc = {
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: () => false } },
      activeElement: null,
      querySelector: () => null,
      querySelectorAll: () => [],
    } as unknown as Document;

    expect(
      shouldUndoLastMarking(
        { code: 'KeyZ', key: 'z', ctrlKey: true } as unknown as KeyboardEvent,
        fakeDoc,
        fakeDoc,
      ),
    ).toBe(true);
    expect(
      shouldUndoLastMarking(
        { code: 'KeyZ', key: 'z', metaKey: true } as unknown as KeyboardEvent,
        fakeDoc,
        fakeDoc,
      ),
    ).toBe(true);
    expect(
      shouldUndoLastMarking(
        { code: 'KeyZ', key: 'z', ctrlKey: true, shiftKey: true } as unknown as KeyboardEvent,
        fakeDoc,
        fakeDoc,
      ),
    ).toBe(false);
    expect(
      shouldUndoLastMarking(
        { code: 'KeyZ', key: 'z', ctrlKey: true, repeat: true } as unknown as KeyboardEvent,
        fakeDoc,
        fakeDoc,
      ),
    ).toBe(false);
    expect(
      shouldUndoLastMarking(
        { code: 'KeyZ', key: 'z', ctrlKey: true, keyCode: 229 } as unknown as KeyboardEvent,
        fakeDoc,
        fakeDoc,
      ),
    ).toBe(false);
    expect(
      shouldUndoLastMarking(
        {
          code: 'KeyZ',
          key: 'z',
          ctrlKey: true,
          target: { tagName: 'INPUT' },
        } as unknown as KeyboardEvent,
        fakeDoc,
        fakeDoc,
      ),
    ).toBe(false);
    expect(
      shouldUndoLastMarking(
        { code: 'KeyZ', key: 'z', ctrlKey: true } as unknown as KeyboardEvent,
        fakeDoc,
        NO_ACTIVE_DOC,
      ),
    ).toBe(false);

    // Hygiene stylesheet checks: mobile base clamp precedes :where(body:has(...)) dialog yields
    expect(WORLD_MARKINGS_HYGIENE_CSS).not.toContain('!important');
    expect(WORLD_MARKINGS_HYGIENE_CSS).toContain('@media (max-width: 600px)');
    expect(WORLD_MARKINGS_HYGIENE_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(WORLD_MARKINGS_HYGIENE_CSS).toContain('@media (forced-colors: active)');
    expect(
      WORLD_MARKINGS_HYGIENE_CSS.indexOf('@media (max-width: 600px), (max-height: 560px)'),
    ).toBeLessThan(WORLD_MARKINGS_HYGIENE_CSS.indexOf(':where(body:has(.aw-p-audio-captions'));
    expect(WORLD_MARKINGS_HYGIENE_CSS).toContain('min-height: 44px;');
    expect(
      resolveMarkingsOptionBStripCount({
        ends: 'caps',
        bands: 999,
        generator: 'oneill-banded-v1',
      } as RingSpec),
    ).toBe(24);
  });
});
