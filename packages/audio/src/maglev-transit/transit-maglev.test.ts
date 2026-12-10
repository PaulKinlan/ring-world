import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { TransitMaglevEngine } from './engine.ts';
import { startTransitMaglev } from './start.ts';
import {
  computeTransitMaglevTargets,
  normalizeTransitMaglevSeed,
  TRANSIT_MAGLEV_PROCESSOR_NAME,
} from './types.ts';

function blockRms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i] ?? 0;
    sum += v * v;
  }
  return Math.sqrt(sum / Math.max(1, buf.length));
}

function blockMaxAbs(buf: Float32Array): number {
  let max = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i] ?? 0);
    if (a > max) max = a;
  }
  return max;
}

describe('packages/audio/src/transit-maglev (M4 Maglev & Under-Floor Tube Transit DSP)', () => {
  it('computes velocity-coupled coil hum, under-floor tube vs rim-wall wind shear, WCAG bulkhead rate cap & vacuum/zero-speed silence', () => {
    // Zero speed stays strictly silent.
    const stopped = computeTransitMaglevTargets({
      lineMode: 'under-floor-tube',
      speedMps: 0,
      cabinPressurized: true,
      airDensity: 1,
    });
    expect(stopped.active).toBe(false);
    expect(stopped.coilHum).toBe(0);
    expect(stopped.tubeWhoosh).toBe(0);

    // Unpressurized vacuum is strictly silent even at 600 m/s.
    const vacUnpressurized = computeTransitMaglevTargets({
      lineMode: 'rim-wall',
      speedMps: 600,
      cabinPressurized: false,
      airDensity: 0,
    });
    expect(vacUnpressurized.active).toBe(false);
    expect(vacUnpressurized.canConduct).toBe(false);
    expect(vacUnpressurized.rimWindShear).toBe(0);

    // Pressurized rim-wall car in vacuum keeps coil hum while exterior wind shear is strictly 0.
    const rimVacuumCabin = computeTransitMaglevTargets({
      lineMode: 'rim-wall',
      speedMps: 450,
      cabinPressurized: true,
      airDensity: 0,
    });
    expect(rimVacuumCabin.active).toBe(true);
    expect(rimVacuumCabin.coilHum).toBeGreaterThan(0.7);
    expect(rimVacuumCabin.rimWindShear).toBe(0);
    expect(rimVacuumCabin.tubeWhoosh).toBe(0);

    // Pressurized under-floor tube cruise activates coil hum + tube whoosh and caps bulkhead pulse <= 2.4 Hz.
    const tubeCruise = computeTransitMaglevTargets({
      lineMode: 'under-floor-tube',
      speedMps: 600,
      bulkheadSpacingM: 60,
      cabinPressurized: true,
      airDensity: 1,
    });
    expect(tubeCruise.active).toBe(true);
    expect(tubeCruise.coilHz).toBeGreaterThan(200);
    expect(tubeCruise.tubeWhoosh).toBeGreaterThan(0.8);
    expect(tubeCruise.rimWindShear).toBe(0);
    expect(tubeCruise.bulkheadRateHz).toBeLessThanOrEqual(2.4);

    // Atmospheric rim-wall cruise activates aerodynamic wind shear and regenerative braking whine.
    const rimAtmo = computeTransitMaglevTargets({
      lineMode: 'rim-wall',
      speedMps: 360,
      braking: 0.85,
      cabinPressurized: true,
      airDensity: 1,
    });
    expect(rimAtmo.active).toBe(true);
    expect(rimAtmo.rimWindShear).toBeGreaterThan(0.5);
    expect(rimAtmo.brakeWhine).toBeGreaterThan(0.6);

    expect(normalizeTransitMaglevSeed(0x1122_3344_5566_7788n)).toBe(0x5566_7788);
  });

  it('renders finite stereo/mono blocks, exact 0.0000 zero-speed/vacuum silence, station brake-chime detents & Rule-9 < 0.04 ms CPU budget', async () => {
    const L = new Float32Array(128);
    const R = new Float32Array(128);

    // Exact 0.0000 fast-path when stationary or unpressurized vacuum.
    const vacEngine = new TransitMaglevEngine(48_000, {
      lineMode: 'rim-wall',
      speedMps: 500,
      cabinPressurized: false,
      airDensity: 0,
    });
    vacEngine.triggerStationDetent(1, 0);
    vacEngine.renderBlock(L, R);
    expect(blockMaxAbs(L)).toBe(0);
    expect(blockMaxAbs(R)).toBe(0);
    expect(vacEngine.stats().detentCount).toBe(0);

    // Active under-floor tube cruise with braking + station detent renders finite bounded stereo output.
    const engine = new TransitMaglevEngine(48_000, {
      lineMode: 'under-floor-tube',
      speedMps: 480,
      braking: 0.4,
      cabinPressurized: true,
      airDensity: 1,
      gain: 0.8,
      seed: 0x1234_9876_abcd_ef01n,
    });
    engine.triggerStationDetent(0.85, 0.3);
    let rmsSum = 0;
    for (let b = 0; b < 50; b++) {
      engine.renderBlock(L, R);
      for (let i = 0; i < 128; i++) {
        expect(Number.isFinite(L[i])).toBe(true);
        expect(Number.isFinite(R[i])).toBe(true);
        expect(Math.abs(L[i] ?? 0)).toBeLessThanOrEqual(1);
        expect(Math.abs(R[i] ?? 0)).toBeLessThanOrEqual(1);
      }
      rmsSum += blockRms(L);
    }
    expect(rmsSum / 50).toBeGreaterThan(0.02);
    expect(engine.stats().detentCount).toBe(1);

    // Mono collapse produces identical L === R.
    engine.setSample({ monoAudio: true });
    engine.renderBlock(L, R);
    for (let i = 0; i < 128; i++) {
      expect(L[i]).toBe(R[i]);
    }

    // Decelerating to 0 m/s decays both continuous beds and station chime detent smoothly to exact 0.0000.
    engine.setSample({ speedMps: 0, braking: 0 });
    for (let b = 0; b < 1_800; b++) {
      engine.renderBlock(L, R);
    }
    expect(blockMaxAbs(L)).toBe(0);
    expect(blockMaxAbs(R)).toBe(0);

    // Rule-9 CPU budget check (< 0.04 ms real budget; 10x = 0.40 ms CI guard).
    const benchEngine = new TransitMaglevEngine(48_000, {
      lineMode: 'under-floor-tube',
      speedMps: 540,
      braking: 0.5,
      cabinPressurized: true,
      airDensity: 1,
      gain: 0.8,
    });
    benchEngine.triggerStationDetent(0.85, -0.2);
    const bL = new Float32Array(128);
    const bR = new Float32Array(128);
    const N_BLOCKS = 200;
    const res = await measureBudget(
      () => {
        for (let b = 0; b < N_BLOCKS; b++) {
          benchEngine.renderBlock(bL, bR);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const rawBlockMs = res.ms / N_BLOCKS;
    const normBlockMs = res.normalisedMs / N_BLOCKS;
    console.info(
      `[transit-maglev] CPU per 128-frame block: raw=${rawBlockMs.toFixed(4)} ms, normalised=${normBlockMs.toFixed(4)} ms (factor=${res.runnerFactor.toFixed(2)}, real budget < 0.04 ms)`,
    );
    // Real budget < 0.04 ms; Rule 9 10x CI threshold = 0.40 ms.
    expect(normBlockMs).toBeLessThan(0.4);
  });

  it('hosts startTransitMaglev cleanly (evicts rejected addModule, resolves pending stats on idempotent stop, never closes ctx)', async () => {
    const closeSpy = vi.fn();
    let failOnce = true;
    const fakeCtx = {
      destination: { label: 'dest' },
      close: closeSpy,
      audioWorklet: {
        addModule: vi.fn(async () => {
          if (failOnce) {
            failOnce = false;
            throw new Error('worklet unavailable');
          }
        }),
      },
    } as unknown as BaseAudioContext;

    const posted: unknown[] = [];
    const disconnected = vi.fn();
    class FakeWorkletNode {
      readonly port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: (m: unknown) => {
          posted.push(m);
        },
      };
      connect = vi.fn();
      disconnect = disconnected;
      ctx: BaseAudioContext;
      name: string;
      opts?: unknown;
      constructor(ctx: BaseAudioContext, name: string, opts?: unknown) {
        this.ctx = ctx;
        this.name = name;
        this.opts = opts;
      }
    }

    const g = globalThis as unknown as { AudioWorkletNode?: unknown };
    const origNode = g.AudioWorkletNode;
    g.AudioWorkletNode = FakeWorkletNode;
    try {
      const hFail = startTransitMaglev(fakeCtx, null, {
        initialSample: { speedMps: 300, lineMode: 'under-floor-tube' },
      });
      await expect(hFail.ready).rejects.toThrow('worklet unavailable');
      hFail.stop();

      const dest = { label: 'craft-bus' } as unknown as AudioNode;
      const h = startTransitMaglev(fakeCtx, dest, {
        initialSample: { speedMps: 420, lineMode: 'under-floor-tube' },
      });
      await h.ready;
      expect(h.targets.active).toBe(true);

      h.setSample({ braking: 0.7 });
      h.triggerStationDetent(0.8, 0.25);
      h.reset();
      expect(
        posted.some(
          (m) => typeof m === 'object' && m !== null && (m as { type?: string }).type === 'detent',
        ),
      ).toBe(true);

      const pendingStats = h.stats();
      h.stop();
      h.stop();
      const s = await pendingStats;
      expect(s.blocks).toBe(0);
      expect(disconnected).toHaveBeenCalledTimes(1);
      expect(closeSpy).not.toHaveBeenCalled();
      expect(TRANSIT_MAGLEV_PROCESSOR_NAME).toBe('arcward-transit-maglev');
    } finally {
      if (origNode === undefined) delete g.AudioWorkletNode;
      else g.AudioWorkletNode = origNode;
    }
  });

  it('guards nullish opts, closed ctx, per-URL cache, NaN detent args, onprocessorerror & zero-alloc mono worklet > 128 frames', async () => {
    const closedCtx = {
      state: 'closed',
      audioWorklet: { addModule: vi.fn(async () => {}) },
      destination: {},
    } as unknown as BaseAudioContext;
    const closedHandle = startTransitMaglev(closedCtx, null, null);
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
      const h1 = startTransitMaglev(ctx, null, { workletUrl: 'https://example.test/mag-a.js' });
      await h1.ready;
      const h2 = startTransitMaglev(ctx, null, { workletUrl: 'https://example.test/mag-b.js' });
      await h2.ready;
      expect(addModule).toHaveBeenCalledTimes(2);

      h2.triggerStationDetent(Number.NaN, Number.POSITIVE_INFINITY);
      const detent = posted.find((m) => m.type === 'detent');
      expect(detent?.strength).toBe(0.8);
      expect(detent?.pan).toBe(0);

      const pendingStats = h2.stats();
      capturedNodes[capturedNodes.length - 1]?.onprocessorerror?.(new Event('processorerror'));
      expect((await pendingStats).blocks).toBe(0);
      expect(closePort).toHaveBeenCalled();
      h1.stop();
      h2.stop();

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
