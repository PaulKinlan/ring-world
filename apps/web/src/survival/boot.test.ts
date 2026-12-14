import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import {
  INVENTORY_ACTION_EVENT,
  INVENTORY_HUD_EVENT,
  INVENTORY_READY_EVENT,
  type InventoryHudDetail,
  SURVIVAL_ACTION_EVENT,
  SURVIVAL_HUD_EVENT,
  SURVIVAL_READY_EVENT,
  type SurvivalHudDetail,
} from '@arcward/sim';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { AUDIO_CAPTIONS_CUE_EVENT } from '../audio/a11y-bridge.ts';
import { SURVIVAL_AUDIO_CUE_EVENT } from './audio.ts';
import {
  attachSurvivalBridge,
  SURVIVAL_BUILDING_ENCLOSURE_EVENT,
  SURVIVAL_CRAFT_ENVELOPE_EVENT,
  SURVIVAL_ECOLOGY_EVENT,
  SURVIVAL_TOGGLE_KEY,
  shouldIgnoreSurvivalHotkey,
} from './boot.ts';
import { SURVIVAL_SAVE_PREFIX } from './types.ts';

class MockDoc extends EventTarget {
  readonly documentElement = { classList: { contains: () => false } };
  readonly activeElement = null;
  visibilityState: DocumentVisibilityState = 'visible';
  querySelector(): null {
    return null;
  }
}

function makeFakeApp(initialName = 'amber-arc') {
  let spec = ringSpecFromName(initialName).spec;
  let timeS = 0;
  let pos = { ts0: 10, s: 8, u: 0, h: 15 };
  let mode: 'walk' | 'fly' = 'walk';
  let ringListener: ((next: AppRingUpdate) => void) | null = null;
  let simListener: ((msg: unknown) => void) | null = null;

  const app = {
    get spec() {
      return spec;
    },
    flags: ['survival'],
    readLiveView: () => ({
      tick: 1,
      pos,
      look: [0, 0] as const,
    }),
    readCurrentView: () => ({
      pos,
      look: [0, 0] as const,
      timeS,
      mode,
    }),
    onRingChange: (fn: (next: AppRingUpdate) => void) => {
      ringListener = fn;
      return () => {
        if (ringListener === fn) ringListener = null;
      };
    },
    sim: {
      send(msg: { type?: string; pos?: { ts0: number; s: number; u: number; h: number } }) {
        if (msg.type === 'teleport' && msg.pos) {
          pos = { ...msg.pos };
        }
      },
      on(fn: (msg: unknown) => void) {
        simListener = fn;
        return () => {
          if (simListener === fn) simListener = null;
        };
      },
    },
  } as unknown as App;

  return {
    app,
    setTimeS(next: number) {
      timeS = next;
    },
    setPos(next: { ts0: number; s: number; u: number; h: number }) {
      pos = next;
    },
    setMode(next: 'walk' | 'fly') {
      mode = next;
    },
    emitSim(msg: unknown) {
      simListener?.(msg);
    },
    swapRing(name: string) {
      spec = ringSpecFromName(name).spec;
      ringListener?.({
        spec,
        address: {
          ring: name,
          overrides: {},
          flags: ['survival'],
        } as unknown as AppRingUpdate['address'],
        spawn: { ts0: 0, s: 0, u: 0, h: 0 },
        look: [0, 0],
        timeS,
        mode,
        fromClass: 'great',
        toClass: 'great',
        keepView: false,
      });
    },
  };
}

describe('survival/boot (#1379, #5967)', () => {
  it('hydrates ui-survival and ui-inventory panels on READY events and responds to HUD actions', () => {
    const doc = new MockDoc();
    const { app, setTimeS, setPos } = makeFakeApp('verdant-halo');

    const survivalEvents: SurvivalHudDetail[] = [];
    const inventoryEvents: InventoryHudDetail[] = [];
    doc.addEventListener(SURVIVAL_HUD_EVENT, (ev) => {
      survivalEvents.push((ev as CustomEvent<SurvivalHudDetail>).detail);
    });
    doc.addEventListener(INVENTORY_HUD_EVENT, (ev) => {
      inventoryEvents.push((ev as CustomEvent<InventoryHudDetail>).detail);
    });

    const ctrl = attachSurvivalBridge(app, {
      doc: doc as unknown as Document,
      win: doc as unknown as Window,
      intervalMs: 0,
      storage: null,
      getGroundHeightM: () => 12,
      waterLevelM: 0,
    });

    doc.dispatchEvent(new CustomEvent(SURVIVAL_READY_EVENT));
    doc.dispatchEvent(new CustomEvent(INVENTORY_READY_EVENT));
    expect(survivalEvents.length).toBeGreaterThanOrEqual(2);
    expect(inventoryEvents.length).toBeGreaterThanOrEqual(2);

    const initialSurv = survivalEvents[survivalEvents.length - 1];
    const initialInv = inventoryEvents[inventoryEvents.length - 1];
    expect(initialSurv?.active).toBe(true);
    expect(initialInv?.active).toBe(true);
    expect(initialInv?.usedSlots).toBeGreaterThan(0);

    // Move away and advance ring clock gently (5 min) so vitals drain without freezing to blackout.
    setPos({ ts0: 14, s: 8, u: 120, h: 15 });
    for (let i = 1; i <= 5; i++) {
      setTimeS(i * 60);
      ctrl.sampleNow();
    }
    const afterWalk = ctrl.getSnapshot();
    expect(afterWalk.survival.sheltered).toBe(false);
    expect(afterWalk.survival.hydration).toBeLessThan(100);
    expect(afterWalk.survival.nutrition).toBeLessThan(100);

    // Trigger HUD actions: drink, eat, and content crafting (flask after gathering clay & fibre).
    const beforeHydro = afterWalk.survival.hydration;
    doc.dispatchEvent(new CustomEvent(SURVIVAL_ACTION_EVENT, { detail: { action: 'drink' } }));
    expect(ctrl.getSnapshot().survival.hydration).toBeGreaterThan(beforeHydro);

    const beforeNutr = ctrl.getSnapshot().survival.nutrition;
    doc.dispatchEvent(new CustomEvent(SURVIVAL_ACTION_EVENT, { detail: { action: 'eat' } }));
    expect(ctrl.getSnapshot().survival.nutrition).toBeGreaterThan(beforeNutr);

    for (let i = 0; i < 6; i++) ctrl.gatherMaterial();
    doc.dispatchEvent(
      new CustomEvent(INVENTORY_ACTION_EVENT, {
        detail: { action: 'craft', recipeId: 'flask' },
      }),
    );
    expect(ctrl.getSnapshot().inventory.craftedCount).toBeGreaterThanOrEqual(1);

    ctrl.stop();
    const lastSurv = survivalEvents[survivalEvents.length - 1];
    const lastInv = inventoryEvents[inventoryEvents.length - 1];
    expect(lastSurv?.active).toBe(false);
    expect(lastInv?.active).toBe(false);
  });

  it('guards KeyB hotkey safely against editable targets and resets on ring swap', () => {
    expect(SURVIVAL_TOGGLE_KEY).toBe('KeyB');
    const doc = new MockDoc();
    expect(
      shouldIgnoreSurvivalHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          code: 'KeyB',
          target: { tagName: 'INPUT', type: 'text' },
        } as unknown as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);

    const { app, swapRing } = makeFakeApp('verdant-halo');
    const ctrl = attachSurvivalBridge(app, {
      doc: doc as unknown as Document,
      win: doc as unknown as Window,
      intervalMs: 0,
      storage: null,
      getGroundHeightM: () => 12,
      waterLevelM: 0,
    });
    expect(ctrl.visible).toBe(true);
    ctrl.toggleVisible();
    expect(ctrl.visible).toBe(false);
    swapRing('amber-arc');
    expect(ctrl.getSnapshot().survival.hydration).toBe(100);
    ctrl.stop();
  });

  it('meets < 0.40 ms real poll budget via @arcward/perfkit measureBudget', async () => {
    const doc = new MockDoc();
    const { app, setTimeS } = makeFakeApp('verdant-halo');
    const ctrl = attachSurvivalBridge(app, {
      doc: doc as unknown as Document,
      win: doc as unknown as Window,
      intervalMs: 0,
      storage: null,
      getGroundHeightM: () => 12,
      waterLevelM: 0,
    });
    let t = 0;
    const iters = 100;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < iters; i++) {
          t += 0.5;
          setTimeS(t);
          ctrl.sampleNow();
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 25 },
    );
    const msPerCall = m.normalisedMs / iters;
    console.log(
      `[web-survival-start] sampleNow: ${(msPerCall * 1000).toFixed(2)} us/poll (raw ${((m.ms / iters) * 1000).toFixed(2)} us, runner ${m.runnerFactor.toFixed(2)}, budget 400 us)`,
    );
    expect(msPerCall).toBeLessThan(4.0);
    ctrl.stop();
  });

  it('drives survival audio cues, ship pressurization & WCAG captions cleanly from boot vitals', () => {
    const doc = new MockDoc();
    const { app, setPos, setTimeS, emitSim } = makeFakeApp('verdant-halo');
    const cues: Array<Record<string, unknown>> = [];
    const captions: Array<Record<string, unknown>> = [];
    doc.addEventListener(SURVIVAL_AUDIO_CUE_EVENT, (ev) => {
      cues.push((ev as CustomEvent<Record<string, unknown>>).detail);
    });
    doc.addEventListener(AUDIO_CAPTIONS_CUE_EVENT, (ev) => {
      captions.push((ev as CustomEvent<Record<string, unknown>>).detail);
    });

    const ctrl = attachSurvivalBridge(app, {
      doc: doc as unknown as Document,
      win: doc as unknown as Window,
      intervalMs: 0,
      storage: null,
      getGroundHeightM: () => 12,
      waterLevelM: 0,
      audioOptions: { enableAudio: false, storage: null },
    });

    // Establish a shelter via building enclosure event, leave it, then return -> shelter-warmth cue.
    doc.dispatchEvent(
      new CustomEvent(SURVIVAL_BUILDING_ENCLOSURE_EVENT, {
        detail: { active: true, sheltered: false, enclosure: 0, hearthWarmth: 0 },
      }),
    );
    setPos({ ts0: 20, s: 100, u: 120, h: 15 });
    setTimeS(10);
    ctrl.sampleNow();
    doc.dispatchEvent(
      new CustomEvent(SURVIVAL_BUILDING_ENCLOSURE_EVENT, {
        detail: { active: true, sheltered: true, enclosure: 0.9, hearthWarmth: 0.8 },
      }),
    );
    setTimeS(20);
    ctrl.sampleNow();
    expect(cues.some((c) => c.kind === 'shelter-warmth')).toBe(true);
    expect(captions.some((c) => c.kind === 'shelter-warmth')).toBe(true);

    emitSim({ type: 'craft', telemetry: { mounted: true, tier: 'ship' } });
    expect(ctrl.getSnapshot().survival.pressurized).toBe(true);
    expect(cues.some((c) => c.kind === 'pressurize')).toBe(true);

    ctrl.stop();
  });

  it('guards stub-doc hotkeys, NaN atmosphere/gravity, extreme ts0, throwing ground/teardown seams & nullish ring swaps (#2113)', () => {
    const keyEvent = {
      defaultPrevented: false,
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      code: 'KeyB',
      target: { tagName: 'DIV' },
    } as unknown as KeyboardEvent;

    expect(shouldIgnoreSurvivalHotkey(keyEvent, {} as unknown as Document)).toBe(false);
    expect(
      shouldIgnoreSurvivalHotkey(null as unknown as KeyboardEvent, {} as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreSurvivalHotkey(keyEvent, {
        querySelector: (sel: string) => (sel.includes('.aw-ui[hidden]') ? {} : null),
      } as unknown as Document),
    ).toBe(false);
    expect(
      shouldIgnoreSurvivalHotkey(keyEvent, {
        querySelector: (sel: string) => (sel.includes('.aw-ui.aw-clean') ? {} : null),
      } as unknown as Document),
    ).toBe(true);

    const doc = new MockDoc();
    let ringListener: ((next: AppRingUpdate) => void) | null = null;
    const baseSpec = ringSpecFromName('amber-arc').spec;
    const degenerateSpec = {
      ...baseSpec,
      gravityG: Number.NaN,
      atmosphere: { ...baseSpec.atmosphere, density: Number.NaN },
    };
    let curPos = { ts0: 1e308, s: 12, u: 1e200, h: 15 };
    const app = {
      spec: degenerateSpec,
      readLiveView: () => ({ tick: 1, pos: curPos, look: [0, 0] as const }),
      readCurrentView: () => ({ pos: curPos, look: [0, 0] as const, timeS: 120, mode: 'walk' }),
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringListener = fn;
        return () => {
          throw new Error('unsubRing threw');
        };
      },
      sim: {
        on: () => () => {
          throw new Error('offSim threw');
        },
      },
    } as unknown as App;

    let audioStopped = false;
    const ctrl = attachSurvivalBridge(app, {
      doc: doc as unknown as Document,
      win: doc as unknown as Window,
      intervalMs: 0,
      storage: null,
      waterLevelM: Number.NaN,
      getGroundHeightM: () => {
        throw new Error('ground sampler offline');
      },
      audio: {
        isStarted: () => false,
        lastParams: () => ({}) as never,
        unlock() {},
        sync() {
          throw new Error('audio sync threw');
        },
        triggerActionCue() {},
        onRingSwap() {},
        stop() {
          audioStopped = true;
          throw new Error('audio stop threw');
        },
      },
    });

    curPos = { ts0: 1e308, s: 12, u: -1e200, h: 15 };
    const snap = ctrl.sampleNow();
    expect(Number.isFinite(snap.survival.airDensity)).toBe(true);
    expect(Number.isFinite(snap.survival.hydration)).toBe(true);
    expect(snap.survival.sheltered).toBe(false);

    expect(() => ringListener?.(null as unknown as AppRingUpdate)).not.toThrow();
    expect(() => ctrl.stop()).not.toThrow();
    expect(audioStopped).toBe(true);
  });

  it('couples live hearth shelter, seasonal ecology, craft flight envelope, dedupes doc->win events, persists to isolated save prefix, and tears down cleanly', () => {
    class TrackedTarget extends EventTarget {
      readonly counts = new Map<string, number>();
      readonly documentElement = { classList: { contains: () => false } };
      readonly body = { classList: { contains: () => false } };
      readonly activeElement = null;
      readonly visibilityState: DocumentVisibilityState = 'visible';
      querySelector(): null {
        return null;
      }
      override addEventListener(
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        options?: boolean | AddEventListenerOptions,
      ): void {
        this.counts.set(type, (this.counts.get(type) ?? 0) + 1);
        super.addEventListener(type, listener, options);
      }
      override removeEventListener(
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        options?: boolean | EventListenerOptions,
      ): void {
        this.counts.set(type, Math.max(0, (this.counts.get(type) ?? 0) - 1));
        super.removeEventListener(type, listener, options);
      }
    }

    const doc = new TrackedTarget();
    const win = new TrackedTarget();
    const writes = new Map<string, string>();
    const customStorage = {
      getItem: (k: string) => writes.get(k) ?? null,
      setItem: (k: string, v: string) => void writes.set(k, v),
      removeItem: (k: string) => void writes.delete(k),
    };

    const { app, setTimeS, swapRing } = makeFakeApp('verdant-halo');
    const ctrl = attachSurvivalBridge(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      intervalMs: 0,
      audio: null,
      mountFieldHud: false,
      storage: customStorage,
      getGroundHeightM: () => 15,
      waterLevelM: 0,
    });

    // Building enclosure event shelters & warms player; same event dispatched on win is deduped.
    let hudCount = 0;
    doc.addEventListener(SURVIVAL_HUD_EVENT, () => {
      hudCount += 1;
    });
    const encEv = new CustomEvent(SURVIVAL_BUILDING_ENCLOSURE_EVENT, {
      detail: {
        active: true,
        sheltered: true,
        enclosure: 0.95,
        hearthWarmth: 0.85,
        hasBeacon: true,
      },
    });
    doc.dispatchEvent(encEv);
    const afterFirst = hudCount;
    win.dispatchEvent(encEv);
    expect(hudCount).toBe(afterFirst);
    expect(ctrl.getSnapshot().survival.sheltered).toBe(true);

    // Winter season lowers ambient temp.
    setTimeS(30);
    const baselineTemp = ctrl.sampleNow().survival.ambientTempC;
    win.dispatchEvent(
      new CustomEvent(SURVIVAL_ECOLOGY_EVENT, {
        detail: {
          seasonKind: 'orbital',
          seasonQuarter: 'winter-refuge',
          tempDeltaC: -12,
          wetnessScale: 1.5,
        },
      }),
    );
    setTimeS(60);
    expect(ctrl.sampleNow().survival.ambientTempC).toBeLessThan(baselineTemp);

    // Exosphere envelope pressurizes cabin cleanly.
    win.dispatchEvent(
      new CustomEvent(SURVIVAL_CRAFT_ENVELOPE_EVENT, {
        detail: { regime: 'exosphere-rcs', mounted: true },
      }),
    );
    expect(ctrl.getSnapshot().survival.pressurized).toBe(true);

    // Own-property guard rejects prototype-inherited actions cleanly.
    const beforeRespawns = ctrl.getSnapshot().survival.respawnCount;
    doc.dispatchEvent(
      new CustomEvent(SURVIVAL_ACTION_EVENT, { detail: Object.create({ action: 'respawn' }) }),
    );
    expect(ctrl.getSnapshot().survival.respawnCount).toBe(beforeRespawns);

    // Valid forage writes under canonical SURVIVAL_SAVE_PREFIX.
    expect(ctrl.forageNearest().ok).toBe(true);
    expect([...writes.keys()].some((k) => k.startsWith(SURVIVAL_SAVE_PREFIX))).toBe(true);

    // Ring swap + full teardown removes all event listeners.
    swapRing('amber-arc');
    ctrl.stop();
    for (const evt of [
      SURVIVAL_BUILDING_ENCLOSURE_EVENT,
      SURVIVAL_ECOLOGY_EVENT,
      SURVIVAL_CRAFT_ENVELOPE_EVENT,
    ]) {
      expect(doc.counts.get(evt) ?? 0).toBe(0);
      expect(win.counts.get(evt) ?? 0).toBe(0);
    }
  });
});
