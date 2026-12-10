import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { BuildersGateEngine } from './engine.ts';
import { startBuildersGate } from './start.ts';
import {
  BUILDERS_GATE_PROCESSOR_NAME,
  computeBuildersGateTargets,
  normalizeBuildersGateSeed,
  resolveBuildersGateChoirFreqs,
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

describe('packages/audio/src/builders-gate (24th AudioWorklet, M6 Beyond the Ring)', () => {
  it('enforces vacuum honesty, ring-seeded harmonic choir, orbital cabin hush & rim launch rail targets', () => {
    // Unpressurized exterior EVA in hard vacuum is strictly silent even right next to a gate or launch rail.
    const evaVacuum = computeBuildersGateTargets({
      phase: 'gate-transit',
      cabinPressurized: false,
      airDensity: 0,
      gateProximity: 1,
      railCharge: 1,
      orbitalHush: 1,
    });
    expect(evaVacuum.active).toBe(false);
    expect(evaVacuum.canConduct).toBe(false);
    expect(evaVacuum.exteriorVacuumSilent).toBe(true);
    expect(evaVacuum.gateChoir).toBe(0);
    expect(evaVacuum.orbitalCabinHush).toBe(0);
    expect(evaVacuum.railResonance).toBe(0);

    // Pressurized orbital cabin near a Builders' Gate activates harmonic choir + orbital cabin hush.
    const orbitalGate = computeBuildersGateTargets({
      phase: 'orbital',
      cabinPressurized: true,
      airDensity: 0,
      gateProximity: 0.85,
      gatePan: -0.4,
      orbitalHush: 0.7,
    });
    expect(orbitalGate.active).toBe(true);
    expect(orbitalGate.canConduct).toBe(true);
    expect(orbitalGate.exteriorVacuumSilent).toBe(false);
    expect(orbitalGate.gateChoir).toBeGreaterThan(0.8);
    expect(orbitalGate.orbitalCabinHush).toBeGreaterThan(0.65);
    expect(orbitalGate.railResonance).toBe(0);

    // Rim launch port ascent raises rail resonance and pitch with speedFactor.
    const rimLaunchSlow = computeBuildersGateTargets({
      phase: 'launching',
      cabinPressurized: true,
      airDensity: 0.9,
      railCharge: 0.9,
      speedFactor: 0.1,
    });
    const rimLaunchFast = computeBuildersGateTargets({
      phase: 'launching',
      cabinPressurized: true,
      airDensity: 0.2,
      railCharge: 0.9,
      speedFactor: 0.95,
    });
    expect(rimLaunchSlow.active).toBe(true);
    expect(rimLaunchSlow.railResonance).toBeGreaterThan(0.8);
    expect(rimLaunchFast.railHz).toBeGreaterThan(rimLaunchSlow.railHz + 90);

    // Ring-seeded harmonic choir frequencies are finite, distinct across ring seeds, and bigint-safe.
    expect(normalizeBuildersGateSeed(0x1122_3344_8877_6655n)).toBe(0x8877_6655);
    const fA = resolveBuildersGateChoirFreqs(0x1111_2222);
    const fB = resolveBuildersGateChoirFreqs(0x9999_8888);
    expect(fA.every((f) => Number.isFinite(f) && f > 40)).toBe(true);
    expect(fA).not.toEqual(fB);
  });

  it('renders finite stereo/mono blocks, exact 0.0000 EVA vacuum silence, harmonic surges, click-free fade & Rule-9 CPU budget', async () => {
    const L = new Float32Array(128);
    const R = new Float32Array(128);

    // Unpressurized EVA in vacuum renders exact 0.0000 even if triggerHarmonicSurge is called.
    const vacEngine = new BuildersGateEngine(48_000, {
      phase: 'orbital',
      cabinPressurized: false,
      airDensity: 0,
      gateProximity: 1,
    });
    vacEngine.triggerHarmonicSurge(1, 0);
    vacEngine.renderBlock(L, R);
    expect(blockMaxAbs(L)).toBe(0);
    expect(blockMaxAbs(R)).toBe(0);
    expect(vacEngine.stats().surgeCount).toBe(0);

    // Pressurized cabin crossing a Builders' Gate renders stereo-panned harmonic choir + surge.
    const engine = new BuildersGateEngine(48_000, {
      phase: 'gate-transit',
      cabinPressurized: true,
      airDensity: 0,
      gateProximity: 0.92,
      gatePan: 0.65,
      railCharge: 0.5,
      speedFactor: 0.7,
      orbitalHush: 0.65,
      gain: 0.85,
      seed: 0x2233_4455_6677_8899n,
    });
    engine.triggerHarmonicSurge(0.9, 0.65);
    let rmsL = 0;
    let rmsR = 0;
    for (let b = 0; b < 50; b++) {
      engine.renderBlock(L, R);
      for (let i = 0; i < 128; i++) {
        expect(Number.isFinite(L[i])).toBe(true);
        expect(Number.isFinite(R[i])).toBe(true);
        expect(Math.abs(L[i] ?? 0)).toBeLessThanOrEqual(1);
        expect(Math.abs(R[i] ?? 0)).toBeLessThanOrEqual(1);
      }
      rmsL += blockRms(L);
      rmsR += blockRms(R);
    }
    expect(rmsR).toBeGreaterThan(rmsL);
    expect(rmsR / 50).toBeGreaterThan(0.01);
    expect(engine.stats().surgeCount).toBe(1);

    // Mono collapse produces identical L === R.
    engine.setSample({ monoAudio: true });
    engine.renderBlock(L, R);
    for (let i = 0; i < 128; i++) {
      expect(L[i]).toBe(R[i]);
    }

    // Depressurizing into vacuum decays smoothly to exact 0.0000.
    engine.setSample({ cabinPressurized: false, airDensity: 0 });
    for (let b = 0; b < 320; b++) {
      engine.renderBlock(L, R);
    }
    expect(blockMaxAbs(L)).toBe(0);
    expect(blockMaxAbs(R)).toBe(0);

    // Rule-9 CPU budget check (< 0.05 ms real budget; 10x = 0.50 ms CI guard).
    const benchEngine = new BuildersGateEngine(48_000, {
      phase: 'gate-transit',
      cabinPressurized: true,
      airDensity: 0,
      gateProximity: 0.95,
      railCharge: 0.85,
      speedFactor: 0.8,
      orbitalHush: 0.7,
      gain: 0.85,
    });
    benchEngine.triggerHarmonicSurge(0.9, 0.2);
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
      `[builders-gate] CPU per 128-frame block: raw=${rawBlockMs.toFixed(4)} ms, normalised=${normBlockMs.toFixed(4)} ms (factor=${res.runnerFactor.toFixed(2)}, real budget < 0.05 ms)`,
    );
    // Real budget < 0.05 ms; Rule 9 10x CI threshold = 0.50 ms.
    expect(normBlockMs).toBeLessThan(0.5);
  });

  it('hosts startBuildersGate cleanly (evicts rejected addModule, resolves pending stats on idempotent stop, never closes ctx)', async () => {
    const closeSpy = vi.fn();
    let failOnce = true;
    const fakeCtx = {
      destination: { label: 'dest' },
      close: closeSpy,
      audioWorklet: {
        addModule: vi.fn(async () => {
          if (failOnce) {
            failOnce = false;
            throw new Error('worklet fetch failed');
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
      const hFail = startBuildersGate(fakeCtx, null, {
        initialSample: { phase: 'orbital', cabinPressurized: true },
      });
      await expect(hFail.ready).rejects.toThrow('worklet fetch failed');
      hFail.stop();

      const dest = { label: 'ambience-bus' } as unknown as AudioNode;
      const h = startBuildersGate(fakeCtx, dest, {
        initialSample: { phase: 'gate-transit', cabinPressurized: true, gateProximity: 0.9 },
      });
      await h.ready;
      expect(h.targets.active).toBe(true);

      h.setSample({ railCharge: 0.8 });
      h.triggerHarmonicSurge(0.9, -0.3);
      h.reset();
      expect(
        posted.some(
          (m) => typeof m === 'object' && m !== null && (m as { type?: string }).type === 'surge',
        ),
      ).toBe(true);

      const pendingStats = h.stats();
      h.stop();
      h.stop();
      const s = await pendingStats;
      expect(s.blocks).toBe(0);
      expect(disconnected).toHaveBeenCalledTimes(1);
      expect(closeSpy).not.toHaveBeenCalled();
      expect(BUILDERS_GATE_PROCESSOR_NAME).toBe('arcward-builders-gate');
    } finally {
      if (origNode === undefined) delete g.AudioWorkletNode;
      else g.AudioWorkletNode = origNode;
    }
  });

  it('guards nullish opts, closed ctx, per-URL cache, NaN surge args, onprocessorerror & zero-alloc mono worklet > 128 frames', async () => {
    const closedCtx = {
      state: 'closed',
      audioWorklet: { addModule: vi.fn(async () => {}) },
      destination: {},
    } as unknown as BaseAudioContext;
    const closedHandle = startBuildersGate(closedCtx, null, null);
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
      const h1 = startBuildersGate(ctx, null, { workletUrl: 'https://example.test/gate-a.js' });
      await h1.ready;
      const h2 = startBuildersGate(ctx, null, { workletUrl: 'https://example.test/gate-b.js' });
      await h2.ready;
      expect(addModule).toHaveBeenCalledTimes(2);

      h2.triggerHarmonicSurge(Number.NaN, Number.POSITIVE_INFINITY);
      const surge = posted.find((m) => m.type === 'surge');
      expect(surge?.strength).toBe(0.8);
      expect(surge?.pan).toBe(0);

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
