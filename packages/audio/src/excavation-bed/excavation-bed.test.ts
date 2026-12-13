import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { ExcavationBedEngine } from './engine.ts';
import { startExcavationBed } from './start.ts';
import {
  computeExcavationBedTargets,
  EXCAVATION_BED_PROCESSOR_NAME,
  EXCAVATION_STRATA,
  emptyExcavationBedSample,
  normalizeExcavationBedSeed,
  sanitizeExcavationBedSample,
} from './types.ts';

function rms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i] ?? 0;
    sum += x * x;
  }
  return Math.sqrt(sum / Math.max(1, buf.length));
}

describe('packages/audio/src/excavation-bed (M5 Excavation, Stratum Fracture & Option B Glass Guard DSP)', () => {
  it('computes distinct stratum targets, idle silence & vacuum airborne-dust muting with solid tool conduction', () => {
    // Idle stays strictly silent.
    const idle = computeExcavationBedTargets(
      sanitizeExcavationBedSample({ digIntensity: 0, airDensity: 1 }, emptyExcavationBedSample()),
    );
    expect(idle.active).toBe(false);
    expect(idle.surfaceCrunch).toBe(0);
    expect(idle.airborneDust).toBe(0);
    expect(idle.solidConduct).toBe(0);

    // Distinct acoustic profiles across all 4 strata (`soil`, `basalt`, `calcite`, `builderAlloy`).
    const soil = computeExcavationBedTargets(
      sanitizeExcavationBedSample(
        { stratum: 'soil', digIntensity: 0.85, airDensity: 1 },
        emptyExcavationBedSample(),
      ),
    );
    const alloy = computeExcavationBedTargets(
      sanitizeExcavationBedSample(
        { stratum: 'builderAlloy', digIntensity: 0.85, airDensity: 1 },
        emptyExcavationBedSample(),
      ),
    );
    expect(soil.airborneDust).toBeGreaterThan(alloy.airborneDust);
    expect(alloy.alloyShimmer).toBeGreaterThan(0.5);
    expect(soil.alloyShimmer).toBe(0);
    expect(alloy.crunchHz).toBeGreaterThan(soil.crunchHz);

    // Hard vacuum strictly mutes airborne dust scatter while keeping attenuated solid tool conduction.
    const vacuumDig = computeExcavationBedTargets(
      sanitizeExcavationBedSample(
        { stratum: 'basalt', digIntensity: 0.9, airDensity: 0 },
        emptyExcavationBedSample(),
      ),
    );
    expect(vacuumDig.inVacuum).toBe(true);
    expect(vacuumDig.active).toBe(true);
    expect(vacuumDig.airborneDust).toBe(0);
    expect(vacuumDig.solidConduct).toBeGreaterThan(0.1);
    expect(vacuumDig.solidConduct).toBeLessThan(soil.solidConduct + 0.3);

    expect(EXCAVATION_STRATA.length).toBe(4);
    expect(normalizeExcavationBedSeed(9876543210987654321n)).toBeGreaterThan(0);
    expect(normalizeExcavationBedSeed('redwood-calderas')).toBeGreaterThan(0);
  });

  it('renders finite stereo/mono blocks, exact 0.0000 idle silence, fracture bursts, glass-guard pings & Rule-9 < 0.04 ms CPU budget', async () => {
    const engine = new ExcavationBedEngine(48_000, {
      stratum: 'builderAlloy',
      digIntensity: 0.85,
      depthM: 12,
      airDensity: 1,
      pan: 0.45,
      gain: 0.85,
      seed: 0x4242_1337,
    });
    const L = new Float32Array(128);
    const R = new Float32Array(128);

    for (let b = 0; b < 35; b++) engine.render(L, R);
    expect(rms(L)).toBeGreaterThan(0.01);
    expect(rms(R)).toBeGreaterThan(0.01);
    let stereoDiff = 0;
    for (let i = 0; i < 128; i++) {
      expect(Number.isFinite(L[i])).toBe(true);
      expect(Number.isFinite(R[i])).toBe(true);
      expect(Math.abs(L[i] ?? 0)).toBeLessThanOrEqual(1.0);
      expect(Math.abs(R[i] ?? 0)).toBeLessThanOrEqual(1.0);
      stereoDiff += Math.abs((L[i] ?? 0) - (R[i] ?? 0));
    }
    expect(stereoDiff).toBeGreaterThan(0.05);

    // Fracture bursts across all 4 strata + O'Neill Option B Glass-Bay Protection ping.
    expect(engine.triggerFractureBurst('calcite', 0.9, -0.35)).toBe(true);
    expect(engine.triggerGlassGuardPing(0.9, 0.25)).toBe(true);
    engine.render(L, R);
    const s = engine.stats();
    expect(s.burstCount).toBe(1);
    expect(s.glassGuardCount).toBe(1);
    expect(s.activeVoices).toBeGreaterThanOrEqual(2);

    // Mono fold-down yields identical L === R samples.
    engine.setSample({ monoAudio: true });
    for (let b = 0; b < 10; b++) engine.render(L, R);
    for (let i = 0; i < 128; i++) {
      expect(L[i]).toBe(R[i]);
    }

    // Idle reset renders exact 0.0000 fast-path.
    engine.setSample({ digIntensity: 0, monoAudio: false });
    engine.reset();
    engine.render(L, R);
    for (let i = 0; i < 128; i++) {
      expect(L[i]).toBe(0);
      expect(R[i]).toBe(0);
    }

    // Rule-9 CPU budget (< 0.04 ms real / 0.40 ms 10x CI guard per 128-frame block).
    engine.setSample({
      stratum: 'builderAlloy',
      digIntensity: 0.9,
      depthM: 25,
      airDensity: 1,
      pan: -0.3,
    });
    engine.triggerFractureBurst('basalt', 0.9, -0.2);
    engine.triggerGlassGuardPing(0.85, 0.2);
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
      `[excavation-bed] CPU per 128-frame block: raw=${rawBlockMs.toFixed(4)} ms, normalised=${normBlockMs.toFixed(4)} ms (factor=${budget.runnerFactor.toFixed(2)}, real budget < 0.04 ms)`,
    );
    // Real budget < 0.04 ms/block; CI test guard at 10x (0.40 ms).
    expect(normBlockMs).toBeLessThan(0.4);
  });

  it('produces subtle, click-free, non-clipping organic dig bursts that decay cleanly to exact silence across all strata (#5781)', () => {
    const L = new Float32Array(128);
    const R = new Float32Array(128);

    for (const stratum of EXCAVATION_STRATA) {
      const eng = new ExcavationBedEngine(48_000, {
        stratum,
        digIntensity: 0,
        airDensity: 1,
        gain: 0.72,
        seed: 0x2468_ace0,
      });
      expect(eng.triggerFractureBurst(stratum, 0.85, 0)).toBe(true);

      let peak = 0;
      let firstSampleAbs = 0;
      let earlyRms = 0;
      let tailRms = 0;
      const totalBlocks = 560; // ~1.49 s at 48 kHz (full decay past 10*tau to SILENT_EPS)
      for (let b = 0; b < totalBlocks; b++) {
        eng.render(L, R);
        for (let i = 0; i < 128; i++) {
          const sL = L[i] ?? 0;
          const sR = R[i] ?? 0;
          expect(Number.isFinite(sL)).toBe(true);
          expect(Number.isFinite(sR)).toBe(true);
          const a = Math.max(Math.abs(sL), Math.abs(sR));
          if (a > peak) peak = a;
        }
        if (b === 0) {
          firstSampleAbs = Math.max(Math.abs(L[0] ?? 0), Math.abs(R[0] ?? 0));
        }
        if (b === 4) {
          earlyRms = rms(L);
        }
        if (b === totalBlocks - 1) {
          tailRms = Math.max(rms(L), rms(R));
        }
      }

      // Click-free smooth attack (no sample-0 step impulse), subtle non-clipping peak, clean decay.
      expect(firstSampleAbs).toBeLessThan(0.02);
      expect(peak).toBeGreaterThan(0.04);
      expect(peak).toBeLessThan(0.65);
      expect(earlyRms).toBeGreaterThan(0.01);
      expect(tailRms).toBeLessThan(1e-4);
      expect(eng.stats().activeVoices).toBe(0);

      // Next block hits exact 0.0000 silent fast-path.
      eng.render(L, R);
      expect(rms(L)).toBe(0);
      expect(rms(R)).toBe(0);
    }

    // Option B glass-guard ping also attacks smoothly without clipping and decays to silence.
    const guardEng = new ExcavationBedEngine(48_000, { digIntensity: 0, gain: 0.72 });
    expect(guardEng.triggerGlassGuardPing(0.85, 0)).toBe(true);
    let guardPeak = 0;
    let guardFirst = 0;
    for (let b = 0; b < 900; b++) {
      guardEng.render(L, R);
      if (b === 0) guardFirst = Math.max(Math.abs(L[0] ?? 0), Math.abs(R[0] ?? 0));
      for (let i = 0; i < 128; i++) {
        const a = Math.max(Math.abs(L[i] ?? 0), Math.abs(R[i] ?? 0));
        if (a > guardPeak) guardPeak = a;
      }
    }
    expect(guardFirst).toBeLessThan(0.02);
    expect(guardPeak).toBeGreaterThan(0.05);
    expect(guardPeak).toBeLessThan(0.5);
    expect(guardEng.stats().activeVoices).toBe(0);
  });

  it('hosts startExcavationBed cleanly (evicts rejected addModule, posts burst & glass-guard, resolves pending stats on idempotent stop, never closes ctx)', async () => {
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
        expect(name).toBe(EXCAVATION_BED_PROCESSOR_NAME);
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

      const failed = startExcavationBed(fakeCtx);
      await expect(failed.ready).rejects.toThrow('worklet unavailable');
      failed.stop();

      const handle = startExcavationBed(fakeCtx, undefined, {
        initialSample: { stratum: 'basalt', digIntensity: 0.7 },
      });
      await handle.ready;
      expect(connect).toHaveBeenCalledTimes(1);

      handle.setSample({ stratum: 'builderAlloy', digIntensity: 0.9 });
      handle.triggerFractureBurst('builderAlloy', 0.85, 0.2);
      handle.triggerGlassGuardPing(0.9, -0.1);
      expect(posted.some((m) => (m as { type?: string }).type === 'burst')).toBe(true);
      expect(posted.some((m) => (m as { type?: string }).type === 'glass-guard')).toBe(true);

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

  it('guards nullish opts, closed ctx, per-URL cache, NaN burst/guard args, post-stop setSample, onprocessorerror & zero-alloc mono worklet > 128 frames', async () => {
    const closedCtx = {
      state: 'closed',
      audioWorklet: { addModule: vi.fn(async () => {}) },
      destination: {},
    } as unknown as BaseAudioContext;
    const closedHandle = startExcavationBed(closedCtx, null, null);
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
      const h1 = startExcavationBed(ctx, null, { workletUrl: 'https://example.test/exc-a.js' });
      await h1.ready;
      const h2 = startExcavationBed(ctx, null, { workletUrl: 'https://example.test/exc-b.js' });
      await h2.ready;
      expect(addModule).toHaveBeenCalledTimes(2);

      h2.triggerFractureBurst('basalt', Number.NaN, Number.POSITIVE_INFINITY);
      const burst = posted.find((m) => m.type === 'burst');
      expect(burst?.strength).toBe(0.8);
      expect(burst?.pan).toBe(0);
      h2.triggerGlassGuardPing(Number.NaN, Number.NEGATIVE_INFINITY);
      const gg = posted.find((m) => m.type === 'glass-guard');
      expect(gg?.strength).toBe(0.85);
      expect(gg?.pan).toBe(0);

      const pendingStats = h2.stats();
      capturedNodes[capturedNodes.length - 1]?.onprocessorerror?.(new Event('processorerror'));
      expect((await pendingStats).blocks).toBe(0);
      expect(closePort).toHaveBeenCalled();
      h1.stop();
      h2.stop();
      const prevDigIntensity = h1.sample.digIntensity;
      h1.setSample({ digIntensity: 0.99 });
      expect(h1.sample.digIntensity).toBe(prevDigIntensity);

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
