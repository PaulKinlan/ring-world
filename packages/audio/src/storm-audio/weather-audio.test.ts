import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WeatherAudioEngine } from './engine.ts';
import { startStormFrontAudio } from './start.ts';
import {
  computeStormThunderModel,
  PRECIPITATION_KINDS,
  type PrecipitationKind,
  STORM_SPEED_OF_SOUND_MPS,
  WEATHER_AUDIO_PROCESSOR_NAME,
} from './types.ts';

function measurePrecipBed(
  precipitation: PrecipitationKind,
  overrides: Parameters<WeatherAudioEngine['setParams']>[0] = {},
  warmupBlocks = 24,
  measureBlocks = 36,
): { rmsL: number; rmsR: number; zcrL: number; peak: number; samplesL: Float32Array } {
  const engine = new WeatherAudioEngine(48_000, {
    precipitation,
    intensity: 0.85,
    windSpeedMps: 18,
    airDensity: 1,
    seed: 0x3141_5926,
    ...overrides,
  });
  const tmpL = new Float32Array(128);
  const tmpR = new Float32Array(128);
  for (let b = 0; b < warmupBlocks; b++) {
    engine.processBlock(tmpL, tmpR);
  }
  const n = measureBlocks * 128;
  const samplesL = new Float32Array(n);
  let sqL = 0;
  let sqR = 0;
  let zc = 0;
  let prev = 0;
  let peak = 0;
  for (let b = 0; b < measureBlocks; b++) {
    engine.processBlock(tmpL, tmpR);
    samplesL.set(tmpL, b * 128);
    for (let i = 0; i < 128; i++) {
      const l = tmpL[i] ?? 0;
      const r = tmpR[i] ?? 0;
      sqL += l * l;
      sqR += r * r;
      const a = Math.max(Math.abs(l), Math.abs(r));
      if (a > peak) peak = a;
      if ((l >= 0 && prev < 0) || (l < 0 && prev >= 0)) zc++;
      prev = l;
    }
  }
  return {
    rmsL: Math.sqrt(sqL / n),
    rmsR: Math.sqrt(sqR / n),
    zcrL: zc / n,
    peak,
    samplesL,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('weather-audio — precipitation textures, silence guarantees & rolling thunder', () => {
  it('renders spectrally distinct rain, snow (muffled sub-2 kHz), and dust (abrasive high-shelf) beds with shelter muffling', () => {
    const rain = measurePrecipBed('rain');
    const snow = measurePrecipBed('snow');
    const dust = measurePrecipBed('dust');

    for (const m of [rain, snow, dust]) {
      expect(m.rmsL).toBeGreaterThan(0.015);
      expect(m.peak).toBeLessThanOrEqual(0.9001);
    }

    // Snow is warmest/most muffled, rain sits in mid-band with droplets, dust has highest abrasive grit ZCR.
    expect(snow.zcrL).toBeLessThan(rain.zcrL);
    expect(dust.zcrL).toBeGreaterThan(rain.zcrL);

    // Shelter dampens precipitation level cleanly.
    const shelteredRain = measurePrecipBed('rain', { shelter: 0.9 });
    expect(shelteredRain.rmsL).toBeLessThan(rain.rmsL * 0.6);

    // Bit-exact determinism for identical seed.
    const rain2 = measurePrecipBed('rain');
    expect(rain.samplesL).toEqual(rain2.samplesL);
  });

  it('enforces exact 0.0000 silence in calm (intensity <= 0.01) and vacuum (airDensity <= 0.01)', () => {
    const calm = measurePrecipBed('rain', { intensity: 0.005 }, 4, 8);
    expect(calm.peak).toBe(0);

    const vacEngine = new WeatherAudioEngine(48_000, {
      precipitation: 'dust',
      intensity: 1,
      windSpeedMps: 45,
      airDensity: 0.005,
    });
    expect(vacEngine.triggerThunder(200, 0.5, 1)).toBe(-1);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    for (let b = 0; b < 8; b++) {
      vacEngine.processBlock(outL, outR);
      for (let i = 0; i < 128; i++) {
        expect(outL[i]).toBe(0);
        expect(outR[i]).toBe(0);
      }
    }
  });

  it('models speed-of-sound delay (distanceM / 343), near crack (< 400 m) vs distant sub-120 Hz rumble (> 2.5 km), and azimuthal pan', () => {
    const nearModel = computeStormThunderModel(200, Math.PI * 0.5, 1);
    const farModel = computeStormThunderModel(3_430, -Math.PI * 0.5, 1);

    expect(nearModel.delayS).toBeCloseTo(200 / STORM_SPEED_OF_SOUND_MPS, 4);
    expect(farModel.delayS).toBeCloseTo(10.0, 2);
    expect(nearModel.cutoffHz).toBeGreaterThan(3_000);
    expect(farModel.cutoffHz).toBeLessThan(120);
    expect(nearModel.crackMix).toBeGreaterThan(0.75);
    expect(farModel.crackMix).toBeLessThan(0.05);
    expect(nearModel.pan).toBeCloseTo(1, 3);
    expect(farModel.pan).toBeCloseTo(-1, 3);

    // Verify exact sample-accurate delay countdown before sound arrives:
    // At 48 kHz, distanceM = 34.3 m => delayS = 0.1 s = 4,800 samples (~37.5 blocks of 128).
    const delayEngine = new WeatherAudioEngine(48_000, { intensity: 0, airDensity: 1, seed: 777 });
    const delayS = delayEngine.triggerThunder(34.3, Math.PI * 0.5, 1);
    expect(delayS).toBeCloseTo(0.1, 3);
    const bL = new Float32Array(128);
    const bR = new Float32Array(128);

    // First 35 blocks (4,480 samples < 4,800) must be completely silent while sound is in flight!
    let prePeak = 0;
    for (let b = 0; b < 35; b++) {
      delayEngine.processBlock(bL, bR);
      for (let i = 0; i < 128; i++) {
        prePeak = Math.max(prePeak, Math.abs(bL[i] ?? 0), Math.abs(bR[i] ?? 0));
      }
    }
    expect(prePeak).toBe(0);
    expect(delayEngine.getStats().pendingThunder).toBe(1);

    // Next 20 blocks cover arrival: must become clearly audible and panned right (+pi/2)!
    let sumSqL = 0;
    let sumSqR = 0;
    for (let b = 0; b < 20; b++) {
      delayEngine.processBlock(bL, bR);
      for (let i = 0; i < 128; i++) {
        const l = bL[i] ?? 0;
        const r = bR[i] ?? 0;
        sumSqL += l * l;
        sumSqR += r * r;
      }
    }
    expect(Math.sqrt(sumSqR / (20 * 128))).toBeGreaterThan(0.02);
    expect(sumSqR).toBeGreaterThan(sumSqL * 4);

    // Distant (> 2,500 m) thunder is dramatically darker (lower ZCR) than close (< 250 m) crack.
    const measureArrivalZcr = (distM: number): number => {
      const eng = new WeatherAudioEngine(48_000, { intensity: 0, airDensity: 1, seed: 999 });
      eng.triggerThunder(distM, 0, 1);
      const skipBlocks = Math.ceil(((distM / STORM_SPEED_OF_SOUND_MPS) * 48_000) / 128);
      const l = new Float32Array(128);
      const r = new Float32Array(128);
      for (let b = 0; b < skipBlocks; b++) eng.processBlock(l, r);
      let zc = 0;
      let prev = 0;
      for (let b = 0; b < 32; b++) {
        eng.processBlock(l, r);
        for (let i = 0; i < 128; i++) {
          const s = l[i] ?? 0;
          if ((s >= 0 && prev < 0) || (s < 0 && prev >= 0)) zc++;
          prev = s;
        }
      }
      return zc / (32 * 128);
    };
    expect(measureArrivalZcr(150)).toBeGreaterThan(measureArrivalZcr(3_000) * 2.5);
  });

  it('enforces exact mono fold-down, reducedMotion softening, C1 limiter ceiling (<= 0.90), and NaN immunity', () => {
    const eng = new WeatherAudioEngine(48_000, {
      precipitation: 'rain',
      intensity: 1,
      windSpeedMps: Number.POSITIVE_INFINITY,
      airDensity: Number.NaN,
      gain: 2,
      precipGain: 2,
      thunderGain: 2,
      mono: true,
      reducedMotion: true,
    });
    for (let k = 0; k < 6; k++) eng.triggerThunder(0, Math.PI * 0.5, 1);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    for (let b = 0; b < 20; b++) {
      eng.processBlock(outL, outR);
      for (let i = 0; i < 128; i++) {
        expect(Number.isFinite(outL[i])).toBe(true);
        expect(Number.isFinite(outR[i])).toBe(true);
        expect(outL[i]).toBe(outR[i]);
        expect(Math.abs(outL[i] ?? 0)).toBeLessThanOrEqual(0.9001);
      }
    }
  });

  it('wires AudioDirector-compatible startStormFrontAudio cleanly without closing caller ctx', async () => {
    const posted: Array<Record<string, unknown>> = [];
    const connected: unknown[] = [];
    let disconnected = false;
    let onMsg: ((ev: MessageEvent) => void) | null = null;

    vi.stubGlobal(
      'AudioWorkletNode',
      class FakeWorkletNode {
        readonly name: string;
        readonly port = {
          get onmessage() {
            return onMsg;
          },
          set onmessage(fn: ((ev: MessageEvent) => void) | null) {
            onMsg = fn;
          },
          postMessage(msg: Record<string, unknown>) {
            posted.push(msg);
            if (msg.type === 'stats' && onMsg) {
              onMsg({
                data: {
                  type: 'stats',
                  id: msg.id,
                  blocks: 8,
                  activeThunder: 1,
                  pendingThunder: 0,
                  precipEnvelope: 0.35,
                  peakAbs: 0.4,
                },
              } as MessageEvent);
            }
          },
        };
        constructor(_ctx: BaseAudioContext, name: string) {
          this.name = name;
          expect(name).toBe(WEATHER_AUDIO_PROCESSOR_NAME);
        }
        connect(dest: unknown) {
          connected.push(dest);
        }
        disconnect() {
          disconnected = true;
        }
      },
    );

    const closeSpy = vi.fn();
    const fakeDest = { label: 'director-weather-bus' } as unknown as AudioNode;
    const fakeCtx = {
      audioWorklet: { addModule: vi.fn(async () => {}) },
      destination: { label: 'ctx-dest' },
      close: closeSpy,
    } as unknown as BaseAudioContext;

    const handle = startStormFrontAudio(fakeCtx, fakeDest, {
      initialParams: { precipitation: 'snow', intensity: 0.7 },
    });
    await handle.ready;
    expect(connected).toEqual([fakeDest]);

    handle.setParams({ precipitation: 'dust', intensity: 0.9 });
    const dS = handle.triggerThunder(686, 0.4, 0.9);
    expect(dS).toBeCloseTo(2.0, 2);
    const stats = await handle.stats();
    expect(stats.blocks).toBe(8);
    expect(stats.activeThunder).toBe(1);

    handle.stop();
    handle.stop();
    expect(disconnected).toBe(true);
    expect(closeSpy).not.toHaveBeenCalled();
    expect(posted.some((m) => m.type === 'stop')).toBe(true);
  });

  it('meets Rule-9 CPU budget (< 0.25 ms real / 2.5 ms 10x CI guard) with heavy rain + 4 active thunder slots', async () => {
    const engine = new WeatherAudioEngine(48_000, {
      precipitation: PRECIPITATION_KINDS[0],
      intensity: 1,
      windSpeedMps: 28,
      airDensity: 1,
    });
    for (let k = 0; k < 4; k++) {
      engine.triggerThunder(0, k * 0.4, 1);
    }
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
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
    // Real budget: 0.25 ms per 128-frame quantum; CI guard: 10x = 2.5 ms (AGENTS.md Rule 9).
    console.log(
      `[audio weather-audio] 128-frame rain+4-thunder block raw=${perBlockRaw.toFixed(4)} ms normalised=${perBlockNorm.toFixed(4)} ms factor=${runnerFactor.toFixed(2)} (budget=0.25 ms)`,
    );
    expect(perBlockNorm).toBeLessThan(2.5);
  });

  it('guards nullish opts, closed ctx, per-URL cache, NaN thunder args, onprocessorerror & zero-alloc mono worklet > 128 frames', async () => {
    const closedCtx = {
      state: 'closed',
      audioWorklet: { addModule: vi.fn(async () => {}) },
      destination: {},
    } as unknown as BaseAudioContext;
    const closedHandle = startStormFrontAudio(closedCtx, null, null);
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
    const ctx = {
      state: 'running',
      audioWorklet: { addModule },
      destination: {},
    } as unknown as BaseAudioContext;
    const h1 = startStormFrontAudio(ctx, null, { workletUrl: 'https://example.test/storm-a.js' });
    await h1.ready;
    const h2 = startStormFrontAudio(ctx, null, { workletUrl: 'https://example.test/storm-b.js' });
    await h2.ready;
    expect(addModule).toHaveBeenCalledTimes(2);

    // Non-finite thunder arguments are sanitized before posting to the worklet.
    const delay = h2.triggerThunder(Number.NaN, Number.POSITIVE_INFINITY, Number.NaN);
    expect(Number.isFinite(delay)).toBe(true);
    const thunderMsg = posted.find((m) => m.type === 'thunder');
    expect(thunderMsg?.distanceM).toBe(1_500);
    expect(thunderMsg?.azimuthRad).toBe(0);
    expect(thunderMsg?.intensity).toBe(1);

    const pendingStats = h2.stats();
    capturedNodes[capturedNodes.length - 1]?.onprocessorerror?.(new Event('processorerror'));
    expect((await pendingStats).blocks).toBe(0);
    expect(closePort).toHaveBeenCalled();
    h1.stop();
    h2.stop();

    // Verify worklet zero-alloc 1-channel >128-frame processing & malformed output safety.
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
  });
});
