import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import {
  AUDIO_FAUNA_CUE_EVENT,
  computeFaunaActivityWeights,
  createFaunaAudioController,
  createFaunaCueTracker,
  DEFAULT_FAUNA_AUDIO_PARAMS,
  DEFAULT_FAUNA_VOLUME,
  emptyFaunaAudioParams,
  evaluateFaunaCues,
  FAUNA_AUDIO_FLAG,
  FAUNA_CUE_COOLDOWN_MS,
  type FaunaCueEvent,
  FaunaVoice,
  faunaParamsFromWorldState,
  isFaunaAudioActive,
  mergeFaunaAudioParams,
  sanitizeFaunaAudioParams,
} from './index.ts';

function stereoRms(
  l: Float32Array,
  r: Float32Array,
): { rmsL: number; rmsR: number; maxAbs: number } {
  let sumL = 0;
  let sumR = 0;
  let maxAbs = 0;
  for (let i = 0; i < l.length; i++) {
    const lv = l[i] ?? 0;
    const rv = r[i] ?? 0;
    if (!Number.isFinite(lv) || !Number.isFinite(rv)) {
      throw new Error(`Non-finite audio sample at ${i}: l=${lv}, r=${rv}`);
    }
    const al = Math.abs(lv);
    const ar = Math.abs(rv);
    if (al > maxAbs) maxAbs = al;
    if (ar > maxAbs) maxAbs = ar;
    sumL += lv * lv;
    sumR += rv * rv;
  }
  return {
    rmsL: Math.sqrt(sumL / Math.max(1, l.length)),
    rmsR: Math.sqrt(sumR / Math.max(1, r.length)),
    maxAbs,
  };
}

describe('audio-fauna types, weights, DSP voice, cues, and lazy lifecycle (#1309)', () => {
  it('exports the expected opt-in flag and sanitizes parameters with dawn/dusk weighting', () => {
    expect(FAUNA_AUDIO_FLAG).toBe('fauna');

    const sanitized = sanitizeFaunaAudioParams(
      {
        faunaDensity: 4,
        ecologyHealth: -2,
        birdActivity: Number.NaN,
        gliderPan: -9,
        herdPan: 9,
        airDensity: 2,
        faunaGain: Number.POSITIVE_INFINITY,
        mono: true,
      },
      emptyFaunaAudioParams(),
    );
    expect(sanitized.faunaDensity).toBe(1);
    expect(sanitized.ecologyHealth).toBe(0);
    expect(sanitized.birdActivity).toBe(DEFAULT_FAUNA_AUDIO_PARAMS.birdActivity);
    expect(sanitized.gliderPan).toBe(-1);
    expect(sanitized.herdPan).toBe(1);
    expect(sanitized.airDensity).toBe(2);
    expect(sanitized.faunaGain).toBe(DEFAULT_FAUNA_AUDIO_PARAMS.faunaGain);
    expect(sanitized.mono).toBe(true);

    const p = mergeFaunaAudioParams(emptyFaunaAudioParams(), {
      faunaDensity: 0,
      birdActivity: 0,
      insectActivity: 0,
      gliderActivity: 0,
      herdProximity: 0,
    });
    expect(isFaunaAudioActive(p)).toBe(false);

    const dawn = faunaParamsFromWorldState({
      ecologyHealth: 0.9,
      birdScore: 0.75,
      insectScore: 0.5,
      gliderCount: 2,
      grazerCount: 4,
      gliderPan: -0.6,
      herdPan: 0.7,
      daylight: 0.42, // twilight chorus swell
      shelter: 0,
      submerged: 0,
      airDensity: 1,
    });
    expect(isFaunaAudioActive(dawn)).toBe(true);
    expect(dawn.dawnDuskFactor).toBeGreaterThan(0.8);
    expect(dawn.birdActivity).toBeGreaterThan(0.5);

    const wDawn = computeFaunaActivityWeights(dawn);
    expect(wDawn.dawnBoost).toBeGreaterThan(0.5);
    expect(wDawn.envScale).toBeGreaterThan(0.5);

    // Vacuum silence check
    expect(isFaunaAudioActive({ ...dawn, airDensity: 0 })).toBe(false);
    expect(isFaunaAudioActive({ ...dawn, submerged: 1 })).toBe(false);
  });

  it('produces exact silence in vacuum/submersion and clean panned/mono wildlife guilds in FaunaVoice', () => {
    const frames = 128;
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);
    const voice = new FaunaVoice(48_000, 12345, DEFAULT_FAUNA_AUDIO_PARAMS);

    // 1. Exact silence in vacuum
    const vac = mergeFaunaAudioParams(emptyFaunaAudioParams(), {
      birdActivity: 0.9,
      insectActivity: 0.8,
      airDensity: 0,
      airThicknessM: 30_000,
    });
    for (let b = 0; b < 8; b++) {
      voice.render(left, right, frames, vac);
      expect(stereoRms(left, right).maxAbs).toBe(0);
    }

    // 2. Active nocturnal/dawn wildlife chorus renders bounded stereo output
    const active = mergeFaunaAudioParams(emptyFaunaAudioParams(), {
      faunaDensity: 0.85,
      ecologyHealth: 0.9,
      birdActivity: 0.85,
      insectActivity: 0.85,
      gliderActivity: 0.8,
      gliderPan: 0.85,
      herdProximity: 0.75,
      herdPan: -0.8,
      daylight: 0.4,
      dawnDuskFactor: 0.9,
      airDensity: 1,
    });
    voice.triggerCall('bird', -0.4, 0.9);
    voice.triggerCall('glider', 0.9, 0.95);
    let peak = 0;
    let totalRms = 0;
    for (let b = 0; b < 60; b++) {
      voice.render(left, right, frames, active);
      const s = stereoRms(left, right);
      peak = Math.max(peak, s.maxAbs);
      totalRms += s.rmsL + s.rmsR;
    }
    expect(totalRms).toBeGreaterThan(0.05);
    expect(peak).toBeLessThanOrEqual(0.95);

    // 3. Directional panning vs mono collapse on glider calls
    const panVoice = new FaunaVoice(48_000, 99, DEFAULT_FAUNA_AUDIO_PARAMS);
    const gliderRight = mergeFaunaAudioParams(emptyFaunaAudioParams(), {
      gliderActivity: 0.8,
      gliderPan: 0.92,
      birdActivity: 0,
      insectActivity: 0,
      herdProximity: 0,
      airDensity: 1,
      mono: false,
    });
    panVoice.triggerCall('glider', 0.92, 1);
    let rSum = 0;
    let lSum = 0;
    for (let b = 0; b < 24; b++) {
      panVoice.render(left, right, frames, gliderRight);
      const s = stereoRms(left, right);
      lSum += s.rmsL;
      rSum += s.rmsR;
    }
    expect(rSum).toBeGreaterThan(lSum * 1.4);

    // Mono collapse ensures identical left/right waveforms
    const monoVoice = new FaunaVoice(48_000, 99, DEFAULT_FAUNA_AUDIO_PARAMS);
    monoVoice.triggerCall('glider', 0.92, 1);
    monoVoice.render(left, right, frames, { ...gliderRight, mono: true });
    for (let i = 0; i < frames; i++) {
      expect(Math.abs((left[i] ?? 0) - (right[i] ?? 0))).toBeLessThan(1e-6);
    }

    // 4. Shelter attenuates and muffles wildlife calls without NaNs
    const sheltered = new FaunaVoice(48_000, 99, DEFAULT_FAUNA_AUDIO_PARAMS);
    sheltered.triggerCall('bird', 0, 0.9);
    let openSum = 0;
    let caveSum = 0;
    const openVoice = new FaunaVoice(48_000, 99, DEFAULT_FAUNA_AUDIO_PARAMS);
    openVoice.triggerCall('bird', 0, 0.9);
    for (let b = 0; b < 32; b++) {
      openVoice.render(left, right, frames, { ...active, shelter: 0 });
      openSum += stereoRms(left, right).rmsL;
      sheltered.render(left, right, frames, { ...active, shelter: 0.95 });
      caveSum += stereoRms(left, right).rmsL;
    }
    expect(caveSum).toBeLessThan(openSum * 0.45);
  });

  it('tracks hysteresis-debounced directional accessibility cues independent of faunaGain', () => {
    expect(AUDIO_FAUNA_CUE_EVENT).toBe('arcward:audio-fauna-cue');
    const tracker = createFaunaCueTracker();
    const out: FaunaCueEvent[] = [];

    const mutedScene = mergeFaunaAudioParams(emptyFaunaAudioParams(), {
      faunaDensity: 0.85,
      ecologyHealth: 0.8,
      birdActivity: 0.7,
      gliderActivity: 0.8,
      gliderPan: 0.82,
      herdProximity: 0.72,
      herdPan: -0.75,
      daylight: 0.45,
      dawnDuskFactor: 0.88,
      faunaGain: 0, // Muted audio must STILL emit WCAG directional captions
      airDensity: 1,
    });

    evaluateFaunaCues(tracker, mutedScene, 1_000, out);
    expect(out.some((e) => e.kind === 'glider-cry' && e.direction === 'right')).toBe(true);
    expect(out.some((e) => e.kind === 'herd-nearby' && e.direction === 'left')).toBe(true);
    expect(out.some((e) => e.kind === 'dawn-chorus' && e.direction === 'center')).toBe(true);

    // Chattering near exit threshold does not re-trigger within hysteresis / cooldown
    evaluateFaunaCues(tracker, { ...mutedScene, gliderActivity: 0.28 }, 1_200, out);
    expect(out.length).toBe(0);

    // Drop below exit threshold and stay inside cooldown window -> still debounced
    evaluateFaunaCues(tracker, { ...mutedScene, gliderActivity: 0.05 }, 2_000, out);
    evaluateFaunaCues(tracker, mutedScene, 2_500, out);
    expect(out.some((e) => e.kind === 'glider-cry')).toBe(false);

    // After cooldown expires -> re-triggers cleanly
    evaluateFaunaCues(tracker, mutedScene, 1_000 + FAUNA_CUE_COOLDOWN_MS + 10, out);
    expect(out.some((e) => e.kind === 'glider-cry')).toBe(true);
  });

  it('gates Web Audio nodes lazily behind unlock + active fauna and never closes caller AudioContext', () => {
    const createContext = vi.fn(() => null);
    const ctrl = createFaunaAudioController(null, { createContext });

    // Idle update before unlock creates zero AudioContext
    ctrl.update({
      faunaDensity: 0,
      birdActivity: 0,
      insectActivity: 0,
      gliderActivity: 0,
      herdProximity: 0,
    });
    expect(createContext).not.toHaveBeenCalled();
    expect(ctrl.unlocked).toBe(false);

    // Active fauna before gesture unlock still keeps zero Web Audio nodes
    const framePre = ctrl.update({ birdActivity: 0.8, ecologyHealth: 0.8 });
    expect(createContext).not.toHaveBeenCalled();
    expect(framePre.activeVoices).toBe(0);

    // Unlock on gesture invokes lazy context factory
    ctrl.unlock();
    expect(ctrl.unlocked).toBe(true);
    expect(createContext).toHaveBeenCalledTimes(1);
    ctrl.dispose();
    expect(ctrl.disposed).toBe(true);

    // Caller-owned AudioContext is NEVER closed on dispose()
    const closeSpy = vi.fn(async () => {});
    const disconnectSpy = vi.fn();
    const callerCtx = {
      state: 'suspended',
      sampleRate: 48_000,
      currentTime: 0,
      destination: {},
      createGain: () => ({
        gain: { value: 0.7, setTargetAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: disconnectSpy,
      }),
      close: closeSpy,
      resume: vi.fn(async () => {}),
    } as unknown as AudioContext;

    const callerCtrl = createFaunaAudioController(callerCtx);
    callerCtrl.update({ birdActivity: 0.7 });
    // Still suspended and not unlocked -> createGain not even called yet!
    expect(callerCtrl.unlocked).toBe(false);
    callerCtrl.unlock();
    expect(callerCtrl.unlocked).toBe(true);
    callerCtrl.dispose();
    expect(closeSpy).not.toHaveBeenCalled();
  });

  it('meets AudioWorklet DSP block budget (< 0.35 ms real / 128-sample block via measureBudget)', async () => {
    const frames = 128;
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);
    const voice = new FaunaVoice(48_000, 777, DEFAULT_FAUNA_AUDIO_PARAMS);
    const fullScene = mergeFaunaAudioParams(emptyFaunaAudioParams(), {
      faunaDensity: 0.9,
      ecologyHealth: 0.95,
      birdActivity: 0.9,
      insectActivity: 0.85,
      gliderActivity: 0.8,
      gliderPan: 0.4,
      herdProximity: 0.7,
      herdPan: -0.35,
      daylight: 0.45,
      dawnDuskFactor: 0.85,
      airDensity: 1,
    });
    voice.triggerCall('bird', 0.2, 0.9);
    voice.triggerCall('glider', -0.4, 0.9);
    voice.triggerCall('herd', 0.3, 0.8);

    const blocksPerMeasure = 100;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < blocksPerMeasure; i++) {
          voice.render(left, right, frames, fullScene);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 30 },
    );
    const msPerBlock = m.normalisedMs / blocksPerMeasure;
    console.log(
      `[audio-fauna] FaunaVoice 128-sample block: ${(msPerBlock * 1000).toFixed(2)} us/block (raw ${((m.ms / blocksPerMeasure) * 1000).toFixed(2)} us, runner ${m.runnerFactor.toFixed(2)}, budget 350 us)`,
    );
    // Real budget: < 0.35 ms (350 us) per 128-sample block; fail only at 10x = 3.5 ms (AGENTS.md rule 9).
    expect(msPerBlock).toBeLessThan(3.5);
  });

  it('guards non-finite/negative/fractional frames & buffer bounds and preserves right-panned calls in mono (#1651)', () => {
    const voice = new FaunaVoice(48_000, 1651, DEFAULT_FAUNA_AUDIO_PARAMS);
    const activeParams = mergeFaunaAudioParams(emptyFaunaAudioParams(), {
      faunaDensity: 0.9,
      ecologyHealth: 0.9,
      birdActivity: 0.8,
      daylight: 0.8,
      airDensity: 1,
      mono: false,
    });

    const left = new Float32Array(64);
    const shortRight = new Float32Array(32);
    left.fill(0.5);
    shortRight.fill(0.5);

    // Non-finite and non-positive frame counts must be strict no-ops (no NaN poisoning).
    voice.render(left, shortRight, Number.NaN, activeParams);
    voice.render(left, shortRight, Number.POSITIVE_INFINITY, activeParams);
    voice.render(left, shortRight, -16, activeParams);
    voice.render(left, shortRight, 0, activeParams);
    expect(left[0]).toBe(0.5);
    expect(shortRight[0]).toBe(0.5);

    // Fractional & over-length frames must clamp to min(Math.floor(frames), left.length, right.length).
    voice.triggerCall('bird', 1, 1);
    voice.render(left, shortRight, 128.7, activeParams);
    // Samples beyond shortRight.length (32) must remain untouched, and written samples must be finite.
    expect(left[32]).toBe(0.5);
    for (let i = 0; i < 32; i++) {
      expect(Number.isFinite(left[i] ?? Number.NaN)).toBe(true);
      expect(Number.isFinite(shortRight[i] ?? Number.NaN)).toBe(true);
    }

    // Switching mono = true mid-call must downmix (sumL + sumR) * 0.5 instead of dropping hard-right calls.
    const quietBase = mergeFaunaAudioParams(emptyFaunaAudioParams(), {
      faunaDensity: 0.9,
      ecologyHealth: 0.9,
      birdActivity: 0,
      insectActivity: 0,
      gliderActivity: 0,
      herdProximity: 0,
      daylight: 0.8,
      airDensity: 1,
      mono: false,
    });
    const monoVoice = new FaunaVoice(48_000, 1651, quietBase);
    monoVoice.triggerCall('glider', 1, 1); // hard-right pan (gainL = 0, gainR = 1)
    const monoParams = { ...quietBase, mono: true };
    const mL = new Float32Array(256);
    const mR = new Float32Array(256);
    let peakL = 0;
    let maxDiff = 0;
    for (let block = 0; block < 16; block++) {
      monoVoice.render(mL, mR, 256, monoParams);
      for (let i = 0; i < 256; i++) {
        const l = mL[i] ?? 0;
        const r = mR[i] ?? 0;
        peakL = Math.max(peakL, Math.abs(l));
        maxDiff = Math.max(maxDiff, Math.abs(l - r));
      }
    }
    expect(peakL).toBeGreaterThan(0.01);
    expect(maxDiff).toBe(0);
  });

  it('fences stale async addModule resolution/rejection and handles non-finite currentTime in setVolume (#1651)', async () => {
    const resolvers: Array<() => void> = [];
    const gainParam = {
      value: 0.65,
      setTargetAtTime: vi.fn((_v: number, t: number) => {
        if (!Number.isFinite(t)) throw new RangeError('non-finite startTime');
        throw new Error('simulated immutable AudioParam');
      }),
    };
    const fakeCtx = {
      state: 'running',
      sampleRate: 48_000,
      currentTime: Number.NaN,
      destination: {},
      audioWorklet: {
        addModule: vi.fn(
          () =>
            new Promise<void>((resolve) => {
              resolvers.push(resolve);
            }),
        ),
      },
      createGain: () => ({
        gain: gainParam,
        connect: vi.fn(),
        disconnect: vi.fn(),
      }),
    } as unknown as AudioContext;

    const prevAWN = (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode;
    const awnSpy = vi.fn();
    (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = awnSpy;
    try {
      const ctrl = createFaunaAudioController(fakeCtx);
      ctrl.unlock();
      ctrl.update({ birdActivity: 0.8, ecologyHealth: 0.8, airDensity: 1 });
      // Non-finite currentTime must be sanitized to 0 and throw must fall back to gain.value.
      ctrl.setVolume(0.42);
      expect(gainParam.setTargetAtTime).toHaveBeenCalledWith(0.42, 0, 0.04);
      expect(gainParam.value).toBe(0.42);

      // Disposing before addModule resolves must fence stale worklet instantiation.
      ctrl.dispose();
      for (const r of resolvers) r();
      await ctrl.ready;
      expect(awnSpy).not.toHaveBeenCalled();
    } finally {
      (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = prevAWN;
    }
  });

  it('recovers from backward clock jumps in evaluateFaunaCues, skips stale pre-boot params replay, isolates createContext/onCue throws, and guards invalid triggerCall & nullish inputs (#2109)', async () => {
    // 1. Backward clock jump must not permanently lock out wildlife WCAG captions.
    const tracker = createFaunaCueTracker();
    const activeParams = {
      ...emptyFaunaAudioParams(),
      birdActivity: 0.85,
      ecologyHealth: 0.8,
      airDensity: 1,
      airThicknessM: 12_000,
    };
    const silentParams = { ...activeParams, birdActivity: 0 };
    expect(evaluateFaunaCues(tracker, activeParams, 10_000).length).toBeGreaterThan(0);
    evaluateFaunaCues(tracker, silentParams, 10_500);
    // Clock rewinds to 1_000 ms (< lastEmittedMs 10_000): cue must still re-emit.
    const afterRewind = evaluateFaunaCues(tracker, activeParams, 1_000);
    expect(afterRewind.some((e) => e.kind === 'bird-chorus')).toBe(true);

    // Nullish tracker/params must not throw.
    expect(() =>
      evaluateFaunaCues(
        null as unknown as ReturnType<typeof createFaunaCueTracker>,
        null as unknown as ReturnType<typeof emptyFaunaAudioParams>,
        0,
      ),
    ).not.toThrow();

    // 2. Throwing createContext must not crash unlock() / update().
    const badCtxCtrl = createFaunaAudioController(null, {
      createContext: () => {
        throw new Error('AudioContext blocked');
      },
    });
    expect(() => badCtxCtrl.unlock()).not.toThrow();
    expect(() => badCtxCtrl.update({ birdActivity: 0.8 })).not.toThrow();
    badCtxCtrl.dispose();

    // 3. Stale pre-boot params must not replay over initialParams; throwing onCue must not abort start;
    //    invalid triggerCall kind must be ignored; non-thenable resume/close must not throw.
    let resolveAddModule!: () => void;
    const posted: unknown[] = [];
    let initialBird: number | undefined;
    class FakeNode {
      port = {
        onmessage: null,
        postMessage: vi.fn((m: unknown) => posted.push(m)),
        close: vi.fn(),
      };
      onprocessorerror = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor(
        _c: unknown,
        _name: string,
        o?: { processorOptions?: { initialParams?: { birdActivity?: number } } },
      ) {
        initialBird = o?.processorOptions?.initialParams?.birdActivity;
      }
    }
    const prevAWN = (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode;
    (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = FakeNode;
    try {
      const fakeCtx = {
        state: 'suspended',
        sampleRate: 48_000,
        currentTime: 0,
        destination: {},
        resume: vi.fn(() => undefined),
        close: vi.fn(() => undefined),
        audioWorklet: {
          addModule: vi.fn(
            () =>
              new Promise<void>((res) => {
                resolveAddModule = res;
              }),
          ),
        },
        createGain: () => ({
          gain: { value: 0.65, setTargetAtTime: vi.fn() },
          connect: vi.fn(),
          disconnect: vi.fn(),
        }),
      } as unknown as AudioContext;

      const ctrl = createFaunaAudioController(null, {
        createContext: () => fakeCtx,
        onCue: () => {
          throw new Error('caption listener crash');
        },
      });
      ctrl.unlock();
      // Rapid pre-boot updates + trigger + invalid trigger while addModule is pending.
      expect(() =>
        ctrl.update({ birdActivity: 0.8, ecologyHealth: 0.8, airDensity: 1 }, 5000),
      ).not.toThrow();
      ctrl.update({ birdActivity: 0.25 }, 5100);
      ctrl.triggerCall('bird', 0.2, 0.9);
      ctrl.triggerCall('toString' as never, 0, 1);

      resolveAddModule();
      await ctrl.ready;
      expect(initialBird).toBeCloseTo(0.25, 5);
      // No stale pre-boot 'params' should replay after initialParams already has 0.25.
      expect(posted.filter((m) => (m as { type?: string }).type === 'params').length).toBe(0);
      // Only the valid 'bird' trigger should be forwarded (not 'toString').
      const triggers = posted.filter((m) => (m as { type?: string }).type === 'trigger') as Array<{
        kind: string;
      }>;
      expect(triggers.map((t) => t.kind)).toEqual(['bird']);
      expect(() => ctrl.dispose()).not.toThrow();
    } finally {
      (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = prevAWN;
    }

    // 4. Click-free cancelAndHoldAtTime in setVolume, negative currentTime clamp, nullish opts & nullish onmessage data.
    const cancelAndHoldAtTime = vi.fn();
    const setTargetAtTime = vi.fn();
    let capturedNode: { port: { onmessage: ((ev: MessageEvent) => void) | null } } | null = null;
    class ClickFreeNode {
      port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: vi.fn(),
        close: vi.fn(),
      };
      onprocessorerror = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor() {
        capturedNode = this;
      }
    }
    (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = ClickFreeNode;
    try {
      const clickCtx = {
        state: 'running',
        sampleRate: 48_000,
        currentTime: -3,
        destination: {},
        audioWorklet: { addModule: vi.fn(async () => {}) },
        createGain: () => ({
          gain: { value: 0.65, cancelAndHoldAtTime, setTargetAtTime },
          connect: vi.fn(),
          disconnect: vi.fn(),
        }),
      } as unknown as AudioContext;
      const ctrl2 = createFaunaAudioController(clickCtx, null);
      ctrl2.unlock();
      ctrl2.update({ birdActivity: 0.8, ecologyHealth: 0.8, airDensity: 1 }, 6000);
      await ctrl2.ready;
      ctrl2.setVolume(0.9);
      expect(cancelAndHoldAtTime).toHaveBeenCalledWith(0);
      expect(setTargetAtTime).toHaveBeenCalledWith(0.9, 0, 0.04);
      expect(() => capturedNode?.port.onmessage?.({ data: null } as MessageEvent)).not.toThrow();
      ctrl2.dispose();
      expect(setTargetAtTime).toHaveBeenCalledWith(0, 0, 0.005);

      // 5. Prototype-inherited options and mid-boot AudioContext closure are isolated safely.
      let resolveCloseRace!: () => void;
      const raceOutput = {
        gain: { value: 1, setTargetAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      const raceCtx = {
        state: 'running',
        sampleRate: 48_000,
        currentTime: 0,
        destination: {},
        audioWorklet: {
          addModule: vi.fn(
            () =>
              new Promise<void>((res) => {
                resolveCloseRace = res;
              }),
          ),
        },
        createGain: () => raceOutput,
      } as unknown as AudioContext;
      const protoOpts = Object.create({ volume: 1.9 });
      const ctrl3 = createFaunaAudioController(raceCtx, protoOpts);
      ctrl3.unlock();
      ctrl3.update({ birdActivity: 0.9, ecologyHealth: 0.9, airDensity: 1 }, 9000);
      expect(raceOutput.gain.value).toBe(DEFAULT_FAUNA_VOLUME);
      (raceCtx as { state: string }).state = 'closed';
      resolveCloseRace();
      await ctrl3.ready;
      expect(raceOutput.disconnect).toHaveBeenCalledTimes(1);
      ctrl3.dispose();
    } finally {
      (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = prevAWN;
    }
  });

  it('attenuates ground birds, insects, and herds to silence when flying aloft while preserving nearby gliders (#5013)', () => {
    const onGround = faunaParamsFromWorldState({
      ecologyHealth: 0.9,
      daylight: 0.65,
      grazerCount: 4,
      burrowerCount: 2,
      gliderCount: 0,
      aglM: 2,
      airDensity: 1,
    });
    expect(isFaunaAudioActive(onGround)).toBe(true);
    expect(onGround.birdActivity).toBeGreaterThan(0.3);
    expect(onGround.insectActivity).toBeGreaterThan(0.1);
    expect(onGround.herdProximity).toBeGreaterThan(0.3);

    const flyingHigh = faunaParamsFromWorldState({
      ecologyHealth: 0.9,
      daylight: 0.65,
      grazerCount: 4,
      burrowerCount: 2,
      gliderCount: 0,
      aglM: 120,
      airDensity: 1,
    });
    expect(flyingHigh.birdActivity).toBe(0);
    expect(flyingHigh.insectActivity).toBe(0);
    expect(flyingHigh.herdProximity).toBe(0);
    expect(flyingHigh.faunaDensity).toBe(0);
    expect(isFaunaAudioActive(flyingHigh)).toBe(false);

    const flyingWithGliders = faunaParamsFromWorldState({
      ecologyHealth: 0.9,
      daylight: 0.65,
      grazerCount: 4,
      gliderCount: 2,
      aglM: 200,
      airDensity: 1,
    });
    expect(flyingWithGliders.birdActivity).toBe(0);
    expect(flyingWithGliders.insectActivity).toBe(0);
    expect(flyingWithGliders.herdProximity).toBe(0);
    expect(flyingWithGliders.gliderActivity).toBeGreaterThan(0.5);
    expect(isFaunaAudioActive(flyingWithGliders)).toBe(true);
  });

  it('never closes a lazily borrowed AudioContext when ownsContext is false (#6669)', () => {
    const close = vi.fn(async () => {});
    const resume = vi.fn(async () => {});
    const sharedCtx = {
      state: 'suspended',
      sampleRate: 48_000,
      currentTime: 0,
      destination: {},
      resume,
      close,
    } as unknown as AudioContext;
    const ctrl = createFaunaAudioController(null, {
      createContext: () => sharedCtx,
      ownsContext: false,
    });
    ctrl.unlock({ deferStart: true });
    expect(resume).toHaveBeenCalledTimes(1);
    ctrl.dispose();
    expect(close).not.toHaveBeenCalled();
  });
});
