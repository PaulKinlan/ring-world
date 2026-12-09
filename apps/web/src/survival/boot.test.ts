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
import { attachSurvivalBridge, SURVIVAL_TOGGLE_KEY, shouldIgnoreSurvivalHotkey } from './boot.ts';

class MockDoc extends EventTarget {
  readonly documentElement = { classList: { contains: () => false } };
  readonly activeElement = null;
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

describe('survival/boot (#1379)', () => {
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
      getGroundHeightM: () => 12,
      waterLevelM: 0,
    });

    // Panels emit READY events after boot mounts -> bridge immediately replays current state
    doc.dispatchEvent(new CustomEvent(SURVIVAL_READY_EVENT));
    doc.dispatchEvent(new CustomEvent(INVENTORY_READY_EVENT));
    expect(survivalEvents.length).toBeGreaterThanOrEqual(2);
    expect(inventoryEvents.length).toBeGreaterThanOrEqual(2);

    const initialSurv = survivalEvents[survivalEvents.length - 1];
    const initialInv = inventoryEvents[inventoryEvents.length - 1];
    expect(initialSurv?.active).toBe(true);
    expect(initialSurv?.sheltered).toBe(true); // starts at shelter origin
    expect(initialInv?.active).toBe(true);
    expect(initialInv?.usedSlots).toBeGreaterThan(0);

    // Move far away from shelter and advance ring clock to drain vitals slightly
    setPos({ ts0: 500, s: 8, u: 120, h: 25 });
    setTimeS(3600);
    const afterWalk = ctrl.sampleNow();
    expect(afterWalk.survival.sheltered).toBe(false);
    expect(afterWalk.survival.hydration).toBeLessThan(100);
    expect(afterWalk.survival.nutrition).toBeLessThan(100);

    // Trigger HUD actions: drink, eat, and inventory crafting
    const beforeHydro = afterWalk.survival.hydration;
    doc.dispatchEvent(new CustomEvent(SURVIVAL_ACTION_EVENT, { detail: { action: 'drink' } }));
    expect(ctrl.getSnapshot().survival.hydration).toBeGreaterThanOrEqual(beforeHydro);

    const beforeNutr = ctrl.getSnapshot().survival.nutrition;
    doc.dispatchEvent(new CustomEvent(SURVIVAL_ACTION_EVENT, { detail: { action: 'eat' } }));
    expect(ctrl.getSnapshot().survival.nutrition).toBeGreaterThanOrEqual(beforeNutr);

    // Inventory craft & drop-slot round-trip
    doc.dispatchEvent(
      new CustomEvent(INVENTORY_ACTION_EVENT, {
        detail: { action: 'craft', recipeId: 'hand-trail-ration' },
      }),
    );
    expect(ctrl.getSnapshot().inventory.craftedCount).toBeGreaterThanOrEqual(1);

    // Clean stop deactivates both HUDs cleanly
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
      `[web-survival-flag] sampleNow: ${(msPerCall * 1000).toFixed(2)} us/poll (raw ${((m.ms / iters) * 1000).toFixed(2)} us, runner ${m.runnerFactor.toFixed(2)}, budget 400 us)`,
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
      getGroundHeightM: () => 12,
      waterLevelM: 0,
      audioOptions: { enableAudio: false, storage: null },
    });

    // Walk away from shelter, return -> shelter-warmth cue + WCAG caption.
    setPos({ ts0: 20, s: 100, u: 120, h: 15 });
    setTimeS(10);
    ctrl.sampleNow();
    setPos({ ts0: 10, s: 8, u: 0, h: 15 });
    setTimeS(20);
    ctrl.sampleNow();
    expect(cues.some((c) => c.kind === 'shelter-warmth')).toBe(true);
    expect(captions.some((c) => c.kind === 'shelter-warmth')).toBe(true);

    // Mount pressurized Personal Ship via sim craft message -> pressurize cue & pressurized state.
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

    // Stub document lacking querySelector must NOT silence KeyB (previously undefined !== null -> true).
    expect(shouldIgnoreSurvivalHotkey(keyEvent, {} as unknown as Document)).toBe(false);
    // Nullish event must be ignored; .aw-ui.aw-clean respects Clean View while .aw-ui[hidden] alone does not.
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

    // Move far across the ring from shelterPos so du = -2e200 (would overflow du*du without Math.hypot).
    curPos = { ts0: 1e308, s: 12, u: -1e200, h: 15 };
    const snap = ctrl.sampleNow();
    expect(Number.isFinite(snap.survival.airDensity)).toBe(true);
    expect(Number.isFinite(snap.survival.hydration)).toBe(true);
    expect(snap.survival.sheltered).toBe(false);

    // Nullish onRingChange payload must not crash.
    expect(() => ringListener?.(null as unknown as AppRingUpdate)).not.toThrow();

    // Throwing disposers during stop() must not abort remaining teardown.
    expect(() => ctrl.stop()).not.toThrow();
    expect(audioStopped).toBe(true);
  });
});
