import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import {
  AUDIO_SYSTEM_SPACE_CUE_EVENT,
  computeSystemSpaceMixTargets,
  createSystemSpaceAudioController,
  createSystemSpaceCueTracker,
  emptySystemSpaceAudioParams,
  emptySystemSpaceMixTargets,
  evaluateSystemSpaceCues,
  formatSystemSpaceEventCue,
  isSystemSpaceAudioActive,
  mergeSystemSpaceAudioParams,
  SYSTEM_SPACE_AUDIO_FLAG,
  SYSTEM_SPACE_CUE_COOLDOWN_MS,
  SYSTEM_SPACE_EVENT_KINDS,
  type SystemSpaceCueEvent,
  SystemSpaceVoice,
  systemSpaceParamsFromSnapshot,
} from './index.ts';

function stereoStats(left: Float32Array, right: Float32Array) {
  let sumL = 0;
  let sumR = 0;
  let maxAbs = 0;
  for (let i = 0; i < left.length; i++) {
    const l = left[i] ?? 0;
    const r = right[i] ?? 0;
    if (!Number.isFinite(l) || !Number.isFinite(r)) {
      throw new Error(`Non-finite audio sample at ${i}: l=${l}, r=${r}`);
    }
    sumL += l * l;
    sumR += r * r;
    maxAbs = Math.max(maxAbs, Math.abs(l), Math.abs(r));
  }
  return {
    rmsL: Math.sqrt(sumL / left.length),
    rmsR: Math.sqrt(sumR / left.length),
    maxAbs,
  };
}

describe('audio/system-space DSP & accessibility (#1441)', () => {
  it('enforces vacuum-honest mix targets and maps sim snapshots without allocating', () => {
    expect(SYSTEM_SPACE_AUDIO_FLAG).toBe('system-space');
    expect(SYSTEM_SPACE_EVENT_KINDS).toEqual([
      'rim-launch',
      'plasma-entry',
      'gate-jump',
      'dock-seal',
    ]);

    const mix = emptySystemSpaceMixTargets();
    const dormant = emptySystemSpaceAudioParams();
    expect(isSystemSpaceAudioActive(dormant)).toBe(false);
    computeSystemSpaceMixTargets(dormant, mix);
    expect(mix.cabinMix).toBe(0);
    expect(mix.launchMix).toBe(0);
    expect(mix.plasmaMix).toBe(0);

    // Depressurized orbital vacuum produces strict zero exterior audio
    const vacuum = mergeSystemSpaceAudioParams(emptySystemSpaceAudioParams(), {
      active: true,
      phase: 'orbital',
      cabinPressurized: false,
      airDensity: 0,
      returnPlasma: 0.9,
      launchDrive: 0.5,
    });
    expect(isSystemSpaceAudioActive(vacuum)).toBe(false);
    computeSystemSpaceMixTargets(vacuum, mix);
    expect(mix.cabinMix).toBe(0);
    expect(mix.launchMix).toBe(0);
    expect(mix.plasmaMix).toBe(0);

    // Pressurized orbital cabin stays audible internally despite airDensity = 0
    const cabin = systemSpaceParamsFromSnapshot({
      active: true,
      phase: 'launching',
      phaseProgress: 0.7,
      airDensity: 0,
      cabinPressurized: true,
      cabinLevel: 0.8,
    });
    expect(isSystemSpaceAudioActive(cabin)).toBe(true);
    computeSystemSpaceMixTargets(cabin, mix);
    expect(mix.cabinMix).toBeCloseTo(0.8, 3);
    expect(mix.launchMix).toBeGreaterThan(0.5);
    expect(mix.launchHz).toBeGreaterThan(130);
    expect(mix.plasmaMix).toBe(0);

    // Return plasma requires airDensity > 0.001
    const reentry = systemSpaceParamsFromSnapshot({
      active: true,
      phase: 'returning',
      phaseProgress: 0.5,
      airDensity: 0.65,
      cabinPressurized: true,
    });
    computeSystemSpaceMixTargets(reentry, mix);
    expect(mix.plasmaMix).toBeGreaterThan(0.8);
  });

  it('renders exact zero vacuum silence, finite pressurized cabin/launch/plasma audio, mono collapse, and deterministic gate chords', () => {
    const frames = 128;
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);

    // 1. Exact 0 samples in depressurized exterior orbital vacuum
    const vacuumVoice = new SystemSpaceVoice(48_000, 123);
    const vacuumParams = mergeSystemSpaceAudioParams(emptySystemSpaceAudioParams(), {
      active: true,
      phase: 'orbital',
      cabinPressurized: false,
      airDensity: 0,
      returnPlasma: 1,
    });
    for (let b = 0; b < 8; b++) {
      vacuumVoice.render(left, right, frames, vacuumParams);
      expect(stereoStats(left, right).maxAbs).toBe(0);
    }

    // 2. Interior pressurized cabin hum stays finite & audible even at airDensity = 0
    const cabinVoice = new SystemSpaceVoice(48_000, 123);
    const cabinParams = mergeSystemSpaceAudioParams(emptySystemSpaceAudioParams(), {
      active: true,
      phase: 'orbital',
      cabinPressurized: true,
      cabinLevel: 0.85,
      airDensity: 0,
    });
    let totalRms = 0;
    for (let b = 0; b < 24; b++) {
      cabinVoice.render(left, right, frames, cabinParams);
      const s = stereoStats(left, right);
      totalRms += s.rmsL + s.rmsR;
      expect(s.maxAbs).toBeLessThanOrEqual(0.95);
    }
    expect(totalRms).toBeGreaterThan(0.05);

    // 3. Builders' Gate jump harmonic chord is seed-deterministic, spatialized, and mono-safe
    const gateRight = new SystemSpaceVoice(48_000, 404);
    const baseOrbital = mergeSystemSpaceAudioParams(emptySystemSpaceAudioParams(), {
      active: true,
      phase: 'orbital',
      cabinPressurized: false,
      airDensity: 0,
      masterGain: 1,
    });
    gateRight.triggerEvent('gate-jump', 0.92, 1);
    let sumL = 0;
    let sumR = 0;
    for (let b = 0; b < 30; b++) {
      gateRight.render(left, right, frames, baseOrbital);
      const s = stereoStats(left, right);
      sumL += s.rmsL;
      sumR += s.rmsR;
      expect(s.maxAbs).toBeLessThanOrEqual(0.95);
    }
    expect(sumR).toBeGreaterThan(sumL * 1.4);

    // Different ring seed yields a distinct Builders' Gate harmonic tuning
    const gateSeedA = new SystemSpaceVoice(48_000, 11);
    const gateSeedB = new SystemSpaceVoice(48_000, 77);
    const bufA = new Float32Array(frames);
    const bufB = new Float32Array(frames);
    gateSeedA.triggerEvent('gate-jump', 0, 0.9);
    gateSeedB.triggerEvent('gate-jump', 0, 0.9);
    for (let b = 0; b < 10; b++) {
      gateSeedA.render(bufA, null, frames, { ...baseOrbital, mono: true });
      gateSeedB.render(bufB, null, frames, { ...baseOrbital, mono: true });
    }
    let diff = 0;
    for (let i = 0; i < frames; i++) diff += Math.abs((bufA[i] ?? 0) - (bufB[i] ?? 0));
    expect(diff).toBeGreaterThan(0.05);

    // Mono collapse enforces L === R identically
    const monoVoice = new SystemSpaceVoice(48_000, 55);
    monoVoice.triggerEvent('rim-launch', -0.85, 0.9);
    monoVoice.render(left, right, frames, {
      ...cabinParams,
      phase: 'launching',
      launchDrive: 0.8,
      mono: true,
    });
    for (let i = 0; i < frames; i++) {
      expect(Math.abs((left[i] ?? 0) - (right[i] ?? 0))).toBeLessThan(1e-6);
    }
  });

  it('tracks hysteresis-debounced directional accessibility cues independent of masterGain', () => {
    expect(AUDIO_SYSTEM_SPACE_CUE_EVENT).toBe('arcward:audio-system-space-cue');
    expect(SYSTEM_SPACE_CUE_COOLDOWN_MS).toBe(3_000);

    const tracker = createSystemSpaceCueTracker();
    const out: SystemSpaceCueEvent[] = [];

    // Muted masterGain = 0 must STILL emit WCAG directional cues
    const launching = mergeSystemSpaceAudioParams(emptySystemSpaceAudioParams(), {
      active: true,
      phase: 'launching',
      cabinPressurized: true,
      cabinLevel: 0.75,
      launchDrive: 0.85,
      dockPan: 0.8,
      masterGain: 0,
    });
    evaluateSystemSpaceCues(tracker, launching, 1_000, out);
    expect(out.some((c) => c.kind === 'cabin-pressurized')).toBe(true);
    expect(out.some((c) => c.kind === 'rim-launch' && c.direction === 'right')).toBe(true);

    // Immediate next frame stays debounced without duplicating
    evaluateSystemSpaceCues(tracker, launching, 1_200, out);
    expect(out).toHaveLength(0);

    // Entering unpressurized exterior vacuum emits 'vacuum-silence' cue
    const evaVacuum = mergeSystemSpaceAudioParams(emptySystemSpaceAudioParams(), {
      active: true,
      phase: 'orbital',
      cabinPressurized: false,
      cabinLevel: 0,
      airDensity: 0,
      masterGain: 0,
    });
    evaluateSystemSpaceCues(tracker, evaVacuum, 2_000, out);
    expect(out.some((c) => c.kind === 'vacuum-silence')).toBe(true);

    // Atmospheric return plasma cue emits leftward direction
    const plasma = mergeSystemSpaceAudioParams(emptySystemSpaceAudioParams(), {
      active: true,
      phase: 'returning',
      cabinPressurized: true,
      airDensity: 0.8,
      returnPlasma: 0.75,
      dockPan: -0.7,
    });
    evaluateSystemSpaceCues(tracker, plasma, 5_000, out);
    expect(out.some((c) => c.kind === 'plasma-entry' && c.direction === 'left')).toBe(true);

    const gateCue = formatSystemSpaceEventCue('gate-jump', 0.65, 0.9, 6_000);
    expect(gateCue.kind).toBe('gate-jump');
    expect(gateCue.direction).toBe('right');
    expect(gateCue.label).toContain('Builders');
  });

  it('gates Web Audio node creation cleanly when dormant/vacuum and preserves caller AudioContext on dispose()', () => {
    const createContextSpy = vi.fn(() => null);
    const cues: SystemSpaceCueEvent[] = [];
    const ctrl = createSystemSpaceAudioController(undefined, {
      createContext: createContextSpy,
      onCue: (c) => cues.push(c),
    });

    // Dormant & exterior vacuum never allocate AudioContext until unlock()
    ctrl.update({ active: false }, 100);
    expect(createContextSpy).not.toHaveBeenCalled();

    ctrl.update({ active: true, phase: 'orbital', cabinPressurized: false, airDensity: 0 }, 500);
    expect(createContextSpy).not.toHaveBeenCalled();
    expect(cues.some((c) => c.kind === 'vacuum-silence')).toBe(true);

    // Caller-owned context is never closed by dispose()
    const closeSpy = vi.fn(async () => {});
    const createGainSpy = vi.fn();
    const fakeCtx = {
      state: 'running',
      sampleRate: 48_000,
      currentTime: 0,
      createGain: createGainSpy,
      close: closeSpy,
    } as unknown as BaseAudioContext;

    const callerCtrl = createSystemSpaceAudioController(fakeCtx);
    callerCtrl.update({ active: false });
    expect(createGainSpy).not.toHaveBeenCalled();
    callerCtrl.dispose();
    expect(closeSpy).not.toHaveBeenCalled();
    ctrl.dispose();
  });

  it('meets < 0.50 ms per 128-frame stereo block budget via @arcward/perfkit measureBudget', async () => {
    const voice = new SystemSpaceVoice(48_000, 999);
    const left = new Float32Array(128);
    const right = new Float32Array(128);
    const active = mergeSystemSpaceAudioParams(emptySystemSpaceAudioParams(), {
      active: true,
      phase: 'returning',
      cabinPressurized: true,
      cabinLevel: 0.75,
      launchDrive: 0.6,
      launchSpeedFactor: 0.7,
      returnPlasma: 0.85,
      airDensity: 0.7,
      dockPan: 0.35,
    });
    voice.triggerEvent('gate-jump', 0.3, 0.9);

    const blocks = 64;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < blocks; i++) {
          voice.render(left, right, 128, active);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 20 },
    );

    const msPerBlock = m.normalisedMs / blocks;
    // Budget: < 0.50 ms/block (500 us; 10x Rule-9 CI ceiling = 5.0 ms/block)
    console.log(
      `[audio-system-space] render 128-frame stereo: ${(msPerBlock * 1000).toFixed(2)} us/block (raw ${((m.ms / blocks) * 1000).toFixed(2)} us, factor ${m.runnerFactor.toFixed(2)}, budget 500 us)`,
    );
    expect(msPerBlock).toBeLessThan(5.0);
  });

  it('guards non-finite/fractional frames, drops zero-intensity triggers, drains dormant triggers, and isolates plasma-entry SVF (#1634)', () => {
    const voice = new SystemSpaceVoice(48_000, 314);
    const left = new Float32Array(16).fill(7);
    const right = new Float32Array(16).fill(-7);
    const activeCabin = mergeSystemSpaceAudioParams(emptySystemSpaceAudioParams(), {
      active: true,
      phase: 'orbital',
      cabinPressurized: true,
      cabinLevel: 0.9,
      airDensity: 0,
      masterGain: 1,
    });

    // Non-finite, zero, and negative frames leave buffers untouched.
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -4]) {
      voice.render(left, right, bad, activeCabin);
      expect(left[0]).toBe(7);
      expect(right[0]).toBe(-7);
    }

    // Fractional frames render only Math.floor(frames) samples.
    voice.render(left, right, 5.9, activeCabin);
    for (let i = 0; i < 5; i++) {
      expect(Number.isFinite(left[i])).toBe(true);
      expect(left[i]).not.toBe(7);
      expect(right[i]).not.toBe(-7);
    }
    expect(left[5]).toBe(7);
    expect(right[5]).toBe(-7);

    // Zero-intensity trigger must not allocate or steal a voice slot.
    const beforeTotal = voice.totalEvents;
    voice.triggerEvent('gate-jump', 0.5, 0);
    voice.triggerEvent('rim-launch', -0.5, -1);
    expect(voice.totalEvents).toBe(beforeTotal);

    // Dormant voice drains queued one-shot events instead of replaying them on reactivation.
    const dormantVoice = new SystemSpaceVoice(48_000, 271);
    dormantVoice.triggerEvent('gate-jump', -0.9, 1);
    expect(dormantVoice.totalEvents).toBe(1);
    const blkL = new Float32Array(128).fill(3);
    const blkR = new Float32Array(128).fill(3);
    dormantVoice.render(blkL, blkR, 128, { active: false });
    expect(stereoStats(blkL, blkR).maxAbs).toBe(0);
    expect(dormantVoice.activeVoices).toBe(0);

    // Reactivating into silent vacuum must stay exact 0 (stale gate-jump was drained).
    dormantVoice.render(blkL, blkR, 128, {
      active: true,
      phase: 'orbital',
      cabinPressurized: false,
      airDensity: 0,
      masterGain: 1,
    });
    expect(stereoStats(blkL, blkR).maxAbs).toBe(0);

    // Simultaneous continuous return plasma + plasma-entry one-shot renders finite, panned audio.
    const plasmaVoice = new SystemSpaceVoice(48_000, 777);
    plasmaVoice.triggerEvent('plasma-entry', -0.95, 1);
    const pL = new Float32Array(128);
    const pR = new Float32Array(128);
    let sumPL = 0;
    let sumPR = 0;
    for (let b = 0; b < 16; b++) {
      plasmaVoice.render(pL, pR, 128, {
        active: true,
        phase: 'returning',
        cabinPressurized: true,
        cabinLevel: 0.4,
        returnPlasma: 0.9,
        airDensity: 0.85,
        dockPan: -0.95,
        masterGain: 1,
      });
      const st = stereoStats(pL, pR);
      expect(st.maxAbs).toBeLessThanOrEqual(0.95);
      sumPL += st.rmsL;
      sumPR += st.rmsR;
    }
    expect(sumPL).toBeGreaterThan(sumPR * 1.4);
  });

  it('fences stale async audioWorklet.addModule resolutions and rejections across active toggles (#1634)', async () => {
    const deferred: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
    const addModuleSpy = vi.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          deferred.push({ resolve, reject });
        }),
    );

    const createdNodes: Array<{
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
      port: {
        postMessage: ReturnType<typeof vi.fn>;
        close: ReturnType<typeof vi.fn>;
        onmessage: ((ev: MessageEvent) => void) | null;
      };
      onprocessorerror: (() => void) | null;
    }> = [];

    class FakeAudioWorkletNode {
      connect = vi.fn();
      disconnect = vi.fn();
      port = {
        postMessage: vi.fn(),
        close: vi.fn(),
        onmessage: null as ((ev: MessageEvent) => void) | null,
      };
      onprocessorerror: (() => void) | null = null;
      constructor() {
        createdNodes.push(this);
      }
    }

    const createdGains: Array<{
      gain: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> };
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }> = [];

    const fakeCtx = {
      state: 'running',
      sampleRate: 48_000,
      currentTime: 0,
      destination: {},
      audioWorklet: { addModule: addModuleSpy },
      createGain: vi.fn(() => {
        const g = {
          gain: { value: 0, setTargetAtTime: vi.fn() },
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
        createdGains.push(g);
        return g;
      }),
    } as unknown as BaseAudioContext;

    vi.stubGlobal('AudioWorkletNode', FakeAudioWorkletNode);
    try {
      const ctrl = createSystemSpaceAudioController(fakeCtx, { volume: 0.8, seed: 9 });
      const activePatch = {
        active: true,
        phase: 'launching' as const,
        cabinPressurized: true,
        cabinLevel: 0.8,
        launchDrive: 0.7,
      };

      // Generation 1 starts loading, then active flips false -> true -> false -> true.
      ctrl.update(activePatch, 100);
      ctrl.update({ active: false }, 200);
      ctrl.update(activePatch, 300);
      ctrl.update({ active: false }, 400);
      ctrl.update(activePatch, 500);
      expect(addModuleSpy).toHaveBeenCalledTimes(3);
      expect(deferred).toHaveLength(3);

      // Stale gen 1 resolves AND stale gen 2 rejects — neither may spawn a node or poison gen 3.
      deferred[0]?.resolve();
      deferred[1]?.reject(new Error('stale addModule failure'));
      await Promise.resolve();
      await Promise.resolve();
      expect(createdNodes).toHaveLength(0);

      // Live gen 3 resolves cleanly and connects strictly to the latest GainNode.
      deferred[2]?.resolve();
      await ctrl.ready;
      expect(createdNodes).toHaveLength(1);
      expect(createdNodes[0]?.connect).toHaveBeenCalledTimes(1);
      expect(createdNodes[0]?.connect).toHaveBeenCalledWith(createdGains[2]);

      ctrl.dispose();
      expect(createdNodes[0]?.disconnect).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('downmixes right===null hard-right events, guards prototype event kinds & backward cue clocks, falls back in setVolume(), and isolates throwing onCue (#2062)', async () => {
    const voice = new SystemSpaceVoice(48_000, 42, {
      active: true,
      phase: 'orbital',
      cabinPressurized: false,
      airDensity: 0,
      masterGain: 0.9,
      mono: false,
    });

    // Unknown / prototype event kind must be ignored without incrementing totalEvents.
    voice.triggerEvent('toString' as never, 0, 1);
    expect(voice.totalEvents).toBe(0);

    // Hard-right panned gate-jump event must remain audible on 1-channel mono output (right === null).
    voice.triggerEvent('gate-jump', 1, 1);
    expect(voice.totalEvents).toBe(1);
    const left = new Float32Array(128);
    let peak = 0;
    for (let b = 0; b < 40; b++) {
      voice.render(left, null, 128);
      for (let i = 0; i < 128; i++) {
        expect(Number.isFinite(left[i])).toBe(true);
        const a = Math.abs(left[i] ?? 0);
        if (a > peak) peak = a;
      }
    }
    expect(peak).toBeGreaterThan(0.02);

    // formatSystemSpaceEventCue guards prototype keys; evaluateSystemSpaceCues handles backward clock jump.
    const safeCue = formatSystemSpaceEventCue('toString' as never, 0, 0.8, 1000);
    expect(safeCue.kind).toBe('dock-seal');
    expect(safeCue.label).not.toContain('function');

    const tracker = createSystemSpaceCueTracker();
    const cues: SystemSpaceCueEvent[] = [];
    const activeCabin = {
      ...emptySystemSpaceAudioParams(),
      active: true,
      cabinPressurized: true,
      cabinLevel: 0.8,
    };
    const silentCabin = { ...activeCabin, cabinLevel: 0 };
    evaluateSystemSpaceCues(tracker, activeCabin, 10_000, cues);
    expect(cues).toHaveLength(1);
    evaluateSystemSpaceCues(tracker, silentCabin, 10_100, cues);
    // Clock rewinds below 10_000 -> cue must still fire instead of stalling until t >= 13_000.
    evaluateSystemSpaceCues(tracker, activeCabin, 500, cues);
    expect(cues).toHaveLength(1);

    // Controller: invalid triggerEvent kind does not wake worklet, throwing onCue is isolated, setVolume falls back to .value.
    const addModuleSpy = vi.fn(async () => {});
    const gainParam = {
      value: 0.75,
      setTargetAtTime: vi.fn(() => {
        throw new Error('no automation');
      }),
    };
    const fakeCtx = {
      state: 'running',
      sampleRate: 48_000,
      currentTime: Number.NaN,
      destination: {},
      audioWorklet: { addModule: addModuleSpy },
      createGain: vi.fn(() => ({
        gain: gainParam,
        connect: vi.fn(),
        disconnect: vi.fn(),
      })),
    } as unknown as BaseAudioContext;

    class FakeNode {
      connect = vi.fn();
      disconnect = vi.fn();
      port = { postMessage: vi.fn(), close: vi.fn(), onmessage: null };
      onprocessorerror = null;
    }
    vi.stubGlobal('AudioWorkletNode', FakeNode);
    try {
      const ctrl = createSystemSpaceAudioController(fakeCtx, {
        onCue() {
          throw new Error('ui caption crash');
        },
      });
      ctrl.update({ active: true, phase: 'orbital', cabinPressurized: false, airDensity: 0 }, 100);
      ctrl.triggerEvent('toString' as never, 0, 1, 200);
      expect(addModuleSpy).not.toHaveBeenCalled();

      // Valid event with throwing onCue still wakes the worklet cleanly.
      expect(() => ctrl.triggerEvent('gate-jump', 0.4, 0.9, 300)).not.toThrow();
      expect(addModuleSpy).toHaveBeenCalledTimes(1);
      await ctrl.ready;

      // setVolume() falls back to gain.value when setTargetAtTime throws / currentTime is NaN.
      ctrl.setVolume(0.33);
      expect(gainParam.value).toBeCloseTo(0.33, 6);
      ctrl.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('routes createSystemSpaceAudioController into a custom AudioDirector category bus when destination is supplied', async () => {
    const customBus = { label: 'soundscape-bus' } as unknown as AudioNode;
    const gainConnect = vi.fn();
    const fakeCtx = {
      state: 'running',
      sampleRate: 48_000,
      currentTime: 0,
      destination: { label: 'ctx-dest' },
      audioWorklet: { addModule: vi.fn(async () => {}) },
      createGain: vi.fn(() => ({
        gain: { value: 0.75, setTargetAtTime: vi.fn() },
        connect: gainConnect,
        disconnect: vi.fn(),
      })),
    } as unknown as BaseAudioContext;

    class FakeNode {
      connect = vi.fn();
      disconnect = vi.fn();
      port = { postMessage: vi.fn(), close: vi.fn(), onmessage: null };
      onprocessorerror = null;
    }
    vi.stubGlobal('AudioWorkletNode', FakeNode);
    try {
      const ctrl = createSystemSpaceAudioController(fakeCtx, { destination: customBus });
      ctrl.update({ active: true, phase: 'orbital', cabinPressurized: true, airDensity: 0 }, 50);
      ctrl.triggerEvent('gate-jump', 0, 0.9, 100);
      await ctrl.ready;
      expect(gainConnect).toHaveBeenCalledWith(customBus);
      expect(gainConnect).not.toHaveBeenCalledWith(fakeCtx.destination);
      ctrl.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('guards nullish opts, throwing createContext, non-Promise resume/close, malformed port replies, click-free cancelAndHoldAtTime & negative currentTime, and throwing obs', async () => {
    const { obs } = await import('@arcward/obs');
    let lastNode: {
      port: {
        onmessage: ((ev: unknown) => void) | null;
        postMessage: ReturnType<typeof vi.fn>;
        close: ReturnType<typeof vi.fn>;
      };
    } | null = null;
    class FakeNode {
      connect = vi.fn();
      disconnect = vi.fn();
      port = {
        postMessage: vi.fn(),
        close: vi.fn(),
        onmessage: null as ((ev: unknown) => void) | null,
      };
      onprocessorerror = null;
      constructor() {
        lastNode = this;
      }
    }
    vi.stubGlobal('AudioWorkletNode', FakeNode);
    try {
      // Throwing / non-function createContext must not crash unlock().
      const throwingCtrl = createSystemSpaceAudioController(undefined, {
        createContext: () => {
          throw new Error('blocked');
        },
      });
      expect(() => throwingCtrl.unlock()).not.toThrow();
      throwingCtrl.dispose();

      // Non-Promise resume()/close(), negative currentTime, cancelAndHoldAtTime, malformed port messages, throwing obs.
      const cancelAndHoldAtTime = vi.fn();
      const setTargetAtTime = vi.fn();
      const fakeCtx = {
        state: 'suspended',
        sampleRate: 48_000,
        currentTime: -7,
        destination: {},
        resume: vi.fn(() => undefined as unknown as Promise<void>),
        close: vi.fn(() => undefined as unknown as Promise<void>),
        audioWorklet: { addModule: vi.fn(async () => {}) },
        createGain: () => ({
          gain: { value: 0.75, cancelAndHoldAtTime, setTargetAtTime },
          connect: vi.fn(),
          disconnect: vi.fn(),
        }),
      } as unknown as BaseAudioContext;

      vi.spyOn(obs, 'event').mockImplementation(() => {
        throw new Error('obs event down');
      });
      vi.spyOn(obs, 'error').mockImplementation(() => {
        throw new Error('obs error down');
      });

      const ctrl = createSystemSpaceAudioController(undefined, { createContext: () => fakeCtx });
      ctrl.unlock();
      ctrl.update({ active: true, phase: 'orbital', cabinPressurized: true, cabinLevel: 0.8 }, 10);
      await ctrl.ready;

      ctrl.setVolume(0.5);
      expect(cancelAndHoldAtTime).toHaveBeenCalledWith(0);
      expect(setTargetAtTime).toHaveBeenCalledWith(0.5, 0, 0.04);

      expect(() => lastNode?.port.onmessage?.(null)).not.toThrow();
      expect(() => lastNode?.port.onmessage?.({ data: null })).not.toThrow();
      expect(() => lastNode?.port.onmessage?.({ data: { id: 'bad' } })).not.toThrow();
      expect(() => ctrl.dispose()).not.toThrow();

      // Nullish opts must never crash.
      const nullOptsCtrl = createSystemSpaceAudioController(fakeCtx, null);
      expect(() => nullOptsCtrl.dispose()).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });
});
