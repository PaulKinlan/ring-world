import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_WEATHER_VOLUME, startWeatherAudio } from './start.ts';
import {
  computeThunderPropagation,
  emptyWeatherParams,
  formatThunderCaption,
  MAX_THUNDER_DISTANCE_M,
  mergeWeatherParams,
  SPEED_OF_SOUND_MPS,
  sanitizeWeatherParams,
} from './types.ts';
import { WeatherVoice } from './voice.ts';

const RATE = 48_000;
const BLOCK = 128;

function renderBlocks(
  voice: WeatherVoice,
  blocks: number,
  params = emptyWeatherParams(),
): { left: Float32Array; right: Float32Array } {
  const total = blocks * BLOCK;
  const left = new Float32Array(total);
  const right = new Float32Array(total);
  const bl = new Float32Array(BLOCK);
  const br = new Float32Array(BLOCK);
  for (let b = 0; b < blocks; b++) {
    voice.render(bl, br, BLOCK, params);
    left.set(bl, b * BLOCK);
    right.set(br, b * BLOCK);
  }
  return { left, right };
}

function rms(buf: Float32Array, start = 0, end = buf.length): number {
  let sum = 0;
  const count = Math.max(1, end - start);
  for (let i = start; i < end; i++) {
    const v = buf[i] ?? 0;
    sum += v * v;
  }
  return Math.sqrt(sum / count);
}

/** Measures high-frequency energy ratio via first-difference RMS / total RMS. */
function highFreqRatio(buf: Float32Array, start = 0): number {
  let diffSum = 0;
  let totalSum = 0;
  for (let i = Math.max(1, start); i < buf.length; i++) {
    const v = buf[i] ?? 0;
    const prev = buf[i - 1] ?? 0;
    const d = v - prev;
    diffSum += d * d;
    totalSum += v * v;
  }
  return totalSum > 1e-12 ? Math.sqrt(diffSum / totalSum) : 0;
}

describe('WeatherVoice rainfall & speed-of-sound delayed thunder (#1189)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('computes speed-of-sound delay (~29.15 s at 10 km), distance air absorption, and directional captions', () => {
    const near = computeThunderPropagation(200, 1);
    const far10k = computeThunderPropagation(10_000, 1);
    const tooFar = computeThunderPropagation(MAX_THUNDER_DISTANCE_M + 1000, 1);
    const vac = computeThunderPropagation(200, 0);

    expect(far10k.delayS).toBeCloseTo(10_000 / SPEED_OF_SOUND_MPS, 4);
    expect(far10k.delayS).toBeGreaterThan(29);
    expect(far10k.delayS).toBeLessThan(30);
    expect(near.cutoffHz).toBeGreaterThan(far10k.cutoffHz * 6);
    expect(near.attenuation).toBeGreaterThan(far10k.attenuation * 3);
    expect(near.crackMix).toBeGreaterThan(0.7);
    expect(far10k.crackMix).toBeLessThan(0.01);
    expect(far10k.durationS).toBeGreaterThan(near.durationS);
    expect(tooFar.attenuation).toBe(0);
    expect(vac.attenuation).toBe(0);

    expect(formatThunderCaption(400, -0.75, 0.9)).toMatchObject({
      kind: 'thunder',
      label: 'Thunderclap',
      direction: 'left',
    });
    expect(formatThunderCaption(8_500, 0.6, 0.35)).toMatchObject({
      kind: 'thunder',
      label: 'Distant thunder rolling',
      direction: 'right',
    });

    const out = emptyWeatherParams();
    sanitizeWeatherParams({ rainIntensity: 3, shelter: -1, rainGain: Number.NaN }, out);
    expect(out.rainIntensity).toBe(1);
    expect(out.shelter).toBe(0);
    expect(out.rainGain).toBe(1);
    mergeWeatherParams(out, { thunderGain: 1.5 });
    expect(out.thunderGain).toBe(1.5);
  });

  it('delays thunder arrival by distanceM / 343 s and rolls off high frequencies with distance', () => {
    // Strike at 171.5 m -> exact 0.5 s acoustic arrival delay!
    const delayed = new WeatherVoice(RATE, 77);
    delayed.scheduleStrike(171.5, 0.85, 0.95);
    expect(delayed.pendingThunderCount).toBe(1);

    const out = renderBlocks(delayed, 450); // 1.2 s total
    const preArrivalEnd = Math.floor(RATE * 0.45);
    const postArrivalStart = Math.floor(RATE * 0.52);

    // Complete silence before speed-of-sound acoustic front reaches listener.
    expect(rms(out.left, 0, preArrivalEnd)).toBe(0);
    expect(rms(out.right, 0, preArrivalEnd)).toBe(0);

    // Audible right-panned thunderclap after 0.5 s delay.
    expect(delayed.totalThunderArrived).toBe(1);
    expect(rms(out.right, postArrivalStart)).toBeGreaterThan(0.03);
    expect(rms(out.right, postArrivalStart)).toBeGreaterThan(rms(out.left, postArrivalStart) * 2.5);

    // Compare near (120 m) vs distant (9000 m) air absorption spectral rolloff.
    const nearV = new WeatherVoice(RATE, 99);
    nearV.scheduleStrike(10, 0, 1);
    const nearOut = renderBlocks(nearV, 400);

    const farV = new WeatherVoice(RATE, 99);
    farV.scheduleStrike(8_500, 0, 1);
    // Advance past the 24.78 s propagation delay cleanly (zero allocation).
    const scratchL = new Float32Array(BLOCK);
    const scratchR = new Float32Array(BLOCK);
    const skipBlocks = Math.ceil(((8_500 / SPEED_OF_SOUND_MPS) * RATE) / BLOCK) + 2;
    const p = emptyWeatherParams();
    for (let b = 0; b < skipBlocks; b++) farV.render(scratchL, scratchR, BLOCK, p);
    const farOut = renderBlocks(farV, 400);

    expect(farV.totalThunderArrived).toBe(1);
    expect(rms(farOut.left)).toBeGreaterThan(0.004);
    expect(highFreqRatio(nearOut.left)).toBeGreaterThan(highFreqRatio(farOut.left) * 2.2);
  });

  it('synthesizes rain-droplet grains, muffles under shelter, collapses cleanly in mono, and silences in vacuum', () => {
    const openRain = { ...emptyWeatherParams(), rainIntensity: 0.75, shelter: 0 };
    const shelteredRain = { ...openRain, shelter: 0.9 };

    const vOpen = new WeatherVoice(RATE, 123, openRain);
    const vSheltered = new WeatherVoice(RATE, 123, shelteredRain);
    const outOpen = renderBlocks(vOpen, 400, openRain);
    const outSheltered = renderBlocks(vSheltered, 400, shelteredRain);
    const tail = Math.floor(outOpen.left.length * 0.4);

    expect(vOpen.totalDropsTriggered).toBeGreaterThan(3);
    expect(rms(outOpen.left, tail)).toBeGreaterThan(rms(outSheltered.left, tail) * 2);
    expect(highFreqRatio(outOpen.left, tail)).toBeGreaterThan(
      highFreqRatio(outSheltered.left, tail) * 1.3,
    );

    // Mono collapse is bit-identical across rain and panned thunder.
    const monoParams = { ...openRain, mono: true };
    const vMono = new WeatherVoice(RATE, 123, monoParams);
    vMono.scheduleStrike(20, 1, 0.9);
    const outMono = renderBlocks(vMono, 240, monoParams);
    for (let i = 0; i < outMono.left.length; i++) {
      expect(outMono.left[i]).toBe(outMono.right[i]);
    }
    expect(rms(outMono.left)).toBeGreaterThan(0.02);

    // Vacuum produces exact 0 silence.
    const vacParams = { ...openRain, airDensity: 0 };
    const vVac = new WeatherVoice(RATE, 123, vacParams);
    vVac.scheduleStrike(10, 0, 1);
    const outVac = renderBlocks(vVac, 200, vacParams);
    expect(rms(outVac.left)).toBe(0);
    expect(rms(outVac.right)).toBe(0);
  });

  it('meets < 0.15 ms 128-frame stereo quantum CPU budget with active rain, droplets, and rolling thunder', async () => {
    const params = { ...emptyWeatherParams(), rainIntensity: 0.9 };
    const voice = new WeatherVoice(RATE, 555, params);
    voice.scheduleStrike(5, -0.4, 1);
    voice.scheduleStrike(10, 0.6, 0.85);
    const left = new Float32Array(BLOCK);
    const right = new Float32Array(BLOCK);
    const QUANTA = 200;

    const m = await measureBudget(
      () => {
        for (let i = 0; i < QUANTA; i++) {
          if (i % 80 === 0) voice.scheduleStrike(5, 0.3, 0.9);
          voice.render(left, right, BLOCK, params);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    const perQuantumNormMs = m.normalisedMs / QUANTA;
    console.info(
      `[weather audio bench] 128-frame stereo rain+thunder raw=${(m.ms / QUANTA).toFixed(4)} ms normalised=${perQuantumNormMs.toFixed(4)} ms factor=${m.runnerFactor.toFixed(2)} (budget < 0.15 ms)`,
    );
    // Real budget: < 0.15 ms/quantum; CI guard 10x = 1.5 ms per AGENTS.md rule 9.
    expect(perQuantumNormMs).toBeLessThan(1.5);
  });

  it('emits onThunderArrive caption callbacks and tears down startWeatherAudio cleanly', async () => {
    const original = globalThis.AudioWorkletNode;
    const created: {
      port: {
        onmessage: ((ev: MessageEvent) => void) | null;
        postMessage: ReturnType<typeof vi.fn>;
        close: ReturnType<typeof vi.fn>;
      };
      onprocessorerror: ((ev: Event) => void) | null;
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }[] = [];

    class FakeNode {
      port = { onmessage: null, postMessage: vi.fn(), close: vi.fn() };
      onprocessorerror = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor() {
        created.push(this);
      }
    }
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = FakeNode;

    try {
      const output = {
        gain: { value: 0.6, setTargetAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      const ctx = {
        sampleRate: RATE,
        currentTime: 0,
        destination: {},
        createGain: () => output,
        audioWorklet: { addModule: vi.fn().mockResolvedValue(undefined) },
      } as unknown as BaseAudioContext;

      const arrived: unknown[] = [];
      const handle = startWeatherAudio(ctx, {
        onThunderArrive: (ev) => arrived.push(ev),
      });
      await handle.ready;
      handle.scheduleThunder(6_000, -0.7, 0.8);
      expect(created[0]?.port.postMessage).toHaveBeenCalledWith({
        type: 'strike',
        distanceM: 6_000,
        pan: -0.7,
        intensity: 0.8,
      });

      created[0]?.port.onmessage?.({
        data: { type: 'thunderArrive', distanceM: 6_000, pan: -0.7, intensity: 0.4 },
      } as MessageEvent);
      expect(arrived).toHaveLength(1);
      expect(arrived[0]).toMatchObject({
        kind: 'thunder',
        label: 'Distant thunder rolling',
        direction: 'left',
      });

      const pending = handle.stats();
      created[0]?.onprocessorerror?.(new Event('processorerror'));
      await expect(pending).rejects.toThrow('audio processor error');
      expect(output.disconnect).toHaveBeenCalledTimes(1);

      // connect() failure after node creation still sends `{ type: 'stop' }` via teardown(node !== null).
      const failConnect = vi.fn(() => {
        throw new Error('connect failed');
      });
      class FailConnectNode extends FakeNode {
        override connect = failConnect;
      }
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = FailConnectNode;
      const badHandle = startWeatherAudio(ctx);
      await expect(badHandle.ready).rejects.toThrow('connect failed');
      expect(created[1]?.port.postMessage).toHaveBeenCalledWith({ type: 'stop' });
    } finally {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    }
  });

  it('downmixes right=null mono outputs for hard-right thunder and resets SVFs cleanly across idle/vacuum pauses (#1656)', () => {
    // Hard-right thunderclap (pan = +1) with right === null must remain audible via mono collapse.
    const voice = new WeatherVoice(RATE, 321);
    voice.scheduleStrike(10, 1, 1);
    const monoBuf = new Float32Array(BLOCK);
    let sumSq = 0;
    let totalSamples = 0;
    const dry = emptyWeatherParams();
    for (let b = 0; b < 240; b++) {
      voice.render(monoBuf, null, BLOCK, dry);
      for (let i = 0; i < BLOCK; i++) {
        const s = monoBuf[i] ?? 0;
        expect(Number.isFinite(s)).toBe(true);
        sumSq += s * s;
      }
      totalSamples += BLOCK;
    }
    expect(Math.sqrt(sumSq / totalSamples)).toBeGreaterThan(0.02);

    // Rain fade-out to natural idle silence resets rain SVFs cleanly and recovers deterministically.
    const fadeVoice = new WeatherVoice(RATE, 654, { rainIntensity: 0.9 });
    const l = new Float32Array(BLOCK);
    const r = new Float32Array(BLOCK);
    for (let b = 0; b < 40; b++) fadeVoice.render(l, r, BLOCK, { rainIntensity: 0.9 });
    for (let b = 0; b < 700; b++) fadeVoice.render(l, r, BLOCK, { rainIntensity: 0 });
    fadeVoice.render(l, r, BLOCK, { rainIntensity: 0 });
    expect(rms(l)).toBe(0);
    expect(rms(r)).toBe(0);

    // Vacuum transition during active rain + thunder zeroes output and resets thunder/rain SVFs.
    fadeVoice.scheduleStrike(5, -0.5, 1);
    for (let b = 0; b < 40; b++) fadeVoice.render(l, r, BLOCK, { rainIntensity: 0.85 });
    expect(fadeVoice.activeThunderVoices).toBeGreaterThan(0);
    fadeVoice.render(l, r, BLOCK, { rainIntensity: 0.85, airDensity: 0 });
    expect(rms(l)).toBe(0);
    expect(rms(r)).toBe(0);
    expect(fadeVoice.activeThunderVoices).toBe(0);
    expect(fadeVoice.activeDrops).toBe(0);

    // Resuming rain after idle/vacuum reset stays finite and audible.
    let resumeSum = 0;
    for (let b = 0; b < 40; b++) {
      fadeVoice.render(l, r, BLOCK, { rainIntensity: 0.8, airDensity: 1 });
      resumeSum += rms(l);
    }
    expect(resumeSum).toBeGreaterThan(0.05);
  });

  it('coalesces pending params, bounds pending strikes while preserving stats, and rejects cleanly on detached port (#1656)', async () => {
    let resolveAddModule!: () => void;
    const addModule = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveAddModule = resolve;
        }),
    );
    let throwOnNextPost = false;
    const posted: unknown[] = [];

    class MockWeatherNode {
      port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: vi.fn((m: unknown) => {
          if (throwOnNextPost) throw new Error('port detached');
          posted.push(m);
        }),
        close: vi.fn(),
      };
      onprocessorerror: ((ev: Event) => void) | null = null;
      connect = vi.fn();
      disconnect = vi.fn();
    }

    vi.stubGlobal('AudioWorkletNode', MockWeatherNode);
    try {
      const output = {
        gain: { value: 0.6, setTargetAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      const ctx = {
        sampleRate: RATE,
        currentTime: 0,
        destination: {},
        createGain: () => output,
        audioWorklet: { addModule },
      } as unknown as BaseAudioContext;

      const handle = startWeatherAudio(ctx, { forceCopyParams: true });
      // Enqueue many params updates, 25 strikes, and a stats request while addModule is pending.
      for (let i = 0; i < 40; i++) handle.setParams({ rainIntensity: i / 40 });
      for (let i = 0; i < 25; i++) handle.scheduleThunder(100 + i * 10, 0, 0.8);
      const pendingStats = handle.stats();

      resolveAddModule();
      await handle.ready;

      const paramMsgs = posted.filter((m) => (m as { type?: string }).type === 'params');
      const strikeMsgs = posted.filter((m) => (m as { type?: string }).type === 'strike');
      const statsMsgs = posted.filter((m) => (m as { type?: string }).type === 'stats');
      expect(paramMsgs).toHaveLength(1);
      expect(strikeMsgs).toHaveLength(16);
      expect((strikeMsgs[0] as { distanceM: number }).distanceM).toBe(190);
      expect(statsMsgs).toHaveLength(1);

      // Detached port postMessage throws must reject stats() cleanly and not throw in setParams().
      throwOnNextPost = true;
      expect(() => handle.setParams({ rainIntensity: 0.2 })).not.toThrow();
      await expect(handle.stats()).rejects.toThrow('stats postMessage failed');

      handle.stop();
      await expect(pendingStats).rejects.toThrow('audio stopped');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rejects queued stats on closed port during pre-boot flush and isolates throwing onThunderArrive (#2094)', async () => {
    let resolveAddModule!: () => void;
    const nodeRef: {
      current: {
        port: { onmessage: ((ev: MessageEvent) => void) | null };
        connect: ReturnType<typeof vi.fn>;
      } | null;
    } = { current: null };
    class ClosedFlushNode {
      port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: vi.fn(() => {
          throw new Error('port closed during flush');
        }),
        close: vi.fn(),
      };
      onprocessorerror = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor() {
        nodeRef.current = this;
      }
    }
    vi.stubGlobal('AudioWorkletNode', ClosedFlushNode);
    try {
      const ctx = {
        sampleRate: RATE,
        currentTime: 0,
        destination: {},
        createGain: () => ({
          gain: {
            value: 0.6,
            setTargetAtTime: () => {
              throw new Error('immutable');
            },
          },
          connect: vi.fn(),
          disconnect: vi.fn(),
        }),
        audioWorklet: {
          addModule: () =>
            new Promise<void>((r) => {
              resolveAddModule = r;
            }),
        },
      } as unknown as BaseAudioContext;

      const handle = startWeatherAudio(ctx, {
        onThunderArrive() {
          throw new Error('caption crash');
        },
      });
      const queuedStats = handle.stats();
      resolveAddModule();
      await handle.ready;
      await expect(queuedStats).rejects.toThrow('weather audio port closed');
      expect(nodeRef.current?.connect).toHaveBeenCalledTimes(1);
      expect(() =>
        nodeRef.current?.port.onmessage?.({
          data: { type: 'thunderArrive', distanceM: 1200, pan: 0.3, intensity: 0.8 },
        } as MessageEvent),
      ).not.toThrow();
      expect(() => nodeRef.current?.port.onmessage?.({ data: null } as MessageEvent)).not.toThrow();
      handle.stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('uses click-free cancelAndHoldAtTime in setVolume, clamps negative currentTime, and accepts nullish options', async () => {
    const cancelAndHoldAtTime = vi.fn();
    const setTargetAtTime = vi.fn();
    class SimpleWeatherNode {
      port = { onmessage: null, postMessage: vi.fn(), close: vi.fn() };
      onprocessorerror = null;
      connect = vi.fn();
      disconnect = vi.fn();
    }
    vi.stubGlobal('AudioWorkletNode', SimpleWeatherNode);
    try {
      const ctx = {
        sampleRate: RATE,
        currentTime: -5,
        destination: {},
        createGain: () => ({
          gain: { value: 0.6, cancelAndHoldAtTime, setTargetAtTime },
          connect: vi.fn(),
          disconnect: vi.fn(),
        }),
        audioWorklet: { addModule: vi.fn(async () => {}) },
      } as unknown as BaseAudioContext;

      const handle = startWeatherAudio(ctx, null);
      await handle.ready;
      handle.setVolume(0.8);
      expect(cancelAndHoldAtTime).toHaveBeenCalledWith(0);
      expect(setTargetAtTime).toHaveBeenCalledWith(0.8, 0, 0.05);
      handle.stop();
      expect(setTargetAtTime).toHaveBeenCalledWith(0, 0, 0.005);

      const closedOutput = {
        gain: { value: 1, setTargetAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      const addModuleClosed = vi.fn(() => Promise.resolve());
      const closedCtx = {
        state: 'closed',
        sampleRate: RATE,
        currentTime: 0,
        destination: {},
        createGain: () => closedOutput,
        audioWorklet: { addModule: addModuleClosed },
      } as unknown as BaseAudioContext;
      const protoOpts = Object.create({ volume: 1.9 });
      const hClosed = startWeatherAudio(closedCtx, protoOpts);
      expect(closedOutput.gain.value).toBe(DEFAULT_WEATHER_VOLUME);
      await hClosed.ready;
      expect(addModuleClosed).not.toHaveBeenCalled();
      expect(closedOutput.disconnect).toHaveBeenCalledTimes(1);
      await expect(hClosed.stats()).rejects.toThrow('audio is not running');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
