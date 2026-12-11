import { describe, expect, it } from 'vitest';
import {
  type PressureSample,
  pressureLevel,
  pressureSources,
  watchPressure,
} from './watch.ts';

type Cb = (records: { source: string; state: string; time: number }[]) => void;

/** A stand-in for the browser's PressureObserver that the test drives by hand. */
function fakeApi(opts: { knownSources?: readonly string[]; reject?: boolean } = {}) {
  const made: FakeObserver[] = [];
  class FakeObserver {
    static knownSources = opts.knownSources ?? ['cpu'];
    readonly observing = new Set<string>();
    readonly options: unknown[] = [];
    readonly cb: Cb;
    constructor(cb: Cb) {
      this.cb = cb;
      made.push(this);
    }
    observe(source: string, options?: unknown): Promise<void> {
      if (opts.reject) return Promise.reject(new DOMException('no', 'NotAllowedError'));
      this.observing.add(source);
      this.options.push(options);
      return Promise.resolve();
    }
    disconnect(): void {
      this.observing.clear();
    }
  }
  return { FakeObserver, made };
}

function fakeDoc(hidden = false) {
  const listeners = new Set<() => void>();
  return {
    hidden,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    setHidden(h: boolean) {
      this.hidden = h;
      for (const fn of [...listeners]) fn();
    },
    listeners,
  };
}

describe('pressureLevel', () => {
  it('maps the four states to 0 to 3', () => {
    expect(['nominal', 'fair', 'serious', 'critical'].map(pressureLevel)).toEqual([0, 1, 2, 3]);
  });
  it('gives undefined for a state it does not know', () => {
    expect(pressureLevel('melting')).toBeUndefined();
  });
});

describe('pressureSources', () => {
  it('is empty where the API is missing', () => {
    expect(pressureSources({})).toEqual([]);
  });
  it('lists what the browser says it knows', () => {
    const { FakeObserver } = fakeApi({ knownSources: ['cpu', 'thermals'] });
    expect(pressureSources({ PressureObserver: FakeObserver })).toEqual(['cpu', 'thermals']);
  });
});

describe('watchPressure', () => {
  it('is a no-op where the API is missing', () => {
    const seen: PressureSample[] = [];
    const doc = fakeDoc();
    const stop = watchPressure((s) => seen.push(s), { doc });
    expect(doc.listeners.size).toBe(0);
    expect(() => stop()).not.toThrow();
    expect(seen).toEqual([]);
  });

  it('reports the state, source and time of each change, once a second', () => {
    const { FakeObserver, made } = fakeApi();
    const seen: PressureSample[] = [];
    watchPressure((s) => seen.push(s), { PressureObserver: FakeObserver, doc: fakeDoc() });
    expect(made).toHaveLength(1);
    expect([...(made[0]?.observing ?? [])]).toEqual(['cpu']);
    expect(made[0]?.options).toEqual([{ sampleInterval: 1000 }]);
    made[0]?.cb([
      { source: 'cpu', state: 'fair', time: 10 },
      { source: 'cpu', state: 'serious', time: 20 },
    ]);
    expect(seen).toEqual([
      { state: 'fair', source: 'cpu', at: 10 },
      { state: 'serious', source: 'cpu', at: 20 },
    ]);
  });

  it('drops a record whose state it does not know', () => {
    const { FakeObserver, made } = fakeApi();
    const seen: PressureSample[] = [];
    watchPressure((s) => seen.push(s), { PressureObserver: FakeObserver, doc: fakeDoc() });
    made[0]?.cb([{ source: 'cpu', state: 'melting', time: 1 }]);
    expect(seen).toEqual([]);
  });

  it('stops observing when the page is hidden and starts again when it is shown', () => {
    const { FakeObserver, made } = fakeApi();
    const doc = fakeDoc();
    watchPressure(() => {}, { PressureObserver: FakeObserver, doc });
    doc.setHidden(true);
    expect(made[0]?.observing.size).toBe(0);
    doc.setHidden(false);
    expect([...(made.at(-1)?.observing ?? [])]).toEqual(['cpu']);
  });

  it('does not observe while the page starts hidden', () => {
    const { FakeObserver, made } = fakeApi();
    watchPressure(() => {}, { PressureObserver: FakeObserver, doc: fakeDoc(true) });
    expect(made.every((o) => o.observing.size === 0)).toBe(true);
  });

  it('stop disconnects, stops listening and silences late records', () => {
    const { FakeObserver, made } = fakeApi();
    const doc = fakeDoc();
    const seen: PressureSample[] = [];
    const stop = watchPressure((s) => seen.push(s), { PressureObserver: FakeObserver, doc });
    stop();
    expect(made[0]?.observing.size).toBe(0);
    expect(doc.listeners.size).toBe(0);
    made[0]?.cb([{ source: 'cpu', state: 'fair', time: 1 }]);
    doc.setHidden(false);
    expect(seen).toEqual([]);
    expect(made).toHaveLength(1);
  });

  it('survives a browser that refuses to observe', async () => {
    const { FakeObserver } = fakeApi({ reject: true });
    const stop = watchPressure(() => {}, { PressureObserver: FakeObserver, doc: fakeDoc() });
    await Promise.resolve();
    await Promise.resolve();
    expect(() => stop()).not.toThrow();
  });
});
