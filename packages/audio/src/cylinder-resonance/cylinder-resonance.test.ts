import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { CylinderResonanceEngine } from './engine.ts';
import { startCylinderResonance } from './start.ts';
import {
  CYLINDER_RESONANCE_PROCESSOR_NAME,
  computeCylinderResonanceTargets,
  emptyCylinderResonanceSample,
  isCylinderSNormInOptionBWindow,
  sanitizeCylinderResonanceSample,
} from './types.ts';

function renderBlocks(
  engine: CylinderResonanceEngine,
  blocks: number,
  frames = 128,
): { rms: number; peak: number; maxStep: number; zcr: number; monoDiff: number } {
  const outL = new Float32Array(frames);
  const outR = new Float32Array(frames);
  let sumSq = 0;
  let peak = 0;
  let maxStep = 0;
  let prevL = 0;
  let hasPrev = false;
  let crossings = 0;
  let monoDiff = 0;
  let total = 0;

  for (let b = 0; b < blocks; b++) {
    engine.processBlock(outL, outR);
    for (let i = 0; i < frames; i++) {
      const l = outL[i] ?? 0;
      const r = outR[i] ?? 0;
      expect(Number.isFinite(l)).toBe(true);
      expect(Number.isFinite(r)).toBe(true);
      sumSq += 0.5 * (l * l + r * r);
      peak = Math.max(peak, Math.abs(l), Math.abs(r));
      monoDiff = Math.max(monoDiff, Math.abs(l - r));
      if (hasPrev) {
        maxStep = Math.max(maxStep, Math.abs(l - prevL));
        if ((prevL <= 0 && l > 0) || (prevL >= 0 && l < 0)) crossings++;
      }
      prevL = l;
      hasPrev = true;
      total++;
    }
  }

  return {
    rms: Math.sqrt(sumSq / Math.max(1, total)),
    peak,
    maxStep,
    zcr: crossings / Math.max(1, total - 1),
    monoDiff,
  };
}

describe('CylinderResonance pure target resolver & Option B strip math', () => {
  it('normalizes even (6) and odd (3) Option B bands identically and silences open/airless/wrecked/muted habitats', () => {
    // Even bands: 6 -> 3 land + 3 window strips (1/6 each).
    expect(isCylinderSNormInOptionBWindow('caps', 6, 0.5 / 6)).toBe(false);
    expect(isCylinderSNormInOptionBWindow('caps', 6, 1.5 / 6)).toBe(true);
    expect(isCylinderSNormInOptionBWindow('caps', 6, 2.5 / 6)).toBe(false);
    expect(isCylinderSNormInOptionBWindow('caps', 6, 5.5 / 6)).toBe(true);

    // Odd bands: 3 -> 3 land + 3 window strips (6 total strips matching oneill.ts).
    expect(isCylinderSNormInOptionBWindow('caps', 3, 0.5 / 6)).toBe(false);
    expect(isCylinderSNormInOptionBWindow('caps', 3, 1.5 / 6)).toBe(true);
    expect(isCylinderSNormInOptionBWindow('caps', 3, 3.5 / 6)).toBe(true);
    expect(isCylinderSNormInOptionBWindow('caps', 3, 4.5 / 6)).toBe(false);

    // Open rings & Option A (bands < 2) are never Option B window strips.
    expect(isCylinderSNormInOptionBWindow('rim', 6, 1.5 / 6)).toBe(false);
    expect(isCylinderSNormInOptionBWindow('caps', 1, 1.5 / 6)).toBe(false);

    // Open rim, airless vacuum (<= 0.02), wrecked, and muted targets are strictly inactive / 0.
    for (const sample of [
      { ends: 'rim' as const, radiusM: 3_200, airDensity: 1, gain: 1 },
      { ends: 'caps' as const, radiusM: 3_200, airDensity: 0.02, gain: 1 },
      { ends: 'caps' as const, radiusM: 3_200, airDensity: 1, wrecked: true, gain: 1 },
      { ends: 'caps' as const, radiusM: 3_200, airDensity: 1, gain: 0 },
    ]) {
      const t = computeCylinderResonanceTargets(sample);
      expect(t.active).toBe(false);
      expect(t.coriolisBed).toBe(0);
      expect(t.landDampTone).toBe(0);
      expect(t.windowShimmer).toBe(0);
      expect(t.axialCavernAir).toBe(0);
      expect(t.masterGain).toBe(0);
    }
  });

  it('scales structural Coriolis pitch inversely with cylinder radius and swells axial cavern air across 0.35..0.95 R', () => {
    const islandThree = computeCylinderResonanceTargets({
      ends: 'caps',
      radiusM: 3_200,
      gravityG: 1,
      bands: 3,
      sNorm: 0.5 / 6,
      altitudeM: 10,
      airDensity: 1,
    });
    const rama = computeCylinderResonanceTargets({
      ends: 'caps',
      radiusM: 8_000,
      gravityG: 1,
      bands: 0,
      sNorm: 0,
      altitudeM: 10,
      airDensity: 1,
    });
    expect(rama.coriolisBaseHz).toBeLessThan(islandThree.coriolisBaseHz);
    expect(islandThree.landDampTone).toBeGreaterThan(0.5);
    expect(islandThree.windowShimmer).toBe(0);
    expect(islandThree.axialCavernAir).toBe(0);

    const onWindow = computeCylinderResonanceTargets({
      ends: 'caps',
      radiusM: 3_200,
      gravityG: 1,
      bands: 3,
      sNorm: 1.5 / 6,
      altitudeM: 10,
      airDensity: 1,
    });
    expect(onWindow.inOptionBWindow).toBe(true);
    expect(onWindow.windowShimmer).toBeGreaterThan(0.6);
    expect(onWindow.landDampTone).toBe(0);

    const axialClimb = computeCylinderResonanceTargets({
      ends: 'caps',
      radiusM: 3_200,
      gravityG: 1,
      bands: 3,
      sNorm: 0.5 / 6,
      altitudeM: 2_600, // 0.8125 R
      airDensity: 1,
    });
    expect(axialClimb.axialCavernAir).toBeGreaterThan(0.8);
  });

  it('sanitizes NaN/Infinity inputs safely', () => {
    const clean = sanitizeCylinderResonanceSample(
      {
        ends: 'caps',
        radiusM: Number.NaN,
        gravityG: Number.POSITIVE_INFINITY,
        bands: Number.NaN,
        sNorm: Number.NEGATIVE_INFINITY,
        altitudeM: Number.NaN,
        airDensity: Number.NaN,
        gain: Number.POSITIVE_INFINITY,
        seed: Number.NaN,
      },
      emptyCylinderResonanceSample(),
    );
    expect(clean.radiusM).toBe(3_200);
    expect(clean.gravityG).toBe(1);
    expect(clean.bands).toBe(0);
    expect(clean.sNorm).toBe(0);
    expect(clean.airDensity).toBe(1);
    expect(clean.gain).toBe(1);
  });
});

describe('CylinderResonanceEngine DSP invariants & Rule-9 CPU budget', () => {
  it('renders brighter crystalline shimmer on Option B Glass Window Strips than earth-damped Land Strips, and swells audible axial air aloft', () => {
    const landEngine = new CylinderResonanceEngine(48_000, {
      ends: 'caps',
      radiusM: 3_200,
      gravityG: 1,
      bands: 3,
      sNorm: 0.5 / 6,
      altitudeM: 4,
      airDensity: 1,
      gain: 1,
      seed: 0x1234_5678,
    });
    const windowEngine = new CylinderResonanceEngine(48_000, {
      ends: 'caps',
      radiusM: 3_200,
      gravityG: 1,
      bands: 3,
      sNorm: 1.5 / 6,
      altitudeM: 4,
      airDensity: 1,
      gain: 1,
      seed: 0x1234_5678,
    });
    const axialEngine = new CylinderResonanceEngine(48_000, {
      ends: 'caps',
      radiusM: 3_200,
      gravityG: 1,
      bands: 3,
      sNorm: 0.5 / 6,
      altitudeM: 2_800,
      airDensity: 1,
      gain: 1,
      seed: 0x1234_5678,
    });

    // Warm up past 45 ms smoothing.
    renderBlocks(landEngine, 80);
    renderBlocks(windowEngine, 80);
    renderBlocks(axialEngine, 80);

    const landRes = renderBlocks(landEngine, 60);
    const winRes = renderBlocks(windowEngine, 60);
    const axRes = renderBlocks(axialEngine, 60);

    expect(landRes.rms).toBeGreaterThan(0.02);
    expect(winRes.rms).toBeGreaterThan(0.02);
    expect(axRes.rms).toBeGreaterThan(0.02);
    expect(landRes.peak).toBeLessThanOrEqual(0.91);
    expect(winRes.peak).toBeLessThanOrEqual(0.91);
    expect(axRes.peak).toBeLessThanOrEqual(0.91);
    // Glass window-strip shimmer has substantially higher high-frequency zero-crossing rate than warm earth-damped land.
    expect(winRes.zcr).toBeGreaterThan(landRes.zcr * 1.4);
    expect(axialEngine.getStats().axialEnv).toBeGreaterThan(0.8);
  });

  it('enforces exact 0.0000 airless/open-rim silence, exact monoAudio fold-down, smooth zipper-free transitions & determinism', () => {
    const openEngine = new CylinderResonanceEngine(48_000, { ends: 'rim', airDensity: 1, gain: 1 });
    expect(renderBlocks(openEngine, 16).peak).toBe(0);

    const engine = new CylinderResonanceEngine(48_000, {
      ends: 'caps',
      radiusM: 3_200,
      bands: 6,
      sNorm: 0.5 / 6,
      altitudeM: 10,
      airDensity: 1,
      gain: 1,
      monoAudio: true,
      seed: 0x9988_7766,
    });
    const monoRes = renderBlocks(engine, 60);
    expect(monoRes.rms).toBeGreaterThan(0.01);
    expect(monoRes.monoDiff).toBe(0);

    // Abrupt Land -> Option B Window -> Vacuum transition must stay click-free and settle to exact 0.0000.
    engine.setSample({ sNorm: 1.5 / 6, reducedMotion: true });
    const shiftRes = renderBlocks(engine, 40);
    expect(shiftRes.maxStep).toBeLessThan(0.2);

    engine.setSample({ airDensity: 0 });
    const fadeRes = renderBlocks(engine, 260);
    expect(fadeRes.maxStep).toBeLessThan(0.2);
    const tail = renderBlocks(engine, 8);
    expect(tail.peak).toBe(0);

    // Bit-exact determinism across two independent instances.
    const a = new CylinderResonanceEngine(48_000, {
      ends: 'caps',
      radiusM: 3_200,
      bands: 3,
      sNorm: 1.5 / 6,
      altitudeM: 1_800,
      seed: 0x55aa_1234,
    });
    const b = new CylinderResonanceEngine(48_000, {
      ends: 'caps',
      radiusM: 3_200,
      bands: 3,
      sNorm: 1.5 / 6,
      altitudeM: 1_800,
      seed: 0x55aa_1234,
    });
    const aL = new Float32Array(128);
    const aR = new Float32Array(128);
    const bL = new Float32Array(128);
    const bR = new Float32Array(128);
    for (let k = 0; k < 20; k++) {
      a.processBlock(aL, aR);
      b.processBlock(bL, bR);
      expect(aL).toEqual(bL);
      expect(aR).toEqual(bR);
    }
  });

  it('meets Rule-9 AudioWorklet CPU budget (< 0.25 ms real / 2.5 ms 10x CI guard per 128-frame block)', async () => {
    const engine = new CylinderResonanceEngine(48_000, {
      ends: 'caps',
      radiusM: 3_200,
      gravityG: 1,
      bands: 3,
      sNorm: 1.5 / 6,
      altitudeM: 2_200,
      airDensity: 1,
      gain: 1,
    });
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    renderBlocks(engine, 40);

    // Real AudioWorklet budget: < 0.25 ms per 128-frame stereo block (Rule-9 10x CI ceiling = 2.5 ms).
    const res = await measureBudget(
      () => {
        for (let i = 0; i < 64; i++) engine.processBlock(outL, outR);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const rawPerBlock = res.ms / 64;
    const normPerBlock = res.normalisedMs / 64;
    console.log(
      `[audio cylinder-resonance] 128-frame block raw=${rawPerBlock.toFixed(4)} ms normalised=${normPerBlock.toFixed(4)} ms factor=${res.runnerFactor.toFixed(2)} (budget=0.25 ms)`,
    );
    expect(normPerBlock).toBeLessThan(2.5);
  });
});

describe('startCylinderResonance host lifecycle', () => {
  it('loads worklet once per AudioContext, retries after addModule failure, never closes caller ctx, and resolves pending stats on stop()', async () => {
    const g = globalThis as unknown as { AudioWorkletNode?: unknown };
    const origNode = g.AudioWorkletNode;
    const posted: unknown[] = [];
    let disconnected = 0;
    let connectThrow = false;

    class FakeNode {
      readonly port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: (m: unknown) => {
          posted.push(m);
        },
      };
      readonly name: string;
      constructor(_ctx: unknown, name: string) {
        this.name = name;
      }
      connect(): void {
        if (connectThrow) throw new Error('connect boom');
      }
      disconnect(): void {
        disconnected++;
      }
    }
    g.AudioWorkletNode = FakeNode;

    let closeCalls = 0;
    let addModuleCalls = 0;
    let shouldFailAdd = true;
    const fakeCtx = {
      destination: { label: 'dest' },
      audioWorklet: {
        addModule: vi.fn(async () => {
          addModuleCalls++;
          if (shouldFailAdd) throw new Error('transient module load failure');
        }),
      },
      close: () => {
        closeCalls++;
      },
    } as unknown as BaseAudioContext;

    try {
      // 1. Transient addModule rejection evicts cache so subsequent start retries cleanly.
      const failed = startCylinderResonance(fakeCtx);
      await expect(failed.ready).rejects.toThrow('transient module load failure');
      expect(addModuleCalls).toBe(1);

      shouldFailAdd = false;
      const handle = startCylinderResonance(fakeCtx, null, {
        initialSample: { ends: 'caps', radiusM: 3_200, bands: 3, sNorm: 1.5 / 6 },
      });
      await handle.ready;
      expect(addModuleCalls).toBe(2);
      expect(handle.targets.inOptionBWindow).toBe(true);

      handle.setSample({ altitudeM: 2_600 });
      expect(handle.targets.axialCavernAir).toBeGreaterThan(0.8);
      handle.reset();

      // Pending stats waiter resolves cleanly if stop() is called before worklet replies.
      const pendingStats = handle.stats();
      handle.stop();
      handle.stop();
      const s = await pendingStats;
      expect(s.blocks).toBe(0);
      expect(disconnected).toBe(1);
      expect(closeCalls).toBe(0);
      expect(posted.some((m) => (m as { type?: string }).type === 'stop')).toBe(true);
      expect(CYLINDER_RESONANCE_PROCESSOR_NAME).toBe('arcward-cylinder-resonance');

      // connect() failure posts stop and rejects ready.
      connectThrow = true;
      const failConn = startCylinderResonance(fakeCtx);
      await expect(failConn.ready).rejects.toThrow('connect boom');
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
    const closedHandle = startCylinderResonance(closedCtx, null, null);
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
      const h1 = startCylinderResonance(ctx, null, { workletUrl: 'https://example.test/cyl-a.js' });
      await h1.ready;
      const h2 = startCylinderResonance(ctx, null, { workletUrl: 'https://example.test/cyl-b.js' });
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
