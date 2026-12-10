import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import {
  ALPINE_GLACIER_PROCESSOR_NAME,
  AlpineGlacierEngine,
  computeAlpineGlacierTargets,
  emptyAlpineGlacierSample,
  isAlpineGlacierInOptionBWindow,
  normalizeAlpineGlacierSeed,
  resolveAlpineGlacierBiomeMode,
  startAlpineGlacier,
} from './public.ts';

function rms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i] ?? 0;
    sum += v * v;
  }
  return Math.sqrt(sum / Math.max(1, buf.length));
}

function peakAbs(buf: Float32Array): number {
  let p = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i] ?? 0);
    if (a > p) p = a;
  }
  return p;
}

describe('packages/audio/src/alpine-glacier (21st AudioWorklet)', () => {
  it('gates glacial/alpine biomes, bigint seeds, Option B strips (even 6 & odd 3), vacuum, wrecked, submerged, and high altitude', () => {
    expect(resolveAlpineGlacierBiomeMode('glacial-icecap-v1')).toBe('glacial-rich');
    expect(resolveAlpineGlacierBiomeMode('alpine-fjord-v1')).toBe('glacial-rich');
    expect(resolveAlpineGlacierBiomeMode('ring-v1')).toBe('alpine-selective');
    expect(resolveAlpineGlacierBiomeMode('desert-dunes-v1')).toBe('inactive');
    expect(resolveAlpineGlacierBiomeMode('coral-atoll-v1')).toBe('inactive');
    expect(resolveAlpineGlacierBiomeMode('volcanic-caldera-v1')).toBe('inactive');

    expect(normalizeAlpineGlacierSeed(0x0102_0304_aabb_ccddn)).toBe(0xaabb_ccdd);
    expect(normalizeAlpineGlacierSeed('glacier-seed')).toBeGreaterThan(0);

    // Glacial-rich is active down to low coastal glacier elevations; alpine-selective activates on high peaks.
    const icecap = computeAlpineGlacierTargets({
      generatorId: 'glacial-icecap-v1',
      altitudeM: 25,
      groundH: 20,
      windSpeedMps: 16,
      iceCoverage: 0.9,
      calvingProximity: 0.85,
      daylight: 0.8,
      airDensity: 1,
      gain: 0.8,
    });
    expect(icecap.active).toBe(true);
    expect(icecap.subIceCreak).toBeGreaterThan(0.6);
    expect(icecap.calvingRate).toBeGreaterThan(0.5);
    expect(icecap.spindriftHiss).toBeGreaterThan(0.3);
    expect(icecap.meltRivulet).toBeGreaterThan(0.4);

    const lowRing = computeAlpineGlacierTargets({
      generatorId: 'ring-v1',
      altitudeM: 40,
      groundH: 30,
      iceCoverage: 0.8,
      airDensity: 1,
      gain: 0.8,
    });
    expect(lowRing.active).toBe(false);

    const highPeakRing = computeAlpineGlacierTargets({
      generatorId: 'ring-v1',
      altitudeM: 640,
      groundH: 620,
      windSpeedMps: 22,
      iceCoverage: 0.8,
      airDensity: 1,
      gain: 0.8,
    });
    expect(highPeakRing.active).toBe(true);
    expect(highPeakRing.spindriftHiss).toBeGreaterThan(0.4);

    // Option B even (6) and odd (3) band counts both normalize identically to 3L+3W.
    expect(isAlpineGlacierInOptionBWindow('caps', 6, 0.08)).toBe(false);
    expect(isAlpineGlacierInOptionBWindow('caps', 6, 0.25)).toBe(true);
    expect(isAlpineGlacierInOptionBWindow('caps', 3, 0.08)).toBe(false);
    expect(isAlpineGlacierInOptionBWindow('caps', 3, 0.25)).toBe(true);
    expect(isAlpineGlacierInOptionBWindow('rim', 6, 0.25)).toBe(false);

    // Strict 0.0000 suppression on airless vacuum, wrecked, submerged, inactive biomes, high AGL, Option B window, gain 0.
    const silentCases = [
      { airDensity: 0.01 },
      { wrecked: true },
      { submerged: true },
      { generatorId: 'desert-dunes-v1' },
      { generatorId: 'coral-atoll-v1' },
      { generatorId: 'volcanic-caldera-v1' },
      { altitudeM: 2_000, groundH: 100 },
      { ends: 'caps' as const, bands: 3, sNorm: 0.25 },
      { inOptionBWindow: true },
      { gain: 0 },
    ];
    for (const patch of silentCases) {
      const t = computeAlpineGlacierTargets({
        ...emptyAlpineGlacierSample(),
        ...patch,
      });
      expect(t.active).toBe(false);
      expect(t.subIceCreak).toBe(0);
      expect(t.calvingRate).toBe(0);
      expect(t.spindriftHiss).toBe(0);
      expect(t.meltRivulet).toBe(0);
    }
  });

  it('synthesizes deterministic stereo creaks, calving cracks/rumbles, spindrift hiss & meltwater rivulets with exact silence fast-path, monoAudio & reducedMotion', () => {
    const sample = {
      ...emptyAlpineGlacierSample(),
      generatorId: 'glacial-icecap-v1',
      altitudeM: 24,
      groundH: 20,
      windSpeedMps: 18,
      iceCoverage: 0.95,
      calvingProximity: 0.9,
      daylight: 0.85,
      gain: 0.85,
      seed: 0x0a0b_0c0d_2468_ace0n,
    };
    const engA = new AlpineGlacierEngine(48_000, sample);
    const engB = new AlpineGlacierEngine(48_000, sample);
    expect(engA.sample.seed).toBe(0x2468_ace0);

    const lA = new Float32Array(128);
    const rA = new Float32Array(128);
    const lB = new Float32Array(128);
    const rB = new Float32Array(128);

    let maxStereoDiff = 0;
    let totalRms = 0;
    let sawRivulet = false;
    for (let b = 0; b < 90; b++) {
      engA.renderBlock(lA, rA);
      engB.renderBlock(lB, rB);
      for (let i = 0; i < 128; i++) {
        expect(lA[i]).toBe(lB[i]);
        expect(rA[i]).toBe(rB[i]);
        expect(Number.isFinite(lA[i])).toBe(true);
        expect(Number.isFinite(rA[i])).toBe(true);
        expect(Math.abs(lA[i] ?? 0)).toBeLessThanOrEqual(0.95);
        expect(Math.abs(rA[i] ?? 0)).toBeLessThanOrEqual(0.95);
        const diff = Math.abs((lA[i] ?? 0) - (rA[i] ?? 0));
        if (diff > maxStereoDiff) maxStereoDiff = diff;
      }
      totalRms += rms(lA);
      if (engA.stats().activeRivulets > 0) sawRivulet = true;
    }
    expect(totalRms / 90).toBeGreaterThan(0.025);
    expect(maxStereoDiff).toBeGreaterThan(0.01);
    expect(sawRivulet).toBe(true);
    expect(engA.stats().calvingCount).toBeGreaterThan(0);

    // Explicit triggerCalving fires cleanly and updates calvingCount.
    const beforeCount = engA.stats().calvingCount;
    engA.triggerCalving(0.9, -0.6);
    expect(engA.stats().calvingCount).toBe(beforeCount + 1);
    engA.renderBlock(lA, rA);
    expect(peakAbs(lA)).toBeGreaterThan(0.02);

    // Exact monoAudio fold-down: L === R sample-for-sample.
    engA.setSample({ monoAudio: true });
    for (let b = 0; b < 8; b++) {
      engA.renderBlock(lA, rA);
      for (let i = 0; i < 128; i++) {
        expect(lA[i]).toBe(rA[i]);
      }
    }

    // reducedMotion calm mode lowers calvingRate & subIceCreak cleanly.
    const normalT = computeAlpineGlacierTargets({ ...sample, reducedMotion: false });
    const calmT = engA.setSample({ monoAudio: false, reducedMotion: true });
    expect(calmT.reducedMotion).toBe(true);
    expect(calmT.calvingRate).toBeLessThan(normalT.calvingRate);
    expect(calmT.subIceCreak).toBeLessThan(normalT.subIceCreak);
    engA.renderBlock(lA, rA);
    expect(peakAbs(lA)).toBeGreaterThan(0);

    // Exact 0.0000 silent fast-path on airless vacuum.
    const silentEng = new AlpineGlacierEngine(48_000, { ...sample, airDensity: 0 });
    lA.fill(1);
    rA.fill(-1);
    silentEng.renderBlock(lA, rA);
    expect(peakAbs(lA)).toBe(0);
    expect(peakAbs(rA)).toBe(0);

    // reset() replays identically to a fresh instance.
    const fresh = new AlpineGlacierEngine(48_000, sample);
    const replay = new AlpineGlacierEngine(48_000, sample);
    replay.renderBlock(lA, rA);
    replay.renderBlock(lA, rA);
    replay.reset();
    fresh.renderBlock(lA, rA);
    replay.renderBlock(lB, rB);
    expect(Array.from(lA)).toEqual(Array.from(lB));
    expect(Array.from(rA)).toEqual(Array.from(rB));
  });

  it('meets Rule-9 128-frame CPU budget (< 0.05 ms real budget; 10x CI guard = 0.50 ms)', async () => {
    const eng = new AlpineGlacierEngine(48_000, {
      ...emptyAlpineGlacierSample(),
      generatorId: 'glacial-icecap-v1',
      altitudeM: 25,
      groundH: 20,
      windSpeedMps: 22,
      iceCoverage: 1,
      calvingProximity: 1,
      daylight: 1,
      gain: 0.9,
    });
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);

    // Warm up JIT.
    for (let i = 0; i < 64; i++) eng.renderBlock(outL, outR);

    // Real AudioWorklet budget: < 0.05 ms per 128-frame stereo block (Rule-9 10x CI ceiling = 0.50 ms).
    const res = await measureBudget(
      () => {
        for (let i = 0; i < 64; i++) eng.renderBlock(outL, outR);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const rawPerBlock = res.ms / 64;
    const normPerBlock = res.normalisedMs / 64;
    console.info(
      `[audio alpine-glacier] 128-frame block raw=${rawPerBlock.toFixed(4)} ms normalised=${normPerBlock.toFixed(4)} ms factor=${res.runnerFactor.toFixed(2)} (budget=0.05 ms)`,
    );
    expect(normPerBlock).toBeLessThan(0.5);
  });

  it('manages startAlpineGlacier host lifecycle safely (AudioDirector bus, addModule eviction, connect throw, statsWaiters on stop, never closes ctx)', async () => {
    const g = globalThis as unknown as { AudioWorkletNode?: unknown };
    const origNode = g.AudioWorkletNode;

    let closeCalls = 0;
    let connectThrow = false;
    const posted: Array<Record<string, unknown>> = [];
    let disconnectCalls = 0;
    let lastDest: unknown = null;

    g.AudioWorkletNode = class FakeWorkletNode {
      readonly port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage(msg: Record<string, unknown>) {
          posted.push(msg);
        },
      };
      constructor(_ctx: BaseAudioContext, name: string) {
        expect(name).toBe(ALPINE_GLACIER_PROCESSOR_NAME);
      }
      connect(dest: unknown) {
        if (connectThrow) throw new Error('connect failed');
        lastDest = dest;
      }
      disconnect() {
        disconnectCalls++;
      }
    };

    try {
      let attempts = 0;
      const retryCtx = {
        destination: { label: 'default-dest' },
        audioWorklet: {
          addModule: vi.fn(async () => {
            attempts++;
            if (attempts === 1) throw new Error('transient module error');
          }),
        },
        close: () => {
          closeCalls++;
        },
      } as unknown as BaseAudioContext;

      const failed = startAlpineGlacier(retryCtx, null);
      await expect(failed.ready).rejects.toThrow('transient module error');

      const customBus = { label: 'ambience-bus' } as unknown as AudioNode;
      const ok = startAlpineGlacier(retryCtx, customBus, {
        initialSample: { generatorId: 'glacial-icecap-v1', seed: 0x9988_7766n },
      });
      await ok.ready;
      expect(lastDest).toBe(customBus);
      expect(attempts).toBe(2);

      ok.setSample({ windSpeedMps: 24 });
      ok.triggerCalving(0.9, 0.35);
      ok.reset();
      const pendingStats = ok.stats();
      ok.stop();
      ok.stop();
      const resolvedStats = await pendingStats;
      expect(resolvedStats.blocks).toBe(0);
      expect(disconnectCalls).toBe(1);
      expect(closeCalls).toBe(0);
      expect(posted.some((m) => m.type === 'sample')).toBe(true);
      expect(posted.some((m) => m.type === 'calving')).toBe(true);
      expect(posted.some((m) => m.type === 'reset')).toBe(true);
      expect(posted.some((m) => m.type === 'stop')).toBe(true);

      connectThrow = true;
      const badConnect = startAlpineGlacier(retryCtx, customBus);
      await expect(badConnect.ready).rejects.toThrow('connect failed');
      expect(closeCalls).toBe(0);
    } finally {
      if (origNode === undefined) delete g.AudioWorkletNode;
      else g.AudioWorkletNode = origNode;
    }
  });

  it('guards nullish opts, closed ctx, per-URL cache, NaN calving args, onprocessorerror & zero-alloc mono worklet > 128 frames', async () => {
    const closedCtx = {
      state: 'closed',
      audioWorklet: { addModule: vi.fn(async () => {}) },
      destination: {},
    } as unknown as BaseAudioContext;
    const closedHandle = startAlpineGlacier(closedCtx, null, null);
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
      const h1 = startAlpineGlacier(ctx, null, { workletUrl: 'https://example.test/glac-a.js' });
      await h1.ready;
      const h2 = startAlpineGlacier(ctx, null, { workletUrl: 'https://example.test/glac-b.js' });
      await h2.ready;
      expect(addModule).toHaveBeenCalledTimes(2);

      h2.triggerCalving(Number.NaN, Number.POSITIVE_INFINITY);
      const calving = posted.find((m) => m.type === 'calving');
      expect(calving?.strength).toBe(0.85);
      expect(calving?.pan).toBe(0);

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
