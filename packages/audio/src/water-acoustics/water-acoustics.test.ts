import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import {
  computeWaterAcousticsTargets,
  startWaterAcoustics,
  WATER_ACOUSTICS_PROCESSOR_NAME,
  WaterAcousticsEngine,
  type WaterAcousticsSample,
} from './public.ts';

function renderMetrics(
  engine: WaterAcousticsEngine,
  blocks: number,
): { rms: number; peak: number; maxStep: number; zcr: number } {
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  let sumSq = 0;
  let peak = 0;
  let maxStep = 0;
  let crossings = 0;
  let prevL = 0;
  let prevR = 0;
  let hasPrev = false;

  for (let b = 0; b < blocks; b++) {
    engine.processBlock(outL, outR);
    for (let i = 0; i < 128; i++) {
      const l = outL[i] ?? 0;
      const r = outR[i] ?? 0;
      expect(Number.isFinite(l)).toBe(true);
      expect(Number.isFinite(r)).toBe(true);
      sumSq += 0.5 * (l * l + r * r);
      const a = Math.max(Math.abs(l), Math.abs(r));
      if (a > peak) peak = a;
      if (hasPrev) {
        if ((prevL <= 0 && l > 0) || (prevL >= 0 && l < 0)) crossings++;
        const dl = Math.abs(l - prevL);
        const dr = Math.abs(r - prevR);
        if (dl > maxStep) maxStep = dl;
        if (dr > maxStep) maxStep = dr;
      }
      prevL = l;
      prevR = r;
      hasPrev = true;
    }
  }
  const n = blocks * 128;
  return {
    rms: Math.sqrt(sumSq / n),
    peak,
    maxStep,
    zcr: crossings / n,
  };
}

describe('computeWaterAcousticsTargets', () => {
  it('enforces exact zero targets when airless, dry inland, Option B window, or muted', () => {
    const base: Partial<WaterAcousticsSample> = {
      altitudeM: -8,
      submerged: true,
      oceanFraction: 0.7,
      cascadeProximity: 0.9,
      shoreProximity: 0.9,
      waveEnergy: 0.8,
      airDensity: 1,
    };

    for (const override of [
      { airDensity: 0.02 },
      { inOptionBWindow: true },
      { gain: 0 },
      { oceanFraction: 0, cascadeProximity: 0 },
    ]) {
      const t = computeWaterAcousticsTargets({ ...base, ...override });
      expect(t.hydrophoneRumble).toBe(0);
      expect(t.bubbleRate).toBe(0);
      expect(t.whaleCall).toBe(0);
      expect(t.waveLap).toBe(0);
      expect(t.cascadeHiss).toBe(0);
    }
  });

  it('separates submerged hydrophone/bubbles/whales from above-water wave-lap & waterfall cascades and silences whales when wrecked', () => {
    const deep = computeWaterAcousticsTargets({
      altitudeM: -14,
      oceanFraction: 0.7,
      waveEnergy: 0.7,
      airDensity: 1,
    });
    expect(deep.submerged).toBe(true);
    expect(deep.hydrophoneRumble).toBeGreaterThan(0.7);
    expect(deep.bubbleRate).toBeGreaterThan(0.4);
    expect(deep.whaleCall).toBeGreaterThan(0.5);
    expect(deep.waveLap).toBe(0);
    expect(deep.cascadeHiss).toBe(0);

    const wreckedDeep = computeWaterAcousticsTargets({
      altitudeM: -14,
      oceanFraction: 0.7,
      waveEnergy: 0.7,
      airDensity: 1,
      wrecked: true,
    });
    expect(wreckedDeep.hydrophoneRumble).toBeGreaterThan(0.7);
    expect(wreckedDeep.whaleCall).toBe(0);

    const waterfall = computeWaterAcousticsTargets({
      altitudeM: 12,
      oceanFraction: 0.5,
      shoreProximity: 0.8,
      cascadeProximity: 0.95,
      waveEnergy: 0.8,
      airDensity: 1,
    });
    expect(waterfall.submerged).toBe(false);
    expect(waterfall.hydrophoneRumble).toBe(0);
    expect(waterfall.waveLap).toBeGreaterThan(0.6);
    expect(waterfall.cascadeHiss).toBeGreaterThan(0.8);
  });
});

describe('WaterAcousticsEngine DSP', () => {
  it('renders warmer low-frequency submerged hydrophone audio than bright above-water waterfall cascade within soft-knee ceiling', () => {
    const submerged = new WaterAcousticsEngine(48_000, {
      altitudeM: -12,
      oceanFraction: 0.8,
      waveEnergy: 0.8,
      airDensity: 1,
    });
    const cascade = new WaterAcousticsEngine(48_000, {
      altitudeM: 6,
      oceanFraction: 0.6,
      shoreProximity: 0.4,
      cascadeProximity: 1,
      waveEnergy: 0.9,
      airDensity: 1,
    });
    const subRes = renderMetrics(submerged, 220);
    const casRes = renderMetrics(cascade, 220);

    expect(subRes.rms).toBeGreaterThan(0.01);
    expect(casRes.rms).toBeGreaterThan(0.01);
    expect(subRes.peak).toBeLessThanOrEqual(0.901);
    expect(casRes.peak).toBeLessThanOrEqual(0.901);
    // Above-water waterfall droplet-hiss has much higher zero-crossing rate than warm low-pass hydrophone rumble.
    expect(casRes.zcr).toBeGreaterThan(subRes.zcr * 1.8);
  });

  it('enforces exact 0.0000 airless silence, exact monoAudio fold-down, and smooth zipper-free dive/airless transitions', () => {
    const vac = new WaterAcousticsEngine(48_000, {
      altitudeM: -5,
      oceanFraction: 0.8,
      cascadeProximity: 1,
      airDensity: 0,
    });
    expect(renderMetrics(vac, 16).peak).toBe(0);

    const monoEng = new WaterAcousticsEngine(48_000, {
      altitudeM: 4,
      oceanFraction: 0.7,
      shoreProximity: 0.9,
      cascadeProximity: 0.85,
      waveEnergy: 0.8,
      airDensity: 1,
      monoAudio: true,
    });
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    let peak = 0;
    for (let b = 0; b < 50; b++) {
      monoEng.processBlock(outL, outR);
      for (let i = 0; i < 128; i++) {
        expect(outL[i]).toBe(outR[i]);
        const a = Math.abs(outL[i] ?? 0);
        if (a > peak) peak = a;
      }
    }
    expect(peak).toBeGreaterThan(0.01);

    // Dive underwater + reducedMotion, then toggle airless and verify smooth fade to exact 0.0000.
    monoEng.setSample({ altitudeM: -10, reducedMotion: true, wrecked: true });
    expect(renderMetrics(monoEng, 40).maxStep).toBeLessThan(0.25);

    monoEng.setSample({ airDensity: 0 });
    expect(renderMetrics(monoEng, 260).maxStep).toBeLessThan(0.25);
    expect(renderMetrics(monoEng, 10).peak).toBe(0);
  });

  it('is bit-exact deterministic for the same seed and immune to NaN/Infinity inputs', () => {
    const sample: Partial<WaterAcousticsSample> = {
      altitudeM: -6,
      oceanFraction: 0.8,
      waveEnergy: 0.75,
      airDensity: 1,
      seed: 0x3141_5926,
    };
    const a = new WaterAcousticsEngine(48_000, sample);
    const b = new WaterAcousticsEngine(48_000, sample);
    const aL = new Float32Array(128);
    const aR = new Float32Array(128);
    const bL = new Float32Array(128);
    const bR = new Float32Array(128);
    for (let block = 0; block < 32; block++) {
      a.processBlock(aL, aR);
      b.processBlock(bL, bR);
      expect(aL).toEqual(bL);
      expect(aR).toEqual(bR);
    }

    a.setSample({
      altitudeM: Number.NaN,
      cascadeProximity: Number.POSITIVE_INFINITY,
      waveEnergy: Number.NEGATIVE_INFINITY,
      airDensity: Number.NaN,
      gain: Number.POSITIVE_INFINITY,
    });
    expect(renderMetrics(a, 16).peak).toBeLessThanOrEqual(0.901);
  });

  it('meets Rule-9 AudioWorklet CPU budget (< 0.25 ms real / 2.5 ms 10x CI guard per 128-frame block)', async () => {
    const engine = new WaterAcousticsEngine(48_000, {
      altitudeM: -10,
      oceanFraction: 0.9,
      waveEnergy: 1,
      airDensity: 1,
    });
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    for (let i = 0; i < 64; i++) engine.processBlock(outL, outR);

    const { ms, normalisedMs, runnerFactor } = await measureBudget(
      () => {
        for (let b = 0; b < 40; b++) {
          engine.processBlock(outL, outR);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const perBlockRaw = ms / 40;
    const perBlockNorm = normalisedMs / 40;
    // Real budget: < 0.25 ms per 128-frame quantum; 10x CI guard: 2.5 ms (AGENTS.md Rule 9).
    console.log(
      `[audio water-acoustics] 128-frame block raw=${perBlockRaw.toFixed(4)} ms normalised=${perBlockNorm.toFixed(4)} ms factor=${runnerFactor.toFixed(2)} (budget=0.25 ms)`,
    );
    expect(perBlockNorm).toBeLessThan(2.5);
  });
});

describe('startWaterAcoustics host lifecycle', () => {
  it('loads module, connects into destination, updates sample, resolves stats, and stops without closing ctx', async () => {
    const posted: Array<Record<string, unknown>> = [];
    const connected: unknown[] = [];
    let disconnected = false;
    let ctxClosed = false;
    let onMsg: ((ev: MessageEvent) => void) | null = null;

    class FakeWorkletNode {
      readonly processorName: string;
      readonly port = {
        get onmessage() {
          return onMsg;
        },
        set onmessage(fn: ((ev: MessageEvent) => void) | null) {
          onMsg = fn;
        },
        postMessage: vi.fn((msg: Record<string, unknown>) => {
          posted.push(msg);
          if (msg.type === 'stats' && onMsg) {
            onMsg({
              data: {
                type: 'stats',
                id: msg.id,
                blocks: 30,
                activeBubbles: 2,
                whaleActive: true,
                hydrophoneEnv: 0.72,
                cascadeEnv: 0,
                peakAbs: 0.24,
              },
            } as MessageEvent);
          }
        }),
      };
      constructor(_ctx: BaseAudioContext, name: string) {
        this.processorName = name;
        expect(name).toBe(WATER_ACOUSTICS_PROCESSOR_NAME);
      }
      connect(dest: unknown): void {
        connected.push(dest);
      }
      disconnect(): void {
        disconnected = true;
      }
    }

    const g = globalThis as unknown as { AudioWorkletNode?: unknown };
    const prev = g.AudioWorkletNode;
    g.AudioWorkletNode = FakeWorkletNode;
    try {
      const addModule = vi.fn(async () => {});
      const dest = { id: 'soundscape-bus' } as unknown as AudioNode;
      const fakeCtx = {
        audioWorklet: { addModule },
        destination: { id: 'ctx-dest' },
        close: () => {
          ctxClosed = true;
        },
      } as unknown as BaseAudioContext;

      const handle = startWaterAcoustics(fakeCtx, dest, {
        initialSample: { altitudeM: -8, oceanFraction: 0.7, airDensity: 1 },
        workletUrl: 'mock://water-acoustics.js',
      });
      await handle.ready;
      expect(addModule).toHaveBeenCalledWith('mock://water-acoustics.js');
      expect(connected).toEqual([dest]);

      const next = handle.setSample({ altitudeM: 6, cascadeProximity: 0.9, waveEnergy: 0.8 });
      expect(next.submerged).toBe(false);
      expect(next.cascadeHiss).toBeGreaterThan(0.7);

      const s = await handle.stats();
      expect(s.blocks).toBe(30);
      expect(s.activeBubbles).toBe(2);
      expect(s.whaleActive).toBe(true);

      handle.reset();
      handle.stop();
      handle.stop();
      expect(disconnected).toBe(true);
      expect(ctxClosed).toBe(false);
      expect(posted.some((m) => m.type === 'stop')).toBe(true);
    } finally {
      if (prev === undefined) delete g.AudioWorkletNode;
      else g.AudioWorkletNode = prev;
    }
  });

  it('guards nullish opts, closed ctx, per-URL cache, onprocessorerror & zero-alloc mono worklet > 128 frames', async () => {
    const closedCtx = {
      state: 'closed',
      audioWorklet: { addModule: vi.fn(async () => {}) },
      destination: {},
    } as unknown as BaseAudioContext;
    const closedHandle = startWaterAcoustics(closedCtx, null, null);
    await expect(closedHandle.ready).rejects.toThrow(/closed/i);
    expect(closedCtx.audioWorklet.addModule).not.toHaveBeenCalled();

    const addModule = vi.fn(async () => {});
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
          postMessage: vi.fn(),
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
      const h1 = startWaterAcoustics(ctx, null, { workletUrl: 'https://example.test/water-a.js' });
      await h1.ready;
      const h2 = startWaterAcoustics(ctx, null, { workletUrl: 'https://example.test/water-b.js' });
      await h2.ready;
      expect(addModule).toHaveBeenCalledTimes(2);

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
