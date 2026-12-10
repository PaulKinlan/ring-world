import { measureBudget } from '@arcward/perfkit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  AmbientMusicVoice,
  createAmbientMusicController,
  emptyAmbientMusicParams,
  formatMusicCaption,
  isMusicBloomKind,
  MUSIC_BLOOM_KINDS,
  MUSIC_PROCESSOR_NAME,
  type MusicCaptionEvent,
  musicProfileFromRing,
  renderMusicBloomToBuffers,
  sanitizeAmbientMusicParams,
  sanitizeMusicProfile,
} from './public.ts';

function rms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i] as number;
    sum += v * v;
  }
  return Math.sqrt(sum / Math.max(1, buf.length));
}

function maxAbs(buf: Float32Array): number {
  let peak = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i] as number);
    if (a > peak) peak = a;
  }
  return peak;
}

describe('packages/audio/src/music — Ring-seeded generative ambient music (A1b)', () => {
  it('derives deterministic, distinct musical DNA across star classes, ring scales, and seeds', () => {
    const redSmall = musicProfileFromRing({ seed: 101n, starClass: 'red', radiusM: 6e6, age: 0.8 });
    const redSmall2 = musicProfileFromRing({
      seed: 101n,
      starClass: 'red',
      radiusM: 6e6,
      age: 0.8,
    });
    const whiteGreat = musicProfileFromRing({
      seed: 101n,
      starClass: 'white',
      radiusM: 1.5e11,
      age: 0.2,
    });
    const binaryRing = musicProfileFromRing({ seed: 202n, starClass: 'binary', radiusM: 3e9 });

    expect(redSmall).toEqual(redSmall2);
    expect(redSmall.modeName).toBe('dorian');
    expect(whiteGreat.modeName).toBe('open-fifth');
    expect(binaryRing.modeName).toBe('lydian');
    expect(whiteGreat.dissolveTailS).toBeGreaterThan(redSmall.dissolveTailS + 2.5);
    expect(redSmall.driftCents).toBeGreaterThan(whiteGreat.driftCents);
    expect(binaryRing.shimmerDepth).toBeGreaterThan(redSmall.shimmerDepth);

    // Nullish/corrupt profile inputs sanitize cleanly to finite defaults.
    const fallback = musicProfileFromRing(null);
    expect(Number.isFinite(fallback.rootHz)).toBe(true);
    const sanitized = sanitizeMusicProfile({
      rootHz: Number.NaN,
      dissolveTailS: Number.POSITIVE_INFINITY,
      brightnessHz: -999,
      motifDegrees: [Number.NaN, 999, -5, 1] as unknown as [number, number, number, number],
    });
    expect(sanitized.rootHz).toBeGreaterThanOrEqual(105);
    expect(sanitized.dissolveTailS).toBeLessThanOrEqual(12);
    expect(sanitized.brightnessHz).toBeGreaterThanOrEqual(850);
    for (const deg of sanitized.motifDegrees) {
      expect(deg).toBeGreaterThanOrEqual(0);
      expect(deg).toBeLessThan(sanitized.intervals.length);
    }
  });

  it('stays silent when idle, blooms smoothly on earned moments, and dissolves cleanly back to silence', () => {
    const profile = musicProfileFromRing({
      seed: 0x1234_5678,
      starClass: 'yellow',
      radiusM: 6.4e6,
    });
    const voice = new AmbientMusicVoice(48_000, profile);
    expect(voice.isActive).toBe(false);

    const idleL = new Float32Array(256);
    const idleR = new Float32Array(256);
    voice.render(idleL, idleR);
    expect(maxAbs(idleL)).toBe(0);
    expect(maxAbs(idleR)).toBe(0);

    // Trigger earned bloom -> rises smoothly from 0 (no initial click) and produces audible harmony.
    voice.triggerBloom('dawn', { intensity: 0.85 });
    expect(voice.isActive).toBe(true);

    const attackL = new Float32Array(128);
    const attackR = new Float32Array(128);
    voice.render(attackL, attackR);
    expect(Math.abs(attackL[0] as number)).toBeLessThan(0.01);

    // Render 18 seconds in 128-frame blocks: mid-bloom audible, tail dissolves back to silence.
    let midRms = 0;
    let tailRms = 0;
    const blockL = new Float32Array(128);
    const blockR = new Float32Array(128);
    const totalBlocks = Math.ceil((18 * 48_000) / 128);
    let allFinite = true;
    let maxPeak = 0;
    let maxStepDelta = 0;
    let prevL = attackL[127] as number;
    for (let b = 0; b < totalBlocks; b++) {
      voice.render(blockL, blockR);
      for (let i = 0; i < 128; i++) {
        const l = blockL[i] as number;
        const r = blockR[i] as number;
        if (!Number.isFinite(l) || !Number.isFinite(r)) allFinite = false;
        const al = Math.abs(l);
        const ar = Math.abs(r);
        if (al > maxPeak) maxPeak = al;
        if (ar > maxPeak) maxPeak = ar;
        const d = Math.abs(l - prevL);
        if (d > maxStepDelta) maxStepDelta = d;
        prevL = l;
      }
      if (b === 900) midRms = rms(blockL); // ~2.4 s (bloom peak)
      if (b === totalBlocks - 1) tailRms = rms(blockL); // ~18 s (dissolved)
    }

    expect(allFinite).toBe(true);
    expect(maxPeak).toBeLessThanOrEqual(0.55);
    expect(midRms).toBeGreaterThan(0.02);
    expect(tailRms).toBeLessThan(0.002);
    expect(maxStepDelta).toBeLessThan(0.08);
    expect(voice.isActive).toBe(false);
  });

  it('produces bit-identical stereo buffers for the same ring and honors wind ducking, mono, and captions', () => {
    const profile = musicProfileFromRing({ seed: 777, starClass: 'orange', radiusM: 3e9 });
    const a = renderMusicBloomToBuffers(profile, 'arch-rise', 48_000, 2.5);
    const b = renderMusicBloomToBuffers(profile, 'arch-rise', 48_000, 2.5);
    expect(a.left).toEqual(b.left);
    expect(a.right).toEqual(b.right);

    // High wind / sidechain duck smoothly dissolves music level.
    const calm = renderMusicBloomToBuffers(profile, 'overlook', 48_000, 2.5, {
      windIntensity: 0,
      duck: 0,
    });
    const windy = renderMusicBloomToBuffers(profile, 'overlook', 48_000, 2.5, {
      windIntensity: 1,
      duck: 0.8,
    });
    expect(rms(windy.left)).toBeLessThan(rms(calm.left) * 0.35);

    // Mono fold-down guarantees bit-identical L/R channels.
    const monoBuf = renderMusicBloomToBuffers(profile, 'eclipse', 48_000, 1.5, { mono: true });
    expect(monoBuf.left).toEqual(monoBuf.right);

    // High gain (gain: 2.0) crosses the soft-limiter knee smoothly with zero discontinuities.
    const loud = renderMusicBloomToBuffers(profile, 'arch-rise', 48_000, 3.0, {
      gain: 2.0,
      windIntensity: 0,
    });
    let loudPeak = 0;
    let loudMaxDelta = 0;
    for (let i = 1; i < loud.left.length; i++) {
      const cur = loud.left[i] as number;
      const prev = loud.left[i - 1] as number;
      const a = Math.abs(cur);
      if (a > loudPeak) loudPeak = a;
      const d = Math.abs(cur - prev);
      if (d > loudMaxDelta) loudMaxDelta = d;
    }
    expect(loudPeak).toBeGreaterThan(0.36);
    expect(loudPeak).toBeLessThanOrEqual(0.52);
    expect(loudMaxDelta).toBeLessThan(0.05);

    // Every bloom kind has a valid guard and WCAG caption.
    for (const kind of MUSIC_BLOOM_KINDS) {
      expect(isMusicBloomKind(kind)).toBe(true);
      const cap = formatMusicCaption(kind);
      expect(cap.category).toBe('music');
      expect(cap.label.length).toBeGreaterThan(5);
    }
    expect(isMusicBloomKind('not-a-bloom')).toBe(false);
  });

  it('survives adversarial NaN/Infinity/nullish params and mismatched buffers cleanly', () => {
    const params = sanitizeAmbientMusicParams(
      {
        gain: Number.NaN,
        daylight: Number.POSITIVE_INFINITY,
        eclipse: Number.NEGATIVE_INFINITY,
        windIntensity: -5,
        enclosure: 99,
        duck: Number.NaN,
        mono: 'yes' as unknown as boolean,
      },
      emptyAmbientMusicParams(),
    );
    expect(params).toEqual({
      ...emptyAmbientMusicParams(),
      windIntensity: 0,
      enclosure: 1,
    });

    const voice = new AmbientMusicVoice(Number.NaN, null);
    expect(voice.sampleRate).toBe(48_000);
    voice.setParams(null);
    voice.triggerBloom('dawn', { intensity: Number.NaN, pan: Number.POSITIVE_INFINITY });
    expect(() =>
      voice.render(null as unknown as Float32Array, new Float32Array(128)),
    ).not.toThrow();
    const l = new Float32Array(64);
    const r = new Float32Array(128);
    voice.render(l, r);
    for (let i = 0; i < l.length; i++) {
      expect(Number.isFinite(l[i])).toBe(true);
      expect(Number.isFinite(r[i])).toBe(true);
    }
  });

  it('meets Rule-9 10x CPU budget for 128-frame active bloom synthesis via measureBudget', async () => {
    const profile = musicProfileFromRing({ seed: 42, starClass: 'binary', radiusM: 1.5e11 });
    const voice = new AmbientMusicVoice(48_000, profile);
    voice.triggerBloom('arch-rise', { intensity: 1 });
    const l = new Float32Array(128);
    const r = new Float32Array(128);

    // Real audio-thread budget <= 0.25 ms per 128-frame block (2.67 ms at 48 kHz); Rule 9 10x = 2.5 ms.
    const BLOCKS_PER_ROUND = 200;
    const measured = await measureBudget(
      () => {
        for (let b = 0; b < BLOCKS_PER_ROUND; b++) {
          if (!voice.isActive) voice.triggerBloom('arch-rise', { intensity: 1 });
          voice.render(l, r);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const perBlockNormMs = measured.normalisedMs / BLOCKS_PER_ROUND;
    const perBlockRawMs = measured.ms / BLOCKS_PER_ROUND;
    console.log(
      `[audio-music] AmbientMusicVoice 128-frame block: ${perBlockNormMs.toFixed(5)} ms (raw=${perBlockRawMs.toFixed(5)} ms, factor=${measured.runnerFactor.toFixed(2)}, budget<=0.25 ms)`,
    );
    expect(perBlockNormMs).toBeLessThan(2.5);
  });

  it('manages controller unlock, cooldown, captions, and safe context ownership on stop()', async () => {
    let now = 10_000;
    const captions: MusicCaptionEvent[] = [];
    const closeSpy = vi.fn(() => Promise.resolve());
    const resumeSpy = vi.fn(() => Promise.resolve());
    const startSpy = vi.fn();
    const stopSpy = vi.fn();

    const makeFakeCtx = () =>
      ({
        sampleRate: 48_000,
        state: 'suspended',
        destination: {},
        resume: resumeSpy,
        close: closeSpy,
        createGain: () => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }),
        createBuffer: (_ch: number, len: number) => ({
          getChannelData: () => new Float32Array(len),
        }),
        createBufferSource: () => ({
          buffer: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: startSpy,
          stop: stopSpy,
          onended: null,
        }),
      }) as unknown as AudioContext;

    // 1. Caller-supplied context: controller must NEVER close caller's AudioContext on stop().
    const callerCtx = makeFakeCtx();
    const ctrl = createAmbientMusicController(callerCtx, {
      ring: { seed: 9, starClass: 'red' },
      bloomCooldownMs: 5_000,
      nowMs: () => now,
      onCaption: (ev) => captions.push(ev),
    });
    ctrl.unlock();
    expect(ctrl.unlocked).toBe(true);
    expect(ctrl.triggerBloom('dawn')).toBe(true);
    expect(ctrl.triggerBloom('overlook')).toBe(false); // Cooldown active.
    now += 5_500;
    expect(ctrl.triggerBloom('overlook')).toBe(true);
    expect(captions.map((c) => c.kind)).toEqual(['dawn', 'overlook']);
    expect(startSpy).toHaveBeenCalledTimes(2);

    const st = await ctrl.stats();
    expect(st.active).toBe(true);
    ctrl.stop();
    ctrl.stop(); // Double-stop idempotent.
    expect(closeSpy).not.toHaveBeenCalled();
    expect(stopSpy).toHaveBeenCalledTimes(2);
    expect(ctrl.triggerBloom('arch-rise')).toBe(false);

    // 2. Internally created context: strictly closed on stop().
    const ownedClose = vi.fn(() => Promise.resolve());
    const ownedCtrl = createAmbientMusicController(null, {
      createContext: () => ({ ...makeFakeCtx(), close: ownedClose }) as unknown as AudioContext,
      bloomCooldownMs: 0,
    });
    ownedCtrl.unlock();
    ownedCtrl.stop();
    expect(ownedClose).toHaveBeenCalledTimes(1);

    // 3. When audioWorklet.addModule rejects, controller latches workletFailed and falls back cleanly.
    const origAWN = (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode;
    (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = class FakeAWN {};
    try {
      const fbStartSpy = vi.fn();
      const addModuleSpy = vi.fn(() => Promise.reject(new Error('CSP blocked worklet')));
      const failCtx = {
        ...makeFakeCtx(),
        state: 'running',
        audioWorklet: { addModule: addModuleSpy },
        createBufferSource: () => ({
          buffer: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: fbStartSpy,
          stop: vi.fn(),
          onended: null,
        }),
      } as unknown as AudioContext;
      const fbCtrl = createAmbientMusicController(failCtx, { bloomCooldownMs: 0 });
      fbCtrl.unlock();
      expect(fbCtrl.triggerBloom('dawn')).toBe(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(addModuleSpy).toHaveBeenCalledTimes(1);
      expect(fbStartSpy).toHaveBeenCalledTimes(1);

      // Subsequent blooms bypass addModule and play directly via AudioBuffer fallback.
      expect(fbCtrl.triggerBloom('overlook')).toBe(true);
      expect(addModuleSpy).toHaveBeenCalledTimes(1);
      expect(fbStartSpy).toHaveBeenCalledTimes(2);
      fbCtrl.stop();
    } finally {
      if (origAWN === undefined) {
        delete (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode;
      } else {
        (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = origAWN;
      }
    }
  });
});

describe('arcward-music AudioWorkletProcessor guards', () => {
  const g = globalThis as unknown as {
    sampleRate?: number;
    AudioWorkletProcessor?: unknown;
    registerProcessor?: unknown;
  };
  const origSr = g.sampleRate;
  const origBase = g.AudioWorkletProcessor;
  const origReg = g.registerProcessor;
  let ProcCtor:
    | (new (
        opts?: AudioWorkletNodeOptions,
      ) => {
        port: {
          onmessage: ((ev: MessageEvent) => void) | null;
          postMessage: ReturnType<typeof vi.fn>;
        };
        process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
      })
    | undefined;

  beforeAll(async () => {
    g.sampleRate = 48_000;
    g.AudioWorkletProcessor = class FakeAudioWorkletProcessor {
      readonly port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: vi.fn(),
      };
    };
    g.registerProcessor = (name: string, ctor: typeof ProcCtor) => {
      if (name === MUSIC_PROCESSOR_NAME) ProcCtor = ctor;
    };
    await import('./worklet.ts');
  });

  afterAll(() => {
    if (origSr === undefined) delete g.sampleRate;
    else g.sampleRate = origSr;
    if (origBase === undefined) delete g.AudioWorkletProcessor;
    else g.AudioWorkletProcessor = origBase;
    if (origReg === undefined) delete g.registerProcessor;
    else g.registerProcessor = origReg;
  });

  it('registers arcward-music and handles nullish options, blooms, closed-port stats, and stop', () => {
    expect(ProcCtor).toBeDefined();
    const proc = new (ProcCtor as NonNullable<typeof ProcCtor>)(undefined);
    expect(() => proc.port.onmessage?.(null as unknown as MessageEvent)).not.toThrow();
    expect(() => proc.port.onmessage?.({ data: 'bad' } as MessageEvent)).not.toThrow();

    proc.port.onmessage?.({
      data: { type: 'bloom', kind: 'dawn', opts: { intensity: 0.9 } },
    } as MessageEvent);

    const ch0 = new Float32Array(128);
    const ch1 = new Float32Array(128);
    const ch2 = new Float32Array(128);
    expect(proc.process([], [[ch0, ch1, ch2]])).toBe(true);
    expect(ch2).toEqual(ch0);

    proc.port.postMessage.mockImplementationOnce(() => {
      throw new Error('port closed');
    });
    expect(() =>
      proc.port.onmessage?.({ data: { type: 'stats', id: 1 } } as MessageEvent),
    ).not.toThrow();

    proc.port.onmessage?.({ data: { type: 'stop' } } as MessageEvent);
    expect(proc.process([], [[ch0, ch1]])).toBe(false);

    // Non-object processorOptions and non-array outputs must never throw.
    const procBadOpts = new (ProcCtor as NonNullable<typeof ProcCtor>)({
      processorOptions: 'bad-opts' as unknown as Record<string, unknown>,
    });
    expect(procBadOpts.process([], null as unknown as Float32Array[][])).toBe(true);

    // Extreme sampleRate clamping prevents multi-GB offline bloom OOM allocations.
    const extreme = renderMusicBloomToBuffers(null, 'dawn', 1e9, 0.1);
    expect(extreme.sampleRate).toBe(192_000);
    expect(extreme.left.length).toBe(Math.round(192_000 * 0.1));
    const lowRate = renderMusicBloomToBuffers(null, 'dawn', 500, 0.1);
    expect(lowRate.sampleRate).toBe(8_000);
    expect(lowRate.left.length).toBe(Math.round(8_000 * 0.1));
  });
});
