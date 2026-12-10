// Unit & performance tests for M3/M5 Web Digging Option B Glass-Hull Guard,
// Salvage-Yield Event Bridge & Capture-Phase Escape Guard (#4823).
import type { RingPos, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { baseHeightAt, listWorldGenerators, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import {
  attachDiggingBridge,
  DIG_HOW_TO_HINT,
  DIG_SALVAGE_YIELD_EVENT,
  DIG_STRATA_GENERATORS,
  DIGGING_HUD_CSS,
  type DigSalvageYieldDetail,
  hasCuratedWebDigStrataProfile,
  isWebDigPosOnOptionBWindow,
  resolveWebDigOptionBBandPairs,
  resolveWebDigStrataProfile,
  shouldCloseDiggingOnEscape,
} from './boot.ts';
import { classifyWebDigStratum, evaluateWebDigSalvageYield } from './excavation-bridge.ts';

function createFakeApp(initialSpec: RingSpec, initialPos: RingPos, groundH = 12) {
  let spec = initialSpec;
  let pos = initialPos;
  let ringListener: ((next: AppRingUpdate) => void) | undefined;

  const app: Pick<App, 'spec' | 'sim' | 'readLiveView' | 'readCurrentView' | 'onRingChange'> = {
    get spec() {
      return spec;
    },
    sim: {
      on: () => () => {},
      send: () => {},
    } as unknown as App['sim'],
    readLiveView: () => ({ pos, look: [0, -0.4] as [number, number], tick: 0 }),
    readCurrentView: () => ({
      pos,
      look: [0, -0.4] as [number, number],
      mode: 'walk' as const,
      timeS: 0,
      fov: 1,
      groundH,
      underwater: false,
      inCave: false,
    }),
    onRingChange: (fn) => {
      ringListener = fn;
      return () => {
        ringListener = undefined;
      };
    },
  };

  return {
    app,
    setPos(next: RingPos) {
      pos = next;
    },
    triggerRingChange(nextSpec: RingSpec, spawn: RingPos) {
      spec = nextSpec;
      pos = spawn;
      ringListener?.({
        spec: nextSpec,
        address: { name: nextSpec.name } as unknown as AppRingUpdate['address'],
        spawn,
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: 'bishop',
        toClass: 'bishop',
        keepView: false,
      });
    },
  };
}

describe('web-digging M3/M5 Option B Glass Guard, Salvage-Yield Bridge & Escape Guard (#4823)', () => {
  it("blocks excavation on O'Neill Option B glass strips for even bands=6 and odd bands=3", () => {
    const base = ringSpecFromName('island-three', { ringClass: 'bishop' }).spec;
    const oneillEven: RingSpec = {
      ...base,
      ends: 'caps',
      bands: 6,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: 'oneill-banded-v1',
    };
    const oneillOdd: RingSpec = { ...oneillEven, bands: 3 };
    const oneillOptionA: RingSpec = { ...oneillEven, bands: 1, generator: 'oneill-habitat-v1' };

    expect(resolveWebDigOptionBBandPairs(base)).toBe(0);
    expect(resolveWebDigOptionBBandPairs(oneillOptionA)).toBe(0);
    expect(resolveWebDigOptionBBandPairs(oneillEven)).toBe(3);
    expect(resolveWebDigOptionBBandPairs(oneillOdd)).toBe(3);

    const glassAbsS = oneillEven.circumferenceM * (0.72 / 3);
    const glassPos: RingPos = { ts0: Math.floor(glassAbsS / 64), s: glassAbsS % 64, u: 0, h: 12 };
    const landAbsS = oneillEven.circumferenceM * (0.25 / 3);
    const landPos: RingPos = { ts0: Math.floor(landAbsS / 64), s: landAbsS % 64, u: 0, h: 12 };

    for (const cyl of [oneillEven, oneillOdd]) {
      expect(isWebDigPosOnOptionBWindow(cyl, glassPos, 2)).toBe(true);
      expect(isWebDigPosOnOptionBWindow(cyl, landPos, 2)).toBe(false);

      const { app } = createFakeApp(cyl, glassPos, 12);
      const doc = new EventTarget() as unknown as Document;
      const win = new EventTarget() as unknown as Window;
      const ctrl = attachDiggingBridge(app, { doc, win, mountHud: false });

      const out = ctrl.applyOp(
        { kind: 'dig', centre: glassPos, radiusM: 2, strength: 0.75 },
        { ignoreCadence: true },
      );
      expect(out.applied).toBe(false);
      expect(ctrl.getStats().lastReason).toBe('option-b-window');
      expect(ctrl.getStats().lastMessage).toContain('glass window strip');
      ctrl.stop();
    }
  });

  it('emits DIG_SALVAGE_YIELD_EVENT with depth/generator strata, clears on ring swap, and meets < 0.05 ms budget', async () => {
    const base = ringSpecFromName('amber-hollow', { ringClass: 'bishop' }).spec;
    const cenoteSpec: RingSpec = {
      ...base,
      generator: 'limestone-cenotes-v1',
      condition: 'failing',
    };
    const ctx = ringContext(cenoteSpec);
    const surfH = baseHeightAt(ctx, 2, 12, 0);
    const origin: RingPos = { ts0: 2, s: 12, u: 0, h: surfH - 3.5 };

    expect(classifyWebDigStratum(cenoteSpec, 1.0)).toBe('soil');
    expect(classifyWebDigStratum(cenoteSpec, 4.0)).toBe('calcite');
    expect(classifyWebDigStratum(cenoteSpec, 20.0)).toBe('builder-alloy');

    const { app, triggerRingChange } = createFakeApp(cenoteSpec, origin, surfH);
    const doc = new EventTarget() as unknown as Document;
    const win = new EventTarget() as unknown as Window;
    const received: DigSalvageYieldDetail[] = [];
    doc.addEventListener(DIG_SALVAGE_YIELD_EVENT, (ev: Event) => {
      received.push((ev as CustomEvent<DigSalvageYieldDetail>).detail);
    });

    const ctrl = attachDiggingBridge(app, { doc, win, mountHud: false });
    const out = ctrl.applyOp(
      { kind: 'dig', centre: origin, radiusM: 2.5, strength: 0.8 },
      { ignoreCadence: true },
    );
    expect(out.applied).toBe(true);
    expect(received.length).toBe(1);
    expect(received[0]?.stratum).toBe('calcite');
    expect(received[0]?.calcite).toBeGreaterThan(0);
    expect(ctrl.getLastSalvageYield()?.stratum).toBe('calcite');

    // Ring swap clears lastSalvageYield cleanly
    triggerRingChange(ringSpecFromName('birch-hollow', { ringClass: 'bishop' }).spec, {
      ts0: 0,
      s: 0,
      u: 0,
      h: 10,
    });
    expect(ctrl.getLastSalvageYield()).toBeNull();
    ctrl.stop();

    // Rule-9 hot-path budget (< 0.05 ms real / < 0.50 ms 10x CI cap)
    const n = 2_000;
    const budget = await measureBudget(
      () => {
        for (let i = 0; i < n; i++) {
          evaluateWebDigSalvageYield(cenoteSpec, 'test-ring', origin, 20, 2.5, 0.8);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = budget.normalisedMs / n;
    console.log(
      `[web-digging-salvage] evaluateWebDigSalvageYield=${(perCallMs * 1000).toFixed(3)}us/call (factor=${budget.runnerFactor.toFixed(2)}, budget=50us)`,
    );
    expect(perCallMs).toBeLessThan(0.5);
  });

  it('closes panel on capture-phase Escape while respecting inputs, searchboxes, aw-clean, IME & modifiers', () => {
    const base = ringSpecFromName('amber-hollow', { ringClass: 'bishop' }).spec;
    const { app } = createFakeApp(base, { ts0: 0, s: 0, u: 0, h: 12 }, 12);
    const fakeDoc = Object.assign(new EventTarget(), {
      activeElement: null as unknown,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: () => false } },
      querySelector: () => null,
    }) as unknown as Document;
    const win = new EventTarget() as unknown as Window;

    const ctrl = attachDiggingBridge(app, { doc: fakeDoc, win, mountHud: false });
    ctrl.setPanelOpen(true);
    expect(ctrl.panelOpen).toBe(true);

    const makeKey = (overrides: Record<string, unknown> = {}) =>
      ({
        key: 'Escape',
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        keyCode: 27,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        target: null,
        preventDefault: () => {},
        ...overrides,
      }) as unknown as KeyboardEvent;

    // Ignored when editing <input>, [role="searchbox"], IME, modifiers, or body.aw-clean
    expect(
      shouldCloseDiggingOnEscape(
        makeKey({ target: { tagName: 'INPUT', isContentEditable: false } }),
        fakeDoc,
        true,
      ),
    ).toBe(false);
    expect(
      shouldCloseDiggingOnEscape(
        makeKey({
          target: {
            tagName: 'DIV',
            getAttribute: (a: string) => (a === 'role' ? 'searchbox' : null),
          },
        }),
        fakeDoc,
        true,
      ),
    ).toBe(false);
    expect(shouldCloseDiggingOnEscape(makeKey({ isComposing: true }), fakeDoc, true)).toBe(false);
    expect(shouldCloseDiggingOnEscape(makeKey({ ctrlKey: true }), fakeDoc, true)).toBe(false);

    const cleanDoc = {
      ...fakeDoc,
      body: { classList: { contains: (c: string) => c === 'aw-clean' } },
    } as unknown as Document;
    expect(shouldCloseDiggingOnEscape(makeKey(), cleanDoc, true)).toBe(false);

    // Live capture-phase Escape closes open digging panel
    const escEv = new Event('keydown', { cancelable: true });
    Object.defineProperty(escEv, 'key', { value: 'Escape' });
    win.dispatchEvent(escEv);
    expect(ctrl.panelOpen).toBe(false);

    ctrl.stop();
  });

  it('supports v4 26/26 curated generator-honest strata (+ 27+ fallback), defaulted Option B multi-tile glass hull refusal, onboarding hint & forced-colors/Clean View CSS', () => {
    const liveIds = listWorldGenerators().map((g) => g.id);
    expect(liveIds.length).toBeGreaterThanOrEqual(26);
    expect(DIG_STRATA_GENERATORS.length).toBe(26);

    // Every live built-in generator resolves a curated non-fallback strata profile; future 27+ falls back cleanly
    for (const id of liveIds) {
      expect(hasCuratedWebDigStrataProfile(id)).toBe(true);
      const profile = resolveWebDigStrataProfile({ generator: id });
      expect(profile.generatorId).toBe(id);
      expect(profile.flavorLabel.length).toBeGreaterThan(4);
      expect(profile.soilDepthM).toBeGreaterThan(0);
    }
    expect(hasCuratedWebDigStrataProfile('future-crater-v9')).toBe(false);
    expect(resolveWebDigStrataProfile({ generator: 'future-crater-v9' }).flavorLabel).toBe(
      'Loam & Ring Basalt',
    );

    // Generator-honest mid-depth strata across the newest generators incl. bioluminescent-fjords-v1 & redwood-calderas-v1
    expect(classifyWebDigStratum({ generator: 'sea-stacks-v1' }, 4.0)).toBe('calcite');
    expect(classifyWebDigStratum({ generator: 'limestone-cenotes-v1' }, 4.0)).toBe('calcite');
    expect(classifyWebDigStratum({ generator: 'mangrove-deltas-v1' }, 3.5)).toBe('soil');
    expect(classifyWebDigStratum({ generator: 'obsidian-steppes-v1' }, 3.5)).toBe('basalt');
    expect(classifyWebDigStratum({ generator: 'bioluminescent-fjords-v1' }, 3.5)).toBe('basalt');
    expect(classifyWebDigStratum({ generator: 'redwood-calderas-v1' }, 3.5)).toBe('soil');
    expect(DIG_HOW_TO_HINT).toMatch(/Q.*Undo.*Esc/i);

    // Defaulted oneill-banded-v1 (omitted bands) normalizes -> 3 pairs (3L+3W); explicit bands=1 -> 0 (Option A)
    const base = ringSpecFromName('island-three', { ringClass: 'bishop' }).spec;
    const oneillOmitted: RingSpec = {
      ...base,
      ends: 'caps',
      bands: undefined,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: 'oneill-banded-v1',
    };
    expect(resolveWebDigOptionBBandPairs(oneillOmitted)).toBe(3);
    expect(resolveWebDigOptionBBandPairs({ ...oneillOmitted, bands: 1 })).toBe(0);

    // Multi-tile ts0 > 0 position wrapping cleanly onto Glass Window Strip 2/3
    const wrapGlassAbsS = oneillOmitted.circumferenceM * (1 + 1.72 / 3);
    const wrapGlassPos: RingPos = {
      ts0: Math.floor(wrapGlassAbsS / 64),
      s: wrapGlassAbsS % 64,
      u: 0,
      h: 12,
    };
    expect(wrapGlassPos.ts0).toBeGreaterThan(300);
    expect(isWebDigPosOnOptionBWindow(oneillOmitted, wrapGlassPos, 2)).toBe(true);

    const { app } = createFakeApp(oneillOmitted, wrapGlassPos, 12);
    const doc = new EventTarget() as unknown as Document;
    const win = new EventTarget() as unknown as Window;
    const ctrl = attachDiggingBridge(app, { doc, win, mountHud: false });
    const refused = ctrl.applyOp(
      { kind: 'dig', centre: wrapGlassPos, radiusM: 2, strength: 0.75 },
      { ignoreCadence: true },
    );
    expect(refused.applied).toBe(false);
    expect(ctrl.getStats().lastReason).toBe('option-b-window');
    expect(ctrl.getStats().lastMessage).toContain(
      'Hull Glass Protected — Cannot Excavate Window Bay',
    );
    ctrl.stop();

    // CSS hygiene: zero !important, 4-selector Clean View, forced-colors button/container/disabled separation
    expect(DIGGING_HUD_CSS).not.toContain('!important');
    expect(DIGGING_HUD_CSS).toContain('body.aw-clean .aw-digging-hud');
    expect(DIGGING_HUD_CSS).toContain('.aw-ui.aw-clean .aw-digging-hud');
    expect(DIGGING_HUD_CSS).toContain('forced-color-adjust: auto');
    expect(DIGGING_HUD_CSS).toContain('ButtonFace');
    expect(DIGGING_HUD_CSS).toContain('GrayText');
    expect(DIGGING_HUD_CSS).toContain('.aw-digging-btn[aria-pressed="true"]:hover:not(:disabled)');
  });
});
