// Deterministic unit, DSP, lifecycle, and Rule-9 CPU budget tests for
// `DesertCanyonProcessor` (`arcward-desert-canyon`, 22nd registered procedural AudioWorklet).
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DesertCanyonEngine } from './engine.ts';
import { startDesertCanyon } from './start.ts';
import {
  computeDesertCanyonTargets,
  DESERT_CANYON_MAX_AGL_M,
  DESERT_CANYON_PROCESSOR_NAME,
  DESERT_CANYON_SALTATION_MAX_AGL_M,
  emptyDesertCanyonSample,
  isDesertCanyonInOptionBWindow,
  normalizeDesertCanyonSeed,
  resolveDesertCanyonBiomeMode,
} from './types.ts';

function blockRms(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const l = a[i] ?? 0;
    const r = b[i] ?? 0;
    sum += 0.5 * (l * l + r * r);
  }
  return Math.sqrt(sum / Math.max(1, a.length));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('desert-canyon (22nd AudioWorklet: arcward-desert-canyon)', () => {
  it('classifies arid biome modes, normalizes even (6) & odd (3) Option B windows, and enforces strict 0.0000 silent gates', () => {
    expect(resolveDesertCanyonBiomeMode('desert-dunes-v1')).toBe('dune-rich');
    expect(resolveDesertCanyonBiomeMode('canyon-rift-v1')).toBe('canyon-rich');
    expect(resolveDesertCanyonBiomeMode('mesa-buttes-v1')).toBe('canyon-rich');
    expect(resolveDesertCanyonBiomeMode('badlands-hoodoos-v1')).toBe('canyon-rich');
    expect(resolveDesertCanyonBiomeMode('salt-flats-v1')).toBe('salar-rich');
    for (const inactiveGen of [
      'ring-v1',
      'coral-atoll-v1',
      'glacial-icecap-v1',
      'alpine-fjord-v1',
      'volcanic-caldera-v1',
      'cloud-forest-v1',
      'braided-delta-v1',
      'oneill-banded-v1',
      '',
      null,
    ]) {
      expect(resolveDesertCanyonBiomeMode(inactiveGen)).toBe('inactive');
    }

    // Even (6) & odd (3) Option B bands normalize identically to 3L+3W.
    expect(isDesertCanyonInOptionBWindow('caps', 6, 0.5 / 6)).toBe(false);
    expect(isDesertCanyonInOptionBWindow('caps', 3, 0.5 / 6)).toBe(false);
    expect(isDesertCanyonInOptionBWindow('caps', 6, 1.5 / 6)).toBe(true);
    expect(isDesertCanyonInOptionBWindow('caps', 3, 1.5 / 6)).toBe(true);
    expect(isDesertCanyonInOptionBWindow('rim', 3, 1.5 / 6)).toBe(false);

    // BigInt, string & numeric seeds normalize deterministically to non-zero uint32.
    expect(normalizeDesertCanyonSeed(0x1122_3344_5566_7788n)).toBe(0x5566_7788);
    expect(normalizeDesertCanyonSeed('painted-badlands')).toBeGreaterThan(0);

    // Distinct layer weighting across dune-rich, canyon-rich, and salar-rich biomes.
    const duneT = computeDesertCanyonTargets({
      generatorId: 'desert-dunes-v1',
      altitudeM: 12,
      groundH: 6,
      windSpeedMps: 14,
      duneProximity: 0.9,
    });
    expect(duneT.active).toBe(true);
    expect(duneT.singingDune).toBeGreaterThan(0.5);
    expect(duneT.sandSaltation).toBeGreaterThan(0.5);

    const canyonT = computeDesertCanyonTargets({
      generatorId: 'badlands-hoodoos-v1',
      altitudeM: 20,
      groundH: 10,
      windSpeedMps: 15,
      slotEnclosure: 0.9,
    });
    expect(canyonT.active).toBe(true);
    expect(canyonT.canyonWhistle).toBeGreaterThan(0.5);

    const salarT = computeDesertCanyonTargets({
      generatorId: 'salt-flats-v1',
      altitudeM: 12,
      groundH: 10,
      windSpeedMps: 4,
      sunIntensity: 0.95,
    });
    expect(salarT.active).toBe(true);
    expect(salarT.saltCrackle).toBeGreaterThan(0.7);
    expect(salarT.singingDune).toBe(0);

    // Near-ground sand saltation cuts cleanly to 0 at >= 80 m AGL while canyon whistle persists aloft.
    const aloftCanyon = computeDesertCanyonTargets({
      generatorId: 'canyon-rift-v1',
      altitudeM: 10 + DESERT_CANYON_SALTATION_MAX_AGL_M + 5,
      groundH: 10,
      windSpeedMps: 15,
      slotEnclosure: 0.8,
    });
    expect(aloftCanyon.sandSaltation).toBe(0);
    expect(aloftCanyon.canyonWhistle).toBeGreaterThan(0.3);

    // Strict silent fast-path on vacuum, wrecked, submerged, Option B window, AGL >= 1,400 m, inactive biome & gain = 0.
    const silentCases = [
      { generatorId: 'desert-dunes-v1', airDensity: 0.02 },
      { generatorId: 'desert-dunes-v1', wrecked: true },
      { generatorId: 'desert-dunes-v1', submerged: true },
      { generatorId: 'desert-dunes-v1', ends: 'caps' as const, bands: 3, sNorm: 1.5 / 6 },
      {
        generatorId: 'canyon-rift-v1',
        altitudeM: 10 + DESERT_CANYON_MAX_AGL_M,
        groundH: 10,
      },
      { generatorId: 'glacial-icecap-v1' },
      { generatorId: 'desert-dunes-v1', gain: 0 },
    ];
    for (const c of silentCases) {
      const t = computeDesertCanyonTargets(c);
      expect(t.active).toBe(false);
      expect(t.singingDune).toBe(0);
      expect(t.canyonWhistle).toBe(0);
      expect(t.saltCrackle).toBe(0);
      expect(t.sandSaltation).toBe(0);

      const eng = new DesertCanyonEngine(48_000, c);
      const l = new Float32Array(128);
      const r = new Float32Array(128);
      eng.renderBlock(l, r);
      for (let i = 0; i < 128; i++) {
        expect(l[i]).toBe(0);
        expect(r[i]).toBe(0);
      }
    }
  });

  it('synthesizes deterministic stereo audio across all 4 arid layers, supports monoAudio & reducedMotion, and transitions click-free', () => {
    const sample = {
      generatorId: 'desert-dunes-v1',
      altitudeM: 10,
      groundH: 6,
      windSpeedMps: 16,
      duneProximity: 0.9,
      sunIntensity: 0.9,
      seed: 0x0102_0304_cafe_baben,
    };
    const engA = new DesertCanyonEngine(48_000, sample);
    const engB = new DesertCanyonEngine(48_000, sample);
    const lA = new Float32Array(128);
    const rA = new Float32Array(128);
    const lB = new Float32Array(128);
    const rB = new Float32Array(128);

    let maxRms = 0;
    let maxStep = 0;
    let prevL = 0;
    let prevR = 0;
    let stereoDiff = 0;

    for (let b = 0; b < 40; b++) {
      engA.renderBlock(lA, rA);
      engB.renderBlock(lB, rB);
      for (let i = 0; i < 128; i++) {
        expect(Number.isFinite(lA[i])).toBe(true);
        expect(Number.isFinite(rA[i])).toBe(true);
        expect(lA[i]).toBe(lB[i]);
        expect(rA[i]).toBe(rB[i]);
        maxStep = Math.max(maxStep, Math.abs((lA[i] ?? 0) - prevL), Math.abs((rA[i] ?? 0) - prevR));
        prevL = lA[i] ?? 0;
        prevR = rA[i] ?? 0;
        stereoDiff += Math.abs((lA[i] ?? 0) - (rA[i] ?? 0));
      }
      maxRms = Math.max(maxRms, blockRms(lA, rA));
    }
    expect(maxRms).toBeGreaterThan(0.01);
    expect(stereoDiff).toBeGreaterThan(0.1);
    expect(maxStep).toBeLessThan(0.25);

    // Canyon whistle + salar crackle trigger both emit finite non-zero energy.
    const salarEng = new DesertCanyonEngine(48_000, {
      generatorId: 'salt-flats-v1',
      altitudeM: 8,
      groundH: 6,
      windSpeedMps: 6,
      sunIntensity: 0.95,
    });
    for (let b = 0; b < 30; b++) salarEng.renderBlock(lA, rA);
    expect(salarEng.triggerCrackle(0.9, -0.5)).toBe(true);
    salarEng.renderBlock(lA, rA);
    expect(salarEng.stats().crackleCount).toBeGreaterThanOrEqual(1);
    expect(blockRms(lA, rA)).toBeGreaterThan(0.001);

    // Mono fold-down guarantees exact L === R.
    engA.setSample({ monoAudio: true, reducedMotion: true });
    for (let b = 0; b < 10; b++) {
      engA.renderBlock(lA, rA);
      for (let i = 0; i < 128; i++) {
        expect(lA[i]).toBe(rA[i]);
      }
    }

    // Transitioning to vacuum fades smoothly without abrupt step click, then hits exact 0.0000.
    engA.setSample({ airDensity: 0 });
    let vacuumStep = 0;
    for (let b = 0; b < 280; b++) {
      engA.renderBlock(lA, rA);
      for (let i = 0; i < 128; i++) {
        vacuumStep = Math.max(vacuumStep, Math.abs((lA[i] ?? 0) - prevL));
        prevL = lA[i] ?? 0;
      }
    }
    expect(vacuumStep).toBeLessThan(0.25);
    engA.renderBlock(lA, rA);
    for (let i = 0; i < 128; i++) {
      expect(lA[i]).toBe(0);
      expect(rA[i]).toBe(0);
    }

    // reset() replays identically to a fresh instance.
    const fresh = new DesertCanyonEngine(48_000, sample);
    const replay = new DesertCanyonEngine(48_000, sample);
    replay.renderBlock(lA, rA);
    replay.renderBlock(lA, rA);
    replay.reset();
    fresh.renderBlock(lA, rA);
    replay.renderBlock(lB, rB);
    expect(Array.from(lA)).toEqual(Array.from(lB));
    expect(Array.from(rA)).toEqual(Array.from(rB));
  });

  it('manages startDesertCanyon lifecycle safely (never closes caller ctx, evicts rejected addModule, resolves pending stats on stop)', async () => {
    const posted: Array<Record<string, unknown>> = [];
    let disconnected = false;
    let connectedDest: AudioNode | null = null;
    let ctxClosed = false;

    const origNodeCtor = (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode;
    class FakeWorkletNode {
      readonly port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: (msg: Record<string, unknown>) => {
          posted.push(msg);
        },
      };
      constructor(_ctx: BaseAudioContext, procName: string, _opts?: AudioWorkletNodeOptions) {
        expect(procName).toBe(DESERT_CANYON_PROCESSOR_NAME);
      }
      connect(dest: AudioNode) {
        connectedDest = dest;
      }
      disconnect() {
        disconnected = true;
      }
    }
    (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = FakeWorkletNode;

    try {
      let addCalls = 0;
      const fakeDest = { label: 'ambience-bus' } as unknown as AudioNode;
      const ctx = {
        destination: { label: 'default-dest' },
        audioWorklet: {
          addModule: async () => {
            addCalls++;
            if (addCalls === 1) throw new Error('transient worklet fetch failure');
          },
        },
        close: () => {
          ctxClosed = true;
        },
      } as unknown as BaseAudioContext;

      // 1st attempt rejects -> cache evicted so 2nd attempt succeeds!
      const failed = startDesertCanyon(ctx, fakeDest, {
        initialSample: emptyDesertCanyonSample(),
      });
      await expect(failed.ready).rejects.toThrow('transient worklet fetch failure');
      failed.stop();

      const handle = startDesertCanyon(ctx, fakeDest, {
        initialSample: { generatorId: 'canyon-rift-v1', windSpeedMps: 14 },
      });
      await handle.ready;
      expect(addCalls).toBe(2);
      expect(connectedDest).toBe(fakeDest);

      handle.setSample({ generatorId: 'salt-flats-v1', sunIntensity: 0.9 });
      handle.triggerCrackle(0.8, 0.25);
      handle.reset();
      expect(posted.some((m) => m.type === 'sample')).toBe(true);
      expect(posted.some((m) => m.type === 'crackle')).toBe(true);
      expect(posted.some((m) => m.type === 'reset')).toBe(true);

      // Pending stats() resolves cleanly on idempotent stop() without hanging or closing ctx.
      const pendingStats = handle.stats();
      handle.stop();
      handle.stop();
      const resolved = await pendingStats;
      expect(resolved.blocks).toBe(0);
      expect(disconnected).toBe(true);
      expect(ctxClosed).toBe(false);
    } finally {
      if (origNodeCtor === undefined) {
        delete (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode;
      } else {
        (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = origNodeCtor;
      }
    }
  });

  it('meets Rule-9 CPU budget (< 0.05 ms real / < 0.5 ms CI 10x cap per 128-sample quantum)', async () => {
    const engine = new DesertCanyonEngine(48_000, {
      generatorId: 'desert-dunes-v1',
      altitudeM: 10,
      groundH: 6,
      windSpeedMps: 18,
      duneProximity: 0.9,
      slotEnclosure: 0.85,
      sunIntensity: 0.95,
    });
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);

    // Warm up all 4 layers including active crackle voices.
    for (let i = 0; i < 64; i++) engine.renderBlock(outL, outR);
    engine.triggerCrackle(0.8, -0.4);
    engine.triggerCrackle(0.7, 0.5);

    const blocksPerCall = 64;
    const res = await measureBudget(
      () => {
        for (let i = 0; i < blocksPerCall; i++) {
          engine.renderBlock(outL, outR);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const rawMsPerBlock = res.ms / blocksPerCall;
    const normMsPerBlock = res.normalisedMs / blocksPerCall;
    // Real budget: < 0.05 ms per 128-sample render quantum; Rule-9 CI failure cap: 10x (0.5 ms).
    console.info(
      `[audio desert-canyon] 128-frame block raw=${rawMsPerBlock.toFixed(4)} ms normalised=${normMsPerBlock.toFixed(4)} ms factor=${res.runnerFactor.toFixed(2)} (budget=0.05 ms)`,
    );
    expect(normMsPerBlock).toBeLessThan(0.5);
  });

  it('guards nullish opts, closed ctx, per-URL cache, NaN crackle args, onprocessorerror & zero-alloc mono worklet > 128 frames', async () => {
    const closedCtx = {
      state: 'closed',
      audioWorklet: { addModule: vi.fn(async () => {}) },
      destination: {},
    } as unknown as BaseAudioContext;
    const closedHandle = startDesertCanyon(closedCtx, null, null);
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
      const h1 = startDesertCanyon(ctx, null, { workletUrl: 'https://example.test/desert-a.js' });
      await h1.ready;
      const h2 = startDesertCanyon(ctx, null, { workletUrl: 'https://example.test/desert-b.js' });
      await h2.ready;
      expect(addModule).toHaveBeenCalledTimes(2);

      h2.triggerCrackle(Number.NaN, Number.POSITIVE_INFINITY);
      const crackle = posted.find((m) => m.type === 'crackle');
      expect(crackle?.strength).toBe(0.75);
      expect(crackle?.pan).toBe(0);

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
