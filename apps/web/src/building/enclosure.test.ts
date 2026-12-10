import type { RingPos, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { computeBuildingAcoustics, computeBuildingPartPan } from './audio.ts';
import {
  attachBuildingBridge,
  BUILDING_BIOME_HINTS,
  BUILDING_HINT_GENERATORS,
  BUILDING_HOWTO_HINT,
  BUILDING_V3_CSS,
  BUILDING_V3_STYLE_ID,
  classifyBuildingOptionBStrip,
  hasCuratedBuildingBiomeHint,
  resolveBuildingBiomeMaterialHint,
  resolveBuildingPanelKeyAction,
  shouldCloseBuildingOnEscape,
  shouldIgnoreBuildingHotkey,
} from './boot.ts';
import {
  BUILDING_ENCLOSURE_EVENT,
  type BuildingEnclosureDetail,
  evaluateBuildingEnclosure,
  isBuildingPosOnOptionBWindow,
  resolveBuildingOptionBPairCount,
  resolveBuildingOptionBStripCount,
  validateBuildingPlacement,
  wrapBuildingAbsS,
} from './enclosure.ts';
import {
  type BuildingStore,
  createBrowserBuildingStore,
  MAX_BUILDING_SAVE_BYTES,
  sanitizeBuildingRecord,
} from './store.ts';
import { BUILDING_ACTION_EVENT, type BuildingHudDetail } from './types.ts';

class MockDoc extends EventTarget {
  readonly documentElement = { classList: { contains: () => false } };
  body: { classList: { contains: (cls: string) => boolean } } = {
    classList: { contains: () => false },
  };
  activeElement: unknown = null;
  querySelector(): null {
    return null;
  }
}

function makeMemoryStore(): BuildingStore {
  const data = new Map<string, ReturnType<BuildingStore['load']>>();
  return {
    load(key) {
      return data.get(key) ?? { version: 1, ringKey: key, parts: [] };
    },
    save(rec) {
      data.set(rec.ringKey, { ...rec, parts: [...rec.parts] });
    },
  };
}

describe('apps/web/src/building/enclosure (M5 Modular Shelter v2)', () => {
  it('normalizes Option B even (6) and odd (3) strips and refuses placement on glass windows & seams', () => {
    const base = ringSpecFromName('amber-reach').spec;
    const bandedEven = {
      ...base,
      ends: 'caps' as const,
      bands: 6,
      circumferenceM: 12_000,
    } as unknown as RingSpec;
    const bandedOdd = { ...bandedEven, bands: 3 } as unknown as RingSpec;
    const openRing = { ...base, ends: 'rim' as const, bands: 1 } as unknown as RingSpec;

    expect(resolveBuildingOptionBStripCount(bandedEven)).toBe(6);
    expect(resolveBuildingOptionBStripCount(bandedOdd)).toBe(6);
    expect(resolveBuildingOptionBStripCount(openRing)).toBe(0);

    // Strip 0 (Land 1): [0, 2000), Strip 1 (Glass 1): [2000, 4000)
    expect(isBuildingPosOnOptionBWindow(bandedEven, { ts0: 0, s: 1_000, u: 0, h: 10 })).toBe(false);
    expect(isBuildingPosOnOptionBWindow(bandedEven, { ts0: 0, s: 3_000, u: 0, h: -8 })).toBe(true);
    expect(isBuildingPosOnOptionBWindow(bandedOdd, { ts0: 0, s: 3_000, u: 0, h: -8 })).toBe(true);
    // Seam edge guard (within 1.5% of 2000 m strip width = 30 m)
    expect(isBuildingPosOnOptionBWindow(bandedEven, { ts0: 0, s: 1_990, u: 0, h: 10 })).toBe(true);
    expect(isBuildingPosOnOptionBWindow(openRing, { ts0: 0, s: 3_000, u: 0, h: 10 })).toBe(false);

    const bad = validateBuildingPlacement(bandedEven, { ts0: 0, s: 3_000, u: 0, h: -8 }, 0, 256);
    expect(bad.valid).toBe(false);
    expect(bad.onOptionBWindow).toBe(true);
    expect(bad.reason).toContain('glass window strip');
  });

  it('emits live BUILDING_ENCLOSURE_EVENT (0 -> 1 enclosure, material, hearthWarmth) & enforces Option B glass guard in attachBuildingBridge', () => {
    const doc = new MockDoc();
    const spec = {
      ...ringSpecFromName('amber-reach').spec,
      ends: 'caps' as const,
      bands: 6,
      circumferenceM: 12_000,
    } as unknown as RingSpec;

    let pos = { ts0: 0, s: 3_000, u: 0, h: -8 };
    const app = {
      spec,
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
      readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 0, mode: 'walk' as const }),
      onRingChange: () => () => {},
    } as unknown as App;

    const hudEvents: BuildingHudDetail[] = [];
    const encEvents: BuildingEnclosureDetail[] = [];
    doc.addEventListener('arcward:building', (ev) => {
      hudEvents.push((ev as CustomEvent<BuildingHudDetail>).detail);
    });
    doc.addEventListener(BUILDING_ENCLOSURE_EVENT, (ev) => {
      encEvents.push((ev as CustomEvent<BuildingEnclosureDetail>).detail);
    });

    const ctrl = attachBuildingBridge(app, {
      doc: doc as unknown as Document,
      win: doc as unknown as Window,
      store: makeMemoryStore(),
      enableAudio: false,
      storage: null,
    });

    // Refuses building over glass window strip with clear statusMessage
    expect(ctrl.placePartAt('stone-wall', pos, 0)).toBe(false);
    expect(hudEvents.at(-1)?.statusMessage).toContain('glass window strip');
    expect(ctrl.getEnclosure().onOptionBWindow).toBe(true);
    expect(ctrl.getEnclosure().enclosure).toBe(0);

    // Move onto Land Strip 1 and assemble an enclosed shelter with hearth beacon
    pos = { ts0: 0, s: 1_000, u: 0, h: 10 };
    expect(ctrl.placePartAt('stone-wall', { ts0: 0, s: 998, u: 0, h: 10 }, 0)).toBe(true);
    expect(ctrl.placePartAt('stone-wall', { ts0: 0, s: 1_002, u: 0, h: 10 }, 90)).toBe(true);
    expect(ctrl.placePartAt('stone-wall', { ts0: 0, s: 1_000, u: 2, h: 10 }, 180)).toBe(true);
    const partial = ctrl.getEnclosure();
    expect(partial.enclosure).toBeGreaterThan(0.3);
    expect(partial.sheltered).toBe(false);

    expect(ctrl.placePartAt('roof-slate', { ts0: 0, s: 1_000, u: 0, h: 13 }, 0)).toBe(true);
    expect(ctrl.placePartAt('shelter-beacon', { ts0: 0, s: 1_000, u: 0, h: 10 }, 0)).toBe(true);

    const full = ctrl.getEnclosure();
    expect(full.sheltered).toBe(true);
    expect(full.enclosure).toBeGreaterThanOrEqual(0.85);
    expect(full.hasBeacon).toBe(true);
    expect(full.hearthWarmth).toBeGreaterThanOrEqual(0.9);
    expect(full.material).toBe('stone');
    expect(encEvents.at(-1)?.sheltered).toBe(true);

    // Capture-phase Escape guards
    expect(
      shouldCloseBuildingOnEscape(
        { code: 'Escape', isComposing: true } as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(false);
    expect(
      shouldCloseBuildingOnEscape(
        { code: 'Escape', ctrlKey: true } as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(false);
    expect(
      shouldCloseBuildingOnEscape({ code: 'Escape' } as KeyboardEvent, doc as unknown as Document),
    ).toBe(true);

    // Clean stop emits inactive enclosure: 0
    ctrl.stop();
    expect(encEvents.at(-1)?.active).toBe(false);
    expect(encEvents.at(-1)?.enclosure).toBe(0);
  });

  it('guards capture-phase Escape against editable inputs, body.aw-clean, IME & modifiers', () => {
    const doc = new MockDoc();
    const esc = (overrides: Record<string, unknown> = {}) =>
      ({
        key: 'Escape',
        code: 'Escape',
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        keyCode: 27,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        target: null,
        ...overrides,
      }) as unknown as KeyboardEvent;

    expect(shouldCloseBuildingOnEscape(esc(), doc as unknown as Document)).toBe(true);
    expect(
      shouldCloseBuildingOnEscape(
        esc({ target: { tagName: 'INPUT' } }),
        doc as unknown as Document,
      ),
    ).toBe(false);
    expect(
      shouldCloseBuildingOnEscape(
        esc({
          target: {
            tagName: 'DIV',
            getAttribute: (name: string) => (name === 'role' ? 'searchbox' : null),
          },
        }),
        doc as unknown as Document,
      ),
    ).toBe(false);
    expect(
      shouldCloseBuildingOnEscape(esc({ isComposing: true }), doc as unknown as Document),
    ).toBe(false);
    expect(shouldCloseBuildingOnEscape(esc({ shiftKey: true }), doc as unknown as Document)).toBe(
      false,
    );

    doc.body = { classList: { contains: (cls: string) => cls === 'aw-clean' } };
    expect(shouldCloseBuildingOnEscape(esc(), doc as unknown as Document)).toBe(false);
  });

  it('meets < 0.05 ms real CPU budget for evaluateBuildingEnclosure via measureBudget', async () => {
    const spec = ringSpecFromName('amber-reach').spec;
    const parts = Array.from({ length: 32 }, (_, i) => ({
      id: i + 1,
      kind: i % 4 === 0 ? ('roof-slate' as const) : ('stone-wall' as const),
      kindId: 1,
      pos: { ts0: 0, s: 100 + (i % 6) * 2, u: Math.floor(i / 6) * 2, h: 10 },
      yawRad: 0,
      scaleX: 1,
      scaleY: 1,
      scaleZ: 1,
      enclosed: true,
      patina: 0,
      seed: i + 1,
      createdTick: 0,
    }));
    const shelter = {
      sheltered: true,
      shelterCenter: { ts0: 0, s: 104, u: 4, h: 10 },
      radiusM: 8,
      wallCount: 24,
      roofCount: 8,
    };
    const pos = { ts0: 0, s: 104, u: 4, h: 10 };
    const result = await measureBudget(
      () => {
        for (let i = 0; i < 40; i++) {
          evaluateBuildingEnclosure(parts, shelter, spec, 'amber-reach', pos, true);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = result.normalisedMs / 40;
    console.info(
      `[web-building] evaluateBuildingEnclosure(32): ${perCallMs.toFixed(4)} ms/call (raw=${(result.ms / 40).toFixed(4)} ms, factor=${result.runnerFactor.toFixed(2)})`,
    );
    // Real budget < 0.05 ms/call; Rule-9 CI assertion cap at 10x (0.50 ms).
    expect(perCallMs).toBeLessThan(0.5);
  });

  it('normalizes defaulted oneill-banded-v1 (omitted bands), multi-tile absS(pos), and classifies Land Strips vs Glass Bays (#5185)', () => {
    const base = ringSpecFromName('island-three').spec;
    const { bands: _omit, ...withoutBands } = base;
    const oneillDefaulted: RingSpec = {
      ...withoutBands,
      ends: 'caps',
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: 'oneill-banded-v1',
    };
    const oneillOptionA: RingSpec = {
      ...withoutBands,
      ends: 'caps',
      bands: 1,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: 'oneill-habitat-v1',
    };

    expect(resolveBuildingOptionBStripCount(oneillDefaulted)).toBe(6);
    expect(resolveBuildingOptionBPairCount(oneillDefaulted)).toBe(3);
    expect(resolveBuildingOptionBStripCount(oneillOptionA)).toBe(0);
    expect(resolveBuildingOptionBPairCount(oneillOptionA)).toBe(0);

    // Multi-tile ts0 > 100 glass bay position on pair #2
    const glassAbsS = oneillDefaulted.circumferenceM * (1.72 / 3);
    const glassPos: RingPos = {
      ts0: Math.floor(glassAbsS / 64),
      s: glassAbsS % 64,
      u: 120,
      h: -8,
    };
    expect(glassPos.ts0).toBeGreaterThan(100);
    expect(isBuildingPosOnOptionBWindow(oneillDefaulted, glassPos)).toBe(true);
    const blocked = validateBuildingPlacement(oneillDefaulted, glassPos, 0, 256);
    expect(blocked.valid).toBe(false);
    expect(blocked.onOptionBWindow).toBe(true);

    const glassInfo = classifyBuildingOptionBStrip(oneillDefaulted, glassPos);
    expect(glassInfo.optionBPairs).toBe(3);
    expect(glassInfo.onOptionBWindow).toBe(true);
    expect(glassInfo.anchorLabel).toContain('Glass Bay Protected (3L+3W)');

    // Multi-tile safe Land Strip #2 center
    const landAbsS = oneillDefaulted.circumferenceM * (1.25 / 3);
    const landPos: RingPos = {
      ts0: Math.floor(landAbsS / 64),
      s: landAbsS % 64,
      u: 120,
      h: 12,
    };
    expect(isBuildingPosOnOptionBWindow(oneillDefaulted, landPos)).toBe(false);
    const landInfo = classifyBuildingOptionBStrip(oneillDefaulted, landPos);
    expect(landInfo.onOptionBWindow).toBe(false);
    expect(landInfo.landStripIndex).toBe(2);
    expect(landInfo.anchorLabel).toContain('Land Strip 2/3 Anchored');

    // Option A cylinder is never blocked
    expect(isBuildingPosOnOptionBWindow(oneillOptionA, glassPos)).toBe(false);
    expect(classifyBuildingOptionBStrip(oneillOptionA, glassPos).anchorLabel).toContain('Option A');
  });

  it('provides curated 26/26 architectural biome palettes, prototype safety, omitted-generator O’Neill inference & 27+ fallback (#5185, #5486)', () => {
    const live = listWorldGenerators();
    expect(live.length).toBe(26);
    expect(BUILDING_HINT_GENERATORS.length).toBe(26);

    for (const gen of live) {
      expect(hasCuratedBuildingBiomeHint(gen.id)).toBe(true);
      const hint = resolveBuildingBiomeMaterialHint({ generator: gen.id });
      expect(hint.generator).toBe(gen.id);
      expect(hint.biomeName.length).toBeGreaterThan(2);
      expect(hint.paletteName.length).toBeGreaterThan(4);
      expect(hint.starterKit.length).toBe(3);
      expect([0, 90, 180, 270]).toContain(hint.recommendedYawDeg);
      expect(hint.materialHint.length).toBeGreaterThan(12);
    }

    for (const slug of [
      'sea-stacks-v1',
      'limestone-cenotes-v1',
      'mangrove-deltas-v1',
      'obsidian-steppes-v1',
      'bioluminescent-fjords-v1',
      'redwood-calderas-v1',
      'oneill-banded-v1',
    ]) {
      expect(Object.hasOwn(BUILDING_BIOME_HINTS, slug)).toBe(true);
    }

    // Prototype-pollution safety: inherited Object.prototype keys never match curated table.
    for (const protoKey of ['toString', 'constructor', '__proto__', 'valueOf']) {
      expect(hasCuratedBuildingBiomeHint(protoKey)).toBe(false);
      const fallback = resolveBuildingBiomeMaterialHint({ generator: protoKey });
      expect(fallback.generator).toBe(protoKey);
      expect(fallback.recommendedPart).toBe('stone-wall');
    }

    // Omitted-generator closed O'Neill cylinder inference (Option B vs Option A).
    expect(
      resolveBuildingBiomeMaterialHint({ generator: undefined, ends: 'caps', bands: 6 }).generator,
    ).toBe('oneill-banded-v1');
    expect(
      resolveBuildingBiomeMaterialHint({ generator: undefined, ends: 'caps', bands: 1 }).generator,
    ).toBe('oneill-habitat-v1');

    // Deterministic future 27+ generator fallback.
    const future = resolveBuildingBiomeMaterialHint({ generator: 'amber-glacier-v9' });
    expect(future.generator).toBe('amber-glacier-v9');
    expect(future.biomeName).toBe('Amber Glacier');
    expect(future.paletteName).toBe('Amber Glacier Field Kit');
    expect(future.starterKit.length).toBe(3);
    expect(future.materialHint).toContain('Amber Glacier');
  });

  it('resolves tactile open-panel keyboard actions (B/R/[/]/Ctrl+Z/Backspace), LIFO undo, biome preset, and CSS hygiene (#5185, #5486)', () => {
    const cleanBodyDoc = new MockDoc();
    cleanBodyDoc.body = { classList: { contains: (cls: string) => cls === 'aw-clean' } };
    const normalDoc = new MockDoc();

    const mkKey = (over: Record<string, unknown> = {}) =>
      ({
        code: 'KeyB',
        key: 'b',
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        defaultPrevented: false,
        isComposing: false,
        keyCode: 66,
        target: null,
        ...over,
      }) as unknown as KeyboardEvent;

    const shiftB = mkKey({ shiftKey: true, key: 'B' });
    expect(shouldIgnoreBuildingHotkey(shiftB, normalDoc as unknown as Document)).toBe(false);
    expect(shouldIgnoreBuildingHotkey(shiftB, cleanBodyDoc as unknown as Document)).toBe(true);
    expect(
      shouldIgnoreBuildingHotkey(
        mkKey({ shiftKey: true, keyCode: 229 }),
        normalDoc as unknown as Document,
      ),
    ).toBe(true);

    // Open-panel actions: B place, R rotate, [ / ] cycle, Ctrl/Cmd+Z or Backspace undo.
    expect(
      resolveBuildingPanelKeyAction(mkKey({ code: 'KeyB' }), normalDoc as unknown as Document),
    ).toBe('place');
    expect(
      resolveBuildingPanelKeyAction(mkKey({ code: 'KeyR' }), normalDoc as unknown as Document),
    ).toBe('rotate');
    expect(
      resolveBuildingPanelKeyAction(
        mkKey({ code: 'BracketLeft' }),
        normalDoc as unknown as Document,
      ),
    ).toBe('prev-part');
    expect(
      resolveBuildingPanelKeyAction(
        mkKey({ code: 'BracketRight' }),
        normalDoc as unknown as Document,
      ),
    ).toBe('next-part');
    expect(
      resolveBuildingPanelKeyAction(
        mkKey({ code: 'KeyZ', ctrlKey: true }),
        normalDoc as unknown as Document,
      ),
    ).toBe('undo');
    expect(
      resolveBuildingPanelKeyAction(
        mkKey({ code: 'KeyZ', metaKey: true }),
        normalDoc as unknown as Document,
      ),
    ).toBe('undo');
    expect(
      resolveBuildingPanelKeyAction(mkKey({ code: 'Backspace' }), normalDoc as unknown as Document),
    ).toBe('undo');

    // Guarded against Clean View, IME 229, shadow-DOM editable target, and Shift+R.
    expect(
      resolveBuildingPanelKeyAction(mkKey({ code: 'KeyB' }), cleanBodyDoc as unknown as Document),
    ).toBeNull();
    expect(
      resolveBuildingPanelKeyAction(
        mkKey({ code: 'KeyR', isComposing: true }),
        normalDoc as unknown as Document,
      ),
    ).toBeNull();
    expect(
      resolveBuildingPanelKeyAction(
        mkKey({ code: 'KeyR', shiftKey: true }),
        normalDoc as unknown as Document,
      ),
    ).toBeNull();
    expect(
      resolveBuildingPanelKeyAction(
        mkKey({ code: 'KeyB', composedPath: () => [{ tagName: 'INPUT', type: 'text' }] }),
        normalDoc as unknown as Document,
      ),
    ).toBeNull();

    // NO_ACTIVE_DOC editable guard on Escape (including composedPath shadow-DOM inputs).
    expect(
      shouldCloseBuildingOnEscape(
        mkKey({
          code: 'Escape',
          key: 'Escape',
          keyCode: 27,
          target: { tagName: 'INPUT', type: 'text' },
        }),
        normalDoc as unknown as Document,
      ),
    ).toBe(false);
    expect(
      shouldCloseBuildingOnEscape(
        mkKey({
          code: 'Escape',
          key: 'Escape',
          keyCode: 27,
          composedPath: () => [{ tagName: 'TEXTAREA' }],
        }),
        normalDoc as unknown as Document,
      ),
    ).toBe(false);

    // Bridge integration: unshifted B ignored when panel closed, active when open; R / ] / Ctrl+Z / applyBiomePreset work.
    const doc = new MockDoc();
    const spec: RingSpec = {
      ...ringSpecFromName('amber-reach').spec,
      generator: 'redwood-calderas-v1',
    };
    const pos: RingPos = { ts0: 0, s: 20, u: 4, h: 10 };
    const app = {
      spec,
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
      readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 0, mode: 'walk' as const }),
      onRingChange: () => () => {},
    } as unknown as App;
    const hudEvents: BuildingHudDetail[] = [];
    doc.addEventListener('arcward:building', (ev) => {
      hudEvents.push((ev as CustomEvent<BuildingHudDetail>).detail);
    });
    const ctrl = attachBuildingBridge(app, {
      doc: doc as unknown as Document,
      win: doc as unknown as Window,
      store: makeMemoryStore(),
      enableAudio: false,
      storage: null,
    });
    // Closed panel: pressing unshifted B does NOT place a part (passes through to cairns/share).
    doc.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyB', key: 'b' }));
    expect(ctrl.getState().count).toBe(0);

    // Open panel -> apply biome preset (redwood-calderas-v1 -> timber-beam), press R, press B, press Ctrl+Z.
    ctrl.setPanelOpen(true);
    expect(ctrl.applyBiomePreset()).toBe('timber-beam');
    expect(hudEvents.at(-1)?.selectedPart).toBe('timber-beam');
    doc.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyR', key: 'r' }));
    expect(hudEvents.at(-1)?.yawDeg).toBe(90);
    doc.dispatchEvent(Object.assign(new Event('keydown'), { code: 'BracketRight', key: ']' }));
    expect(hudEvents.at(-1)?.selectedPart).toBe('stone-wall');
    doc.dispatchEvent(Object.assign(new Event('keydown'), { code: 'BracketLeft', key: '[' }));
    expect(hudEvents.at(-1)?.selectedPart).toBe('timber-beam');
    doc.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyB', key: 'b' }));
    expect(ctrl.getState().count).toBe(1);
    doc.dispatchEvent(
      Object.assign(new Event('keydown'), { code: 'KeyZ', key: 'z', ctrlKey: true }),
    );
    expect(ctrl.getState().count).toBe(0);
    expect(hudEvents.at(-1)?.statusMessage).toContain('Undid');
    ctrl.stop();

    // Onboarding & CSS hygiene: zero !important, 4-selector Clean View, mobile clamp, reduced-motion, forced-colors.
    expect(BUILDING_HOWTO_HINT).toContain('Esc');
    expect(BUILDING_V3_STYLE_ID).toBe('aw-building-v3-styles');
    expect(BUILDING_V3_CSS).not.toContain('!important');
    expect(BUILDING_V3_CSS).toContain('html.aw-clean');
    expect(BUILDING_V3_CSS).toContain('body.aw-clean');
    expect(BUILDING_V3_CSS).toContain('.aw-ui.aw-clean');
    expect(BUILDING_V3_CSS).toContain('body:has(.aw-ui.aw-clean)');
    expect(BUILDING_V3_CSS).toContain('@media (max-width: 640px)');
    expect(BUILDING_V3_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(BUILDING_V3_CSS).toContain('@media (forced-colors: active)');
    expect(BUILDING_V3_CSS).toContain('CanvasText');
    expect(BUILDING_V3_CSS).toContain('ButtonFace');
    expect(BUILDING_V3_CSS).toContain('Highlight');
    expect(BUILDING_V3_CSS).toContain('min-height: 44px;');
  });

  it('hardens Option B case/NaN/overflow wrap, case-insensitive biome hints, store byte cap & own-property guards, and saved glass-bay filtering', () => {
    // Case-insensitive + trimmed + NaN bands defaulted Option B -> 6 strips (3L+3W), capped at 24.
    expect(
      resolveBuildingOptionBStripCount({
        ends: 'caps',
        bands: undefined,
        generator: ' ONEILL-BANDED-V1 ',
      }),
    ).toBe(6);
    expect(
      resolveBuildingOptionBStripCount({
        ends: 'caps',
        bands: Number.NaN,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(6);
    expect(
      resolveBuildingOptionBStripCount({
        ends: 'caps',
        bands: 999,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(24);
    expect(
      resolveBuildingOptionBStripCount({
        ends: 'caps',
        bands: 1,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(0);

    // Overflow-safe multi-tile wrap keeps extreme ts0 finite and classifies Option B strips safely.
    const wrapped = wrapBuildingAbsS({ ts0: 1e305, s: 12.5 }, 12_000);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(12_000);
    const optionBSpec: RingSpec = {
      ...ringSpecFromName('amber-reach').spec,
      circumferenceM: 12_000,
      ends: 'caps',
      bands: Number.NaN,
      generator: ' ONEILL-BANDED-V1 ',
    };
    const extremeStrip = classifyBuildingOptionBStrip(optionBSpec, {
      ts0: 1e305,
      s: 0,
      u: 0,
      h: 4,
    });
    expect(extremeStrip.optionBPairs).toBe(3);

    // Case-insensitive biome hints lookup matches all 26 live generators.
    expect(hasCuratedBuildingBiomeHint(' BIOLUMINESCENT-FJORDS-V1 ')).toBe(true);
    expect(resolveBuildingBiomeMaterialHint({ generator: ' REDWOOD-CALDERAS-V1 ' }).biomeName).toBe(
      'Redwood Calderas',
    );

    // Browser store rejects oversized payloads BEFORE JSON.parse, and sanitizeBuildingRecord enforces Object.hasOwn.
    const huge = `{"version":1,"parts":[],"pad":"${'a'.repeat(MAX_BUILDING_SAVE_BYTES + 16)}"}`;
    const parseSpy = vi.spyOn(JSON, 'parse');
    const fakeStorage = {
      getItem: () => huge,
      setItem: () => {},
      removeItem: () => {},
      clear: () => {},
      key: () => null,
      length: 1,
    } as unknown as Storage;
    try {
      const store = createBrowserBuildingStore(fakeStorage);
      expect(store.load('rk-cap').parts).toEqual([]);
      expect(parseSpy).not.toHaveBeenCalled();
    } finally {
      parseSpy.mockRestore();
    }

    const protoPart = Object.create({
      kind: 'stone-wall',
      pos: { ts0: 0, s: 10, u: 0, h: 1 },
    });
    const protoSave = Object.create({ version: 1, parts: [protoPart] });
    expect(sanitizeBuildingRecord(protoSave, 'rk-proto').parts).toEqual([]);
    expect(sanitizeBuildingRecord({ version: 1, parts: [protoPart] }, 'rk-proto').parts).toEqual(
      [],
    );

    // Ring load filters legacy saved parts lying on Option B glass bays; inherited-prototype actions are ignored.
    const doc = new MockDoc();
    const C = optionBSpec.circumferenceM;
    const landPart = {
      id: 1,
      kind: 'stone-wall' as const,
      kindId: 0,
      pos: { ts0: 0, s: C / 12, u: 0, h: 4 },
      yawRad: 0,
      scaleX: 1,
      scaleY: 1,
      scaleZ: 1,
      enclosed: false,
      patina: 0,
      seed: 1,
      createdTick: 0,
    };
    const glassPart = {
      ...landPart,
      id: 2,
      pos: { ts0: 0, s: (3 * C) / 12, u: 0, h: 4 },
    };
    const seededStore: BuildingStore = {
      load: (rk) => ({ version: 1, ringKey: rk, parts: [landPart, glassPart] }),
      save: () => {},
    };
    const app = {
      spec: optionBSpec,
      readLiveView: () => ({ tick: 1, pos: landPart.pos, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: landPart.pos,
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;
    const ctrl = attachBuildingBridge(app, {
      doc: doc as unknown as Document,
      win: doc as unknown as Window,
      store: seededStore,
      enableAudio: false,
      storage: null,
    });
    // Only the land strip part survives load; the legacy glass-bay part is excluded!
    expect(ctrl.getState().count).toBe(1);

    // Inherited-prototype action detail is ignored cleanly.
    const protoAction = Object.create({ action: 'remove-nearest' });
    doc.dispatchEvent(new CustomEvent(BUILDING_ACTION_EVENT, { detail: protoAction }));
    expect(ctrl.getState().count).toBe(1);
    ctrl.stop();

    // NaN part coordinates must never be counted as nearby/enclosed; non-array parts & NaN limits are guarded.
    const nanPart = {
      ...landPart,
      id: 99,
      pos: { ts0: 0, s: Number.NaN, u: 0, h: 4 },
    };
    const encWithNan = evaluateBuildingEnclosure(
      [nanPart, nanPart, nanPart, { ...nanPart, kind: 'roof-slate' as const }],
      { sheltered: false, wallCount: 0, roofCount: 0, shelterCenter: null, radiusM: 0 },
      optionBSpec,
      'rk-nan',
      landPart.pos,
    );
    expect(encWithNan.nearbyParts).toBe(0);
    expect(encWithNan.sheltered).toBe(false);
    expect(
      evaluateBuildingEnclosure(
        null as unknown as (typeof landPart)[],
        null as unknown as Parameters<typeof evaluateBuildingEnclosure>[1],
        optionBSpec,
        'rk-null',
      ).nearbyParts,
    ).toBe(0);
    expect(validateBuildingPlacement(optionBSpec, landPart.pos, Number.NaN, 10).valid).toBe(false);
    expect(validateBuildingPlacement(optionBSpec, landPart.pos, 0, Number.NaN).valid).toBe(false);
    expect(wrapBuildingAbsS(null as unknown as RingPos, optionBSpec.circumferenceM)).toBe(0);

    // Control characters and array spec are sanitized in biome hints; audio helpers guard nullish/NaN inputs.
    expect(
      resolveBuildingBiomeMaterialHint({ generator: ' \x07custom-vault-v1\x1b ' }).generator,
    ).toBe('custom-vault-v1');
    expect(
      resolveBuildingBiomeMaterialHint([] as unknown as Pick<RingSpec, 'generator'>).generator,
    ).toBe('ring-v1');
    expect(
      computeBuildingPartPan(
        null as unknown as RingPos,
        landPart.pos,
        0,
        optionBSpec.circumferenceM,
      ),
    ).toBe(0);
    expect(
      computeBuildingAcoustics(
        null as unknown as (typeof landPart)[],
        null as unknown as Parameters<typeof computeBuildingAcoustics>[1],
        optionBSpec,
        landPart.pos,
        false,
      ).shelterEnclosure,
    ).toBe(0);
  });
});
