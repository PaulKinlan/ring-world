import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { SoaringWindEngine } from './engine.ts';
import { startSoaringWind } from './start.ts';
import {
  computeSoaringWindTargets,
  emptySoaringWindSample,
  normalizeSoaringWindSeed,
  SOARING_WIND_PROCESSOR_NAME,
  sanitizeSoaringWindSample,
} from './types.ts';

function rms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i] ?? 0;
    sum += x * x;
  }
  return Math.sqrt(sum / Math.max(1, buf.length));
}

describe('packages/audio/src/soaring-wind (M2/M6 High-Altitude Soaring Wind & Stratospheric Thinning DSP)', () => {
  it('computes deterministic targets, stratospheric roll-off & exact vacuum silence', () => {
    // Low-altitude fast soaring with thermal + cloud deck produces strong active targets.
    const lowSoar = computeSoaringWindTargets(
      sanitizeSoaringWindSample(
        {
          airspeedMps: 95,
          altitudeM: 600,
          airDensity: 1,
          thermalLift: 0.75,
          cloudMoisture: 0.6,
          bankRad: 0.5,
          gain: 0.8,
        },
        emptySoaringWindSample(),
      ),
    );
    expect(lowSoar.active).toBe(true);
    expect(lowSoar.vacuumSilent).toBe(false);
    expect(lowSoar.wingWhistle).toBeGreaterThan(0.35);
    expect(lowSoar.wingWhistleHz).toBeGreaterThan(900);
    expect(lowSoar.thermalSwell).toBeGreaterThan(0.4);
    expect(lowSoar.cloudFlutter).toBeGreaterThan(0.3);
    expect(lowSoar.bankPan).toBeGreaterThan(0.15);

    // High-altitude stratospheric thinning rolls off wing whistle & effective density smoothly.
    const stratSoar = computeSoaringWindTargets(
      sanitizeSoaringWindSample(
        {
          airspeedMps: 95,
          altitudeM: 22_000,
          airDensity: 1,
          thermalLift: 0.75,
          cloudMoisture: 0.6,
          gain: 0.8,
        },
        emptySoaringWindSample(),
      ),
    );
    expect(stratSoar.effectiveDensity).toBeLessThan(lowSoar.effectiveDensity * 0.25);
    expect(stratSoar.wingWhistle).toBeLessThan(lowSoar.wingWhistle * 0.5);

    // Orbital altitude (>= 32 km) or airless ring (airDensity <= 0.005) enforces strict vacuum silence.
    const orbitVacuum = computeSoaringWindTargets(
      sanitizeSoaringWindSample(
        {
          airspeedMps: 500,
          altitudeM: 35_000,
          airDensity: 1,
          thermalLift: 1,
          cloudMoisture: 1,
        },
        emptySoaringWindSample(),
      ),
    );
    expect(orbitVacuum.vacuumSilent).toBe(true);
    expect(orbitVacuum.active).toBe(false);
    expect(orbitVacuum.wingWhistle).toBe(0);
    expect(orbitVacuum.thermalSwell).toBe(0);
    expect(orbitVacuum.cloudFlutter).toBe(0);

    const airlessRing = computeSoaringWindTargets(
      sanitizeSoaringWindSample(
        { airspeedMps: 150, altitudeM: 500, airDensity: 0.003, thermalLift: 1 },
        emptySoaringWindSample(),
      ),
    );
    expect(airlessRing.vacuumSilent).toBe(true);
    expect(airlessRing.active).toBe(false);

    // BigInt, string & numeric seeds normalize cleanly.
    expect(normalizeSoaringWindSeed(1234567890123456789n)).toBeGreaterThan(0);
    expect(normalizeSoaringWindSeed('amber-hollow')).toBeGreaterThan(0);
  });

  it('renders finite stereo/mono blocks, exact 0.0000 vacuum silence, thermal gusts & Rule-9 < 0.04 ms CPU budget', async () => {
    const engine = new SoaringWindEngine(48_000, {
      airspeedMps: 110,
      altitudeM: 1_200,
      airDensity: 1,
      thermalLift: 0.8,
      cloudMoisture: 0.65,
      bankRad: 0.7,
      gain: 0.85,
      seed: 0x1234_5678,
    });
    const L = new Float32Array(128);
    const R = new Float32Array(128);

    // Warm up de-zippering and verify stereo spread + finite bounded output.
    for (let b = 0; b < 40; b++) {
      engine.render(L, R);
    }
    expect(rms(L)).toBeGreaterThan(0.01);
    expect(rms(R)).toBeGreaterThan(0.01);
    let diff = 0;
    for (let i = 0; i < 128; i++) {
      expect(Number.isFinite(L[i])).toBe(true);
      expect(Number.isFinite(R[i])).toBe(true);
      expect(Math.abs(L[i] ?? 0)).toBeLessThanOrEqual(1.0);
      expect(Math.abs(R[i] ?? 0)).toBeLessThanOrEqual(1.0);
      diff += Math.abs((L[i] ?? 0) - (R[i] ?? 0));
    }
    expect(diff).toBeGreaterThan(0.05);

    // Trigger thermal gust & verify stats increment.
    expect(engine.triggerThermalGust(0.9, -0.4)).toBe(true);
    engine.render(L, R);
    expect(engine.stats().gustCount).toBe(1);
    expect(engine.stats().activeGusts).toBeGreaterThanOrEqual(1);

    // Mono collapse yields identical L === R samples.
    engine.setSample({ monoAudio: true });
    for (let b = 0; b < 15; b++) engine.render(L, R);
    for (let i = 0; i < 128; i++) {
      expect(L[i]).toBe(R[i]);
    }

    // Exact 0.0000 vacuum fast-path clears active gusts immediately.
    engine.setSample({ airDensity: 0, monoAudio: false });
    expect(engine.triggerThermalGust(1, 0)).toBe(false);
    engine.render(L, R);
    for (let i = 0; i < 128; i++) {
      expect(L[i]).toBe(0);
      expect(R[i]).toBe(0);
    }

    // Rule-9 CPU budget (< 0.04 ms real / 0.40 ms 10x CI guard per 128-frame block).
    engine.setSample({
      airspeedMps: 120,
      altitudeM: 1_500,
      airDensity: 1,
      thermalLift: 0.9,
      cloudMoisture: 0.7,
      bankRad: -0.4,
      reducedMotion: false,
    });
    engine.triggerThermalGust(0.85, 0.25);
    const N_BLOCKS = 200;
    const budget = await measureBudget(
      () => {
        for (let b = 0; b < N_BLOCKS; b++) {
          engine.render(L, R);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const rawBlockMs = budget.ms / N_BLOCKS;
    const normBlockMs = budget.normalisedMs / N_BLOCKS;
    console.info(
      `[soaring-wind] CPU per 128-frame block: raw=${rawBlockMs.toFixed(4)} ms, normalised=${normBlockMs.toFixed(4)} ms (factor=${budget.runnerFactor.toFixed(2)}, real budget < 0.04 ms)`,
    );
    // Real budget < 0.04 ms/block; CI test guard at 10x (0.40 ms).
    expect(normBlockMs).toBeLessThan(0.4);
  });

  it('hosts startSoaringWind cleanly (evicts rejected addModule, resolves pending stats on idempotent stop, never closes ctx)', async () => {
    const posted: unknown[] = [];
    const disconnect = vi.fn();
    const connect = vi.fn();
    let workletPortOnMessage: ((ev: MessageEvent) => void) | null = null;
    const origNode = (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode;

    (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = class FakeWorkletNode {
      readonly port = {
        get onmessage() {
          return workletPortOnMessage;
        },
        set onmessage(fn: ((ev: MessageEvent) => void) | null) {
          workletPortOnMessage = fn;
        },
        postMessage: (m: unknown) => {
          posted.push(m);
        },
      };
      constructor(_ctx: unknown, name: string) {
        expect(name).toBe(SOARING_WIND_PROCESSOR_NAME);
      }
      connect = connect;
      disconnect = disconnect;
    };

    try {
      let attempt = 0;
      const closeSpy = vi.fn();
      const fakeCtx = {
        destination: {},
        close: closeSpy,
        audioWorklet: {
          addModule: vi.fn(async () => {
            attempt++;
            if (attempt === 1) throw new Error('worklet unavailable');
          }),
        },
      } as unknown as BaseAudioContext;

      // First attempt rejects and evicts cached failed promise so retry succeeds.
      const failed = startSoaringWind(fakeCtx);
      await expect(failed.ready).rejects.toThrow('worklet unavailable');
      failed.stop();

      const handle = startSoaringWind(fakeCtx, undefined, {
        initialSample: { airspeedMps: 80, airDensity: 1 },
      });
      await handle.ready;
      expect(connect).toHaveBeenCalledTimes(1);

      handle.setSample({ thermalLift: 0.7, cloudMoisture: 0.5 });
      handle.triggerThermalGust(0.8, 0.3);
      expect(posted.some((m) => (m as { type?: string }).type === 'gust')).toBe(true);

      // Pending stats waiter resolves cleanly when stop() is called idempotently.
      const pendingStats = handle.stats();
      handle.stop();
      handle.stop();
      const resolved = await pendingStats;
      expect(resolved.blocks).toBe(0);
      expect(disconnect).toHaveBeenCalledTimes(1);
      expect(closeSpy).not.toHaveBeenCalled();
    } finally {
      if (origNode === undefined) {
        delete (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode;
      } else {
        (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = origNode;
      }
    }
  });

  it('guards nullish opts, closed ctx, per-URL cache, NaN gust args, post-stop setSample, onprocessorerror & zero-alloc mono worklet > 128 frames', async () => {
    const closedCtx = {
      state: 'closed',
      audioWorklet: { addModule: vi.fn(async () => {}) },
      destination: {},
    } as unknown as BaseAudioContext;
    const closedHandle = startSoaringWind(closedCtx, null, null);
    await expect(closedHandle.ready).rejects.toThrow(/closed/i);
    expect(closedCtx.audioWorklet.addModule).not.toHaveBeenCalled();

    const addModule = vi.fn(async () => {});
    const posted: Array<Record<string, unknown>> = [];
    const closePort = vi.fn();
    const capturedNodes: Array<{
      onprocessorerror: ((ev: Event) => void) | null;
      port: { onmessage: ((ev: MessageEvent) => void) | null };
    }> = [];
    vi.stubGlobal(
      'AudioWorkletNode',
      class FakeNode {
        onprocessorerror: ((ev: Event) => void) | null = null;
        readonly port = {
          onmessage: null as ((ev: MessageEvent) => void) | null,
          postMessage: (m: Record<string, unknown>) => posted.push(m),
          close: closePort,
        };
        constructor() {
          capturedNodes.push(this);
        }
        connect() {}
        disconnect() {}
      },
    );
    try {
      const ctx = {
        state: 'running',
        audioWorklet: { addModule },
        destination: {},
      } as unknown as BaseAudioContext;
      const h1 = startSoaringWind(ctx, null, {
        workletUrl: 'https://example.test/soar-a.js',
        initialSample: { airDensity: 1, airspeedMps: 25 },
      });
      await h1.ready;
      const h2 = startSoaringWind(ctx, null, {
        workletUrl: 'https://example.test/soar-b.js',
        initialSample: { airDensity: 1, airspeedMps: 25 },
      });
      await h2.ready;
      expect(addModule).toHaveBeenCalledTimes(2);

      h2.triggerThermalGust(Number.NaN, Number.POSITIVE_INFINITY);
      const gust = posted.find((m) => m.type === 'gust');
      expect(gust?.strength).toBe(0.75);
      expect(gust?.pan).toBe(0);

      const pendingStats = h2.stats();
      capturedNodes[capturedNodes.length - 1]?.onprocessorerror?.(new Event('processorerror'));
      expect((await pendingStats).blocks).toBe(0);
      expect(closePort).toHaveBeenCalled();
      h1.stop();
      h2.stop();
      // Post-stop setSample must not mutate state.
      const prevAirspeed = h1.sample.airspeedMps;
      h1.setSample({ airspeedMps: 99 });
      expect(h1.sample.airspeedMps).toBe(prevAirspeed);

      type ProcCtor = new (
        opts?: AudioWorkletNodeOptions,
      ) => {
        process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
      };
      let Ctor: ProcCtor | null = null;
      class StubProc {
        readonly port = { onmessage: null, postMessage: vi.fn() };
      }
      vi.stubGlobal('AudioWorkletProcessor', StubProc);
      vi.stubGlobal('sampleRate', 48_000);
      vi.stubGlobal('registerProcessor', (_name: string, c: ProcCtor) => {
        Ctor = c;
      });
      vi.resetModules();
      await import('./worklet.ts');
      expect(Ctor).not.toBeNull();
      if (!Ctor) return;
      const proc = new (Ctor as ProcCtor)({ processorOptions: [] });
      const out128 = new Float32Array(128);
      const out256 = new Float32Array(256);
      expect(proc.process([], [[out128]])).toBe(true);
      const RealF32 = globalThis.Float32Array;
      let f32Allocs = 0;
      vi.stubGlobal(
        'Float32Array',
        new Proxy(RealF32, {
          construct(target, args, newTarget) {
            f32Allocs++;
            return Reflect.construct(target, args, newTarget);
          },
        }),
      );
      try {
        expect(proc.process([], [[out128]])).toBe(true);
        expect(proc.process([], [[out256]])).toBe(true);
        expect(proc.process([], null as unknown as Float32Array[][])).toBe(true);
        expect(f32Allocs).toBe(0);
      } finally {
        vi.stubGlobal('Float32Array', RealF32);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
