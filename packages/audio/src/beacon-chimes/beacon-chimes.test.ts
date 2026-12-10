import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import {
  BEACON_CHIME_CATEGORIES,
  BEACON_CHIMES_MAX_SOURCES,
  BEACON_CHIMES_PROCESSOR_NAME,
  type BeaconChimeSourceInput,
  BeaconChimesEngine,
  computeBeaconChimeVoice,
  emptyBeaconChimeParams,
  sanitizeBeaconChimeParams,
  startBeaconChimes,
} from './public.ts';

function renderMetrics(
  engine: BeaconChimesEngine,
  blocks: number,
): { rmsL: number; rmsR: number; peak: number; maxStep: number } {
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  let sumSqL = 0;
  let sumSqR = 0;
  let peak = 0;
  let maxStep = 0;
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
      sumSqL += l * l;
      sumSqR += r * r;
      const a = Math.max(Math.abs(l), Math.abs(r));
      if (a > peak) peak = a;
      if (hasPrev) {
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
    rmsL: Math.sqrt(sumSqL / n),
    rmsR: Math.sqrt(sumSqR / n),
    peak,
    maxStep,
  };
}

describe('computeBeaconChimeVoice & source sanitization', () => {
  it('enforces distance attenuation (0..600 m), vacuum silence (<= 0.02), and nearest-4 sorting', () => {
    const near = computeBeaconChimeVoice({ category: 'ruin', distanceM: 25, azimuthRad: 0 }, 1);
    const mid = computeBeaconChimeVoice({ category: 'ruin', distanceM: 250, azimuthRad: 0 }, 1);
    const far = computeBeaconChimeVoice({ category: 'ruin', distanceM: 600, azimuthRad: 0 }, 1);
    const vacuum = computeBeaconChimeVoice(
      { category: 'ruin', distanceM: 25, azimuthRad: 0 },
      0.02,
    );

    expect(near.active).toBe(true);
    expect(mid.active).toBe(true);
    expect(near.proximity).toBeGreaterThan(mid.proximity);
    expect(far.active).toBe(false);
    expect(far.gainL).toBe(0);
    expect(far.gainR).toBe(0);
    expect(vacuum.active).toBe(false);
    expect(vacuum.gainL).toBe(0);
    expect(vacuum.gainR).toBe(0);

    const sanitized = sanitizeBeaconChimeParams(
      {
        sources: [
          { id: 5, category: 'portal', distanceM: 500, azimuthRad: 0 },
          { id: 2, category: 'cairn', distanceM: 40, azimuthRad: 0 },
          { id: 4, category: 'station', distanceM: 220, azimuthRad: 0 },
          { id: 1, category: 'ruin', distanceM: 12, azimuthRad: 0 },
          { id: 3, category: 'ruin', distanceM: 110, azimuthRad: 0 },
        ],
      },
      emptyBeaconChimeParams(),
    );
    expect(sanitized.sources.length).toBe(BEACON_CHIMES_MAX_SOURCES);
    expect(sanitized.sources.map((s) => s.id)).toEqual([1, 2, 3, 4]);
  });

  it('computes constant-power stereo panning, Doppler pitch shifts, and distinct category timbres', () => {
    const left = computeBeaconChimeVoice(
      { category: 'station', distanceM: 40, azimuthRad: -Math.PI * 0.5 },
      1,
    );
    const center = computeBeaconChimeVoice(
      { category: 'station', distanceM: 40, azimuthRad: 0 },
      1,
    );
    const right = computeBeaconChimeVoice(
      { category: 'station', distanceM: 40, azimuthRad: Math.PI * 0.5 },
      1,
    );

    expect(left.gainL).toBeGreaterThan(0.5);
    expect(left.gainR).toBeLessThan(1e-4);
    expect(center.gainL).toBeCloseTo(center.gainR, 4);
    expect(right.gainR).toBeGreaterThan(0.5);
    expect(right.gainL).toBeLessThan(1e-4);
    // Constant-power law: L^2 + R^2 matches across pan angles.
    const powerCenter = center.gainL * center.gainL + center.gainR * center.gainR;
    const powerRight = right.gainL * right.gainL + right.gainR * right.gainR;
    expect(powerCenter).toBeCloseTo(powerRight, 4);

    // Doppler: approaching (< 0) raises pitch, receding (> 0) lowers pitch; reducedMotion softens swing.
    const approach = computeBeaconChimeVoice(
      { category: 'portal', distanceM: 50, azimuthRad: 0, radialVelocityMps: -60 },
      1,
      220,
      false,
    );
    const recede = computeBeaconChimeVoice(
      { category: 'portal', distanceM: 50, azimuthRad: 0, radialVelocityMps: 60 },
      1,
      220,
      false,
    );
    const approachCalm = computeBeaconChimeVoice(
      { category: 'portal', distanceM: 50, azimuthRad: 0, radialVelocityMps: -60 },
      1,
      220,
      true,
    );
    expect(approach.dopplerRatio).toBeGreaterThan(1.1);
    expect(recede.dopplerRatio).toBeLessThan(0.9);
    expect(approachCalm.dopplerRatio).toBeGreaterThan(1);
    expect(approachCalm.dopplerRatio).toBeLessThan(approach.dopplerRatio);

    // Distinct harmonic profiles across all 4 landmark categories.
    const timbres = BEACON_CHIME_CATEGORIES.map((category) =>
      computeBeaconChimeVoice({ id: 7, category, distanceM: 50, azimuthRad: 0 }, 1),
    );
    const uniquePartials = new Set(timbres.map((t) => `${t.partial2Ratio}:${t.partial3Ratio}`));
    expect(uniquePartials.size).toBe(4);
  });
});

describe('BeaconChimesEngine DSP', () => {
  it('renders audible stereo chimes across all 4 categories with accurate L/R panning and soft-knee ceiling', () => {
    for (const category of BEACON_CHIME_CATEGORIES) {
      const engine = new BeaconChimesEngine(48_000, {
        airDensity: 1,
        gain: 1,
        sources: [{ id: 3, category, distanceM: 30, azimuthRad: Math.PI * 0.5 }],
      });
      const res = renderMetrics(engine, 120);
      expect(res.rmsR, `${category} should be clearly audible on right channel`).toBeGreaterThan(
        0.01,
      );
      expect(res.rmsR).toBeGreaterThan(res.rmsL * 10);
      expect(res.peak).toBeLessThanOrEqual(0.901);
    }
  });

  it('enforces exact 0.0000 airless silence, exact monoAudio fold-down, and zipper-free transitions', () => {
    const airless = new BeaconChimesEngine(48_000, {
      airDensity: 0,
      sources: [{ id: 1, category: 'portal', distanceM: 10, azimuthRad: 0 }],
    });
    const vacRes = renderMetrics(airless, 16);
    expect(vacRes.peak).toBe(0);

    const monoEng = new BeaconChimesEngine(48_000, {
      airDensity: 1,
      monoAudio: true,
      sources: [{ id: 1, category: 'station', distanceM: 20, azimuthRad: -Math.PI * 0.5 }],
    });
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    let monoPeak = 0;
    for (let b = 0; b < 40; b++) {
      monoEng.processBlock(outL, outR);
      for (let i = 0; i < 128; i++) {
        expect(outL[i]).toBe(outR[i]);
        const a = Math.abs(outL[i] ?? 0);
        if (a > monoPeak) monoPeak = a;
      }
    }
    expect(monoPeak).toBeGreaterThan(0.01);

    // Abrupt switch to airless + reducedMotion ramps smoothly without clicks and settles to exact 0.0000.
    monoEng.setParams({ airDensity: 0, reducedMotion: true });
    const fade = renderMetrics(monoEng, 260);
    expect(fade.maxStep).toBeLessThan(0.25);
    const settled = renderMetrics(monoEng, 10);
    expect(settled.peak).toBe(0);
  });

  it('is bit-exact deterministic for the same seed and resilient to NaN/Infinity inputs', () => {
    const sources: BeaconChimeSourceInput[] = [
      { id: 1, category: 'ruin', distanceM: 40, azimuthRad: -0.6 },
      { id: 2, category: 'portal', distanceM: 75, azimuthRad: 0.9, radialVelocityMps: -25 },
    ];
    const a = new BeaconChimesEngine(48_000, { seed: 0x2468_ace0, sources });
    const b = new BeaconChimesEngine(48_000, { seed: 0x2468_ace0, sources });
    const aL = new Float32Array(128);
    const aR = new Float32Array(128);
    const bL = new Float32Array(128);
    const bR = new Float32Array(128);
    for (let block = 0; block < 40; block++) {
      a.processBlock(aL, aR);
      b.processBlock(bL, bR);
      expect(aL).toEqual(bL);
      expect(aR).toEqual(bR);
    }

    a.setParams({
      airDensity: Number.NaN,
      gain: Number.POSITIVE_INFINITY,
      baseRootHz: Number.NEGATIVE_INFINITY,
      sources: [
        {
          id: Number.NaN,
          category: 'portal',
          distanceM: Number.NaN,
          azimuthRad: Number.POSITIVE_INFINITY,
          radialVelocityMps: Number.NEGATIVE_INFINITY,
        },
      ],
    });
    const safe = renderMetrics(a, 16);
    expect(safe.peak).toBeLessThanOrEqual(0.901);
  });

  it('meets Rule-9 AudioWorklet CPU budget (< 0.25 ms real / 2.5 ms 10x CI guard) with 4 simultaneous spatial voices', async () => {
    const engine = new BeaconChimesEngine(48_000, {
      airDensity: 1,
      gain: 1,
      sources: [
        { id: 1, category: 'ruin', distanceM: 35, azimuthRad: -0.9, radialVelocityMps: -20 },
        { id: 2, category: 'station', distanceM: 60, azimuthRad: -0.2, radialVelocityMps: 15 },
        { id: 3, category: 'cairn', distanceM: 90, azimuthRad: 0.4, radialVelocityMps: 0 },
        { id: 4, category: 'portal', distanceM: 120, azimuthRad: 1.1, radialVelocityMps: -45 },
      ],
    });
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    for (let i = 0; i < 32; i++) engine.processBlock(outL, outR);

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
      `[audio beacon-chimes] 128-frame 4-voice block raw=${perBlockRaw.toFixed(4)} ms normalised=${perBlockNorm.toFixed(4)} ms factor=${runnerFactor.toFixed(2)} (budget=0.25 ms)`,
    );
    expect(perBlockNorm).toBeLessThan(2.5);
  });
});

describe('startBeaconChimes host lifecycle', () => {
  it('loads module, connects to destination, updates sources, resolves stats, and stops without closing ctx', async () => {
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
                blocks: 24,
                activeSources: 2,
                ringingChimes: 1,
                peakAbs: 0.22,
              },
            } as MessageEvent);
          }
        }),
      };
      constructor(_ctx: BaseAudioContext, name: string) {
        this.processorName = name;
        expect(name).toBe(BEACON_CHIMES_PROCESSOR_NAME);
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
      const dest = { id: 'echo-stones-bus' } as unknown as AudioNode;
      const fakeCtx = {
        audioWorklet: { addModule },
        destination: { id: 'ctx-dest' },
        close: () => {
          ctxClosed = true;
        },
      } as unknown as BaseAudioContext;

      const handle = startBeaconChimes(fakeCtx, dest, {
        initialParams: { airDensity: 1 },
        workletUrl: 'mock://beacon-chimes.js',
      });
      await handle.ready;
      expect(addModule).toHaveBeenCalledWith('mock://beacon-chimes.js');
      expect(connected).toEqual([dest]);

      handle.setSources([
        { id: 1, category: 'ruin', distanceM: 45, azimuthRad: -0.4 },
        { id: 2, category: 'portal', distanceM: 120, azimuthRad: 0.8 },
      ]);
      expect(handle.params.sources.length).toBe(2);

      const s = await handle.stats();
      expect(s.blocks).toBe(24);
      expect(s.activeSources).toBe(2);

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
    const closedHandle = startBeaconChimes(closedCtx, null, null);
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
      const h1 = startBeaconChimes(ctx, null, { workletUrl: 'https://example.test/beacon-a.js' });
      await h1.ready;
      const h2 = startBeaconChimes(ctx, null, { workletUrl: 'https://example.test/beacon-b.js' });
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
