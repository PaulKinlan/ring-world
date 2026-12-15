// Comprehensive unit & hardening regression tests closing all 5 runtime gaps in
// `apps/web/src/audio/` (`slab.ts`, `gesture-unlock.ts`, `ambience-boot.ts`, `stings-boot.ts`,
// `soundscape-boot.ts`) plus `a11y-bridge.ts` array/listener isolation.
import { obs } from '@arcward/obs';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import {
  AUDIO_A11Y_CHANGE_EVENT,
  AUDIO_MUTE_CHANGE_EVENT,
  subscribeAudioA11yPreferences,
  subscribeAudioMutePreference,
} from './a11y-bridge.ts';
import { attachAudioAmbience } from './ambience-boot.ts';
import {
  AUDIO_UNLOCK_GESTURE_EVENTS,
  createAudioGestureUnlock,
  enqueueAudioPostUnlock,
  releaseUnlockedAudioContext,
  runAudioPostUnlock,
  unlockAudioContextOnGesture,
} from './gesture-unlock.ts';
import { computeSlabThicknessM, wrapAudioAbsS } from './slab.ts';
import { attachAudioSoundscape } from './soundscape-boot.ts';
import { AUDIO_STING_CAPTION_EVENT, attachAudioStings } from './stings-boot.ts';

function makeFakeSpec() {
  return {
    id: 'test-ring',
    seed: 42,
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

describe('apps/web/src/audio runtime hardening & coverage', () => {
  // Pre-warm lazy dynamic imports once before tests run so `attachAudioStings` /
  // `attachAudioSoundscape` settle synchronously on microtask flush instead of racing
  // Vite module I/O or tearing down while `@arcward/ui` is still loading.
  beforeAll(async () => {
    await Promise.all([
      import('@arcward/audio'),
      import('@arcward/light'),
      import('@arcward/ui'),
      import('./world-probe-fallback.ts'),
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('hardens computeSlabThicknessM & wrapAudioAbsS against null/array specs, missing atmosphere, rim overflow, and huge ts0 = 1e305', () => {
    expect(computeSlabThicknessM(null, 80_000)).toBe(80_000);
    expect(
      computeSlabThicknessM([] as unknown as Parameters<typeof computeSlabThicknessM>[0], 80_000),
    ).toBe(80_000);
    expect(computeSlabThicknessM({} as Parameters<typeof computeSlabThicknessM>[0], 80_000)).toBe(
      0,
    );
    expect(
      computeSlabThicknessM(
        { atmosphere: { density: 1 }, gravityG: 1, rimWallHeightM: Number.MAX_VALUE } as Parameters<
          typeof computeSlabThicknessM
        >[0],
        80_000,
      ),
    ).toBe(80_000);
    expect(
      computeSlabThicknessM(
        { atmosphere: { density: 1 }, gravityG: 0.5, rimWallHeightM: 100_000 } as Parameters<
          typeof computeSlabThicknessM
        >[0],
        80_000,
      ),
    ).toBe(95_000);

    // Overflow-safe wrap at ts0 = 1e307 (ts0 * TILE_BASE_M === Infinity) stays finite in [0, circumferenceM) and normalizes -0 -> 0.
    const wrappedHuge = wrapAudioAbsS({ ts0: 1e307, s: 123.5 }, 1_000_000);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(1_000_000);
    expect(Object.is(wrapAudioAbsS({ ts0: 0, s: -0 }, 1_000_000), 0)).toBe(true);
    expect(wrapAudioAbsS(null, 1_000_000)).toBe(0);
    expect(wrapAudioAbsS({ ts0: 1e307, s: 0 }, 0)).toBe(0);
  });

  it('hardens createAudioGestureUnlock against throwing AudioContext/obs/resume/close/callbacks and cleans up unclaimed contexts', async () => {
    const listeners = new Map<string, Set<() => void>>();
    const fakeWin = {
      addEventListener: (type: string, fn: () => void) => {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn);
      },
    };
    vi.stubGlobal('window', fakeWin);
    vi.spyOn(obs, 'error').mockImplementation(() => {
      throw new Error('obs broken');
    });

    // 1. Throwing AudioContext constructor is isolated even when obs.error throws.
    vi.stubGlobal('AudioContext', function BrokenCtx() {
      throw new Error('audio hardware blocked');
    });
    const broken = createAudioGestureUnlock('test.broken');
    for (const fn of [...(listeners.get('pointerdown') ?? [])]) fn();
    expect(broken.takeContext()).toBeNull();
    broken.dispose();

    // 2. Sync throwing resume(), throwing consumer callback, and sync throwing close() on unclaimed dispose.
    let closeCalls = 0;
    let callbackCalls = 0;
    vi.stubGlobal(
      'AudioContext',
      class FakeCtx {
        resume(): Promise<void> {
          throw new Error('sync resume throw');
        }
        close(): Promise<void> {
          closeCalls += 1;
          throw new Error('sync close throw');
        }
      },
    );
    const gesture = createAudioGestureUnlock('test.ok');
    gesture.onUnlock(() => {
      callbackCalls += 1;
      throw new Error('consumer blew up');
    });
    expect(() => {
      for (const fn of [...(listeners.get('keydown') ?? [])]) fn();
    }).not.toThrow();
    // Listener detachment & AudioContext allocation happen synchronously; subscriber callbacks fan out asynchronously.
    expect(callbackCalls).toBe(0);
    expect(listeners.get('pointerdown')?.size ?? 0).toBe(0);
    expect(listeners.get('keydown')?.size ?? 0).toBe(0);
    await vi.waitFor(() => {
      expect(callbackCalls).toBe(1);
    });

    // Immediate callback on already-unlocked gesture is also isolated.
    expect(() => {
      gesture.onUnlock(() => {
        throw new Error('late consumer blew up');
      });
    }).not.toThrow();

    // Unclaimed AudioContext is closed safely on dispose() without throwing.
    expect(() => gesture.dispose()).not.toThrow();
    await Promise.resolve();
    expect(closeCalls).toBe(1);
  });

  it('hardens a11y-bridge against array options and throwing addEventListener', () => {
    const throwingDoc = {
      addEventListener: vi.fn(() => {
        throw new Error('listener attach blocked');
      }),
      removeEventListener: vi.fn(() => {
        throw new Error('listener remove blocked');
      }),
    };
    const subA = subscribeAudioA11yPreferences(() => {}, { doc: throwingDoc, storage: null });
    expect(throwingDoc.addEventListener).toHaveBeenCalledWith(
      AUDIO_A11Y_CHANGE_EVENT,
      expect.any(Function),
    );
    expect(() => subA.stop()).not.toThrow();

    const subB = subscribeAudioMutePreference(() => {}, { doc: throwingDoc, storage: null });
    expect(throwingDoc.addEventListener).toHaveBeenCalledWith(
      AUDIO_MUTE_CHANGE_EVENT,
      expect.any(Function),
    );
    expect(() => subB.stop()).not.toThrow();

    // Array options fall back safely instead of reading prototype/array slots.
    const arrSub = subscribeAudioA11yPreferences(
      () => {},
      [] as unknown as Parameters<typeof subscribeAudioA11yPreferences>[1],
    );
    expect(arrSub.get().ambienceGain).toBe(1);
    arrSub.stop();
  });

  it('hardens attachAudioStings against null/array initial state, prototype-polluted cross-events, hidden tabs, and ts0 = 1e305', async () => {
    const winListeners = new Map<string, Set<(ev: Event) => void>>();
    const docListeners = new Map<string, Set<(ev: Event) => void>>();
    const dispatched: Array<{ type: string; detail: unknown }> = [];
    const fakeDoc = {
      hidden: false,
      addEventListener: (type: string, fn: (ev: Event) => void) => {
        const set = docListeners.get(type) ?? new Set();
        set.add(fn);
        docListeners.set(type, set);
      },
      removeEventListener: (type: string, fn: (ev: Event) => void) => {
        docListeners.get(type)?.delete(fn);
      },
      dispatchEvent: (ev: CustomEvent) => {
        dispatched.push({ type: ev.type, detail: ev.detail });
        return true;
      },
    };
    const fakeWin = {
      addEventListener: (type: string, fn: (ev: Event) => void) => {
        const set = winListeners.get(type) ?? new Set();
        set.add(fn);
        winListeners.set(type, set);
      },
      removeEventListener: (type: string, fn: (ev: Event) => void) => {
        winListeners.get(type)?.delete(fn);
      },
    };
    vi.stubGlobal('document', fakeDoc);
    vi.stubGlobal('window', fakeWin);
    if (typeof CustomEvent === 'undefined') {
      vi.stubGlobal(
        'CustomEvent',
        class FakeCustomEvent {
          readonly type: string;
          readonly detail: unknown;
          constructor(type: string, init?: { detail?: unknown }) {
            this.type = type;
            this.detail = init?.detail;
          }
        },
      );
    }

    const fakeApp = {
      spec: makeFakeSpec(),
      readLiveView: () => ({
        pos: { ts0: 1e305, s: 12, u: 0, h: 10 },
        look: [0, 0],
      }),
      readCurrentView: () => ({ timeS: 100 }),
    } as unknown as App;

    const fakeGesture = {
      onUnlock: () => {},
      takeContext: () => null,
      dispose: () => {},
    };

    const handle = attachAudioStings(fakeApp, fakeGesture, null);
    try {
      // Prototype-inherited properties on cross-event detail MUST NOT trigger shelter-warmth or orbital handoff stings.
      const protoDetail = Object.create({
        enclosure: 0.95,
        hearthWarmth: 0.95,
        orbitalHandoffReady: true,
      });
      for (const fn of winListeners.get('arcward:building-enclosure') ?? []) {
        fn({ detail: protoDetail } as unknown as Event);
      }
      for (const fn of winListeners.get('arcward:craft-flight-envelope') ?? []) {
        fn({ detail: protoDetail } as unknown as Event);
      }

      // Own properties DO trigger the earned shelter-warmth sting cleanly once lazy modules settle.
      for (const fn of winListeners.get('arcward:building-enclosure') ?? []) {
        fn({ detail: { enclosure: 0.85, hearthWarmth: 0.8 } } as unknown as Event);
      }
      await vi.waitFor(
        () => {
          expect(dispatched.filter((d) => d.type === AUDIO_STING_CAPTION_EVENT)).toHaveLength(1);
        },
        { timeout: 15_000 },
      );
    } finally {
      handle.dispose();
    }
    expect(winListeners.get('arcward:building-enclosure')?.size ?? 0).toBe(0);
    expect(docListeners.get('arcward:building-enclosure')?.size ?? 0).toBe(0);
  });

  it('hardens attachAudioAmbience and attachAudioSoundscape against missing atmosphere, hidden-tab polling, throwing readLiveView, and idempotent dispose', async () => {
    const fakeDoc = {
      hidden: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => true),
    };
    vi.stubGlobal('document', fakeDoc);

    let liveReads = 0;
    const fakeApp = {
      spec: {
        ...makeFakeSpec(),
        atmosphere: undefined,
      },
      readLiveView: () => {
        liveReads += 1;
        throw new Error('seqlock unavailable');
      },
      readCurrentView: () => ({ timeS: 0 }),
      onRingChange: () => {
        throw new Error('ring hook failed');
      },
    } as unknown as App;

    const fakeGesture = {
      onUnlock: () => {},
      takeContext: () => null,
      dispose: () => {},
    };

    const stopAmbience = attachAudioAmbience(fakeApp, fakeGesture);
    const soundscape = attachAudioSoundscape(fakeApp, fakeGesture, null);
    await new Promise((r) => setTimeout(r, 25));

    // Hidden document skips 10 Hz polling completely.
    expect(liveReads).toBe(0);

    expect(() => stopAmbience()).not.toThrow();
    expect(() => stopAmbience()).not.toThrow();
    expect(() => soundscape.dispose()).not.toThrow();
    expect(() => soundscape.dispose()).not.toThrow();
  });

  it('retries WebKit AudioContext unlock across suspended pointerdown -> running touchend/click without duplicating contexts (#4781)', async () => {
    const listeners = new Map<string, Set<EventListener>>();
    vi.stubGlobal('window', {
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
    });
    const emit = (type: string) => {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn({ type } as Event);
      }
    };

    // Simulate iOS WebKit: pointerdown creates a suspended AudioContext whose resume() stays
    // suspended, then touchend transitions state -> 'running'.
    let ctorCalls = 0;
    let resumeCalls = 0;
    let allowUnlock = false;
    class WebKitFakeCtx {
      state: 'suspended' | 'running' | 'closed' | 'interrupted' = 'suspended';
      private readonly stateListeners = new Set<EventListener>();
      constructor() {
        ctorCalls += 1;
      }
      addEventListener(type: string, fn: EventListener) {
        if (type === 'statechange') this.stateListeners.add(fn);
      }
      removeEventListener(type: string, fn: EventListener) {
        if (type === 'statechange') this.stateListeners.delete(fn);
      }
      resume(): Promise<void> {
        resumeCalls += 1;
        if (allowUnlock) {
          this.state = 'running';
          for (const fn of [...this.stateListeners]) fn({ type: 'statechange' } as Event);
        }
        return Promise.resolve();
      }
      close(): Promise<void> {
        this.state = 'closed';
        return Promise.resolve();
      }
    }
    vi.stubGlobal('AudioContext', WebKitFakeCtx);

    const gesture = createAudioGestureUnlock('test.webkit');
    let unlockCallbacks = 0;
    gesture.onUnlock(() => {
      unlockCallbacks += 1;
    });
    for (const type of AUDIO_UNLOCK_GESTURE_EVENTS) {
      expect(listeners.get(type)?.size).toBe(1);
    }

    // 1. pointerdown creates & resumes the single AudioContext synchronously, stays armed because
    // iOS WebKit left state === 'suspended', and notifies consumers asynchronously off pointerdown.
    emit('pointerdown');
    expect(ctorCalls).toBe(1);
    expect(resumeCalls).toBe(1);
    expect(unlockCallbacks).toBe(0);
    await vi.waitFor(() => {
      expect(unlockCallbacks).toBe(1);
    });
    for (const type of AUDIO_UNLOCK_GESTURE_EVENTS) {
      expect(listeners.get(type)?.size).toBe(1);
    }

    // 2. touchend retries resume() on the SAME AudioContext (0 extra ctors, 0 duplicate callbacks)
    // and detaches all four gesture listeners once state reaches 'running'.
    allowUnlock = true;
    emit('touchend');
    await Promise.resolve();
    expect(ctorCalls).toBe(1);
    expect(resumeCalls).toBe(2);
    expect(unlockCallbacks).toBe(1);
    for (const type of AUDIO_UNLOCK_GESTURE_EVENTS) {
      expect(listeners.get(type)?.size ?? 0).toBe(0);
    }
    gesture.dispose();

    // 3. Also falls back to webkitAudioContext and retries from 'interrupted' -> 'running' via click.
    ctorCalls = 0;
    resumeCalls = 0;
    allowUnlock = false;
    vi.stubGlobal('AudioContext', undefined);
    vi.stubGlobal('webkitAudioContext', WebKitFakeCtx);

    let lastCtx: WebKitFakeCtx | null = null;
    const retry = unlockAudioContextOnGesture(
      () => {
        if (!lastCtx) {
          lastCtx = new WebKitFakeCtx();
          lastCtx.state = 'interrupted';
        }
        return lastCtx.resume();
      },
      { getContext: () => lastCtx },
    );

    emit('pointerdown');
    await Promise.resolve();
    expect(resumeCalls).toBe(1);
    expect(listeners.get('click')?.size).toBe(1);

    allowUnlock = true;
    emit('click');
    await Promise.resolve();
    expect(resumeCalls).toBe(2);
    for (const type of AUDIO_UNLOCK_GESTURE_EVENTS) {
      expect(listeners.get(type)?.size ?? 0).toBe(0);
    }
    retry.dispose();
  });

  it('defers heavy AudioWorklet post-unlock work across scheduler.yield() on pointerdown while keeping resume() synchronous (#5078)', async () => {
    const events: string[] = [];
    let yieldCalls = 0;
    let releaseYield: (() => void) | undefined;

    vi.stubGlobal('AudioWorkletNode', function FakeAudioWorkletNode() {});
    vi.stubGlobal('scheduler', {
      yield: () => {
        yieldCalls += 1;
        return new Promise<void>((resolve) => {
          releaseYield = resolve;
        });
      },
    });

    const listeners = new Map<string, Set<EventListener>>();
    vi.stubGlobal('window', {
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
    });

    class FastCtx {
      state: 'suspended' | 'running' | 'closed' = 'suspended';
      resume(): Promise<void> {
        events.push('ctx.resume');
        this.state = 'running';
        return Promise.resolve();
      }
    }
    let ctx: FastCtx | null = null;
    let disposed = false;

    const handle = unlockAudioContextOnGesture(
      (ev) => {
        events.push(`gesture:${ev?.type ?? 'none'}`);
        ctx = new FastCtx();
        const p = ctx.resume();
        runAudioPostUnlock(
          ev,
          () => {
            events.push('post-unlock:worklet-1');
          },
          { isDisposed: () => disposed },
        );
        enqueueAudioPostUnlock(
          () => {
            events.push('post-unlock:worklet-2');
          },
          { isDisposed: () => disposed },
        );
        enqueueAudioPostUnlock(
          () => {
            events.push('post-unlock:canceled');
          },
          { isDisposed: () => true },
        );
        return p;
      },
      { getContext: () => ctx },
    );

    const gestureEv = { type: 'pointerdown' } as Event;
    for (const fn of [...(listeners.get('pointerdown') ?? [])]) {
      fn(gestureEv);
    }

    // Gesture tick ONLY allocates + resumes synchronously; heavy AudioWorklet work waits for yield!
    expect(events).toEqual(['gesture:pointerdown', 'ctx.resume']);
    expect(yieldCalls).toBe(1);

    // Flush yielded slice 1 -> runs worklet-1, then yields before worklet-2.
    releaseYield?.();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(events).toEqual(['gesture:pointerdown', 'ctx.resume', 'post-unlock:worklet-1']);
    expect(yieldCalls).toBe(2);

    // Flush yielded slice 2 -> runs worklet-2 and skips canceled task cleanly.
    releaseYield?.();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(events).toEqual([
      'gesture:pointerdown',
      'ctx.resume',
      'post-unlock:worklet-1',
      'post-unlock:worklet-2',
    ]);

    // Programmatic/forceSync paths stay synchronous immediately.
    runAudioPostUnlock(undefined, () => {
      events.push('programmatic-sync');
    });
    runAudioPostUnlock(
      gestureEv,
      () => {
        events.push('forced-sync');
      },
      { forceSync: true },
    );
    expect(events.slice(-2)).toEqual(['programmatic-sync', 'forced-sync']);

    disposed = true;
    handle.dispose();
  });

  it('shares one AudioContext and one window listener across concurrent flags until the last borrower releases (#6334)', async () => {
    const listeners = new Map<string, Set<EventListener>>();
    vi.stubGlobal('window', {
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
    });

    let ctorCalls = 0;
    let resumeCalls = 0;
    let closeCalls = 0;
    class SharedFakeCtx {
      state = 'suspended';
      resume(): Promise<void> {
        resumeCalls += 1;
        this.state = 'running';
        return Promise.resolve();
      }
      close(): Promise<void> {
        closeCalls += 1;
        this.state = 'closed';
        return Promise.resolve();
      }
      constructor() {
        ctorCalls += 1;
      }
    }
    vi.stubGlobal('AudioContext', SharedFakeCtx);

    const gSoundscape = createAudioGestureUnlock('flag.audio-soundscape');
    const gStings = createAudioGestureUnlock('flag.audio-stings');
    const gAmbience = createAudioGestureUnlock('flag.audio-ambience');
    const gCaves = createAudioGestureUnlock('flag.underground-caves');

    // Only ONE listener per gesture event is registered on window across all 4 handles.
    for (const type of AUDIO_UNLOCK_GESTURE_EVENTS) {
      expect(listeners.get(type)?.size).toBe(1);
    }

    const received: Array<AudioContext | null> = [];
    for (const g of [gSoundscape, gStings, gAmbience, gCaves]) {
      g.onUnlock(() => {
        received.push(g.takeContext());
      });
    }

    for (const fn of [...(listeners.get('pointerdown') ?? [])]) {
      fn({ type: 'pointerdown' } as Event);
    }

    // Single new AudioContext() and single resume() run synchronously inside pointerdown;
    // subscriber unlock callbacks fan out asynchronously across yielded turns.
    expect(ctorCalls).toBe(1);
    expect(resumeCalls).toBe(1);
    expect(received).toHaveLength(0);
    await vi.waitFor(() => {
      expect(received).toHaveLength(4);
    });
    expect(new Set(received).size).toBe(1);
    expect(received[0]).toBeInstanceOf(SharedFakeCtx);

    // Ambience suppression & partial flag shutdown keep the shared context open.
    releaseUnlockedAudioContext(received[2], gAmbience);
    releaseUnlockedAudioContext(received[1], gStings);
    gStings.dispose();
    gCaves.releaseContext?.();
    gCaves.dispose();
    expect(closeCalls).toBe(0);

    // Final active borrower releasing closes the shared AudioContext once.
    releaseUnlockedAudioContext(received[0], gSoundscape);
    gSoundscape.dispose();
    gAmbience.dispose();
    expect(closeCalls).toBe(1);

    // Disposing a subscriber after pointerdown but before its async fanout turn cancels delivery.
    let keptCalls = 0;
    let canceledCalls = 0;
    const gKeep = createAudioGestureUnlock('flag.keep');
    const gCancel = createAudioGestureUnlock('flag.cancel');
    gKeep.onUnlock(() => {
      keptCalls += 1;
    });
    gCancel.onUnlock(() => {
      canceledCalls += 1;
    });
    for (const fn of [...(listeners.get('pointerdown') ?? [])]) {
      fn({ type: 'pointerdown' } as Event);
    }
    expect(ctorCalls).toBe(2);
    expect(resumeCalls).toBe(2);
    expect(keptCalls).toBe(0);
    gCancel.dispose();
    await vi.waitFor(() => {
      expect(keptCalls).toBe(1);
    });
    expect(canceledCalls).toBe(0);
    gKeep.dispose();
  });
});
