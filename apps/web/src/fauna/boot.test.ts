import type { FaunaCueEvent } from '@arcward/audio';
import type { RenderPass, WorkerScope } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { FAUNA_GUIDE_ACTION_EVENT, FAUNA_GUIDE_EVENT, type FaunaGuideDetail } from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { AUDIO_A11Y_CHANGE_EVENT, AUDIO_CAPTIONS_CUE_EVENT } from '../audio/a11y-bridge.ts';
import { attachFaunaExperience, FAUNA_STATE_EVENT } from './boot.ts';
import { createFaunaGuideBridge, shouldIgnoreFaunaGuideHotkey } from './guide.ts';
import {
  attachFaunaRenderBridge,
  createFaunaBatchPacker,
  type FaunaRenderBatch,
} from './render-bridge.ts';

function makeFakeApp(initialName = 'amber-arc') {
  let spec = ringSpecFromName(initialName).spec;
  let pos = { ts0: 20, s: 16, u: 0, h: 20 };
  let timeS = 43_200;
  let ringListener: ((next: AppRingUpdate) => void) | null = null;

  const app = {
    get spec() {
      return spec;
    },
    flags: ['fauna'],
    readLiveView: () => ({
      tick: 1,
      pos,
      look: [0, 0] as const,
    }),
    readCurrentView: () => ({
      pos,
      look: [0, 0] as const,
      timeS,
      mode: 'walk' as const,
    }),
    onRingChange: (fn: (next: AppRingUpdate) => void) => {
      ringListener = fn;
      return () => {
        if (ringListener === fn) ringListener = null;
      };
    },
  } as unknown as App;

  return {
    app,
    setPos(next: { ts0: number; s: number; u: number; h: number }) {
      pos = next;
    },
    setTimeS(next: number) {
      timeS = next;
    },
    swapRing(name: string) {
      spec = ringSpecFromName(name).spec;
      ringListener?.({
        spec,
        address: {
          ring: name,
          overrides: {},
          flags: ['fauna'],
        } as unknown as AppRingUpdate['address'],
        spawn: pos,
        look: [0, 0],
        timeS,
        mode: 'walk',
        fromClass: 'great',
        toClass: 'great',
        keepView: false,
      });
    },
  };
}

describe('fauna/boot & render-bridge (#1356)', () => {
  it('populates worldgen fauna, bridges MessagePort batches to FaunaPass, and cleans up on stop()', async () => {
    const { app, setPos, swapRing } = makeFakeApp('verdant-halo');
    const channel = new MessageChannel();

    const scopeListeners = new Set<(ev: MessageEvent) => void>();
    const fakeScope = {
      addEventListener: (type: string, fn: (ev: MessageEvent) => void) => {
        if (type === 'message') scopeListeners.add(fn);
      },
    } as unknown as Pick<WorkerScope, 'addEventListener'>;

    const batches: Array<FaunaRenderBatch | null> = [];
    const fakePass: RenderPass & { setFaunaBatch(b: FaunaRenderBatch | null): void } = {
      name: 'fauna',
      order: 250,
      setFaunaBatch(b) {
        batches.push(b);
      },
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
    };

    const hooks = attachFaunaRenderBridge(fakeScope);
    if (!app.spec) throw new Error('expected ring spec');
    hooks.onPasses?.([fakePass], app.spec);

    // Hand port2 to render-bridge worker hook just like configure() does.
    for (const fn of scopeListeners) {
      fn({ data: { __arcwardFaunaPort: true, port: channel.port2 } } as MessageEvent);
    }

    const ctrl = attachFaunaExperience(app, {
      renderPort: channel.port1,
      intervalMs: 60_000,
    });

    const snap = ctrl.snapshot;
    expect(snap).not.toBeNull();
    expect(snap?.active).toBe(true);
    expect(snap?.speciesCount).toBeGreaterThan(0);
    expect(snap?.creatureCount).toBeGreaterThan(0);
    expect(snap?.unlockedAudio).toBe(false);

    ctrl.unlockAudio();
    const afterUnlock = ctrl.stepNow();
    expect(afterUnlock?.unlockedAudio).toBe(true);

    // Wait deterministically for MessagePort delivery into FaunaPass mock.
    await vi.waitFor(() => expect(batches.some((b) => b !== null && b.count > 0)).toBe(true), {
      interval: 1,
      timeout: 5_000,
    });

    // Non-finite view position must keep last valid snapshot cleanly without throwing.
    setPos({ ts0: Number.NaN, s: 0, u: 0, h: 0 });
    expect(ctrl.stepNow()).not.toBeNull();

    // Restore valid pose, verify ring hot-swap + scatter + stop().
    setPos({ ts0: 20, s: 16, u: 0, h: 20 });
    expect(ctrl.triggerScatter(400)).toBeGreaterThanOrEqual(0);
    const prevKey = afterUnlock?.ringKey;
    swapRing('amber-arc');
    const swapped = ctrl.stepNow();
    expect(swapped?.ringKey).not.toBe(prevKey);

    expect(FAUNA_STATE_EVENT).toBe('arcward:fauna');
    ctrl.stop();
    await vi.waitFor(() => expect(batches[batches.length - 1]).toBeNull(), {
      interval: 1,
      timeout: 5_000,
    });
    expect(ctrl.snapshot).toBeNull();
  });

  it('meets <= 0.50 ms/tick main-thread bridge CPU budget (<= 5.0 ms CI 10x cap) via measureBudget', async () => {
    const { app } = makeFakeApp('amber-arc');
    const ctrl = attachFaunaExperience(app, { intervalMs: 60_000 });
    expect(ctrl.snapshot?.creatureCount).toBeGreaterThan(0);

    const measured = await measureBudget(
      () => {
        ctrl.stepNow();
      },
      { warmups: 5, rounds: 30 },
    );

    console.log(
      `[web-fauna-flag] stepNow=${measured.ms.toFixed(4)} ms (norm ${measured.normalisedMs.toFixed(4)} ms, factor ${measured.runnerFactor.toFixed(2)}, real budget 0.50 ms)`,
    );
    expect(measured.normalisedMs).toBeLessThan(5.0);
    ctrl.stop();
  });

  it('syncs ?flags=a11y-settings ambienceGain/monoAudio and forwards fauna cues onto WCAG Audio Captions HUD (#1824)', () => {
    const { app } = makeFakeApp('amber-arc');
    const docListeners = new Map<string, Set<(ev: Event) => void>>();
    const docEvents: CustomEvent[] = [];
    const doc = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        let set = docListeners.get(type);
        if (!set) {
          set = new Set();
          docListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        docListeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev: CustomEvent) {
        docEvents.push(ev);
        for (const fn of [...(docListeners.get(ev.type) ?? [])]) fn(ev);
        return true;
      },
    } as unknown as Document;

    const updates: Record<string, unknown>[] = [];
    let emitFaunaCue: ((cue: FaunaCueEvent) => void) | undefined;

    const ctrl = attachFaunaExperience(app, {
      doc,
      intervalMs: 60_000,
      createAudioController: (opts) => {
        emitFaunaCue = opts.onCue;
        const zeroFrame = {
          activeVoices: 0,
          birdMix: 0,
          insectMix: 0,
          gliderMix: 0,
          herdMix: 0,
          envScale: 1,
        };
        return {
          ready: Promise.resolve(),
          disposed: false,
          unlocked: false,
          underruns: null,
          unlock: () => {},
          update: (patch) => {
            updates.push({ ...patch });
            return zeroFrame;
          },
          updateWorldState: (input) => {
            updates.push({ faunaGain: input.faunaGain, mono: input.mono });
            return zeroFrame;
          },
          triggerCall: () => {},
          setVolume: () => {},
          stats: async () => null,
          dispose: () => {},
        };
      },
    });

    doc.dispatchEvent(
      new CustomEvent(AUDIO_A11Y_CHANGE_EVENT, {
        detail: { monoAudio: true, ambienceGain: 0.45, effectsGain: 1, uiGain: 1 },
      }),
    );
    expect(updates.at(-1)).toMatchObject({ faunaGain: 0.45, mono: true });

    emitFaunaCue?.({
      kind: 'glider-cry',
      label: 'Soaring glider call',
      direction: 'right',
      pan: 0.6,
      intensity: 0.8,
      tsMs: 1234,
    });
    expect(docEvents.find((e) => e.type === AUDIO_CAPTIONS_CUE_EVENT)?.detail).toMatchObject({
      kind: 'fauna-glider-cry',
      label: 'Soaring glider call',
      direction: 'right',
    });

    ctrl.stop();
    expect(docListeners.get(AUDIO_A11Y_CHANGE_EVENT)?.size ?? 0).toBe(0);
  });

  it('wires Creature Field Guide events and Quiet Observe state cleanly through attachFaunaExperience', () => {
    const { app } = makeFakeApp('verdant-halo');
    const docListeners = new Map<string, Set<EventListener>>();
    const guideEvents: FaunaGuideDetail[] = [];
    const doc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      querySelector: () => null,
      addEventListener(type: string, fn: EventListener) {
        let set = docListeners.get(type);
        if (!set) {
          set = new Set();
          docListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        docListeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev: Event) {
        if (ev.type === FAUNA_GUIDE_EVENT) {
          guideEvents.push((ev as CustomEvent<FaunaGuideDetail>).detail);
        }
        for (const fn of docListeners.get(ev.type) ?? []) {
          fn(ev);
        }
        return true;
      },
    } as unknown as Document;

    const ctrl = attachFaunaExperience(app, {
      doc,
      intervalMs: 60_000,
      guideStorage: null,
      discoverRadiusM: 400,
    });
    expect(guideEvents.length).toBeGreaterThanOrEqual(1);
    expect(guideEvents.at(-1)?.active).toBe(true);
    expect(ctrl.quietObserve).toBe(false);

    doc.dispatchEvent(
      new CustomEvent(FAUNA_GUIDE_ACTION_EVENT, {
        detail: { action: 'quiet-observe', enabled: true },
      }),
    );
    expect(ctrl.quietObserve).toBe(true);
    expect(guideEvents.at(-1)?.quietObserve).toBe(true);

    ctrl.stop();
    expect(guideEvents.at(-1)?.active).toBe(false);
    expect(guideEvents.at(-1)?.species).toEqual([]);
  });

  it('clears departing ringKey on swap, fixes stub-doc hotkey, sanitizes intervalMs/packer/radius, and deduplicates bindPort (#2097)', async () => {
    // 1. Stub Document lacking querySelector must NOT falsely disable Shift+K; .aw-ui.aw-clean suppresses it while .aw-ui[hidden] alone does not.
    const fakeKey = {
      code: 'KeyK',
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      defaultPrevented: false,
      target: null,
    } as unknown as KeyboardEvent;
    expect(
      shouldIgnoreFaunaGuideHotkey(fakeKey, { activeElement: null } as unknown as Document),
    ).toBe(false);
    expect(shouldIgnoreFaunaGuideHotkey(null, { activeElement: null } as unknown as Document)).toBe(
      true,
    );
    expect(
      shouldIgnoreFaunaGuideHotkey(fakeKey, {
        activeElement: null,
        querySelector: (s: string) => (s === '.aw-ui[hidden]' ? {} : null),
      } as unknown as Document),
    ).toBe(false);
    expect(
      shouldIgnoreFaunaGuideHotkey(fakeKey, {
        activeElement: null,
        querySelector: (s: string) => (s === '.aw-ui.aw-clean' ? {} : null),
      } as unknown as Document),
    ).toBe(true);

    // 2. Packer sanitizes non-finite/negative capacity and bounds n to source TypedArray lengths.
    const emptyPacker = createFaunaBatchPacker(Number.NaN);
    const shortBatch = emptyPacker.pack(
      'rk',
      10,
      {
        ts0: new Float64Array(0),
        s: new Float32Array(0),
        u: new Float64Array(0),
        h: new Float32Array(0),
        yawRad: new Float32Array(0),
        velS: new Float32Array(0),
        velU: new Float32Array(0),
        gaitPhase: new Float32Array(0),
        speciesId: new Uint16Array(0),
      },
      [],
    );
    expect(shortBatch.count).toBe(0);

    // 3. Departing ringKey cleared on ring swap + NaN intervalMs & throwing nowMs/teardown isolated.
    const { app, swapRing } = makeFakeApp('verdant-halo');
    const postedPayloads: Array<{ type: string; ringKey?: string }> = [];
    const fakePort = {
      postMessage(msg: { type: string; ringKey?: string }) {
        postedPayloads.push(msg);
      },
      close() {
        throw new Error('port close boom');
      },
    } as unknown as MessagePort;
    const intervals: number[] = [];
    const fakeWin = {
      setInterval(_fn: () => void, ms: number) {
        intervals.push(ms);
        return 1 as unknown as ReturnType<typeof setInterval>;
      },
      clearInterval() {
        throw new Error('clearInterval boom');
      },
      addEventListener() {},
      removeEventListener() {
        throw new Error('removeEventListener boom');
      },
      dispatchEvent() {
        throw new Error('dispatch boom');
      },
    } as unknown as Window;

    const ctrl = attachFaunaExperience(app, {
      win: fakeWin,
      renderPort: fakePort,
      intervalMs: Number.NaN,
      nowMs: () => {
        throw new Error('clock boom');
      },
      guideStorage: null,
    });
    expect(intervals).toEqual([50]);
    const initialKey = ctrl.snapshot?.ringKey;
    expect(initialKey).toBeTruthy();

    postedPayloads.length = 0;
    swapRing('amber-arc');
    // The clear sent on swap MUST target the departing ring's key, NOT the incoming ring's key!
    expect(postedPayloads[0]).toEqual({ type: 'clear', ringKey: initialKey });
    expect(ctrl.triggerScatter(Number.NaN)).toBeGreaterThanOrEqual(0);
    expect(ctrl.triggerScatter(-10)).toBe(0);
    expect(() => ctrl.stop()).not.toThrow();

    // 4. Duplicate bindPort(samePort) must not attach duplicate message listeners.
    const scopeListeners = new Set<(ev: MessageEvent) => void>();
    const fakeScope = {
      addEventListener(type: string, fn: (ev: MessageEvent) => void) {
        if (type === 'message') scopeListeners.add(fn);
      },
    } as unknown as Pick<WorkerScope, 'addEventListener'>;
    let setCalls = 0;
    const pass: RenderPass & { setFaunaBatch(b: FaunaRenderBatch | null): void } = {
      name: 'fauna',
      order: 250,
      setFaunaBatch() {
        setCalls += 1;
      },
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
    };
    const hooks = attachFaunaRenderBridge(fakeScope);
    const ch = new MessageChannel();
    const bindEv = { data: { __arcwardFaunaPort: true, port: ch.port2 } } as MessageEvent;
    for (const fn of scopeListeners) {
      fn(bindEv);
      fn(bindEv);
    }
    if (!app.spec) throw new Error('expected spec');
    hooks.onPasses?.([pass], app.spec);
    setCalls = 0;
    let clearDelivered = false;
    const onClearMessage = (): void => {
      clearDelivered = true;
    };
    ch.port2.addEventListener('message', onClearMessage, { once: true });
    try {
      ch.port1.postMessage({ type: 'clear' });
      await vi.waitFor(() => expect(clearDelivered).toBe(true), { interval: 1, timeout: 5_000 });
      expect(setCalls).toBe(1);
    } finally {
      ch.port2.removeEventListener('message', onClearMessage);
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('supports repeated boot -> stop -> boot -> stop cycles with zero listener leaks and post-stop guide guards (#10443)', () => {
    const { app } = makeFakeApp('verdant-halo');
    const winCounts = new Map<string, number>();
    const docCounts = new Map<string, number>();
    const bump = (map: Map<string, number>, key: string, delta: number) => {
      map.set(key, Math.max(0, (map.get(key) ?? 0) + delta));
    };
    const key = (type: string, opts?: boolean | AddEventListenerOptions) =>
      `${type}:${typeof opts === 'boolean' ? opts : Boolean(opts?.capture)}`;

    const win = {
      addEventListener: (t: string, _fn: unknown, o?: boolean | AddEventListenerOptions) =>
        bump(winCounts, key(t, o), 1),
      removeEventListener: (t: string, _fn: unknown, o?: boolean | AddEventListenerOptions) =>
        bump(winCounts, key(t, o), -1),
      dispatchEvent: () => true,
    } as unknown as Window;
    const doc = {
      addEventListener: (t: string, _fn: unknown, o?: boolean | AddEventListenerOptions) =>
        bump(docCounts, key(t, o), 1),
      removeEventListener: (t: string, _fn: unknown, o?: boolean | AddEventListenerOptions) =>
        bump(docCounts, key(t, o), -1),
      dispatchEvent: () => true,
    } as unknown as Document;

    for (let cycle = 0; cycle < 2; cycle++) {
      const ctrl = attachFaunaExperience(app, {
        doc,
        win,
        intervalMs: 0,
        guideStorage: null,
      });
      expect(ctrl.snapshot).not.toBeNull();
      expect(docCounts.get('pointerdown:true')).toBe(1);
      expect(winCounts.get('keydown:true')).toBe(1);

      ctrl.stop();
      ctrl.stop();
      for (const count of winCounts.values()) expect(count).toBe(0);
      for (const count of docCounts.values()) expect(count).toBe(0);
    }

    const guide = createFaunaGuideBridge({
      doc,
      win,
      storage: null,
      getSpec: () => app.spec,
      getPos: () => ({ ts0: 0, s: 0, u: 0, h: 10 }),
      getState: () => null,
    });
    guide.stop();
    guide.setOpenDialog(true);
    guide.setExternalStatus('after stop');
    guide.setSeasonalContext('winter');
    guide.resetForRing();
    expect(guide.openDialog).toBe(false);
    for (const count of winCounts.values()) expect(count).toBe(0);
    for (const count of docCounts.values()) expect(count).toBe(0);
  });
});
