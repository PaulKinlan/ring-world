import type { RenderPass, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { caveEntrancesNear, heightAt, listWorldGenerators, ringContext } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import {
  attachCavesLightingBoot,
  CAVE_HEADLAMP_TOGGLE_CODE,
  CAVE_MINERALOGY_GENERATORS,
  CAVE_MINERALOGY_PROFILES,
  CAVES_V3_CSS,
  CAVES_V3_STYLE_ID,
  classifyCaveOptionBHabitat,
  isCavePosOnOptionBWindow,
  MAX_CAVE_POINT_LIGHTS,
  MAX_CAVE_SHAFTS,
  resolveCaveMineralogy,
  resolveCavesOptionBPairCount,
  shouldCloseCavesHudOnEscape,
  shouldIgnoreCavesHotkey,
} from './boot.ts';
import { wrapCaveMineralogyAbsS } from './mineralogy.ts';
import {
  attachCavesLightingRenderBridge,
  type CavePointLightRenderItem,
  type CaveShaftRenderItem,
  type CavesLightingPassTaker,
  type CavesLightingRenderState,
  createCavesLightingSender,
  isCavesLightingPortMessage,
  MAX_CAVES_LIGHTING_RING_KEY_CHARS,
  type SuitHeadlampRenderState,
} from './render-bridge.ts';

class FakeEventTarget extends EventTarget {}

async function sendAndWaitPortMessage(port: MessagePort, emit: () => void): Promise<void> {
  let delivered = false;
  const onMessage = (): void => {
    delivered = true;
  };
  port.addEventListener('message', onMessage, { once: true });
  try {
    emit();
    await vi.waitFor(() => expect(delivered).toBe(true), { interval: 1, timeout: 5_000 });
  } finally {
    port.removeEventListener('message', onMessage);
  }
}

function createFakeDoc(
  opts: { cleanRoot?: boolean; cleanUi?: boolean; openDialog?: boolean; activeTag?: string } = {},
): Document {
  const target = new FakeEventTarget();
  return {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    activeElement: opts.activeTag ? { tagName: opts.activeTag } : null,
    documentElement: {
      classList: { contains: (cls: string) => cls === 'aw-clean' && Boolean(opts.cleanRoot) },
    },
    querySelector: (selector: string) => {
      if (selector === '.aw-ui.aw-clean') return opts.cleanUi ? {} : null;
      if (selector === 'dialog[open]') return opts.openDialog ? {} : null;
      return null;
    },
  } as unknown as Document;
}

function createFakeWin(): Window {
  const target = new FakeEventTarget();
  return {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
    clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
  } as unknown as Window;
}

function fakeKeyEvent(overrides: Record<string, unknown> = {}): KeyboardEvent {
  return {
    code: CAVE_HEADLAMP_TOGGLE_CODE,
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    repeat: false,
    defaultPrevented: false,
    target: null,
    preventDefault: () => {},
    ...overrides,
  } as unknown as KeyboardEvent;
}

function createMockApp(initialSpec: RingSpec, initialPos: RingPos) {
  let activePos = initialPos;
  const ringListeners = new Set<(next: AppRingUpdate) => void>();
  const app = {
    spec: initialSpec,
    readLiveView: () => ({ tick: 1, pos: activePos, look: [0, 0] as const }),
    readCurrentView: () => ({
      pos: activePos,
      look: [0, 0] as const,
      timeS: 0,
      mode: 'walk' as const,
    }),
    onRingChange: (listener: (next: AppRingUpdate) => void) => {
      ringListeners.add(listener);
      return () => ringListeners.delete(listener);
    },
  } as unknown as App;

  return {
    app,
    setPos(pos: RingPos) {
      activePos = pos;
    },
    triggerRingChange(nextSpec: RingSpec) {
      const update: AppRingUpdate = {
        spec: nextSpec,
        address: { name: nextSpec.name } as unknown as AppRingUpdate['address'],
        spawn: { ts0: 0, s: 0, u: 0, h: 12 },
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: initialSpec.ringClass,
        toClass: nextSpec.ringClass,
        keepView: false,
      };
      for (const l of ringListeners) l(update);
    },
  };
}

describe('caves-lighting/boot hotkey guards (#1421)', () => {
  it('requires Shift+C and guards against crouch KeyC, Shift+F, modifiers, modals, inputs, and .aw-clean', () => {
    expect(shouldIgnoreCavesHotkey(fakeKeyEvent(), createFakeDoc())).toBe(false);
    expect(shouldIgnoreCavesHotkey(fakeKeyEvent({ shiftKey: false }), createFakeDoc())).toBe(true);
    expect(shouldIgnoreCavesHotkey(fakeKeyEvent({ code: 'KeyF' }), createFakeDoc())).toBe(true);
    expect(shouldIgnoreCavesHotkey(fakeKeyEvent({ repeat: true }), createFakeDoc())).toBe(true);
    expect(shouldIgnoreCavesHotkey(fakeKeyEvent({ ctrlKey: true }), createFakeDoc())).toBe(true);
    expect(shouldIgnoreCavesHotkey(fakeKeyEvent({ metaKey: true }), createFakeDoc())).toBe(true);
    expect(shouldIgnoreCavesHotkey(fakeKeyEvent({ altKey: true }), createFakeDoc())).toBe(true);
    expect(shouldIgnoreCavesHotkey(fakeKeyEvent({ defaultPrevented: true }), createFakeDoc())).toBe(
      true,
    );
    expect(shouldIgnoreCavesHotkey(fakeKeyEvent(), createFakeDoc({ activeTag: 'TEXTAREA' }))).toBe(
      true,
    );
    expect(
      shouldIgnoreCavesHotkey(
        fakeKeyEvent({ target: { isContentEditable: true } }),
        createFakeDoc(),
      ),
    ).toBe(true);
    expect(shouldIgnoreCavesHotkey(fakeKeyEvent(), createFakeDoc({ openDialog: true }))).toBe(true);
    expect(shouldIgnoreCavesHotkey(fakeKeyEvent(), createFakeDoc({ cleanRoot: true }))).toBe(true);
    expect(shouldIgnoreCavesHotkey(fakeKeyEvent(), createFakeDoc({ cleanUi: true }))).toBe(true);
  });
});

describe('caves-lighting/boot probe & render-bridge (#1421)', () => {
  it('scans live @arcward/worldgen entrances, activates suit lamp underground, toggles via Shift+C, and resets on ring swap', () => {
    const spec = ringSpecFromName('amber-arc').spec;
    const ctx = ringContext(spec);
    const surfaceH = heightAt(ctx, 0, 12, 0);
    const liveEntrances = caveEntrancesNear(ctx, { ts0: 0, s: 12, u: 0, h: surfaceH }, 2048);

    const mock = createMockApp(spec, { ts0: 0, s: 12, u: 0, h: surfaceH + 2 });
    const doc = createFakeDoc();
    const win = createFakeWin();
    const states: (CavesLightingRenderState | null)[] = [];

    const boot = attachCavesLightingBoot(mock.app, {
      doc,
      win,
      intervalMs: 0,
      onRenderState: (s) => states.push(s),
    });

    // Above ground: zero enclosure, auto headlamp stays OFF.
    const above = boot.getSnapshot();
    expect(above.active).toBe(true);
    expect(above.enclosure).toBe(0);
    expect(above.headlamp.enabled).toBe(false);
    expect(above.shafts.length).toBeLessThanOrEqual(MAX_CAVE_SHAFTS);
    expect(above.shafts.length).toBe(Math.min(MAX_CAVE_SHAFTS, liveEntrances.length));

    // Descend underground -> enclosure > 0 and auto headlamp turns ON.
    mock.setPos({ ts0: 0, s: 12, u: 0, h: surfaceH - 25 });
    const below = boot.sampleNow();
    expect(below).not.toBeNull();
    expect(below?.depthBelowM).toBeGreaterThan(20);
    expect(below?.enclosure).toBeGreaterThan(0.3);
    expect(below?.headlamp.enabled).toBe(true);

    // Shift+C toggles headlamp explicitly OFF and back ON.
    const pressShiftC = () => {
      const ev = new Event('keydown', { cancelable: true });
      Object.assign(ev, {
        code: CAVE_HEADLAMP_TOGGLE_CODE,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
      });
      win.dispatchEvent(ev);
    };
    pressShiftC();
    expect(boot.getSnapshot().headlamp.enabled).toBe(false);
    expect(boot.getSnapshot().headlampMode).toBe('off');
    pressShiftC();
    expect(boot.getSnapshot().headlamp.enabled).toBe(true);
    expect(boot.getSnapshot().headlampMode).toBe('on');

    // Placed lamps capped cleanly at MAX_CAVE_POINT_LIGHTS (4).
    for (let i = 0; i < MAX_CAVE_POINT_LIGHTS + 2; i++) {
      boot.placeLampAtPlayer();
    }
    expect(boot.getSnapshot().pointLights.length).toBe(MAX_CAVE_POINT_LIGHTS);

    // Ring change clears lamps, shafts cache, and headlamp override.
    mock.triggerRingChange(ringSpecFromName('birch-hollow').spec);
    expect(boot.getSnapshot().pointLights.length).toBe(0);
    expect(boot.getSnapshot().headlampMode).toBe('auto');

    boot.stop();
    expect(states.at(-1)).toBeNull();
  });

  it('transfers state to CavesLightingPass over MessageChannel and clears on ring switch', async () => {
    const specA = ringSpecFromName('amber-arc').spec;
    const specB = ringSpecFromName('birch-hollow').spec;
    const rkA = ringKey(specA);
    const scope = new FakeEventTarget();

    let lastCtx: { surfaceH: number | null; enc: number } = { surfaceH: null, enc: 0 };
    let lastShafts: readonly CaveShaftRenderItem[] = [];
    let lastLights: readonly CavePointLightRenderItem[] = [];
    let lastLamp: SuitHeadlampRenderState = {
      enabled: false,
      radiusM: 28,
      intensity: 1.4,
      colorRgb: [1, 0.94, 0.85],
    };

    const mockPass: RenderPass & CavesLightingPassTaker = {
      name: 'caves-lighting',
      order: 324,
      init: async () => {},
      setRing: () => {},
      encode: () => {},
      destroy: () => {},
      setCaveContext(surfaceHeightM, enclosure = 0) {
        lastCtx = { surfaceH: surfaceHeightM, enc: enclosure };
      },
      setShafts(shafts) {
        lastShafts = shafts;
      },
      setPointLights(lights) {
        lastLights = lights;
      },
      setSuitHeadlamp(state) {
        lastLamp = { ...lastLamp, ...state };
      },
    };

    const hooks = attachCavesLightingRenderBridge(
      scope as unknown as Pick<WorkerScope, 'addEventListener'>,
    );
    const channel = new MessageChannel();
    expect(
      isCavesLightingPortMessage({ __arcwardCavesLightingPort: true, port: channel.port2 }),
    ).toBe(true);
    expect(isCavesLightingPortMessage({ __arcwardCavesLightingPort: false })).toBe(false);

    scope.dispatchEvent(
      Object.assign(new Event('message'), {
        data: { __arcwardCavesLightingPort: true, port: channel.port2 },
      }),
    );

    hooks.onPasses?.([mockPass], specA);
    expect(lastLamp.enabled).toBe(false);

    const sender = createCavesLightingSender(channel.port1);
    await sendAndWaitPortMessage(channel.port2, () => {
      sender.send(rkA, {
        surfaceHeightM: 42,
        enclosure: 0.85,
        shafts: [{ kind: 'starwell', absS: 200, u: 0, surfaceH: 42, floorH: -30, radiusM: 12 }],
        pointLights: [
          { absS: 210, u: 2, h: 12, radiusM: 18, colorRgb: [1, 0.7, 0.3], intensity: 1.5 },
        ],
        headlamp: { enabled: true, radiusM: 28, intensity: 1.4, colorRgb: [1, 0.94, 0.85] },
      });
    });
    expect(lastCtx.surfaceH).toBe(42);
    expect(lastCtx.enc).toBe(0.85);
    expect(lastShafts.length).toBe(1);
    expect(lastLights.length).toBe(1);
    expect(lastLamp.enabled).toBe(true);

    hooks.onRing?.(specB);
    expect(lastCtx.surfaceH).toBeNull();
    expect(lastShafts.length).toBe(0);
    expect(lastLights.length).toBe(0);
    expect(lastLamp.enabled).toBe(false);

    sender.close();
    channel.port2.close();
  });

  it('stays cleanly within CPU polling budget via measureBudget', async () => {
    const spec = ringSpecFromName('amber-arc').spec;
    const ctx = ringContext(spec);
    const groundH = heightAt(ctx, 0, 12, 0);
    const mock = createMockApp(spec, { ts0: 0, s: 12, u: 0, h: groundH - 18 });
    const boot = attachCavesLightingBoot(mock.app, {
      doc: createFakeDoc(),
      win: createFakeWin(),
      intervalMs: 0,
    });

    // Real CPU budget <= 0.25 ms per poll; 10x CI ceiling = 2.5 ms per Rule 9.
    const measured = await measureBudget(
      () => {
        boot.sampleNow();
      },
      { rounds: 8, warmups: 2 },
    );
    console.info(
      `caves-lighting-poll: raw=${measured.ms.toFixed(4)} ms norm=${measured.normalisedMs.toFixed(4)} ms factor=${measured.runnerFactor.toFixed(2)}`,
    );
    expect(measured.normalisedMs).toBeLessThan(0.25 * 10);
    boot.stop();
  });

  it('guards stub-doc hotkeys, invalid intervalMs/colorRgb, throwing seams, missing next.spec, and duplicate bindPort (#2076)', async () => {
    // 1. Stub Document lacking querySelector must NOT falsely disable Shift+C.
    const stubDoc = { activeElement: null } as unknown as Document;
    expect(shouldIgnoreCavesHotkey(fakeKeyEvent(), stubDoc)).toBe(false);
    expect(shouldIgnoreCavesHotkey(null, stubDoc)).toBe(true);
    expect(shouldIgnoreCavesHotkey(fakeKeyEvent(), null)).toBe(true);

    // .aw-ui.aw-clean suppresses Shift+C, while .aw-ui[hidden] alone must not.
    const hiddenUiDoc = {
      activeElement: null,
      querySelector: (sel: string) => (sel.includes('.aw-ui[hidden]') ? {} : null),
    } as unknown as Document;
    expect(shouldIgnoreCavesHotkey(fakeKeyEvent(), hiddenUiDoc)).toBe(false);
    const cleanUiDoc = {
      activeElement: null,
      querySelector: (sel: string) => (sel.includes('.aw-ui.aw-clean') ? {} : null),
    } as unknown as Document;
    expect(shouldIgnoreCavesHotkey(fakeKeyEvent(), cleanUiDoc)).toBe(true);

    // 2. Sanitize Infinity/NaN intervalMs, throwing getGroundHeightM/onRenderState, invalid colorRgb, missing next.spec, and throwing teardown.
    const spec = ringSpecFromName('amber-arc').spec;
    const intervals: number[] = [];
    const ringListeners = new Set<(next: AppRingUpdate) => void>();
    const fakeWin = {
      addEventListener() {},
      removeEventListener() {
        throw new Error('removeEventListener boom');
      },
      setInterval(_fn: () => void, ms: number) {
        intervals.push(ms);
        return 1 as unknown as ReturnType<typeof setInterval>;
      },
      clearInterval() {
        throw new Error('clearInterval boom');
      },
    } as unknown as Window;

    const app = {
      spec,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 1e308, s: 12, u: 0, h: -20 },
        look: [0, 0] as const,
      }),
      readCurrentView: () => null,
      onRingChange(fn: (next: AppRingUpdate) => void) {
        ringListeners.add(fn);
        return () => {
          ringListeners.delete(fn);
          throw new Error('offRing boom');
        };
      },
    } as unknown as App;

    const boot = attachCavesLightingBoot(app, {
      doc: createFakeDoc(),
      win: fakeWin,
      intervalMs: Number.POSITIVE_INFINITY,
      getGroundHeightM: () => {
        throw new Error('ground boom');
      },
      onRenderState: () => {
        throw new Error('observer boom');
      },
    });
    expect(intervals).toEqual([100]);

    // Malformed colorRgb and extreme ts0 must produce finite lamp values.
    expect(boot.placeLampAtPlayer([Number.NaN, -2, 0.5])).toBe(true);
    const lamp = boot.getSnapshot().pointLights[0];
    expect(lamp?.colorRgb).toEqual([1.0, 0.72, 0.38]);
    expect(Number.isFinite(lamp?.absS)).toBe(true);

    // Malformed onRingChange missing spec must be ignored cleanly.
    for (const fn of ringListeners) fn({} as AppRingUpdate);
    expect(boot.getSnapshot().pointLights).toHaveLength(1);

    // Throwing teardown hooks must be isolated.
    expect(() => boot.stop()).not.toThrow();

    // 3. Duplicate bindPort(samePort) must not register duplicate message listeners.
    const scope = new FakeEventTarget();
    let setCalls = 0;
    const pass: RenderPass & CavesLightingPassTaker = {
      name: 'caves-lighting',
      order: 324,
      init: async () => {},
      setRing: () => {},
      encode: () => {},
      destroy: () => {},
      setCaveContext() {
        setCalls += 1;
      },
      setShafts() {},
      setPointLights() {},
      setSuitHeadlamp() {},
    };
    const hooks = attachCavesLightingRenderBridge(
      scope as unknown as Pick<WorkerScope, 'addEventListener'>,
    );
    const ch = new MessageChannel();
    const bindMsg = { __arcwardCavesLightingPort: true, port: ch.port2 };
    scope.dispatchEvent(Object.assign(new Event('message'), { data: bindMsg }));
    scope.dispatchEvent(Object.assign(new Event('message'), { data: bindMsg }));
    hooks.onPasses?.([pass], spec);
    setCalls = 0;

    const sender = createCavesLightingSender(ch.port1);
    await sendAndWaitPortMessage(ch.port2, () => {
      sender.send(ringKey(spec), {
        surfaceHeightM: 10,
        enclosure: 0.5,
        shafts: [],
        pointLights: [],
        headlamp: { enabled: true, radiusM: 28, intensity: 1.4, colorRgb: [1, 0.94, 0.85] },
      });
    });
    expect(setCalls).toBe(1);
    sender.close();
    ch.port2.close();
  });

  it('aligns with #3519 Option B 3L+3W glass-bay exclusion (even 6, odd 3, defaulted oneill-banded-v1), multi-tile absS(pos), and blocks glass-bay lamps/shafts (#5265)', () => {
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
    const oneillEven: RingSpec = { ...oneillDefaulted, bands: 6 };
    const oneillOdd: RingSpec = { ...oneillDefaulted, bands: 3 };
    const oneillOptionA: RingSpec = {
      ...oneillDefaulted,
      bands: 1,
      generator: 'oneill-habitat-v1',
    };

    expect(resolveCavesOptionBPairCount(oneillDefaulted)).toBe(3);
    expect(resolveCavesOptionBPairCount(oneillEven)).toBe(3);
    expect(resolveCavesOptionBPairCount(oneillOdd)).toBe(3);
    expect(resolveCavesOptionBPairCount(oneillOptionA)).toBe(0);

    // Multi-tile ts0 > 100 glass window bay on pair #2
    const glassAbsS = oneillDefaulted.circumferenceM * (1.72 / 3);
    const glassPos: RingPos = {
      ts0: Math.floor(glassAbsS / 64),
      s: glassAbsS % 64,
      u: 100,
      h: -8,
    };
    expect(glassPos.ts0).toBeGreaterThan(100);
    expect(isCavePosOnOptionBWindow(oneillDefaulted, glassPos)).toBe(true);
    const glassHabitat = classifyCaveOptionBHabitat(oneillDefaulted, glassPos);
    expect(glassHabitat.optionBPairs).toBe(3);
    expect(glassHabitat.onOptionBWindow).toBe(true);
    expect(glassHabitat.anchorLabel).toContain('Glass Bay Protected (3L+3W)');

    // Solid Land Strip #2 center
    const landAbsS = oneillDefaulted.circumferenceM * (1.25 / 3);
    const landPos: RingPos = { ts0: Math.floor(landAbsS / 64), s: landAbsS % 64, u: 100, h: -6 };
    expect(isCavePosOnOptionBWindow(oneillDefaulted, landPos)).toBe(false);
    const landHabitat = classifyCaveOptionBHabitat(oneillDefaulted, landPos);
    expect(landHabitat.onOptionBWindow).toBe(false);
    expect(landHabitat.landStripIndex).toBe(2);
    expect(landHabitat.anchorLabel).toContain('Land Strip 2/3 Undercroft');

    // Boot blocks lamp placement & filters shafts over glass bay, permits on solid Land Strip
    let activePos = glassPos;
    const app = {
      spec: oneillDefaulted,
      readLiveView: () => ({ pos: activePos, look: [0, 0] as [number, number], tick: 1 }),
      readCurrentView: () => ({
        pos: activePos,
        look: [0, 0] as [number, number],
        mode: 'walk' as const,
        timeS: 0,
        fov: 1,
        groundH: 10,
        underwater: false,
        inCave: false,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const boot = attachCavesLightingBoot(app, {
      doc: new FakeEventTarget() as unknown as Document,
      win: new FakeEventTarget() as unknown as Window,
      intervalMs: 0,
      getGroundHeightM: () => 12,
      entrancesOverride: [
        {
          kind: 'starwell',
          pos: glassPos,
          topHM: 12,
          bottomHM: -40,
          radiusM: 8,
          theme: 'undercroft',
        } as unknown as Parameters<typeof attachCavesLightingBoot>[1] extends {
          entrancesOverride?: readonly (infer E)[] | null;
        }
          ? E
          : never,
        {
          kind: 'sinkhole',
          pos: landPos,
          topHM: 12,
          bottomHM: -30,
          radiusM: 6,
          theme: 'undercroft',
        } as unknown as Parameters<typeof attachCavesLightingBoot>[1] extends {
          entrancesOverride?: readonly (infer E)[] | null;
        }
          ? E
          : never,
      ],
    });

    // Over glass bay: glass shaft filtered out, enclosure = 0, lamp blocked
    expect(boot.getSnapshot().shafts).toHaveLength(1);
    expect(boot.getSnapshot().shaftKind).toBe('sinkhole');
    expect(boot.getSnapshot().enclosure).toBe(0);
    expect(boot.getSnapshot().skylightFactor).toBe(1);
    expect(boot.placeLampAtPlayer()).toBe(false);
    expect(boot.getSnapshot().pointLights).toHaveLength(0);

    // Move onto solid Land Strip -> lamp placement allowed cleanly
    activePos = landPos;
    boot.sampleNow();
    expect(boot.getHabitatInfo().onOptionBWindow).toBe(false);
    expect(boot.placeLampAtPlayer()).toBe(true);
    expect(boot.getSnapshot().pointLights).toHaveLength(1);
    boot.stop();
  });

  it('covers 26 curated generator cavern mineralogy profiles (>= 24 live + 2 upcoming) plus future fallback (#5265)', () => {
    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(24);
    expect(CAVE_MINERALOGY_GENERATORS.length).toBeGreaterThanOrEqual(26);

    for (const gen of live) {
      const m = resolveCaveMineralogy({ ends: 'rim', generator: gen.id });
      expect(m.generator).toBe(gen.id);
      expect(m.mineralLabel.length).toBeGreaterThan(4);
      expect(m.headlampTintRgb).toHaveLength(3);
    }

    // Key #3519 alignments explicitly checked
    expect(resolveCaveMineralogy({ ends: 'rim', generator: 'mangrove-deltas-v1' }).caveTheme).toBe(
      'root-hall',
    );
    expect(resolveCaveMineralogy({ ends: 'rim', generator: 'obsidian-steppes-v1' }).caveTheme).toBe(
      'ember-tube',
    );
    expect(CAVE_MINERALOGY_PROFILES['bioluminescent-fjords-v1']?.caveTheme).toBe('sea-cave');
    expect(CAVE_MINERALOGY_PROFILES['redwood-calderas-v1']?.caveTheme).toBe('root-hall');

    const future = resolveCaveMineralogy({ ends: 'rim', generator: 'quartz-hollows-v9' });
    expect(future.generator).toBe('quartz-hollows-v9');
    expect(future.biomeName).toBe('Quartz Hollows');
    expect(future.mineralLabel).toContain('Quartz Hollows');
  });

  it('guards Clean View (body.aw-clean), IME 229, NO_ACTIVE_DOC Escape & forced-colors CSS hygiene (#5265)', () => {
    const cleanBodyDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (c: string) => c === 'aw-clean' } },
      querySelector: () => null,
    } as unknown as Document;

    const normalDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: () => false } },
      querySelector: () => null,
    } as unknown as Document;

    const shiftC = {
      code: CAVE_HEADLAMP_TOGGLE_CODE,
      key: 'C',
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 67,
      target: null,
    } as unknown as KeyboardEvent;

    const escEv = {
      code: 'Escape',
      key: 'Escape',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 27,
      target: null,
    } as unknown as KeyboardEvent;

    expect(shouldIgnoreCavesHotkey(shiftC, normalDoc)).toBe(false);
    expect(shouldIgnoreCavesHotkey(shiftC, cleanBodyDoc)).toBe(true);
    expect(
      shouldIgnoreCavesHotkey({ ...shiftC, keyCode: 229 } as unknown as KeyboardEvent, normalDoc),
    ).toBe(true);

    expect(shouldCloseCavesHudOnEscape(escEv, normalDoc, false)).toBe(false);
    expect(shouldCloseCavesHudOnEscape(escEv, normalDoc, true)).toBe(true);
    expect(shouldCloseCavesHudOnEscape(escEv, cleanBodyDoc, true)).toBe(false);
    expect(
      shouldCloseCavesHudOnEscape(
        { ...escEv, keyCode: 229 } as unknown as KeyboardEvent,
        normalDoc,
        true,
      ),
    ).toBe(false);
    expect(
      shouldCloseCavesHudOnEscape(
        { ...escEv, target: { tagName: 'INPUT', type: 'text' } } as unknown as KeyboardEvent,
        normalDoc,
        true,
      ),
    ).toBe(false);

    // CSS hygiene: zero !important, 4-selector Clean View, forced-colors Canvas/CanvasText/Highlight
    expect(CAVES_V3_STYLE_ID).toBe('aw-caves-v3-styles');
    expect(CAVES_V3_CSS).not.toContain('!important');
    expect(CAVES_V3_CSS).toContain('html.aw-clean');
    expect(CAVES_V3_CSS).toContain('body.aw-clean');
    expect(CAVES_V3_CSS).toContain('@media (forced-colors: active)');
    expect(CAVES_V3_CSS).toContain('CanvasText');
    expect(CAVES_V3_CSS).toContain('Highlight');
  });

  it('rejects prototype-inherited generator names, handles extreme ts0 overflow, and isolates null passes & throwing bridge hooks', async () => {
    // Prototype-inherited keys must never leak Object.prototype methods as mineralogy profiles.
    for (const key of ['toString', 'constructor', '__proto__', 'valueOf']) {
      const profile = resolveCaveMineralogy({ generator: key } as unknown as RingSpec);
      expect(typeof profile).toBe('object');
      expect(profile.generator).toBe(key);
      expect(profile.headlampTintRgb).toHaveLength(3);
    }
    // Case/whitespace normalization & non-plain array specs.
    expect(
      resolveCaveMineralogy({ generator: '  ALPINE-FJORD-V1  ' } as unknown as RingSpec).generator,
    ).toBe('alpine-fjord-v1');
    const arrProfile = resolveCaveMineralogy([] as unknown as RingSpec);
    expect(typeof arrProfile.generator).toBe('string');
    expect(arrProfile.headlampTintRgb).toHaveLength(3);

    // Overflow-safe absS wrapping at extreme ts0 / s and -0 normalization.
    const wrappedExtreme = wrapCaveMineralogyAbsS({ ts0: 1e305, s: 1e308, u: 0, h: 0 }, 1_000_000);
    expect(Number.isFinite(wrappedExtreme)).toBe(true);
    expect(wrappedExtreme).toBeGreaterThanOrEqual(0);
    expect(wrappedExtreme).toBeLessThan(1_000_000);
    expect(Object.is(wrapCaveMineralogyAbsS({ ts0: -0, s: -0, u: 0, h: 0 }, 1000), 0)).toBe(true);

    const optBSpec = ringSpecFromName('cave-extreme-optb', {
      ringClass: 'ringlet',
      generator: 'earth-orbit-v1',
    }).spec;
    const habitat = classifyCaveOptionBHabitat(optBSpec, { ts0: 1e305, s: 1e308, u: 0, h: 0 });
    expect(typeof habitat.onOptionBWindow).toBe('boolean');
    expect(Number.isFinite(habitat.optionBPairs)).toBe(true);

    // Port message validation rejects prototype-inherited fields and arrays.
    const protoMsg = Object.create({ __arcwardCavesLightingPort: true, port: {} });
    expect(isCavesLightingPortMessage(protoMsg)).toBe(false);
    const arrMsg: unknown = [];
    (arrMsg as { __arcwardCavesLightingPort?: boolean }).__arcwardCavesLightingPort = true;
    expect(isCavesLightingPortMessage(arrMsg)).toBe(false);

    // Bridge isolates null passes, oversized ring keys, and throwing baseHooks.
    const scope = new EventTarget();
    const throwingHooks = {
      onRing: () => {
        throw new Error('boom-ring');
      },
      onPasses: () => {
        throw new Error('boom-passes');
      },
    };
    const hooks = attachCavesLightingRenderBridge(scope as unknown as WorkerScope, throwingHooks);
    let contextCalls = 0;
    const fakePass: RenderPass & CavesLightingPassTaker = {
      name: 'caves-lighting',
      order: 325,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setCaveContext() {
        contextCalls += 1;
      },
      setShafts() {},
      setPointLights() {},
      setSuitHeadlamp() {},
    };
    expect(() =>
      hooks.onPasses?.([null as unknown as RenderPass, fakePass], optBSpec),
    ).not.toThrow();
    expect(() => hooks.onRing?.(optBSpec)).not.toThrow();
    expect(() => hooks.onRing?.(null as unknown as RingSpec)).not.toThrow();

    const ch = new MessageChannel();
    scope.dispatchEvent(
      new MessageEvent('message', {
        data: { __arcwardCavesLightingPort: true, port: ch.port2 },
      }),
    );
    const before = contextCalls;
    await sendAndWaitPortMessage(ch.port2, () => {
      ch.port1.postMessage({
        type: 'setState',
        ringKey: 'x'.repeat(MAX_CAVES_LIGHTING_RING_KEY_CHARS + 16),
        state: {
          surfaceHeightM: 12,
          enclosure: 0.8,
          headlamp: {
            enabled: true,
            radiusM: 28,
            intensity: 1.4,
            colorRgb: [1, 0.94, 0.85],
            focus: 0.4,
          },
          pointLights: [],
          shafts: [],
        },
      });
    });
    expect(contextCalls).toBe(before);
    ch.port1.close();
    ch.port2.close();
  });
});
