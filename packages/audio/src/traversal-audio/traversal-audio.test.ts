import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TraversalAudioEngine } from './engine.ts';
import { startTraversalAudio } from './start.ts';
import {
  advanceTraversalCadence,
  createTraversalCadence,
  strideLengthForSpeedMps,
  TRAVERSAL_AUDIO_PROCESSOR_NAME,
  TRAVERSAL_SPEED_BANDS_MPS,
  TRAVERSAL_SURFACES,
  type TraversalSurface,
} from './types.ts';

function renderSurfaceImpulse(
  surface: TraversalSurface,
  kind: 'step' | 'jump' | 'land' = 'step',
  intensity = 0.85,
  blocks = 24,
): { rms: number; zcr: number; peak: number; samplesL: Float32Array; samplesR: Float32Array } {
  const engine = new TraversalAudioEngine(48_000, {
    airDensity: 1,
    mode: 'walk',
    surface,
    grounded: true,
    speedMps: 0,
    seed: 0x1234_5678,
  });
  engine.trigger({ surface, kind, intensity, pan: 0 });
  const total = blocks * 128;
  const samplesL = new Float32Array(total);
  const samplesR = new Float32Array(total);
  const tmpL = new Float32Array(128);
  const tmpR = new Float32Array(128);
  let sumSq = 0;
  let zeroCross = 0;
  let prev = 0;
  let peak = 0;
  for (let b = 0; b < blocks; b++) {
    engine.processBlock(tmpL, tmpR);
    samplesL.set(tmpL, b * 128);
    samplesR.set(tmpR, b * 128);
    for (let i = 0; i < 128; i++) {
      const s = tmpL[i] ?? 0;
      const a = Math.abs(s);
      if (a > peak) peak = a;
      sumSq += s * s;
      if ((s >= 0 && prev < 0) || (s < 0 && prev >= 0)) zeroCross++;
      prev = s;
    }
  }
  return {
    rms: Math.sqrt(sumSq / total),
    zcr: zeroCross / total,
    peak,
    samplesL,
    samplesR,
  };
}

function renderAeroMetrics(
  params: Parameters<TraversalAudioEngine['setParams']>[0],
  warmupBlocks = 24,
  measureBlocks = 32,
): { rmsL: number; rmsR: number; zcrL: number; peak: number } {
  const engine = new TraversalAudioEngine(48_000, { seed: 0x9e37_79b9, ...params });
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  for (let b = 0; b < warmupBlocks; b++) {
    engine.processBlock(outL, outR);
  }
  let sqL = 0;
  let sqR = 0;
  let zc = 0;
  let prev = 0;
  let peak = 0;
  const n = measureBlocks * 128;
  for (let b = 0; b < measureBlocks; b++) {
    engine.processBlock(outL, outR);
    for (let i = 0; i < 128; i++) {
      const l = outL[i] ?? 0;
      const r = outR[i] ?? 0;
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
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('traversal-audio — stride cadence, jump push-off & landing impact', () => {
  it('scales stride cadence across walk (4.0), sprint (9.5), and dash (15.0 m/s) with alternating stereo pan', () => {
    const countStepsPerSec = (speedMps: number): { steps: number; pans: number[] } => {
      const state = createTraversalCadence();
      const pans: number[] = [];
      let steps = 0;
      // Prime grounded state.
      advanceTraversalCadence(state, {
        dtS: 0.016,
        horizontalSpeedMps: speedMps,
        verticalSpeedMps: 0,
        grounded: true,
        surface: 'grass',
      });
      for (let i = 0; i < 200; i++) {
        const ev = advanceTraversalCadence(state, {
          dtS: 0.01,
          horizontalSpeedMps: speedMps,
          verticalSpeedMps: 0,
          grounded: true,
          surface: 'grass',
        });
        if (ev && ev.kind === 'step') {
          steps++;
          pans.push(ev.pan);
        }
      }
      return { steps: steps / 2, pans };
    };

    expect(strideLengthForSpeedMps(TRAVERSAL_SPEED_BANDS_MPS.walk)).toBeCloseTo(1.45, 2);
    expect(strideLengthForSpeedMps(TRAVERSAL_SPEED_BANDS_MPS.sprint)).toBeCloseTo(2.35, 2);
    expect(strideLengthForSpeedMps(TRAVERSAL_SPEED_BANDS_MPS.dash)).toBeCloseTo(3.05, 2);

    const walk = countStepsPerSec(TRAVERSAL_SPEED_BANDS_MPS.walk);
    const sprint = countStepsPerSec(TRAVERSAL_SPEED_BANDS_MPS.sprint);
    const dash = countStepsPerSec(TRAVERSAL_SPEED_BANDS_MPS.dash);

    expect(walk.steps).toBeGreaterThanOrEqual(2.0);
    expect(sprint.steps).toBeGreaterThan(walk.steps);
    expect(dash.steps).toBeGreaterThan(sprint.steps);
    // Alternating left / right pan signs
    expect(Math.sign(walk.pans[0] ?? 0)).toBe(-Math.sign(walk.pans[1] ?? 0));
  });

  it('detects jump push-off and velocity-scaled landing impact thuds cleanly', () => {
    const state = createTraversalCadence();
    advanceTraversalCadence(state, {
      dtS: 0.016,
      horizontalSpeedMps: 4,
      verticalSpeedMps: 0,
      grounded: true,
      surface: 'rock',
    });

    const jumpEv = advanceTraversalCadence(state, {
      dtS: 0.016,
      horizontalSpeedMps: 4,
      verticalSpeedMps: 6.5,
      grounded: false,
      surface: 'rock',
    });
    expect(jumpEv?.kind).toBe('jump');
    expect(jumpEv?.pan).toBe(0);
    expect(jumpEv?.intensity).toBeGreaterThan(0.5);

    // Falling downward before touchdown
    expect(
      advanceTraversalCadence(state, {
        dtS: 0.016,
        horizontalSpeedMps: 4,
        verticalSpeedMps: -11.5,
        grounded: false,
        surface: 'metal',
      }),
    ).toBeNull();

    const landEv = advanceTraversalCadence(state, {
      dtS: 0.016,
      horizontalSpeedMps: 4,
      verticalSpeedMps: 0,
      grounded: true,
      surface: 'metal',
    });
    expect(landEv?.kind).toBe('land');
    expect(landEv?.surface).toBe('metal');
    expect(landEv?.intensity).toBeGreaterThan(0.8);
  });
});

describe('traversal-audio — surface synthesis, glider/flight aero, safety & determinism', () => {
  it('synthesizes audible, spectrally distinct impulses across all 6 surfaces plus jump & velocity-scaled land', () => {
    const metrics = new Map<TraversalSurface, ReturnType<typeof renderSurfaceImpulse>>();
    for (const surface of TRAVERSAL_SURFACES) {
      const m = renderSurfaceImpulse(surface, 'step', 0.85);
      expect(m.rms, `surface ${surface} must be audible`).toBeGreaterThan(0.01);
      expect(m.peak).toBeLessThanOrEqual(0.9001);
      metrics.set(surface, m);
    }

    // Sand grit crunch has higher zero-crossing rate than muffled snow / soft grass.
    expect(metrics.get('sand')?.zcr ?? 0).toBeGreaterThan(metrics.get('grass')?.zcr ?? 0);

    // Hard landing is louder than gentle landing; jump is distinct & audible.
    const softLand = renderSurfaceImpulse('rock', 'land', 0.3);
    const hardLand = renderSurfaceImpulse('rock', 'land', 1.0);
    const jump = renderSurfaceImpulse('rock', 'jump', 0.8);
    expect(hardLand.rms).toBeGreaterThan(softLand.rms * 1.8);
    expect(jump.rms).toBeGreaterThan(0.015);
  });

  it('scales glider & flight aero-slipstream by speed, dive/climb, and bank while enforcing strict vacuum & idle silence', () => {
    // 1. Vacuum (airDensity <= 0.01) is strictly 0.0000 even at high speed with triggers.
    const vacEngine = new TraversalAudioEngine(48_000, {
      airDensity: 0.005,
      mode: 'fly',
      grounded: false,
      speedMps: 240,
      verticalSpeedMps: -30,
      bankRad: 0.7,
    });
    vacEngine.trigger({ surface: 'metal', kind: 'land', intensity: 1, pan: 0 });
    const vL = new Float32Array(128);
    const vR = new Float32Array(128);
    for (let b = 0; b < 8; b++) {
      vacEngine.processBlock(vL, vR);
      for (let i = 0; i < 128; i++) {
        expect(vL[i]).toBe(0);
        expect(vR[i]).toBe(0);
      }
    }

    // 2. Grounded & idle is strictly silent.
    const idle = renderAeroMetrics({ mode: 'walk', grounded: true, speedMps: 0 }, 8, 8);
    expect(idle.peak).toBe(0);

    // 3. Glider dive is louder & brighter than gentle climb.
    const climb = renderAeroMetrics({
      mode: 'glider',
      grounded: false,
      speedMps: 18,
      verticalSpeedMps: 12,
      bankRad: 0,
    });
    const dive = renderAeroMetrics({
      mode: 'glider',
      grounded: false,
      speedMps: 42,
      verticalSpeedMps: -28,
      bankRad: 0,
    });
    expect(climb.rmsL).toBeGreaterThan(0.005);
    expect(dive.rmsL).toBeGreaterThan(climb.rmsL * 1.4);
    expect(dive.zcrL).toBeGreaterThan(climb.zcrL);

    // 4. Right bank shifts stereo balance toward R; mono collapses exact outL === outR; reducedMotion centers.
    const banked = renderAeroMetrics({
      mode: 'glider',
      grounded: false,
      speedMps: 36,
      verticalSpeedMps: -10,
      bankRad: 0.85,
      mono: false,
      reducedMotion: false,
    });
    expect(banked.rmsR).toBeGreaterThan(banked.rmsL * 1.15);

    const monoEngine = new TraversalAudioEngine(48_000, {
      mode: 'glider',
      grounded: false,
      speedMps: 40,
      bankRad: 0.9,
      mono: true,
    });
    monoEngine.trigger({ surface: 'shallow_water', kind: 'step', intensity: 0.9, pan: -0.9 });
    const mL = new Float32Array(128);
    const mR = new Float32Array(128);
    for (let b = 0; b < 12; b++) {
      monoEngine.processBlock(mL, mR);
      for (let i = 0; i < 128; i++) {
        expect(mL[i]).toBe(mR[i]);
        expect(Math.abs(mL[i] ?? 0)).toBeLessThanOrEqual(0.9001);
        expect(Number.isFinite(mL[i])).toBe(true);
      }
    }

    const reduced = renderAeroMetrics({
      mode: 'glider',
      grounded: false,
      speedMps: 36,
      verticalSpeedMps: -10,
      bankRad: 0.85,
      reducedMotion: true,
    });
    expect(Math.abs(reduced.rmsR - reduced.rmsL) / Math.max(reduced.rmsL, 1e-6)).toBeLessThan(0.12);
  });

  it('produces bit-identical output for identical seed/inputs and survives NaN/extreme params without clicks or NaNs', () => {
    const a = renderSurfaceImpulse('metal', 'land', 0.95, 16);
    const b = renderSurfaceImpulse('metal', 'land', 0.95, 16);
    expect(a.samplesL).toEqual(b.samplesL);
    expect(a.samplesR).toEqual(b.samplesR);

    const engine = new TraversalAudioEngine(48_000, {
      airDensity: Number.NaN,
      speedMps: Number.POSITIVE_INFINITY,
      verticalSpeedMps: Number.NaN,
      bankRad: 99,
      gain: 2,
      footstepGain: 2,
      aeroGain: 2,
    });
    // Saturate all 6 voice slots simultaneously to verify C1 soft-knee limiter ceiling.
    for (let i = 0; i < 8; i++) {
      engine.trigger({ surface: 'metal', kind: 'land', intensity: 1, pan: 0 });
    }
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    for (let blk = 0; blk < 16; blk++) {
      engine.processBlock(outL, outR);
      for (let i = 0; i < 128; i++) {
        expect(Number.isFinite(outL[i])).toBe(true);
        expect(Number.isFinite(outR[i])).toBe(true);
        expect(Math.abs(outL[i] ?? 0)).toBeLessThanOrEqual(0.9001);
        expect(Math.abs(outR[i] ?? 0)).toBeLessThanOrEqual(0.9001);
      }
    }
  });

  it('wires AudioDirector-compatible startTraversalAudio without closing ctx on stop()', async () => {
    const posted: Array<Record<string, unknown>> = [];
    const connected: unknown[] = [];
    let disconnected = false;
    let onMsg: ((ev: MessageEvent) => void) | null = null;

    vi.stubGlobal(
      'AudioWorkletNode',
      class FakeWorkletNode {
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
                  blocks: 12,
                  activeVoices: 1,
                  aeroEnvelope: 0.2,
                  peakAbs: 0.3,
                },
              } as MessageEvent);
            }
          },
        };
        readonly name: string;
        constructor(_ctx: BaseAudioContext, name: string) {
          this.name = name;
          expect(name).toBe(TRAVERSAL_AUDIO_PROCESSOR_NAME);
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
    const fakeDest = { label: 'director-footsteps-bus' } as unknown as AudioNode;
    const fakeCtx = {
      audioWorklet: { addModule: vi.fn(async () => {}) },
      destination: { label: 'ctx-dest' },
      close: closeSpy,
    } as unknown as BaseAudioContext;

    const handle = startTraversalAudio(fakeCtx, fakeDest, {
      initialParams: { surface: 'snow', mode: 'sprint' },
    });
    await handle.ready;
    expect(connected).toEqual([fakeDest]);

    handle.setParams({ mode: 'glider', speedMps: 30, grounded: false });
    handle.trigger({ surface: 'metal', kind: 'land', intensity: 0.9, pan: 0 });
    const stats = await handle.stats();
    expect(stats.blocks).toBe(12);
    expect(stats.activeVoices).toBe(1);

    handle.stop();
    handle.stop();
    expect(disconnected).toBe(true);
    expect(closeSpy).not.toHaveBeenCalled();
    expect(posted.some((m) => m.type === 'stop')).toBe(true);
  });

  it('meets Rule-9 CPU budget (< 0.25 ms real / 2.5 ms 10x CI guard) with glider aero + active footsteps', async () => {
    const engine = new TraversalAudioEngine(48_000, {
      airDensity: 1,
      mode: 'glider',
      grounded: false,
      speedMps: 45,
      verticalSpeedMps: -22,
      bankRad: 0.65,
      surface: 'metal',
    });
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    for (let i = 0; i < 6; i++) {
      engine.trigger({
        surface: TRAVERSAL_SURFACES[i] ?? 'metal',
        kind: 'step',
        intensity: 0.8,
        pan: 0,
      });
    }
    const { ms, normalisedMs, runnerFactor } = await measureBudget(
      () => {
        engine.trigger({ surface: 'metal', kind: 'land', intensity: 0.85, pan: 0 });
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
      `[audio traversal-audio] 128-frame glider+6-voice block raw=${perBlockRaw.toFixed(4)} ms normalised=${perBlockNorm.toFixed(4)} ms factor=${runnerFactor.toFixed(2)} (budget=0.25 ms)`,
    );
    expect(perBlockNorm).toBeLessThan(2.5);
  });

  it('guards nullish opts, closed ctx, per-URL cache, stats timeout/onprocessorerror & zero-alloc mono worklet > 128 frames', async () => {
    const closedCtx = {
      state: 'closed',
      audioWorklet: { addModule: vi.fn(async () => {}) },
      destination: {},
    } as unknown as BaseAudioContext;
    const closedHandle = startTraversalAudio(closedCtx, null, null);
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
    const ctx = {
      state: 'running',
      audioWorklet: { addModule },
      destination: {},
    } as unknown as BaseAudioContext;
    const h1 = startTraversalAudio(ctx, null, { workletUrl: 'https://example.test/trav-a.js' });
    await h1.ready;
    const h2 = startTraversalAudio(ctx, null, { workletUrl: 'https://example.test/trav-b.js' });
    await h2.ready;
    expect(addModule).toHaveBeenCalledTimes(2);

    // Unanswered stats() resolves via onprocessorerror rather than hanging forever.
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
