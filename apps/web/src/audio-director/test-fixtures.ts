import type { RingPos, RingSpec, StarClass } from '@arcward/core';
import type { App, AppRingUpdate, LiveViewPose } from '../app.ts';

type Listener = (ev: Event) => void;

export class FakeEventTarget {
  readonly listeners = new Map<string, Set<Listener>>();
  readonly dispatched: Array<{ type: string; detail: unknown }> = [];
  queryMatch: Record<string, object | null> = {};

  addEventListener(type: string, fn: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(ev: Event): boolean {
    const detail = (ev as CustomEvent<unknown>).detail;
    this.dispatched.push({ type: ev.type, detail });
    const set = this.listeners.get(ev.type);
    if (set) {
      for (const fn of Array.from(set)) fn(ev);
    }
    return true;
  }

  emit(type: string, detail?: unknown): void {
    this.dispatchEvent({ type, detail } as unknown as Event);
  }

  querySelector(selector: string): object | null {
    return this.queryMatch[selector] ?? null;
  }
}

export function makeSpec(overrides: Partial<RingSpec> & { starClass?: StarClass } = {}): RingSpec {
  const { starClass = 'yellow', ...rest } = overrides;
  return {
    gen: '1',
    name: 'amber-arch',
    seed: 0x1234_5678n,
    ringClass: 'orbital',
    radiusM: 3e9,
    widthM: 1_600_000,
    circumferenceM: 18_849_555_921,
    rimWallHeightM: 1_600_000,
    gravityG: 1,
    spinMps: 171_500,
    rotationS: 109_900,
    star: {
      starClass,
      luminositySun: 1,
      colorRGB: [1, 0.96, 0.9],
      angularRadiusRad: 0.0046,
    },
    light: {
      kind: 'squares',
      plates: {
        count: 12,
        plateRadiusM: 1.5e9,
        angularLength: 0.25,
        periodS: 86_400,
        phase: 0,
      },
    },
    oceanFraction: 0.4,
    atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    condition: 'pristine',
    ...rest,
  };
}

export function createFakeApp(initialSpec: RingSpec = makeSpec()) {
  const simHandlers = new Map<string, Set<(msg: unknown) => void>>();
  const ringHandlers = new Set<(next: AppRingUpdate) => void>();

  let currentSpec = initialSpec;
  let liveView: LiveViewPose = {
    tick: 1,
    pos: { ts0: 0, s: 100, u: 0, h: 10 },
    look: [0, 0],
  };

  const app = {
    get spec() {
      return currentSpec;
    },
    readLiveView: () => liveView,
    readCurrentView: () => ({
      pos: liveView.pos,
      look: liveView.look,
      timeS: 42,
      mode: 'walk' as const,
    }),
    sim: {
      on(type: string, fn: (msg: unknown) => void) {
        let set = simHandlers.get(type);
        if (!set) {
          set = new Set();
          simHandlers.set(type, set);
        }
        set.add(fn);
        return () => {
          simHandlers.get(type)?.delete(fn);
        };
      },
    },
    onRingChange(fn: (next: AppRingUpdate) => void) {
      ringHandlers.add(fn);
      return () => {
        ringHandlers.delete(fn);
      };
    },
  } as unknown as App;

  return {
    app,
    setLivePose(pos: RingPos, look: readonly [number, number] = [0, 0]) {
      liveView = { tick: liveView.tick + 1, pos, look };
    },
    emitSim(type: string, msg: unknown) {
      const set = simHandlers.get(type);
      if (!set) return;
      for (const fn of Array.from(set)) fn(msg);
    },
    swapRing(nextSpec: RingSpec) {
      currentSpec = nextSpec;
      const update = {
        spec: nextSpec,
        timeS: 0,
      } as unknown as AppRingUpdate;
      for (const fn of Array.from(ringHandlers)) fn(update);
    },
  };
}
