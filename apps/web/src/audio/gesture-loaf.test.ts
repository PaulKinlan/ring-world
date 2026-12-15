import { createFaunaAudioController } from '@arcward/audio';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachAudioDirector } from '../audio-director/boot.ts';
import { createBuildingAudioBridge } from '../building/audio.ts';
import { attachCraftAudio } from '../craft/audio.ts';
import { attachFaunaExperience } from '../fauna/boot.ts';
import { hasAudioSoundscapeActive } from '../flags/underground-caves.ts';
import { createBudgetedYieldQueue, mountLazyFlag } from '../skeleton/frame-yield.ts';
import { createTransitAudioBridge } from '../transit/audio.ts';
import { attachWorldScreens } from '../world-screens/boot.ts';
import {
  createAudioGestureUnlock,
  releaseUnlockedAudioContext,
  unlockAudioContextOnGesture,
} from './gesture-unlock.ts';
import { attachAudioSoundscape } from './soundscape-boot.ts';
import { attachAudioStings } from './stings-boot.ts';

function makeSpec() {
  return {
    name: 'amber-reach',
    id: 'test-ring',
    seed: 42n,
    circumferenceM: 1_000_000,
    widthM: 50_000,
    rimWallHeightM: 25_000,
    gravityG: 1,
    oceanFraction: 0.4,
    atmosphere: { density: 1, scaleHeightM: 8_500 },
    condition: 'intact',
    ends: 'rims',
    generator: 'ring-v1',
  } as unknown as NonNullable<App['spec']>;
}

describe('#6281 gesture audio unlock & lazy-flag LoAF fixes', () => {
  beforeAll(async () => {
    await Promise.all([
      import('@arcward/audio'),
      import('@arcward/light'),
      import('@arcward/ui'),
      import('./soundscape-audio-shim.ts'),
      import('./stings-audio-shim.ts'),
      import('../shared/light-sample-shim.ts'),
      import('../shared/worldgen-height-shim.ts'),
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('detects default-enabled audio-soundscape in underground-caves without URL query params', () => {
    expect(
      hasAudioSoundscapeActive(
        {
          flags: ['render-terrain', 'ui-onboarding-and-privacy'],
          address: { ring: 'a', overrides: {}, flags: [] },
        },
        { search: '', docAttr: null },
      ),
    ).toBe(true);

    expect(
      hasAudioSoundscapeActive(
        {
          flags: ['render-terrain', 'ui-onboarding-and-privacy', 'no-audio-soundscape'],
          address: { ring: 'a', overrides: {}, flags: [] },
        },
        { search: '', docAttr: null },
      ),
    ).toBe(false);

    expect(
      hasAudioSoundscapeActive(
        { flags: ['ui-onboarding-and-privacy'], address: { ring: 'a', overrides: {}, flags: [] } },
        { search: '?flags=-audio-soundscape', docAttr: null },
      ),
    ).toBe(false);

    expect(
      hasAudioSoundscapeActive(undefined, { search: '?flags=underground-caves', docAttr: null }),
    ).toBe(false);

    expect(
      hasAudioSoundscapeActive(undefined, { search: '?flags=underground-caves', docAttr: 'on' }),
    ).toBe(true);
  });

  it('defers fauna worklet node creation off pointerdown onto scheduler.yield() and binds window instead of capture document', async () => {
    const winListeners = new Map<string, Set<EventListener>>();
    const docListeners = new Map<string, Set<EventListener>>();
    const pendingYields: Array<() => void> = [];
    const addModule = vi.fn(async () => {});
    const createGain = vi.fn(() => ({
      gain: { value: 0.24, setTargetAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    }));

    vi.stubGlobal('AudioWorkletNode', function FakeAudioWorkletNode(this: Record<string, unknown>) {
      this.port = { postMessage() {}, onmessage: null, close() {} };
      this.connect = () => {};
      this.disconnect = () => {};
    });
    vi.stubGlobal('scheduler', {
      yield: () =>
        new Promise<void>((resolve) => {
          pendingYields.push(resolve);
        }),
    });

    const fakeCtx = {
      state: 'suspended',
      sampleRate: 48_000,
      currentTime: 0,
      destination: {},
      audioWorklet: { addModule },
      createGain,
      resume: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    } as unknown as AudioContext;

    const faunaAudio = createFaunaAudioController(fakeCtx);
    faunaAudio.update({ faunaDensity: 0.8, birdActivity: 0.8, ecologyHealth: 0.9 });
    expect(createGain).not.toHaveBeenCalled();

    const win = {
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
      addEventListener(type: string, fn: EventListener) {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        winListeners.get(type)?.delete(fn);
      },
    } as unknown as Window;

    const doc = {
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
    } as unknown as Document;

    const app = {
      spec: makeSpec(),
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 0, u: 0, h: 12 }, look: [0, 0] }),
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachFaunaExperience(app, {
      win,
      doc,
      intervalMs: 60_000,
      createAudioController: () => faunaAudio,
    });
    try {
      // Never registers #document capture pointerdown listener.
      expect(docListeners.get('pointerdown')?.size ?? 0).toBe(0);
      expect(winListeners.get('pointerdown')?.size).toBe(1);

      for (const fn of [...(winListeners.get('pointerdown') ?? [])]) {
        fn({ type: 'pointerdown' } as Event);
      }

      expect(faunaAudio.unlocked).toBe(true);
      expect(fakeCtx.resume).toHaveBeenCalledTimes(1);
      expect(createGain).not.toHaveBeenCalled();
      expect(addModule).not.toHaveBeenCalled();
      expect(pendingYields).toHaveLength(1);

      pendingYields.shift()?.();
      for (let i = 0; i < 4; i++) await Promise.resolve();
      expect(createGain).toHaveBeenCalledTimes(1);
      expect(addModule).toHaveBeenCalledTimes(1);
    } finally {
      ctrl.stop();
      while (pendingYields.length > 0) {
        pendingYields.shift()?.();
        for (let i = 0; i < 4; i++) await Promise.resolve();
      }
    }
  });

  it('queues soundscape & stings worklet startup through enqueueAudioPostUnlock when AudioWorkletNode exists', async () => {
    const winListeners = new Map<string, Set<EventListener>>();
    const pendingYields: Array<() => void> = [];
    const addModule = vi.fn(async () => {});
    const createGain = vi.fn(() => ({
      gain: { value: 0.2, setTargetAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    }));

    vi.stubGlobal('AudioWorkletNode', function FakeAudioWorkletNode(this: Record<string, unknown>) {
      this.port = { postMessage() {}, onmessage: null, close() {} };
      this.connect = () => {};
      this.disconnect = () => {};
    });
    vi.stubGlobal('scheduler', {
      yield: () =>
        new Promise<void>((resolve) => {
          pendingYields.push(resolve);
        }),
    });
    vi.stubGlobal(
      'AudioContext',
      class FakeAudioContext {
        state: 'suspended' | 'running' = 'suspended';
        sampleRate = 48_000;
        currentTime = 0;
        destination = {};
        audioWorklet = { addModule };
        createGain = createGain;
        resume = vi.fn(async () => {
          this.state = 'running';
        });
        close = vi.fn(async () => {});
      },
    );
    const win = {
      addEventListener(type: string, fn: EventListener) {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        winListeners.get(type)?.delete(fn);
      },
    };
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', {
      hidden: false,
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return true;
      },
    });

    const app = {
      spec: makeSpec(),
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 0, u: 0, h: 10 }, look: [0, 0] }),
      readCurrentView: () => ({ timeS: 32_832 }),
      onRingChange: () => () => {},
    } as unknown as App;

    const g1 = createAudioGestureUnlock('test.soundscape');
    const g2 = createAudioGestureUnlock('test.stings');
    const sb = attachAudioSoundscape(app, g1);
    const st = attachAudioStings(app, g2);
    try {
      for (let i = 0; i < 8; i++) await Promise.resolve();

      for (const fn of [...(winListeners.get('pointerdown') ?? [])]) {
        fn({ type: 'pointerdown' } as Event);
      }

      // Neither soundscape nor stings creates AudioNodes synchronously in the gesture/resume turn.
      expect(createGain).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(pendingYields.length).toBeGreaterThanOrEqual(1), {
        interval: 1,
        timeout: 2_000,
      });
      expect(createGain).not.toHaveBeenCalled();

      while (pendingYields.length > 0) {
        pendingYields.shift()?.();
        for (let i = 0; i < 6; i++) await Promise.resolve();
      }
      await vi.waitFor(() => expect(createGain).toHaveBeenCalled(), {
        interval: 1,
        timeout: 2_000,
      });
    } finally {
      sb.dispose();
      st.dispose();
      g1.dispose();
      g2.dispose();
      while (pendingYields.length > 0) {
        pendingYields.shift()?.();
        for (let i = 0; i < 4; i++) await Promise.resolve();
      }
    }
  });

  it('splits audio-director post-unlock engine startup into 2-engine slices', async () => {
    const winListeners = new Map<string, Set<EventListener>>();
    const pendingYields: Array<() => void> = [];
    vi.stubGlobal('AudioWorkletNode', function FakeAudioWorkletNode(this: Record<string, unknown>) {
      this.port = { postMessage() {}, onmessage: null, close() {} };
      this.connect = () => {};
      this.disconnect = () => {};
    });
    vi.stubGlobal('scheduler', {
      yield: () =>
        new Promise<void>((resolve) => {
          pendingYields.push(resolve);
        }),
    });

    const win = {
      addEventListener(type: string, fn: EventListener) {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        winListeners.get(type)?.delete(fn);
      },
    } as unknown as Window & Record<string, unknown>;

    const app = {
      spec: makeSpec(),
      flags: ['audio-director'],
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 0, u: 0, h: 10 }, look: [0, 0] }),
      readCurrentView: () => ({ timeS: 32_832 }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachAudioDirector(app, {
      win,
      doc: null,
      storage: null,
      pollMs: 0,
      lightMod: null,
      worldgenMod: null,
    });
    try {
      for (const fn of [...(winListeners.get('pointerdown') ?? [])]) {
        fn({ type: 'pointerdown' } as Event);
      }
      expect(pendingYields).toHaveLength(1);

      // First yield runs startSubsystems which enqueues 11 small 1-2 engine waves.
      pendingYields.shift()?.();
      for (let i = 0; i < 6; i++) await Promise.resolve();
      let drainedWaves = 0;
      while (pendingYields.length > 0) {
        pendingYields.shift()?.();
        drainedWaves += 1;
        for (let i = 0; i < 4; i++) await Promise.resolve();
      }
      expect(drainedWaves).toBeGreaterThanOrEqual(11);
    } finally {
      ctrl.stop();
      while (pendingYields.length > 0) {
        pendingYields.shift()?.();
        for (let i = 0; i < 4; i++) await Promise.resolve();
      }
    }
  });

  it('yields before non-high mountLazyFlag callbacks when scheduler.yield is present and keeps world-screens init deferred', async () => {
    const pendingYields: Array<() => void> = [];
    vi.stubGlobal('scheduler', {
      yield: () =>
        new Promise<void>((resolve) => {
          pendingYields.push(resolve);
        }),
    });

    const q = createBudgetedYieldQueue({
      budgetMs: 8,
      yieldFn: () =>
        new Promise<void>((resolve) => {
          pendingYields.push(resolve);
        }),
    });
    const qEvents: string[] = [];
    q.enqueue(() => qEvents.push('yielded-job'), { yieldBeforeJob: true });
    expect(qEvents).toEqual([]);
    pendingYields.shift()?.();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(qEvents).toEqual(['yielded-job']);

    const order: string[] = [];
    // High priority runs immediately when slice is free.
    mountLazyFlag(
      () => Promise.resolve({ id: 'high-mod' }),
      (m) => order.push(m.id),
      { priority: 'high' },
    );
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(order).toEqual(['high-mod']);
    expect(pendingYields).toHaveLength(0);

    // Non-high mount yields off import().then when scheduler.yield() is present.
    mountLazyFlag(
      () => Promise.resolve({ id: 'normal-mod' }),
      (m) => order.push(m.id),
    );
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(order).toEqual(['high-mod']);
    expect(pendingYields.length).toBeGreaterThanOrEqual(1);

    pendingYields.shift()?.();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(order).toEqual(['high-mod', 'normal-mod']);

    // world-screens deferHeavyInit executes zero DOM setup synchronously before yieldFn().
    const querySelector = vi.fn(() => null);
    const app = {
      spec: makeSpec(),
      fovDeg: 80,
      flags: ['world-screens'],
      readLiveView: () => null,
      readCurrentView: () => null,
      onRingChange: () => () => {},
      exitPointerLock: () => {},
    } as unknown as App;
    let releaseWorldScreens!: () => void;
    const ws = attachWorldScreens(app, {
      doc: { querySelector, createElement: vi.fn() } as unknown as Document,
      deferHeavyInit: true,
      yieldFn: () =>
        new Promise<void>((resolve) => {
          releaseWorldScreens = resolve;
        }),
    });
    expect(querySelector).not.toHaveBeenCalled();
    ws.stop();
    releaseWorldScreens?.();
  });

  it('consolidation #6669: shares one keydown listener and one AudioContext across fauna, building, transit, craft & soundscape with zero sync subscriber work', async () => {
    const winListeners = new Map<string, Set<EventListener>>();
    const passiveKeydownListeners = new Set<EventListener>();
    const pendingYields: Array<() => void> = [];
    let ctorCalls = 0;
    let resumeCalls = 0;
    let closeCalls = 0;
    let createGainCalls = 0;
    let addModuleCalls = 0;

    class SharedKeydownCtx {
      state: 'suspended' | 'running' | 'closed' = 'suspended';
      sampleRate = 48_000;
      currentTime = 0;
      destination = {};
      audioWorklet = {
        addModule: vi.fn(async () => {
          addModuleCalls += 1;
        }),
      };
      createGain = vi.fn(() => {
        createGainCalls += 1;
        return {
          gain: { value: 0.25, setTargetAtTime: vi.fn() },
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
      });
      resume = vi.fn(async () => {
        resumeCalls += 1;
        this.state = 'running';
      });
      close = vi.fn(async () => {
        closeCalls += 1;
        this.state = 'closed';
      });
      constructor() {
        ctorCalls += 1;
      }
    }

    vi.stubGlobal('AudioContext', SharedKeydownCtx);
    vi.stubGlobal('AudioWorkletNode', function FakeAudioWorkletNode(this: Record<string, unknown>) {
      this.port = { postMessage() {}, onmessage: null, close() {} };
      this.connect = () => {};
      this.disconnect = () => {};
    });
    vi.stubGlobal('scheduler', {
      yield: () =>
        new Promise<void>((resolve) => {
          pendingYields.push(resolve);
        }),
    });

    const win = {
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
      addEventListener(type: string, fn: EventListener, opts?: AddEventListenerOptions | boolean) {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn);
        if (type === 'keydown' && typeof opts === 'object' && opts?.passive === true) {
          passiveKeydownListeners.add(fn);
        }
      },
      removeEventListener(type: string, fn: EventListener) {
        winListeners.get(type)?.delete(fn);
        if (type === 'keydown') passiveKeydownListeners.delete(fn);
      },
      dispatchEvent() {
        return true;
      },
    } as unknown as Window;
    const doc = {
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return true;
      },
    } as unknown as Document;
    const spec = ringSpecFromName('amber-reach').spec;
    const app = {
      spec,
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 0, u: 0, h: 12 }, look: [0, 0] }),
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as App;

    const soundscapeGesture = createAudioGestureUnlock('flag.audio-soundscape', true, {
      target: win,
    });
    let soundscapeCtx: AudioContext | null = null;
    soundscapeGesture.onUnlock(() => {
      soundscapeCtx = soundscapeGesture.takeContext();
    });
    const fauna = attachFaunaExperience(app, { win, doc, intervalMs: 0 });
    const building = createBuildingAudioBridge({
      win,
      doc,
      enableAudio: true,
      storage: null,
    });
    building.sync(
      [],
      { sheltered: false, shelterCenter: null, radiusM: 0, wallCount: 0, roofCount: 0 },
      spec,
      undefined,
    );
    const transit = createTransitAudioBridge({
      win,
      doc,
      enableAudio: true,
      storage: null,
      spec,
    });
    const craft = attachCraftAudio(app, { win, doc, storage: null });

    try {
      // All 5 audio subsystems share ONE gesture-unlock listener set in boot-shared (not 5!).
      expect(passiveKeydownListeners.size).toBe(1);
      expect(winListeners.get('pointerdown')?.size).toBe(1);
      expect(winListeners.get('touchend')?.size).toBe(1);
      expect(winListeners.get('click')?.size).toBe(1);
      expect(ctorCalls).toBe(0);

      // Escape and held repeat keydown events must do zero AudioContext work.
      for (const fn of [...passiveKeydownListeners]) {
        fn({ type: 'keydown', key: 'Escape', repeat: false } as unknown as Event);
        fn({ type: 'keydown', key: 'w', code: 'KeyW', repeat: true } as unknown as Event);
      }
      expect(ctorCalls).toBe(0);
      expect(resumeCalls).toBe(0);

      // First genuine keydown allocates & resumes ONE AudioContext synchronously (WebKit-safe)
      // and defers all 5 subscriber startups off the keydown frame via scheduler.yield().
      for (const fn of [...passiveKeydownListeners]) {
        fn({ type: 'keydown', key: 'w', code: 'KeyW', repeat: false } as unknown as Event);
      }
      expect(ctorCalls).toBe(1);
      expect(resumeCalls).toBe(1);
      expect(soundscapeCtx).toBeNull();
      expect(transit.unlocked()).toBe(false);
      expect(createGainCalls).toBe(0);
      expect(addModuleCalls).toBe(0);
      expect(pendingYields.length).toBeGreaterThanOrEqual(1);

      // Draining yielded slices unlocks every subsystem on the SINGLE shared AudioContext.
      for (let step = 0; step < 30 && pendingYields.length > 0; step += 1) {
        pendingYields.shift()?.();
        for (let m = 0; m < 6; m += 1) await Promise.resolve();
      }
      expect(ctorCalls).toBe(1);
      expect(soundscapeCtx).toBeInstanceOf(SharedKeydownCtx);
      expect(transit.unlocked()).toBe(true);
      expect(fauna.stepNow()?.unlockedAudio).toBe(true);

      // Partial teardown of feature bridges must never close the shared AudioContext.
      fauna.stop();
      building.stop();
      transit.stop();
      craft.stop();
      expect(closeCalls).toBe(0);

      // Final borrower releasing closes the shared AudioContext once cleanly.
      releaseUnlockedAudioContext(soundscapeCtx, soundscapeGesture);
      soundscapeGesture.dispose();
      expect(closeCalls).toBe(1);
    } finally {
      fauna.stop();
      building.stop();
      transit.stop();
      craft.stop();
      releaseUnlockedAudioContext(soundscapeCtx, soundscapeGesture);
      soundscapeGesture.dispose();
      while (pendingYields.length > 0) pendingYields.shift()?.();
      await Promise.resolve();
    }
  });

  it('ignores Escape and repeat keydown events in unlockAudioContextOnGesture while unlocking genuine keys (#6669)', () => {
    const listeners = new Map<string, Set<EventListener>>();
    const target = {
      addEventListener(type: string, fn: EventListener) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        listeners.get(type)?.delete(fn);
      },
    };
    const attempts: string[] = [];
    const handle = unlockAudioContextOnGesture(
      (ev) => {
        attempts.push((ev as KeyboardEvent | undefined)?.key ?? ev?.type ?? 'trigger');
        return true;
      },
      { target },
    );

    try {
      for (const fn of [...(listeners.get('keydown') ?? [])]) {
        fn({ type: 'keydown', key: 'Escape', repeat: false } as unknown as Event);
        fn({ type: 'keydown', key: 'w', repeat: true } as unknown as Event);
      }
      expect(attempts).toEqual([]);
      expect(listeners.get('keydown')?.size).toBe(1);

      for (const fn of [...(listeners.get('keydown') ?? [])]) {
        fn({ type: 'keydown', key: 'w', repeat: false } as unknown as Event);
      }
      expect(attempts).toEqual(['w']);
      expect(listeners.get('keydown')?.size ?? 0).toBe(0);
    } finally {
      handle.dispose();
    }
  });
});
