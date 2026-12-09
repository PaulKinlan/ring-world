// Deterministic unit, hysteresis, WebAudio graph lifecycle, finite-safety, and Rule-9 perf tests
// for `packages/audio/src/maneuver-audio/` (Mach N-wave boom, boost overdrive, flycycle ion-choir).
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import {
  computeManeuverAudioParams,
  computeManeuverAudioParamsInto,
  createEmptyManeuverAudioParams,
  createManeuverAudioEngine,
  createManeuverAudioState,
  MANEUVER_FLYCYCLE_BASE_FREQ_HZ,
  MANEUVER_MAX_FREQ_HZ,
  MANEUVER_MAX_GAIN,
  MANEUVER_MIN_FREQ_HZ,
  ManeuverAudioEngine,
  type ManeuverAudioInput,
  type ManeuverAudioParams,
} from './public.ts';

interface ParamEvent {
  readonly method: string;
  readonly value: number;
  readonly time: number;
}

interface MockAudioParam {
  value: number;
  readonly events: ParamEvent[];
  cancelScheduledValues(t: number): void;
  setValueAtTime(v: number, t: number): void;
  linearRampToValueAtTime(v: number, t: number): void;
  exponentialRampToValueAtTime(v: number, t: number): void;
  setTargetAtTime(v: number, t: number, tau: number): void;
}

interface MockNode {
  readonly kind: string;
  readonly id: number;
  connectedTo: unknown[];
  started: number;
  stopped: number;
  disconnected: number;
  type?: string;
  loop?: boolean;
  buffer?: unknown;
  gain?: MockAudioParam;
  frequency?: MockAudioParam;
  Q?: MockAudioParam;
  pan?: MockAudioParam;
  connect(dest: unknown): unknown;
  disconnect(): void;
  start?(when?: number): void;
  stop?(when?: number): void;
}

function makeMockAudioContext(
  opts: { omitPanner?: boolean; omitBuffer?: boolean; recordEvents?: boolean } = {},
) {
  let now = 1.0;
  let nextId = 1;
  const recordEvents = opts.recordEvents ?? true;
  const nodes: MockNode[] = [];
  const buffers: Float32Array[] = [];
  const allParams: MockAudioParam[] = [];

  const makeParam = (initial = 0): MockAudioParam => {
    const events: ParamEvent[] = [];
    const param: MockAudioParam = {
      value: initial,
      events,
      cancelScheduledValues(t: number) {
        if (recordEvents) events.push({ method: 'cancel', value: 0, time: t });
      },
      setValueAtTime(v: number, t: number) {
        this.value = v;
        if (recordEvents) events.push({ method: 'setValue', value: v, time: t });
      },
      linearRampToValueAtTime(v: number, t: number) {
        this.value = v;
        if (recordEvents) events.push({ method: 'linearRamp', value: v, time: t });
      },
      exponentialRampToValueAtTime(v: number, t: number) {
        this.value = v;
        if (recordEvents) events.push({ method: 'expRamp', value: v, time: t });
      },
      setTargetAtTime(v: number, t: number, _tau: number) {
        this.value = v;
        if (recordEvents) events.push({ method: 'setTarget', value: v, time: t });
      },
    };
    allParams.push(param);
    return param;
  };

  const makeNode = (kind: string, isSource = false): MockNode => {
    const node: MockNode = {
      kind,
      id: nextId++,
      connectedTo: [],
      started: 0,
      stopped: 0,
      disconnected: 0,
      connect(dest: unknown) {
        this.connectedTo.push(dest);
        return dest;
      },
      disconnect() {
        this.disconnected += 1;
      },
    };
    if (isSource) {
      node.start = () => {
        node.started += 1;
      };
      node.stop = () => {
        node.stopped += 1;
      };
    }
    nodes.push(node);
    return node;
  };

  const destination = makeNode('destination');

  const ctx: Record<string, unknown> = {
    get currentTime() {
      return now;
    },
    sampleRate: 48_000,
    destination,
    createGain() {
      const n = makeNode('gain');
      n.gain = makeParam(1);
      return n;
    },
    createOscillator() {
      const n = makeNode('oscillator', true);
      n.type = 'sine';
      n.frequency = makeParam(440);
      return n;
    },
    createBiquadFilter() {
      const n = makeNode('filter');
      n.type = 'lowpass';
      n.frequency = makeParam(350);
      n.Q = makeParam(1);
      return n;
    },
    createBufferSource() {
      const n = makeNode('bufferSource', true);
      n.loop = false;
      return n;
    },
  };

  if (!opts.omitPanner) {
    ctx.createStereoPanner = () => {
      const n = makeNode('panner');
      n.pan = makeParam(0);
      return n;
    };
  }
  if (!opts.omitBuffer) {
    ctx.createBuffer = (_ch: number, length: number, _sr: number) => {
      const data = new Float32Array(length);
      buffers.push(data);
      return {
        length,
        getChannelData: () => data,
      };
    };
  }

  return {
    ctx: ctx as unknown as BaseAudioContext,
    nodes,
    buffers,
    allParams,
    advanceTime(dt: number) {
      now += dt;
    },
  };
}

function assertAllParamsFiniteAndClamped(p: Readonly<ManeuverAudioParams>): void {
  const numericEntries: Array<[string, number]> = [
    ['mach', p.mach],
    ['boomIntensity', p.boomIntensity],
    ['boomSubHz', p.boomSubHz],
    ['boomCrackHz', p.boomCrackHz],
    ['transonicGain', p.transonicGain],
    ['transonicFreqHz', p.transonicFreqHz],
    ['turbineGain', p.turbineGain],
    ['turbineFreqHz', p.turbineFreqHz],
    ['turbineFilterHz', p.turbineFilterHz],
    ['turbineFilterQ', p.turbineFilterQ],
    ['whooshGain', p.whooshGain],
    ['whooshFilterHz', p.whooshFilterHz],
    ['whooshPan', p.whooshPan],
    ['choirGain', p.choirGain],
    ['choirFreqAHz', p.choirFreqAHz],
    ['choirFreqBHz', p.choirFreqBHz],
    ['choirFilterHz', p.choirFilterHz],
    ['choirPan', p.choirPan],
    ['dopplerRatio', p.dopplerRatio],
    ['masterGain', p.masterGain],
  ];
  for (const [name, val] of numericEntries) {
    expect(Number.isFinite(val), `${name} must be finite`).toBe(true);
  }
  for (const g of [
    p.boomIntensity,
    p.transonicGain,
    p.turbineGain,
    p.whooshGain,
    p.choirGain,
    p.masterGain,
  ]) {
    expect(g).toBeGreaterThanOrEqual(0);
    expect(g).toBeLessThanOrEqual(MANEUVER_MAX_GAIN);
  }
  for (const f of [
    p.boomSubHz,
    p.boomCrackHz,
    p.transonicFreqHz,
    p.turbineFreqHz,
    p.turbineFilterHz,
    p.whooshFilterHz,
    p.choirFreqAHz,
    p.choirFreqBHz,
    p.choirFilterHz,
  ]) {
    expect(f).toBeGreaterThanOrEqual(MANEUVER_MIN_FREQ_HZ);
    expect(f).toBeLessThanOrEqual(MANEUVER_MAX_FREQ_HZ);
  }
  expect(p.whooshPan).toBeGreaterThanOrEqual(-1);
  expect(p.whooshPan).toBeLessThanOrEqual(1);
  expect(p.choirPan).toBeGreaterThanOrEqual(-1);
  expect(p.choirPan).toBeLessThanOrEqual(1);
}

describe('maneuver-audio (sonic boom, boost overdrive & flycycle ion-choir)', () => {
  it('enforces Mach N-wave hysteresis (>= 1.02 trigger, <= 0.90 re-arm, cooldown) & 0.85..1.05 transonic rumble', () => {
    const state = createManeuverAudioState();
    const out = createEmptyManeuverAudioParams();

    // Below transonic band -> silent transonic, no boom
    computeManeuverAudioParamsInto({ mach: 0.8, dtS: 0.1 }, state, out);
    expect(out.boomTriggered).toBe(false);
    expect(out.transonicGain).toBe(0);

    // Transonic swell rises smoothly across 0.85..1.05, peaking near 0.98
    computeManeuverAudioParamsInto({ mach: 0.92, dtS: 0.1 }, state, out);
    const rumbleLow = out.transonicGain;
    expect(rumbleLow).toBeGreaterThan(0);
    expect(out.boomTriggered).toBe(false);

    computeManeuverAudioParamsInto({ mach: 0.98, dtS: 0.1 }, state, out);
    const rumblePeak = out.transonicGain;
    expect(rumblePeak).toBeGreaterThan(rumbleLow);
    expect(out.boomTriggered).toBe(false);

    computeManeuverAudioParamsInto({ mach: 1.01, dtS: 0.1 }, state, out);
    expect(out.transonicGain).toBeGreaterThan(0);
    expect(out.transonicGain).toBeLessThan(rumblePeak);
    expect(out.boomTriggered).toBe(false);

    // Crossing >= 1.02 fires N-wave boom once and disarms hysteresis
    computeManeuverAudioParamsInto({ mach: 1.04, dtS: 0.1 }, state, out);
    expect(out.boomTriggered).toBe(true);
    expect(out.boomIntensity).toBeGreaterThan(0.5);
    expect(state.boomArmed).toBe(false);
    expect(state.boomCount).toBe(1);

    // Above 1.05 -> transonic rumble returns cleanly to 0
    computeManeuverAudioParamsInto({ mach: 1.15, dtS: 0.1 }, state, out);
    expect(out.transonicGain).toBe(0);
    expect(out.boomTriggered).toBe(false);

    // Hovering between 0.91 and 1.10 NEVER re-triggers even after long cooldown (> 5 s)
    for (let i = 0; i < 6; i++) {
      computeManeuverAudioParamsInto({ mach: 0.91, dtS: 1.0 }, state, out);
      expect(state.boomArmed).toBe(false);
      computeManeuverAudioParamsInto({ mach: 1.08, dtS: 0.1 }, state, out);
      expect(out.boomTriggered).toBe(false);
    }
    expect(state.boomCount).toBe(1);

    // Re-arm at <= 0.90, then verify cooldown blocks immediate bounce within < 1.25 s
    const freshState = createManeuverAudioState();
    computeManeuverAudioParamsInto({ mach: 1.05, dtS: 0.1 }, freshState, out);
    expect(out.boomTriggered).toBe(true);
    computeManeuverAudioParamsInto({ mach: 0.85, dtS: 0.2 }, freshState, out);
    expect(freshState.boomArmed).toBe(true);
    computeManeuverAudioParamsInto({ mach: 1.06, dtS: 0.2 }, freshState, out);
    expect(out.boomTriggered).toBe(false); // still inside 1.25 s cooldown

    // Once cooldown expires at <= 0.90 -> crossing 1.05 triggers second boom cleanly
    computeManeuverAudioParamsInto({ mach: 0.88, dtS: 1.0 }, freshState, out);
    computeManeuverAudioParamsInto({ mach: 1.06, dtS: 0.1 }, freshState, out);
    expect(out.boomTriggered).toBe(true);
    expect(freshState.boomCount).toBe(2);

    // Speed-derived Mach & vacuum silence
    const derived = computeManeuverAudioParams({ speedMps: 360, speedOfSoundMps: 343 });
    expect(derived.mach).toBeCloseTo(360 / 343, 5);
    expect(derived.boomTriggered).toBe(true);

    const vacuum = computeManeuverAudioParams({
      mach: 1.2,
      airDensity: 0.005,
      barrelRollRate: 1.0,
      slingshotIntensity: 1.0,
    });
    expect(vacuum.boomTriggered).toBe(false);
    expect(vacuum.transonicGain).toBe(0);
    expect(vacuum.whooshGain).toBe(0);
  });

  it('synthesizes boost overdrive turbine lift, barrel-roll stereo Doppler whoosh & slingshot bursts', () => {
    const idle = computeManeuverAudioParams({ boostIntensity: 0 });
    expect(idle.turbineGain).toBe(0);
    expect(idle.whooshGain).toBe(0);

    const boost = computeManeuverAudioParams({ boostIntensity: 0.6 });
    const overdrive = computeManeuverAudioParams({
      boostIntensity: 0.9,
      overdriveActive: true,
      slingshotIntensity: 0.8,
    });
    expect(boost.turbineGain).toBeGreaterThan(0);
    expect(overdrive.turbineGain).toBeGreaterThan(boost.turbineGain);
    expect(overdrive.turbineFreqHz).toBeGreaterThan(boost.turbineFreqHz);
    expect(overdrive.turbineFilterHz).toBeGreaterThan(boost.turbineFilterHz);
    expect(overdrive.turbineFilterQ).toBeGreaterThan(boost.turbineFilterQ);
    expect(overdrive.whooshGain).toBeGreaterThan(0.15);

    const rollRight = computeManeuverAudioParams({ barrelRollRate: 0.85, barrelRollActive: true });
    const rollLeft = computeManeuverAudioParams({ barrelRollRate: -0.85, barrelRollActive: true });
    const rollCalm = computeManeuverAudioParams({
      barrelRollRate: 0.85,
      barrelRollActive: true,
      reducedMotion: true,
    });
    expect(rollRight.whooshGain).toBeGreaterThan(0.1);
    expect(rollRight.whooshPan).toBeGreaterThan(0.5);
    expect(rollLeft.whooshPan).toBeLessThan(-0.5);
    expect(Math.abs(rollCalm.whooshPan)).toBeLessThanOrEqual(0.25);
    expect(rollCalm.whooshGain).toBeLessThan(rollRight.whooshGain);
  });

  it('attenuates & Doppler-shifts flycycle ion-choir and strictly gates to 0 when distant, paused, muted, or reducedMotion', () => {
    const approach = computeManeuverAudioParams({
      nearestRiderDistM: 60,
      closingSpeedMps: 85,
      riderCount: 3,
      riderAzimuthPan: 0.45,
    });
    const neutral = computeManeuverAudioParams({
      nearestRiderDistM: 60,
      closingSpeedMps: 0,
      riderCount: 3,
    });
    const recede = computeManeuverAudioParams({
      nearestRiderDistM: 60,
      closingSpeedMps: -85,
      riderCount: 3,
    });
    const farther = computeManeuverAudioParams({
      nearestRiderDistM: 280,
      closingSpeedMps: 0,
      riderCount: 3,
    });

    expect(approach.choirGain).toBeGreaterThan(0.05);
    expect(approach.choirGain).toBeGreaterThan(farther.choirGain);
    expect(farther.choirGain).toBeGreaterThan(0);
    expect(approach.dopplerRatio).toBeGreaterThan(1.1);
    expect(recede.dopplerRatio).toBeLessThan(0.9);
    expect(approach.choirFreqAHz).toBeGreaterThan(neutral.choirFreqAHz);
    expect(neutral.choirFreqAHz).toBeCloseTo(MANEUVER_FLYCYCLE_BASE_FREQ_HZ, 3);
    expect(recede.choirFreqAHz).toBeLessThan(neutral.choirFreqAHz);
    expect(approach.choirFreqBHz).toBeGreaterThan(approach.choirFreqAHz * 1.45);
    expect(approach.choirPan).toBeCloseTo(0.45, 5);

    // Strict zero-gain gates
    const gatedCases: ManeuverAudioInput[] = [
      { nearestRiderDistM: 450, closingSpeedMps: 60, riderCount: 4 },
      { nearestRiderDistM: 1_200, closingSpeedMps: 60, riderCount: 4 },
      { nearestRiderDistM: 30, closingSpeedMps: 60, riderCount: 0 },
      { nearestRiderDistM: 30, closingSpeedMps: 60, riderCount: 4, paused: true },
      { nearestRiderDistM: 30, closingSpeedMps: 60, riderCount: 4, muted: true },
      { nearestRiderDistM: 30, closingSpeedMps: 60, riderCount: 4, reducedMotion: true },
    ];
    for (const c of gatedCases) {
      const res = computeManeuverAudioParams(c);
      expect(res.choirGain).toBe(0);
    }
  });

  it('clamps all NaN, +/-Infinity, and nullish inputs to safe finite values without throwing', () => {
    const hostile: ManeuverAudioInput = {
      mach: Number.NaN,
      speedMps: Number.POSITIVE_INFINITY,
      speedOfSoundMps: Number.NEGATIVE_INFINITY,
      airDensity: Number.NaN,
      boostIntensity: Number.POSITIVE_INFINITY,
      overdriveActive: true,
      barrelRollRate: Number.NaN,
      barrelRollActive: true,
      slingshotIntensity: Number.NEGATIVE_INFINITY,
      nearestRiderDistM: Number.NaN,
      closingSpeedMps: Number.POSITIVE_INFINITY,
      riderAzimuthPan: Number.NEGATIVE_INFINITY,
      riderCount: Number.POSITIVE_INFINITY,
      masterGain: Number.NaN,
      dtS: Number.NaN,
    };

    const pNull = computeManeuverAudioParams(null);
    const pUndef = computeManeuverAudioParams(undefined);
    const pHostile = computeManeuverAudioParams(hostile);

    assertAllParamsFiniteAndClamped(pNull);
    assertAllParamsFiniteAndClamped(pUndef);
    assertAllParamsFiniteAndClamped(pHostile);
    expect(pNull.masterGain).toBe(1);
    expect(pNull.choirGain).toBe(0);
    expect(pHostile.boomTriggered).toBe(false);
    expect(pHostile.choirGain).toBe(0);

    // Engine also keeps every scheduled AudioParam strictly finite
    const mock = makeMockAudioContext();
    const engine = createManeuverAudioEngine(mock.ctx, {
      masterGain: Number.NaN,
      smoothingTimeS: Number.POSITIVE_INFINITY,
      seed: Number.NaN,
    });
    engine.update(hostile);
    engine.update(null);
    for (const param of mock.allParams) {
      expect(Number.isFinite(param.value)).toBe(true);
      for (const ev of param.events) {
        expect(Number.isFinite(ev.value)).toBe(true);
        expect(Number.isFinite(ev.time)).toBe(true);
      }
    }
    engine.dispose();
  });

  it('pre-allocates all WebAudio nodes (0 per-frame creations), schedules N-wave double-impulse & disposes cleanly', () => {
    const mockA = makeMockAudioContext();
    const mockB = makeMockAudioContext();
    const engine = new ManeuverAudioEngine(mockA.ctx, { seed: 0x1357_9bdf });
    const engineSameSeed = new ManeuverAudioEngine(mockB.ctx, { seed: 0x1357_9bdf });

    // Deterministic noise buffer
    expect(mockA.buffers.length).toBe(1);
    expect(mockA.buffers[0]?.length).toBeGreaterThan(1_000);
    expect(mockA.buffers[0]).toEqual(mockB.buffers[0]);
    engineSameSeed.dispose();

    const createdAtBoot = mockA.nodes.length;
    expect(createdAtBoot).toBeGreaterThanOrEqual(15);

    // Run 60 frames including supersonic crossing, boost overdrive, barrel roll, flycycle swoop & pause
    for (let i = 0; i < 60; i++) {
      mockA.advanceTime(1 / 60);
      engine.update({
        mach: 0.8 + i * 0.015,
        boostIntensity: i > 20 ? 0.85 : 0.2,
        overdriveActive: i > 25 && i < 45,
        barrelRollRate: Math.sin(i * 0.25),
        slingshotIntensity: i === 30 ? 0.9 : 0,
        nearestRiderDistM: 35 + i * 4,
        closingSpeedMps: 65 - i * 2,
        riderCount: 3,
        riderAzimuthPan: -0.6 + i * 0.02,
        paused: i >= 55,
        dtS: 1 / 60,
      });
    }

    // Zero per-frame node allocations in update() — even across supersonic boom frames!
    expect(mockA.nodes.length).toBe(createdAtBoot);

    const stats = engine.getStats();
    expect(stats.updates).toBe(60);
    expect(stats.boomsTriggered).toBe(1);
    expect(stats.boomArmed).toBe(false);
    expect(stats.disposed).toBe(false);

    // Verify N-wave double-impulse ramp sequence on boomSubGain (node index 4: dest=0, master=1, boomSubOsc=2, boomSubFilter=3, boomSubGain=4)
    const boomSubGainNode = mockA.nodes[4];
    expect(boomSubGainNode?.kind).toBe('gain');
    const linearRamps =
      boomSubGainNode?.gain?.events.filter((e) => e.method === 'linearRamp') ?? [];
    expect(linearRamps.length).toBeGreaterThanOrEqual(4); // bow peak -> dip -> tail peak -> zero tail
    expect(linearRamps[0]?.value ?? 0).toBeGreaterThan(linearRamps[1]?.value ?? 1);
    expect(linearRamps[2]?.value ?? 0).toBeGreaterThan(linearRamps[1]?.value ?? 1);

    // Reset hysteresis re-arms cleanly
    engine.resetHysteresis();
    expect(engine.getStats().boomArmed).toBe(true);

    // Idempotent dispose() stops every source once and disconnects every created node (except destination)
    engine.dispose();
    engine.dispose();
    expect(engine.isDisposed).toBe(true);

    const ownedNodes = mockA.nodes.filter((n) => n.kind !== 'destination');
    for (const node of ownedNodes) {
      expect(node.disconnected, `${node.kind}#${node.id} disconnected`).toBe(1);
      if (node.kind === 'oscillator' || node.kind === 'bufferSource') {
        expect(node.started, `${node.kind}#${node.id} started`).toBe(1);
        expect(node.stopped, `${node.kind}#${node.id} stopped`).toBe(1);
      }
    }

    // Post-dispose update is a safe no-op
    const eventCountAfterDispose = mockA.allParams.reduce((acc, p) => acc + p.events.length, 0);
    engine.update({ mach: 1.5, boostIntensity: 1, riderCount: 4, nearestRiderDistM: 20 });
    const eventCountLater = mockA.allParams.reduce((acc, p) => acc + p.events.length, 0);
    expect(eventCountLater).toBe(eventCountAfterDispose);

    // Minimal context without StereoPanner or createBuffer works cleanly
    const minimal = makeMockAudioContext({ omitPanner: true, omitBuffer: true });
    const minEngine = createManeuverAudioEngine(minimal.ctx);
    expect(() =>
      minEngine.update({ mach: 1.1, boostIntensity: 0.7, nearestRiderDistM: 40, riderCount: 2 }),
    ).not.toThrow();
    expect(() => minEngine.dispose()).not.toThrow();
  });

  it('meets Rule-9 normalisedMs CPU budget via @arcward/perfkit (0 raw performance.now())', async () => {
    const mock = makeMockAudioContext({ recordEvents: false });
    const engine = createManeuverAudioEngine(mock.ctx);
    const frameInput = {
      mach: 0.96,
      boostIntensity: 0.8,
      overdriveActive: true,
      barrelRollRate: 0.5,
      slingshotIntensity: 0.4,
      nearestRiderDistM: 90,
      closingSpeedMps: 45,
      riderCount: 3,
      riderAzimuthPan: 0.3,
      dtS: 1 / 60,
    };

    const bench = await measureBudget(() => {
      for (let i = 0; i < 1_000; i++) {
        frameInput.mach = 0.82 + (i % 40) * 0.01;
        engine.update(frameInput);
      }
    });

    engine.dispose();

    console.info(
      `[maneuver-audio] 1000x update(): ms=${bench.ms.toFixed(4)} normalised=${bench.normalisedMs.toFixed(4)} (runner=${bench.runnerFactor.toFixed(2)})`,
    );

    // Real target < 1.5 ms per 1,000 updates (< 1.5 us/frame); 10x CI cap = 15.0 ms.
    expect(bench.normalisedMs).toBeLessThan(15.0);
  });
});
