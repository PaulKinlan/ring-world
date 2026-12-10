import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import {
  computeVolcanicGeothermalTargets,
  emptyVolcanicGeothermalSample,
  isVolcanicGeothermalInOptionBWindow,
  resolveVolcanicGeothermalBiomeMode,
  startVolcanicGeothermal,
  VOLCANIC_GEOTHERMAL_PROCESSOR_NAME,
  VolcanicGeothermalEngine,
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

describe('packages/audio/src/volcanic-geothermal (20th AudioWorklet)', () => {
  it('gates biome prominence cleanly across volcanic, selective, ocean, glacier, arid, altitude, vacuum, wrecked, and Option B strips', () => {
    expect(resolveVolcanicGeothermalBiomeMode('volcanic-caldera-v1')).toBe('caldera-rich');
    expect(resolveVolcanicGeothermalBiomeMode('basalt-columns-v1')).toBe('selective');
    expect(resolveVolcanicGeothermalBiomeMode('glacial-icecap-v1')).toBe('inactive');
    expect(resolveVolcanicGeothermalBiomeMode('coral-atoll-v1')).toBe('inactive');
    expect(resolveVolcanicGeothermalBiomeMode('desert-dunes-v1')).toBe('inactive');
    expect(resolveVolcanicGeothermalBiomeMode('mesa-buttes-v1')).toBe('inactive');

    // Caldera-rich produces stronger steam/bubble/tremor targets than selective worlds.
    const caldera = computeVolcanicGeothermalTargets({
      generatorId: 'volcanic-caldera-v1',
      altitudeM: 8,
      groundH: 6,
      ventProximity: 0.9,
      springProximity: 0.85,
      calderaActivity: 0.9,
      airDensity: 1,
      gain: 0.8,
    });
    const basalt = computeVolcanicGeothermalTargets({
      generatorId: 'basalt-columns-v1',
      altitudeM: 8,
      groundH: 6,
      ventProximity: 0.9,
      springProximity: 0.85,
      calderaActivity: 0.9,
      airDensity: 1,
      gain: 0.8,
    });
    expect(caldera.active).toBe(true);
    expect(caldera.fumaroleSteam).toBeGreaterThan(basalt.fumaroleSteam);
    expect(caldera.springBubbles).toBeGreaterThan(basalt.springBubbles);
    expect(caldera.calderaTremor).toBeGreaterThan(basalt.calderaTremor);

    // O'Neill Option B glass window strips normalize both even (6) & odd (3) bands identically to 3L+3W.
    expect(isVolcanicGeothermalInOptionBWindow('caps', 6, 0.08)).toBe(false);
    expect(isVolcanicGeothermalInOptionBWindow('caps', 6, 0.25)).toBe(true);
    expect(isVolcanicGeothermalInOptionBWindow('caps', 3, 0.08)).toBe(false);
    expect(isVolcanicGeothermalInOptionBWindow('caps', 3, 0.25)).toBe(true);
    expect(isVolcanicGeothermalInOptionBWindow('rim', 6, 0.25)).toBe(false);

    // Silent suppression conditions: vacuum, wrecked, submerged, open ocean, glacier, arid, high altitude, Option B window.
    const silentCases = [
      { airDensity: 0.01 },
      { wrecked: true },
      { submerged: true },
      { oceanFraction: 0.92, groundH: 0 },
      { generatorId: 'glacial-icecap-v1' },
      { generatorId: 'desert-dunes-v1' },
      { generatorId: 'coral-atoll-v1' },
      { altitudeM: 500, groundH: 10 },
      { ends: 'caps' as const, bands: 3, sNorm: 0.25 },
      { inOptionBWindow: true },
      { gain: 0 },
    ];
    for (const patch of silentCases) {
      const t = computeVolcanicGeothermalTargets({
        ...emptyVolcanicGeothermalSample(),
        ...patch,
      });
      expect(t.active).toBe(false);
      expect(t.fumaroleSteam).toBe(0);
      expect(t.springBubbles).toBe(0);
      expect(t.calderaTremor).toBe(0);
    }
  });

  it('synthesizes deterministic stereo steam, hydrothermal bubble pops, and caldera tremor with exact silence fast-path, monoAudio fold-down, and reducedMotion freeze', () => {
    const sample = {
      ...emptyVolcanicGeothermalSample(),
      generatorId: 'volcanic-caldera-v1',
      ventProximity: 0.9,
      springProximity: 0.9,
      calderaActivity: 0.9,
      gain: 0.85,
      seed: 0x1357_9bdf,
    };
    const engA = new VolcanicGeothermalEngine(48_000, sample);
    const engB = new VolcanicGeothermalEngine(48_000, sample);
    const lA = new Float32Array(128);
    const rA = new Float32Array(128);
    const lB = new Float32Array(128);
    const rB = new Float32Array(128);

    let maxStereoDiff = 0;
    let totalRms = 0;
    let sawActiveBubble = false;
    for (let b = 0; b < 80; b++) {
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
      if (engA.stats().activeBubbles > 0) sawActiveBubble = true;
    }
    expect(totalRms / 80).toBeGreaterThan(0.03);
    expect(maxStereoDiff).toBeGreaterThan(0.01);
    expect(sawActiveBubble).toBe(true);

    // Exact monoAudio fold-down: L === R sample-for-sample.
    engA.setSample({ monoAudio: true });
    for (let b = 0; b < 8; b++) {
      engA.renderBlock(lA, rA);
      for (let i = 0; i < 128; i++) {
        expect(lA[i]).toBe(rA[i]);
      }
    }

    // reducedMotion renders cleanly with zero NaN and calmer tremor target.
    const reducedT = engA.setSample({ monoAudio: false, reducedMotion: true });
    expect(reducedT.reducedMotion).toBe(true);
    engA.renderBlock(lA, rA);
    expect(peakAbs(lA)).toBeGreaterThan(0);

    // Exact 0.0000 silent fast-path on airless vacuum / glacial world.
    const silentEng = new VolcanicGeothermalEngine(48_000, {
      ...sample,
      airDensity: 0,
    });
    lA.fill(1);
    rA.fill(-1);
    silentEng.renderBlock(lA, rA);
    expect(peakAbs(lA)).toBe(0);
    expect(peakAbs(rA)).toBe(0);

    // reset() replays identically to a fresh instance.
    const fresh = new VolcanicGeothermalEngine(48_000, sample);
    const replay = new VolcanicGeothermalEngine(48_000, sample);
    replay.renderBlock(lA, rA);
    replay.renderBlock(lA, rA);
    replay.reset();
    fresh.renderBlock(lA, rA);
    replay.renderBlock(lB, rB);
    expect(Array.from(lA)).toEqual(Array.from(lB));
    expect(Array.from(rA)).toEqual(Array.from(rB));
  });

  it('meets Rule-9 128-frame CPU budget (< 0.25 ms real budget; 10x CI guard = 2.5 ms)', async () => {
    const eng = new VolcanicGeothermalEngine(48_000, {
      ...emptyVolcanicGeothermalSample(),
      generatorId: 'volcanic-caldera-v1',
      ventProximity: 1,
      springProximity: 1,
      calderaActivity: 1,
      gain: 0.9,
    });
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);

    // Warm up JIT.
    for (let i = 0; i < 64; i++) eng.renderBlock(outL, outR);

    // Real AudioWorklet budget: < 0.25 ms per 128-frame stereo block (Rule-9 10x CI ceiling = 2.5 ms).
    const res = await measureBudget(
      () => {
        for (let i = 0; i < 64; i++) eng.renderBlock(outL, outR);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const rawPerBlock = res.ms / 64;
    const normPerBlock = res.normalisedMs / 64;
    console.info(
      `[audio volcanic-geothermal] 128-frame block raw=${rawPerBlock.toFixed(4)} ms normalised=${normPerBlock.toFixed(4)} ms factor=${res.runnerFactor.toFixed(2)} (budget=0.25 ms)`,
    );
    expect(normPerBlock).toBeLessThan(2.5);
  });

  it('manages startVolcanicGeothermal host lifecycle safely (AudioDirector destination, addModule eviction, connect throw, statsWaiters on stop, never closes ctx)', async () => {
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
        expect(name).toBe(VOLCANIC_GEOTHERMAL_PROCESSOR_NAME);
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
      // 1) addModule rejection evicts cache so subsequent retry succeeds.
      let attempts = 0;
      const retryCtx = {
        destination: { label: 'default-dest' },
        audioWorklet: {
          addModule: vi.fn(async () => {
            attempts++;
            if (attempts === 1) throw new Error('transient network failure');
          }),
        },
        close: () => {
          closeCalls++;
        },
      } as unknown as BaseAudioContext;

      const failed = startVolcanicGeothermal(retryCtx, null);
      await expect(failed.ready).rejects.toThrow('transient network failure');

      const customBus = { label: 'ambience-bus' } as unknown as AudioNode;
      const ok = startVolcanicGeothermal(retryCtx, customBus, {
        initialSample: { generatorId: 'volcanic-caldera-v1', gain: 0.7 },
      });
      await ok.ready;
      expect(lastDest).toBe(customBus);
      expect(attempts).toBe(2);

      // setSample, reset, and pending statsWaiters resolved cleanly on idempotent stop().
      ok.setSample({ ventProximity: 0.4 });
      ok.reset();
      const pendingStats = ok.stats();
      ok.stop();
      ok.stop();
      const resolvedStats = await pendingStats;
      expect(resolvedStats.blocks).toBe(0);
      expect(disconnectCalls).toBe(1);
      expect(closeCalls).toBe(0);
      expect(posted.some((m) => m.type === 'sample')).toBe(true);
      expect(posted.some((m) => m.type === 'reset')).toBe(true);
      expect(posted.some((m) => m.type === 'stop')).toBe(true);

      // 2) connect() throw posts stop and rejects ready cleanly.
      connectThrow = true;
      const badConnect = startVolcanicGeothermal(retryCtx, customBus);
      await expect(badConnect.ready).rejects.toThrow('connect failed');
      expect(closeCalls).toBe(0);
    } finally {
      if (origNode === undefined) delete g.AudioWorkletNode;
      else g.AudioWorkletNode = origNode;
    }
  });

  it('guards nullish opts, closed ctx, per-URL cache, onprocessorerror & zero-alloc mono worklet > 128 frames', async () => {
    const closedCtx = {
      state: 'closed',
      audioWorklet: { addModule: vi.fn(async () => {}) },
      destination: {},
    } as unknown as BaseAudioContext;
    const closedHandle = startVolcanicGeothermal(closedCtx, null, null);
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
      const h1 = startVolcanicGeothermal(ctx, null, {
        workletUrl: 'https://example.test/volc-a.js',
      });
      await h1.ready;
      const h2 = startVolcanicGeothermal(ctx, null, {
        workletUrl: 'https://example.test/volc-b.js',
      });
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
      // Warm up lazy WASM kernel views before asserting zero steady-state audio-thread allocations.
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
