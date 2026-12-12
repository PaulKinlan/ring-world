import { describe, expect, it, vi } from 'vitest';
import {
  isPressurePolicyAllowed,
  type PressureSample,
  type PressureUnavailableReason,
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
    const { FakeObserver, made } = fakeApi({ reject: true });
    const doc = fakeDoc();
    const unavailable: PressureUnavailableReason[] = [];
    const stop = watchPressure(
      () => {},
      { PressureObserver: FakeObserver, doc },
      { onUnavailable: (r) => unavailable.push(r) },
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(unavailable).toEqual(['observe-refused']);
    expect(doc.listeners.size).toBe(0);
    doc.setHidden(true);
    doc.setHidden(false);
    expect(made).toHaveLength(1);
    expect(unavailable).toEqual(['observe-refused']);
    expect(() => stop()).not.toThrow();
  });

  it('skips PressureObserver and fires onUnavailable("policy") when Permissions Policy blocks compute-pressure', () => {
    const { FakeObserver, made } = fakeApi();
    const doc = {
      ...fakeDoc(),
      permissionsPolicy: { allowsFeature: (f: string) => f !== 'compute-pressure' },
    };
    const unavailable: PressureUnavailableReason[] = [];
    const stop = watchPressure(
      () => {},
      { PressureObserver: FakeObserver, doc },
      { onUnavailable: (r) => unavailable.push(r) },
    );
    expect(made).toHaveLength(0);
    expect(doc.listeners.size).toBe(0);
    expect(unavailable).toEqual(['policy']);
    expect(() => stop()).not.toThrow();
  });

  it('skips PressureObserver and fires onUnavailable("policy") when Feature Policy blocks compute-pressure', () => {
    const { FakeObserver, made } = fakeApi();
    const doc = {
      ...fakeDoc(),
      featurePolicy: { allowsFeature: (f: string) => f !== 'compute-pressure' },
    };
    const unavailable: PressureUnavailableReason[] = [];
    watchPressure(
      () => {},
      { PressureObserver: FakeObserver, doc },
      { onUnavailable: (r) => unavailable.push(r) },
    );
    expect(isPressurePolicyAllowed(doc)).toBe(false);
    expect(made).toHaveLength(0);
    expect(unavailable).toEqual(['policy']);
  });

  it('checks permissions.query and skips observe() when denied', async () => {
    const { FakeObserver, made } = fakeApi();
    const doc = fakeDoc();
    const unavailable: PressureUnavailableReason[] = [];
    const query = vi.fn(async () => ({ state: 'denied' }));
    watchPressure(
      () => {},
      { PressureObserver: FakeObserver, doc, permissions: { query } },
      { onUnavailable: (r) => unavailable.push(r) },
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(query).toHaveBeenCalledWith({ name: 'compute-pressure' });
    expect(made).toHaveLength(0);
    expect(doc.listeners.size).toBe(0);
    expect(unavailable).toEqual(['permission']);
    doc.setHidden(false);
    expect(made).toHaveLength(0);
    expect(unavailable).toEqual(['permission']);
  });

  it('falls back to observe() when permissions.query rejects with TypeError', async () => {
    const { FakeObserver, made } = fakeApi();
    const unavailable: PressureUnavailableReason[] = [];
    const query = vi.fn(async () => {
      throw new TypeError('unknown permission');
    });
    watchPressure(
      () => {},
      { PressureObserver: FakeObserver, doc: fakeDoc(), permissions: { query } },
      { onUnavailable: (r) => unavailable.push(r) },
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(made).toHaveLength(1);
    expect([...(made[0]?.observing ?? [])]).toEqual(['cpu']);
    expect(unavailable).toEqual([]);
  });

  it('observes cleanly when permissions.query grants compute-pressure', async () => {
    const { FakeObserver, made } = fakeApi();
    const unavailable: PressureUnavailableReason[] = [];
    watchPressure(
      () => {},
      {
        PressureObserver: FakeObserver,
        doc: fakeDoc(),
        permissions: { query: async () => ({ state: 'granted' }) },
      },
      { onUnavailable: (r) => unavailable.push(r) },
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(made).toHaveLength(1);
    expect([...(made[0]?.observing ?? [])]).toEqual(['cpu']);
    expect(unavailable).toEqual([]);
  });

  it('suppresses observer creation and onUnavailable if stopped before permissions.query resolves', async () => {
    const { FakeObserver, made } = fakeApi();
    const unavailable: PressureUnavailableReason[] = [];
    let resolveQuery!: (v: { state: string }) => void;
    const stop = watchPressure(
      () => {},
      {
        PressureObserver: FakeObserver,
        doc: fakeDoc(),
        permissions: {
          query: () =>
            new Promise((resolve) => {
              resolveQuery = resolve;
            }),
        },
      },
      { onUnavailable: (r) => unavailable.push(r) },
    );
    stop();
    resolveQuery({ state: 'denied' });
    await Promise.resolve();
    await Promise.resolve();
    expect(made).toHaveLength(0);
    expect(unavailable).toEqual([]);
  });

  it('does not call onUnavailable when PressureObserver is missing', () => {
    const unavailable: PressureUnavailableReason[] = [];
    watchPressure(() => {}, {}, { onUnavailable: (r) => unavailable.push(r) });
    expect(unavailable).toEqual([]);
  });
});
