import { createFaunaAudioController } from '@arcward/audio';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachAudioDirector } from '../audio-director/boot.ts';
import { attachFaunaExperience } from '../fauna/boot.ts';
import { hasAudioSoundscapeActive } from '../flags/underground-caves.ts';
import { createBudgetedYieldQueue, mountLazyFlag } from '../skeleton/frame-yield.ts';
import { attachWorldScreens } from '../world-screens/boot.ts';
import { createAudioGestureUnlock } from './gesture-unlock.ts';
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
});
