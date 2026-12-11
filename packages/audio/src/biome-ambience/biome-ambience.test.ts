import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import {
  BIOME_AMBIENCE_PROCESSOR_NAME,
  BiomeAmbienceEngine,
  type BiomeAmbienceSample,
  computeBiomeAmbienceTargets,
  startBiomeAmbience,
} from './public.ts';

function renderStats(
  engine: BiomeAmbienceEngine,
  blocks: number,
): { rms: number; peak: number; maxStep: number; outL: Float32Array; outR: Float32Array } {
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  let sumSq = 0;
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
      sumSq += 0.5 * (l * l + r * r);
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
  return {
    rms: Math.sqrt(sumSq / (blocks * 128)),
    peak,
    maxStep,
    outL,
    outR,
  };
}

describe('computeBiomeAmbienceTargets', () => {
  it('enforces exact zero targets when airless, submerged, or gain <= 0', () => {
    const base: Partial<BiomeAmbienceSample> = {
      altitudeM: 5,
      groundH: 4,
      windSpeedMps: 14,
      forestDensity: 0.9,
      oceanFraction: 0.7,
      daylight: 0.3,
      ends: 'caps',
      radiusM: 1_000,
    };

    const airless = computeBiomeAmbienceTargets({ ...base, airDensity: 0.02 });
    expect(airless.coastalSurf).toBe(0);
    expect(airless.canopyRustle).toBe(0);
    expect(airless.alpineWind).toBe(0);
    expect(airless.avianChorus).toBe(0);
    expect(airless.cricketChorus).toBe(0);
    expect(airless.axialHum).toBe(0);

    const submerged = computeBiomeAmbienceTargets({ ...base, airDensity: 1, submerged: true });
    expect(submerged.coastalSurf).toBe(0);
    expect(submerged.canopyRustle).toBe(0);
    expect(submerged.avianChorus).toBe(0);
    expect(submerged.axialHum).toBe(0);

    const muted = computeBiomeAmbienceTargets({ ...base, airDensity: 1, gain: 0 });
    expect(muted.coastalSurf).toBe(0);
    expect(muted.canopyRustle).toBe(0);
  });

  it('activates coastal surf near sea level and mutes dry inland or Option B windows', () => {
    const shore = computeBiomeAmbienceTargets({
      altitudeM: 4,
      groundH: 2,
      oceanFraction: 0.5,
      windSpeedMps: 10,
      airDensity: 1,
    });
    expect(shore.coastalSurf).toBeGreaterThan(0.4);

    const dryInland = computeBiomeAmbienceTargets({
      altitudeM: 4,
      groundH: 2,
      oceanFraction: 0,
      windSpeedMps: 10,
      airDensity: 1,
    });
    expect(dryInland.coastalSurf).toBe(0);

    const highInland = computeBiomeAmbienceTargets({
      altitudeM: 120,
      groundH: 118,
      oceanFraction: 0.6,
      windSpeedMps: 10,
      airDensity: 1,
    });
    expect(highInland.coastalSurf).toBe(0);

    const optionBWindow = computeBiomeAmbienceTargets({
      altitudeM: 4,
      groundH: 2,
      oceanFraction: 0.6,
      forestDensity: 0.9,
      daylight: 0.3,
      windSpeedMps: 10,
      airDensity: 1,
      inOptionBWindow: true,
    });
    expect(optionBWindow.coastalSurf).toBe(0);
    expect(optionBWindow.canopyRustle).toBe(0);
    expect(optionBWindow.avianChorus).toBe(0);
    expect(optionBWindow.cricketChorus).toBe(0);
  });

  it('separates forest canopy, alpine ridge wind (> 1200 m), dawn/dusk chorus, and O-Neill axial hum', () => {
    const forestDawn = computeBiomeAmbienceTargets({
      altitudeM: 180,
      groundH: 175,
      forestDensity: 0.9,
      oceanFraction: 0.2,
      windSpeedMps: 7,
      daylight: 0.32,
      airDensity: 1,
    });
    expect(forestDawn.canopyRustle).toBeGreaterThan(0.4);
    expect(forestDawn.avianChorus).toBeGreaterThan(0.4);
    expect(forestDawn.cricketChorus).toBeGreaterThan(0.2);
    expect(forestDawn.alpineWind).toBe(0);

    // Flying > 90 m AGL silences ground birds, crickets, and forest canopy cleanly (#5013).
    const flyingAloft = computeBiomeAmbienceTargets({
      altitudeM: 275,
      groundH: 175,
      forestDensity: 0.9,
      oceanFraction: 0.2,
      windSpeedMps: 7,
      daylight: 0.32,
      airDensity: 1,
    });
    expect(flyingAloft.avianChorus).toBe(0);
    expect(flyingAloft.cricketChorus).toBe(0);
    expect(flyingAloft.canopyRustle).toBe(0);

    const wreckedForest = computeBiomeAmbienceTargets({
      altitudeM: 180,
      groundH: 175,
      forestDensity: 0.9,
      daylight: 0.32,
      airDensity: 1,
      wrecked: true,
    });
    expect(wreckedForest.avianChorus).toBe(0);
    expect(wreckedForest.cricketChorus).toBe(0);
    expect(wreckedForest.canopyRustle).toBeGreaterThan(0.3);

    const alpine = computeBiomeAmbienceTargets({
      altitudeM: 2_600,
      groundH: 2_550,
      forestDensity: 0.2,
      windSpeedMps: 18,
      daylight: 0.32,
      airDensity: 0.72,
    });
    expect(alpine.alpineWind).toBeGreaterThan(0.6);
    expect(alpine.avianChorus).toBe(0);
    expect(alpine.cricketChorus).toBe(0);

    const axialCaps = computeBiomeAmbienceTargets({
      ends: 'caps',
      radiusM: 4_000,
      altitudeM: 2_400,
      groundH: 0,
      airDensity: 0.85,
    });
    expect(axialCaps.axialHum).toBeGreaterThan(0.5);

    const openRingHigh = computeBiomeAmbienceTargets({
      ends: 'rim',
      radiusM: 4_000,
      altitudeM: 2_400,
      groundH: 0,
      airDensity: 0.85,
    });
    expect(openRingHigh.axialHum).toBe(0);

    const lowCaps = computeBiomeAmbienceTargets({
      ends: 'caps',
      radiusM: 4_000,
      altitudeM: 600,
      groundH: 0,
      airDensity: 1,
    });
    expect(lowCaps.axialHum).toBe(0);
  });
});

describe('BiomeAmbienceEngine DSP', () => {
  it('renders audible stereo output for each of the 5 procedural biome layers within soft-knee ceiling', () => {
    const scenarios: Array<[string, Partial<BiomeAmbienceSample>]> = [
      [
        'coastal surf',
        {
          altitudeM: 3,
          groundH: 1,
          oceanFraction: 0.7,
          forestDensity: 0,
          windSpeedMps: 11,
          daylight: 0.8,
          airDensity: 1,
          wrecked: true,
        },
      ],
      [
        'forest canopy',
        {
          altitudeM: 220,
          groundH: 215,
          oceanFraction: 0,
          forestDensity: 0.95,
          windSpeedMps: 12,
          daylight: 0.8,
          airDensity: 1,
          wrecked: true,
        },
      ],
      [
        'alpine wind',
        {
          altitudeM: 2_800,
          groundH: 2_780,
          oceanFraction: 0,
          forestDensity: 0,
          windSpeedMps: 20,
          daylight: 0.7,
          airDensity: 0.75,
        },
      ],
      [
        'dawn/dusk chorus',
        {
          altitudeM: 120,
          groundH: 118,
          oceanFraction: 0,
          forestDensity: 0.85,
          windSpeedMps: 1,
          daylight: 0.3,
          airDensity: 1,
        },
      ],
      [
        'o-neill axial hum',
        {
          ends: 'caps',
          radiusM: 4_000,
          altitudeM: 2_600,
          groundH: 0,
          oceanFraction: 0,
          forestDensity: 0,
          windSpeedMps: 0,
          airDensity: 0.9,
          wrecked: true,
        },
      ],
    ];

    for (const [label, sample] of scenarios) {
      const engine = new BiomeAmbienceEngine(48_000, sample);
      const res = renderStats(engine, 160);
      expect(res.rms, `${label} should produce audible energy`).toBeGreaterThan(0.002);
      expect(res.peak, `${label} must stay below C1 soft-knee ceiling 0.90`).toBeLessThanOrEqual(
        0.901,
      );
    }
  });

  it('produces exact 0.0000 silence when airless after envelopes decay', () => {
    const engine = new BiomeAmbienceEngine(48_000, {
      altitudeM: 5,
      groundH: 2,
      oceanFraction: 0.8,
      forestDensity: 0.8,
      windSpeedMps: 14,
      airDensity: 0,
    });
    const res = renderStats(engine, 20);
    expect(res.peak).toBe(0);
    expect(res.rms).toBe(0);
  });

  it('collapses stereo channels to exact mono when monoAudio is enabled', () => {
    const engine = new BiomeAmbienceEngine(48_000, {
      altitudeM: 4,
      groundH: 2,
      oceanFraction: 0.7,
      forestDensity: 0.8,
      windSpeedMps: 12,
      daylight: 0.32,
      airDensity: 1,
      monoAudio: true,
    });
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    let peak = 0;
    for (let b = 0; b < 60; b++) {
      engine.processBlock(outL, outR);
      for (let i = 0; i < 128; i++) {
        expect(outL[i]).toBe(outR[i]);
        const a = Math.abs(outL[i] ?? 0);
        if (a > peak) peak = a;
      }
    }
    expect(peak).toBeGreaterThan(0.005);
  });

  it('transitions smoothly without clicks on abrupt sample switches and honours reducedMotion', () => {
    const engine = new BiomeAmbienceEngine(48_000, {
      altitudeM: 4,
      groundH: 2,
      oceanFraction: 0.9,
      forestDensity: 0.9,
      windSpeedMps: 16,
      daylight: 0.3,
      airDensity: 1,
    });
    renderStats(engine, 40);

    // Abrupt switch to high-altitude O'Neill axial + airless toggle.
    engine.setSample({
      ends: 'caps',
      radiusM: 3_000,
      altitudeM: 2_200,
      groundH: 0,
      oceanFraction: 0,
      forestDensity: 0,
      windSpeedMps: 24,
      airDensity: 0.8,
      reducedMotion: true,
    });
    const transition = renderStats(engine, 40);
    expect(transition.maxStep).toBeLessThan(0.25);

    engine.setSample({ airDensity: 0 });
    // 45 ms exponential time constant reaches the 1e-6 fast-path silence snap at ~0.62 s (~234 blocks).
    const fadeOut = renderStats(engine, 260);
    expect(fadeOut.maxStep).toBeLessThan(0.25);

    // Tail settles to exact zero.
    const tail = renderStats(engine, 10);
    expect(tail.peak).toBe(0);
  });

  it('is bit-exact deterministic for the same seed and resilient to NaN/Infinity inputs', () => {
    const sample: Partial<BiomeAmbienceSample> = {
      altitudeM: 12,
      groundH: 10,
      oceanFraction: 0.6,
      forestDensity: 0.75,
      windSpeedMps: 9,
      daylight: 0.34,
      airDensity: 1,
      seed: 0x1357_9bdf,
    };
    const a = new BiomeAmbienceEngine(48_000, sample);
    const b = new BiomeAmbienceEngine(48_000, sample);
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
      groundH: Number.POSITIVE_INFINITY,
      windSpeedMps: Number.NEGATIVE_INFINITY,
      forestDensity: Number.NaN,
      airDensity: Number.NaN,
      gain: Number.POSITIVE_INFINITY,
    });
    const safe = renderStats(a, 16);
    expect(safe.peak).toBeLessThanOrEqual(0.901);
  });

  it('meets Rule-9 AudioWorklet CPU budget (< 0.25 ms real / 2.5 ms 10x CI guard per 128-frame block)', async () => {
    const engine = new BiomeAmbienceEngine(48_000, {
      altitudeM: 18,
      groundH: 12,
      oceanFraction: 0.7,
      forestDensity: 0.9,
      windSpeedMps: 14,
      daylight: 0.32,
      ends: 'caps',
      radiusM: 4_000,
      airDensity: 1,
    });
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    // Warm up filters and envelopes.
    for (let i = 0; i < 32; i++) engine.processBlock(outL, outR);

    // Real budget: < 0.25 ms per 128-frame render quantum (2.67 ms at 48 kHz); 10x CI guard = 2.5 ms.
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
    console.log(
      `[audio biome-ambience] 128-frame all-layers block raw=${perBlockRaw.toFixed(4)} ms normalised=${perBlockNorm.toFixed(4)} ms factor=${runnerFactor.toFixed(2)} (budget=0.25 ms)`,
    );
    expect(perBlockNorm).toBeLessThan(2.5);
  });
});

describe('startBiomeAmbience host lifecycle', () => {
  it('loads module, routes into destination, updates sample, resolves stats, and stops without closing ctx', async () => {
    const posted: unknown[] = [];
    const connected: unknown[] = [];
    let disconnected = false;
    let ctxClosed = false;
    let onmessageHandler: ((ev: MessageEvent) => void) | null = null;

    class FakeWorkletNode {
      readonly port = {
        set onmessage(fn: ((ev: MessageEvent) => void) | null) {
          onmessageHandler = fn;
        },
        get onmessage() {
          return onmessageHandler;
        },
        postMessage: vi.fn((msg: Record<string, unknown>) => {
          posted.push(msg);
          if (msg.type === 'stats' && onmessageHandler) {
            onmessageHandler({
              data: {
                type: 'stats',
                id: msg.id,
                blocks: 42,
                activeChirps: 1,
                coastalEnv: 0.4,
                canopyEnv: 0.5,
                alpineEnv: 0,
                axialEnv: 0,
                peakAbs: 0.18,
              },
            } as MessageEvent);
          }
        }),
      };
      readonly processorName: string;
      constructor(_ctx: BaseAudioContext, name: string) {
        this.processorName = name;
      }
      connect(dest: unknown): void {
        connected.push(dest);
      }
      disconnect(): void {
        disconnected = true;
      }
    }

    const g = globalThis as unknown as { AudioWorkletNode?: unknown };
    const prevCtor = g.AudioWorkletNode;
    g.AudioWorkletNode = FakeWorkletNode;

    try {
      const addModule = vi.fn(async () => {});
      const destination = { id: 'ambience-bus' } as unknown as AudioNode;
      const fakeCtx = {
        audioWorklet: { addModule },
        destination: { id: 'default-dest' },
        close: () => {
          ctxClosed = true;
        },
      } as unknown as BaseAudioContext;

      const handle = startBiomeAmbience(fakeCtx, destination, {
        initialSample: { altitudeM: 6, groundH: 4, oceanFraction: 0.6, airDensity: 1 },
        workletUrl: 'mock://biome-ambience.js',
      });
      await handle.ready;

      expect(addModule).toHaveBeenCalledTimes(1);
      expect(addModule).toHaveBeenCalledWith('mock://biome-ambience.js');
      expect(connected).toEqual([destination]);

      const nextTargets = handle.setSample({
        ends: 'caps',
        radiusM: 4_000,
        altitudeM: 2_600,
        groundH: 0,
      });
      expect(nextTargets.axialHum).toBeGreaterThan(0.5);
      expect(BIOME_AMBIENCE_PROCESSOR_NAME).toBe('arcward-biome-ambience');

      const stats = await handle.stats();
      expect(stats.blocks).toBe(42);
      expect(stats.activeChirps).toBe(1);

      handle.reset();
      handle.stop();
      // Idempotent stop.
      handle.stop();
      expect(disconnected).toBe(true);
      expect(ctxClosed).toBe(false);
      expect(posted.some((m) => (m as { type?: string }).type === 'stop')).toBe(true);
    } finally {
      if (prevCtor === undefined) delete g.AudioWorkletNode;
      else g.AudioWorkletNode = prevCtor;
    }
  });

  it('guards nullish opts, closed ctx, per-URL cache, onprocessorerror & zero-alloc mono worklet > 128 frames', async () => {
    const closedCtx = {
      state: 'closed',
      audioWorklet: { addModule: vi.fn(async () => {}) },
      destination: {},
    } as unknown as BaseAudioContext;
    const closedHandle = startBiomeAmbience(closedCtx, null, null);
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
      const h1 = startBiomeAmbience(ctx, null, { workletUrl: 'https://example.test/biome-a.js' });
      await h1.ready;
      const h2 = startBiomeAmbience(ctx, null, { workletUrl: 'https://example.test/biome-b.js' });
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
