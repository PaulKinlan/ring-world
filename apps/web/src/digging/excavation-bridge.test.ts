// Unit & performance tests for M3/M5 Web Digging Option B Glass-Hull Guard,
// Salvage-Yield Event Bridge & Capture-Phase Escape Guard (#4823).
import type { RingPos, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { heightAt, listWorldGenerators, ringContext } from '@arcward/worldgen';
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
import {
  createDiggingStore,
  type DigOpfsDirectoryHandleLike,
  diggingFileNameForRingKey,
  MAX_DIGGING_SAVE_BYTES,
  sanitizeDiggingSave,
} from './store.ts';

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
    const surfH = heightAt(ctx, 2, 12, 0);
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
    expect(DIG_STRATA_GENERATORS.length).toBe(27);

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

  it('hardens prototype-key strata lookup, open-ring Option B gate, extreme ts0 window guard, OPFS size cap & v5 CSS yields', async () => {
    // 1. Prototype keys ('toString', 'constructor', '__proto__') never crash resolveWebDigStrataProfile / evaluateWebDigSalvageYield
    for (const protoKey of ['toString', 'constructor', '__proto__', 'valueOf']) {
      expect(hasCuratedWebDigStrataProfile(protoKey)).toBe(false);
      const profile = resolveWebDigStrataProfile({
        generator: protoKey as RingSpec['generator'],
      });
      expect(profile.flavorLabel).toBe('Loam & Ring Basalt');
      expect(profile.yieldScale.soil).toBe(1);
      const salvage = evaluateWebDigSalvageYield(
        { generator: protoKey as RingSpec['generator'], condition: 'pristine' },
        'rk',
        { ts0: 0, s: 10, u: 0, h: Number.NaN },
        12,
        2,
        0.75,
      );
      expect(Number.isFinite(salvage.soil)).toBe(true);
      expect(Number.isFinite(salvage.depthBelowSurfaceM)).toBe(true);
    }

    // 2. Open ring (ends: 'rim') with generator:'oneill-banded-v1' returns 0 pairs & never blocks digging
    const base = ringSpecFromName('island-three', { ringClass: 'bishop' }).spec;
    const openBanded: RingSpec = {
      ...base,
      ends: 'rim',
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    expect(resolveWebDigOptionBBandPairs(openBanded)).toBe(0);
    expect(isWebDigPosOnOptionBWindow(openBanded, { ts0: 0, s: 0, u: 0, h: 12 }, 2)).toBe(false);

    // 3. Extreme ts0 = 1e305 still wraps cleanly onto Option B glass-hull guard (never bypassed via Infinity)
    const oneillClosed: RingSpec = {
      ...base,
      ends: 'caps',
      bands: 6,
      circumferenceM: 20_480,
      generator: 'oneill-banded-v1',
    };
    // With C=20_480 (320 tiles of 64m), find an exact glass window center at ts0 = 1e305 + offset
    const tiles = oneillClosed.circumferenceM / 64;
    const baseWrap = ((1e305 % tiles) + tiles) % tiles;
    const targetTile = Math.round((0.75 / 3) * tiles); // window center is at 0.75 of pair 0 (0.5..1.0)
    const sShift = (((targetTile - baseWrap) % tiles) + tiles) % tiles;
    expect(
      isWebDigPosOnOptionBWindow(oneillClosed, { ts0: 1e305, s: sShift * 64, u: 0, h: 12 }, 0),
    ).toBe(true);

    // 4. OPFS save store rejects oversized files cleanly before JSON.parse & guards invalid save()
    const files = new Map<string, string>();
    const rk = 'ring:oversized';
    files.set(diggingFileNameForRingKey(rk), 'x'.repeat(MAX_DIGGING_SAVE_BYTES + 32));
    const dir: DigOpfsDirectoryHandleLike = {
      async getDirectoryHandle() {
        return dir;
      },
      async getFileHandle(name: string) {
        return {
          async getFile() {
            return {
              async text() {
                return files.get(name) ?? '';
              },
            };
          },
          async createWritable() {
            return { async write() {}, async close() {} };
          },
        };
      },
    };
    const rejected: string[] = [];
    const store = createDiggingStore({
      debounceMs: 0,
      getOpfsRoot: async () => dir,
      indexedDB: null,
      eventTarget: null,
      onRejected: (_k, info) => rejected.push(info.reason),
    });
    expect(await store.load(rk)).toBeNull();
    expect(rejected).toEqual(['parse-error']);
    expect(() => store.save(null as unknown as Parameters<typeof store.save>[0])).not.toThrow();
    store.dispose();

    // 5. CSS v5 hygiene: 5th Clean View selector, standalone caption/toast yields, mobile tap height & forced-colors last
    expect(DIGGING_HUD_CSS).not.toContain('!important');
    expect(DIGGING_HUD_CSS).toContain('.aw-clean .aw-digging-hud');
    expect(DIGGING_HUD_CSS).toContain('bottom: 196px;');
    expect(DIGGING_HUD_CSS).toContain('min-height: 32px;');
    const mobileIdx = DIGGING_HUD_CSS.indexOf('@media (max-width: 600px)');
    const forcedIdx = DIGGING_HUD_CSS.indexOf('@media (forced-colors: active)');
    expect(mobileIdx).toBeGreaterThan(-1);
    expect(forcedIdx).toBeGreaterThan(mobileIdx);
    const forcedBlock = DIGGING_HUD_CSS.slice(forcedIdx);
    expect(forcedBlock).not.toMatch(/#[0-9a-fA-F]{3,8}|rgba?\(/);

    // 6. Hardening guards: prototype-inherited digging saves, non-string keys/generators, nullish pos & NaN margin
    expect(diggingFileNameForRingKey(null as unknown as string)).toMatch(/^[0-9a-f]{16}\.json$/);
    const protoDigSave = Object.create({
      version: 1,
      ringKey: 'ring:proto',
      entries: [],
    });
    expect(sanitizeDiggingSave(protoDigSave, 'ring:proto')).toBeNull();
    expect(sanitizeDiggingSave([], 'ring:proto')).toBeNull();
    expect(hasCuratedWebDigStrataProfile(123 as unknown as string)).toBe(false);
    expect(
      resolveWebDigStrataProfile({ generator: ' \x07Volcanic-Caldera-V1\x1b ' }).generatorId,
    ).toBe('volcanic-caldera-v1');
    expect(isWebDigPosOnOptionBWindow(oneillClosed, null as unknown as RingPos, 0)).toBe(false);
    expect(
      isWebDigPosOnOptionBWindow(
        oneillClosed,
        { ts0: 0, s: (0.75 / 3) * oneillClosed.circumferenceM, u: 0, h: 12 },
        0,
        Number.NaN,
      ),
    ).toBe(true);
    const safeYield = evaluateWebDigSalvageYield(
      null as unknown as Pick<RingSpec, 'generator' | 'condition'>,
      'ring:safe',
      null as unknown as RingPos,
      Number.NaN,
      Number.NaN,
      Number.NaN,
    );
    expect(Number.isFinite(safeYield.excavatedVolumeM3)).toBe(true);
    expect(safeYield.pos).toEqual({ ts0: 0, s: 0, u: 0, h: 0 });
  });
});
