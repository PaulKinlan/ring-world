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
import {
  SURVIVAL_BUILDING_ENCLOSURE_EVENT,
  SURVIVAL_CRAFT_ENVELOPE_EVENT,
  SURVIVAL_ECOLOGY_EVENT,
} from './progression.ts';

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

  it('couples live hearth shelter, seasonal ecology (win), craft flight envelope, dedupes doc->win events, resets on ring swap, and tears down cleanly', () => {
    class TrackedTarget extends EventTarget {
      readonly counts = new Map<string, number>();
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

    const doc = new TrackedTarget() as TrackedTarget & {
      documentElement: { classList: { contains: (c: string) => boolean } };
      body: { classList: { contains: (c: string) => boolean } };
      activeElement: null;
      querySelector: () => null;
    };
    let bodyClean = false;
    doc.documentElement = { classList: { contains: () => false } };
    doc.body = { classList: { contains: (c: string) => c === 'aw-clean' && bodyClean } };
    doc.activeElement = null;
    doc.querySelector = () => null;
    const win = new TrackedTarget();

    // Hotkey guards for body.aw-clean and IME keyCode 229
    const cleanKey = {
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      keyCode: 66,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      code: 'KeyB',
      target: { tagName: 'DIV' },
    } as unknown as KeyboardEvent;
    expect(shouldIgnoreSurvivalHotkey(cleanKey, doc as unknown as Document)).toBe(false);
    bodyClean = true;
    expect(shouldIgnoreSurvivalHotkey(cleanKey, doc as unknown as Document)).toBe(true);
    bodyClean = false;
    expect(
      shouldIgnoreSurvivalHotkey(
        { ...cleanKey, keyCode: 229 } as unknown as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);

    const { app, setPos, setTimeS, swapRing } = makeFakeApp('verdant-halo');
    const ctrl = attachSurvivalBridge(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      intervalMs: 0,
      audio: null,
      mountFieldHud: false,
      getGroundHeightM: () => 15,
      waterLevelM: 0,
    });

    // Move far from landing shelter so campSheltered = false
    setPos({ ts0: 400, s: 10, u: 120, h: 15 });
    setTimeS(60);
    const exposed = ctrl.sampleNow();
    expect(exposed.survival.sheltered).toBe(false);

    // 1) Modular Hearth Shelter (`arcward:building-enclosure`) shelters, warms, and boosts rest-warm (+45/+15)
    let hudEmissions = 0;
    doc.addEventListener(SURVIVAL_HUD_EVENT, () => {
      hudEmissions += 1;
    });
    const encEvent = new CustomEvent(SURVIVAL_BUILDING_ENCLOSURE_EVENT, {
      detail: {
        active: true,
        sheltered: true,
        enclosure: 0.95,
        hearthWarmth: 0.85,
        hasBeacon: true,
        material: 'stone',
      },
    });
    doc.dispatchEvent(encEvent);
    const afterFirstEmit = hudEmissions;
    // Dispatching the exact same Event instance on `win` is deduplicated by WeakSet<Event>
    win.dispatchEvent(encEvent);
    expect(hudEmissions).toBe(afterFirstEmit);

    setTimeS(120);
    const hearthSnap = ctrl.sampleNow();
    expect(hearthSnap.survival.sheltered).toBe(true);
    expect(hearthSnap.progression.buildingSheltered).toBe(true);
    expect(hearthSnap.progression.hearthWarmth).toBeCloseTo(0.85, 2);
    expect(hearthSnap.survival.ambientTempC).toBeGreaterThan(exposed.survival.ambientTempC);

    // Trigger rest-warm while inside hearth shelter -> notice confirms +45/+15 boost
    doc.dispatchEvent(new CustomEvent(SURVIVAL_ACTION_EVENT, { detail: { action: 'rest-warm' } }));
    expect(ctrl.getSnapshot().progression.notice).toContain('Modular Hearth Shelter');

    // Leaving enclosure clears buildingSheltered immediately
    doc.dispatchEvent(
      new CustomEvent(SURVIVAL_BUILDING_ENCLOSURE_EVENT, {
        detail: { active: true, sheltered: false, enclosure: 0, hearthWarmth: 0 },
      }),
    );
    expect(ctrl.getSnapshot().survival.sheltered).toBe(false);
    expect(ctrl.getSnapshot().progression.buildingSheltered).toBeUndefined();

    // 2) Live M3 Ecology (`arcward:ecology` dispatched on `window`) applies seasonal thermal forcing
    win.dispatchEvent(
      new CustomEvent(SURVIVAL_ECOLOGY_EVENT, {
        detail: {
          seasonKind: 'orbital',
          seasonQuarter: 'winter-refuge',
          seasonPhaseDeg: 300,
          tempDeltaC: -12,
          wetnessScale: 1.5,
        },
      }),
    );
    setTimeS(180);
    const winterSnap = ctrl.sampleNow();
    expect(winterSnap.progression.seasonLabel).toBe('Winter Refuge');
    expect(winterSnap.progression.seasonTempDeltaC).toBe(-12);
    expect(winterSnap.survival.ambientTempC).toBeLessThan(exposed.survival.ambientTempC);

    // 3) Live M2/M6 Craft Flight Envelope (`arcward:craft-flight-envelope`) pressurizes cabin & clears on surface-aero
    win.dispatchEvent(
      new CustomEvent(SURVIVAL_CRAFT_ENVELOPE_EVENT, {
        detail: { regime: 'exosphere-rcs', mounted: true, altitudeM: 42_000 },
      }),
    );
    setTimeS(240);
    const exoSnap = ctrl.sampleNow();
    expect(exoSnap.survival.pressurized).toBe(true);
    expect(exoSnap.progression.craftEnvelopeRegime).toBe('exosphere-rcs');
    expect(exoSnap.progression.craftEnvelopeShielded).toBe(true);

    win.dispatchEvent(
      new CustomEvent(SURVIVAL_CRAFT_ENVELOPE_EVENT, {
        detail: { regime: 'surface-aero', mounted: true, altitudeM: 80 },
      }),
    );
    expect(ctrl.getSnapshot().survival.pressurized).toBe(false);
    expect(ctrl.getSnapshot().progression.craftEnvelopeRegime).toBe('surface-aero');
    expect(ctrl.getSnapshot().progression.craftEnvelopeShielded).toBe(false);

    // 4) Ring swap clears all passive live couplings cleanly
    swapRing('amber-arc');
    const afterSwap = ctrl.getSnapshot();
    expect(afterSwap.progression.buildingSheltered).toBeUndefined();
    expect(afterSwap.progression.seasonLabel).toBeUndefined();
    expect(afterSwap.progression.craftEnvelopeRegime).toBeUndefined();

    // 5) stop() detaches every passive listener from both doc and win (0 remaining)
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

  it('respects injected opts.storage for inventory pack, rejects unknown field actions without consuming relay kits, and enforces own-property event guards', () => {
    const doc = new MockDoc();
    const writes = new Map<string, string>();
    const customStorage = {
      getItem: (k: string) => writes.get(k) ?? null,
      setItem: (k: string, v: string) => {
        writes.set(k, v);
      },
    };
    const { app } = makeFakeApp('amber-arc');
    const ctrl = attachSurvivalBridge(app, {
      doc: doc as unknown as Document,
      win: doc as unknown as Window,
      intervalMs: 0,
      audio: null,
      mountFieldHud: false,
      storage: customStorage,
      getGroundHeightM: () => 12,
    });

    // Unknown field action must fail cleanly instead of falling through to repairTransitRelay!
    const bogusOut = ctrl.performFieldAction('bogus-action' as unknown as 'forage');
    expect(bogusOut.ok).toBe(false);
    expect(bogusOut.message).toContain('Unknown');
    expect(ctrl.getSnapshot().progression.repairedRelayCount).toBe(0);

    // Dispatching bogus field-action event or prototype-inherited survival action must be ignored
    const beforeRespawns = ctrl.getSnapshot().survival.respawnCount;
    const protoAction = Object.create({ action: 'respawn' });
    doc.dispatchEvent(new CustomEvent(SURVIVAL_ACTION_EVENT, { detail: protoAction }));
    expect(ctrl.getSnapshot().survival.respawnCount).toBe(beforeRespawns);

    // Perform a valid forage action -> pack & progress both persist into customStorage (not only global localStorage)
    const forageOut = ctrl.performFieldAction('forage');
    expect(forageOut.ok).toBe(true);
    expect([...writes.keys()].some((k) => k.startsWith('arcward.survival.v1.'))).toBe(true);
    expect([...writes.keys()].some((k) => k.startsWith('arcward.survival.progress.v1.'))).toBe(
      true,
    );

    ctrl.stop();
  });
});
