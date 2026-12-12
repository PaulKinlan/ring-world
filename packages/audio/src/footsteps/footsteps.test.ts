import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_FOOTSTEP_VOLUME, startFootstepAudio } from './start.ts';
import {
  advanceFootstepCadence,
  createFootstepCadence,
  emptyFootstepParams,
  FOOTSTEP_MATERIALS,
  FOOTSTEP_STRIDE_PAN,
  type FootstepMaterial,
  mergeFootstepParams,
  sanitizeFootstepParams,
} from './types.ts';
import { FootstepVoice } from './voice.ts';

const RATE = 48_000;
const BLOCK = 128;

function renderVoice(
  voice: FootstepVoice,
  blocks: number,
  params = emptyFootstepParams(),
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

describe('FootstepVoice & stride cadence (#1172)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sanitizes params and drives alternating L/R strides and landing impacts deterministically', () => {
    const out = emptyFootstepParams();
    sanitizeFootstepParams(
      { airDensity: Number.NaN, heightM: Number.POSITIVE_INFINITY, gain: 5, mono: true },
      out,
    );
    expect(out.airDensity).toBe(1);
    expect(out.heightM).toBe(0);
    expect(out.gain).toBe(2);
    expect(out.mono).toBe(true);
    mergeFootstepParams(out, { gain: 0.75 });
    expect(out.gain).toBe(0.75);

    const cadence = createFootstepCadence();
    const pans: number[] = [];
    for (let i = 0; i < 40; i++) {
      const ev = advanceFootstepCadence(cadence, {
        dtS: 0.1,
        horizontalSpeedMps: 4.5,
        heightM: 10,
        grounded: true,
        material: 'rock',
      });
      if (ev) {
        expect(ev.kind).toBe('step');
        expect(ev.material).toBe('rock');
        pans.push(ev.pan);
      }
    }
    expect(pans.length).toBeGreaterThanOrEqual(8);
    expect(pans[0]).toBe(-FOOTSTEP_STRIDE_PAN);
    expect(pans[1]).toBe(FOOTSTEP_STRIDE_PAN);
    expect(pans[2]).toBe(-FOOTSTEP_STRIDE_PAN);

    // Jump into air, then land rapidly -> centered heavy landing impact.
    expect(
      advanceFootstepCadence(cadence, {
        dtS: 0.1,
        horizontalSpeedMps: 3,
        heightM: 14,
        grounded: false,
        material: 'foundation',
      }),
    ).toBeNull();
    const land = advanceFootstepCadence(cadence, {
      dtS: 0.1,
      horizontalSpeedMps: 3,
      heightM: 13.1,
      grounded: true,
      material: 'foundation',
    });
    expect(land).not.toBeNull();
    expect(land?.kind).toBe('land');
    expect(land?.pan).toBe(0);
    expect(land?.material).toBe('foundation');
  });

  it('synthesizes finite bounded deterministic output across all 7 materials with distinct decay/timbre', () => {
    const tailRmsByMat = new Map<FootstepMaterial, number>();
    for (const mat of FOOTSTEP_MATERIALS) {
      const vA = new FootstepVoice(RATE, 0x4152_4357);
      const vB = new FootstepVoice(RATE, 0x4152_4357);
      vA.trigger(mat, 'step', 0.8, 0.4);
      vB.trigger(mat, 'step', 0.8, 0.4);
      const outA = renderVoice(vA, 80);
      const outB = renderVoice(vB, 80);

      let peak = 0;
      for (let i = 0; i < outA.left.length; i++) {
        const l = outA.left[i] ?? 0;
        const r = outA.right[i] ?? 0;
        expect(Number.isFinite(l) && Number.isFinite(r)).toBe(true);
        expect(l).toBe(outB.left[i]);
        expect(r).toBe(outB.right[i]);
        peak = Math.max(peak, Math.abs(l), Math.abs(r));
      }
      expect(peak).toBeGreaterThan(0.02);
      expect(peak).toBeLessThanOrEqual(0.85);
      // Right-panned step puts more RMS in right channel.
      expect(rms(outA.right)).toBeGreaterThan(rms(outA.left) * 1.4);
      // Measure late tail (45–160 ms) to verify ringing/splash materials outlast dry rock.
      tailRmsByMat.set(mat, rms(outA.right, Math.floor(RATE * 0.045), Math.floor(RATE * 0.16)));
    }

    // Builder metal & shallow water ring/splash significantly longer than dry rock tap.
    expect(tailRmsByMat.get('metal') ?? 0).toBeGreaterThan((tailRmsByMat.get('rock') ?? 0) * 3);
    expect(tailRmsByMat.get('water') ?? 0).toBeGreaterThan((tailRmsByMat.get('rock') ?? 0) * 3);

    // Landing impacts carry stronger peak/RMS than soft walking steps.
    const vStep = new FootstepVoice(RATE, 17);
    const vLand = new FootstepVoice(RATE, 17);
    vStep.trigger('foundation', 'step', 0.5, 0);
    vLand.trigger('foundation', 'land', 0.9, 0);
    const stepOut = renderVoice(vStep, 40);
    const landOut = renderVoice(vLand, 40);
    expect(rms(landOut.left)).toBeGreaterThan(rms(stepOut.left) * 1.6);
  });

  it('produces exact 0 silence in vacuum/muted, bit-identical mono collapse, and guards invalid inputs', () => {
    const monoVoice = new FootstepVoice(RATE, 91);
    monoVoice.trigger('sand', 'step', 0.85, 0.9);
    const monoOut = renderVoice(monoVoice, 60, { ...emptyFootstepParams(), mono: true });
    for (let i = 0; i < monoOut.left.length; i++) {
      expect(monoOut.left[i]).toBe(monoOut.right[i]);
    }
    expect(rms(monoOut.left)).toBeGreaterThan(0.01);

    const vacVoice = new FootstepVoice(RATE, 91, { airDensity: 0 });
    vacVoice.trigger('metal', 'land', 1, 0);
    const vacOut = renderVoice(vacVoice, 40, { ...emptyFootstepParams(), airDensity: 0 });
    expect(rms(vacOut.left)).toBe(0);
    expect(rms(vacOut.right)).toBe(0);

    const badVoice = new FootstepVoice(Number.NaN, 1);
    expect(badVoice.sampleRate).toBe(48_000);
    badVoice.trigger('grass', 'step', Number.NaN, Number.POSITIVE_INFINITY);
    const l = new Float32Array(BLOCK);
    const r = new Float32Array(BLOCK);
    badVoice.render(l, r, Number.NaN);
    badVoice.render(l, r, -4);
    badVoice.render(l, r, BLOCK);
    expect(Number.isFinite(l[0] ?? 0)).toBe(true);
  });

  it('meets < 0.10 ms 128-frame stereo quantum CPU budget with all 4 slots active', async () => {
    const voice = new FootstepVoice(RATE, 42);
    const left = new Float32Array(BLOCK);
    const right = new Float32Array(BLOCK);
    const params = emptyFootstepParams();
    const QUANTA = 200;

    const m = await measureBudget(
      () => {
        for (let i = 0; i < QUANTA; i++) {
          if (i % 25 === 0) {
            voice.trigger('sand', 'step', 0.7, -0.14);
            voice.trigger('water', 'step', 0.8, 0.14);
            voice.trigger('metal', 'land', 0.9, 0);
            voice.trigger('snow', 'step', 0.75, -0.14);
          }
          voice.render(left, right, BLOCK, params);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    const perQuantumNormMs = m.normalisedMs / QUANTA;
    console.info(
      `[footsteps bench] 128-frame 4-slot stereo raw=${(m.ms / QUANTA).toFixed(4)} ms normalised=${perQuantumNormMs.toFixed(4)} ms factor=${m.runnerFactor.toFixed(2)} (budget < 0.10 ms)`,
    );
    // Real budget: < 0.10 ms/quantum; CI guard 10x = 1.0 ms per AGENTS.md rule 9.
    expect(perQuantumNormMs).toBeLessThan(1.0);
  });

  it('tears down startFootstepAudio cleanly on processorerror, connect throw, and stop()', async () => {
    const original = globalThis.AudioWorkletNode;
    let shouldThrowConnect = false;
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
      connect = vi.fn(() => {
        if (shouldThrowConnect) throw new Error('connect failed');
      });
      disconnect = vi.fn();
      constructor() {
        created.push(this);
      }
    }
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = FakeNode;

    try {
      const output = {
        gain: { value: 0.55, setTargetAtTime: vi.fn() },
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

      const handle = startFootstepAudio(ctx, { volume: 0.7 });
      await handle.ready;
      handle.trigger('foundation', 'land', 0.9, 0.5);
      expect(created[0]?.port.postMessage).toHaveBeenCalledWith({
        type: 'trigger',
        material: 'foundation',
        kind: 'land',
        intensity: 0.9,
        pan: 0,
      });

      const pendingStats = handle.stats();
      created[0]?.onprocessorerror?.(new Event('processorerror'));
      await expect(pendingStats).rejects.toThrow('audio processor error');
      expect(output.disconnect).toHaveBeenCalledTimes(1);

      shouldThrowConnect = true;
      const out2 = {
        gain: { value: 0.55, setTargetAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      const ctx2 = { ...ctx, createGain: () => out2 } as unknown as BaseAudioContext;
      const h2 = startFootstepAudio(ctx2);
      await expect(h2.ready).rejects.toThrow('connect failed');
      expect(created[1]?.port.postMessage).toHaveBeenCalledWith({ type: 'stop' });
      expect(out2.disconnect).toHaveBeenCalledTimes(1);
    } finally {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    }
  });

  it('downmixes right=null mono outputs, silences mid-step vacuum, and guards cadence overflow/NaN height (#1676)', () => {
    // Hard-right step (pan = +1) with right === null must remain audible via mono collapse.
    const voice = new FootstepVoice(RATE, 321);
    voice.trigger('metal', 'step', 0.9, 1);
    const monoBuf = new Float32Array(BLOCK);
    let sumSq = 0;
    let totalSamples = 0;
    const base = emptyFootstepParams();
    for (let b = 0; b < 40; b++) {
      voice.render(monoBuf, null, BLOCK, base);
      for (let i = 0; i < BLOCK; i++) {
        const s = monoBuf[i] ?? 0;
        expect(Number.isFinite(s)).toBe(true);
        sumSq += s * s;
      }
      totalSamples += BLOCK;
    }
    expect(Math.sqrt(sumSq / totalSamples)).toBeGreaterThan(0.01);

    // Mid-step transition into vacuum immediately zeroes output and resets active voices.
    const vacVoice = new FootstepVoice(RATE, 654, { airDensity: 1 });
    vacVoice.trigger('metal', 'land', 1, 0);
    const l = new Float32Array(BLOCK);
    const r = new Float32Array(BLOCK);
    vacVoice.render(l, r, BLOCK, { airDensity: 1 });
    expect(rms(l)).toBeGreaterThan(0.01);
    expect(vacVoice.activeVoices).toBeGreaterThan(0);

    vacVoice.render(l, r, BLOCK, { airDensity: 0 });
    expect(rms(l)).toBe(0);
    expect(rms(r)).toBe(0);
    expect(vacVoice.activeVoices).toBe(0);

    // Extreme horizontalSpeedMps must never NaN-poison distanceAccumM.
    const cad = createFootstepCadence();
    const extremeStep = advanceFootstepCadence(cad, {
      dtS: 0.5,
      horizontalSpeedMps: 1e308,
      heightM: 10,
      grounded: true,
      material: 'rock',
    });
    expect(extremeStep?.kind).toBe('step');
    expect(Number.isFinite(cad.distanceAccumM)).toBe(true);
    let normalSteps = 0;
    for (let i = 0; i < 20; i++) {
      const ev = advanceFootstepCadence(cad, {
        dtS: 0.1,
        horizontalSpeedMps: 4.5,
        heightM: 10,
        grounded: true,
        material: 'rock',
      });
      if (ev?.kind === 'step') normalSteps++;
    }
    expect(normalSteps).toBeGreaterThanOrEqual(4);

    // Initial NaN height must not latch hasLastHeight = true or fire a bogus landing impact.
    const nanHeightCad = createFootstepCadence();
    advanceFootstepCadence(nanHeightCad, {
      dtS: 0.1,
      horizontalSpeedMps: 0,
      heightM: Number.NaN,
      grounded: false,
      material: 'grass',
    });
    expect(nanHeightCad.hasLastHeight).toBe(false);
    const firstValidLand = advanceFootstepCadence(nanHeightCad, {
      dtS: 0.1,
      horizontalSpeedMps: 0,
      heightM: -10,
      grounded: true,
      material: 'grass',
    });
    expect(firstValidLand).toBeNull();
    expect(nanHeightCad.hasLastHeight).toBe(true);
    expect(nanHeightCad.lastHeightM).toBe(-10);
  });

  it('coalesces pending params, bounds pending triggers, falls back setVolume(), and rejects detached stats() (#1676)', async () => {
    let resolveAddModule!: () => void;
    const addModule = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveAddModule = resolve;
        }),
    );
    let throwOnNextPost = false;
    const posted: unknown[] = [];

    class MockFootstepNode {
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

    vi.stubGlobal('AudioWorkletNode', MockFootstepNode);
    try {
      const output = {
        gain: {
          value: 0.55,
          setTargetAtTime: vi.fn(() => {
            throw new Error('setTargetAtTime unsupported');
          }),
        },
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

      const handle = startFootstepAudio(ctx, { forceCopyParams: true });
      handle.setVolume(1.25);
      expect(output.gain.value).toBe(1.25);

      for (let i = 0; i < 30; i++) handle.setParams({ gain: i / 30 });
      for (let i = 0; i < 24; i++) handle.trigger('rock', 'step', 0.2 + i * 0.02, 0);
      const pendingStats = handle.stats();

      resolveAddModule();
      await handle.ready;

      const paramMsgs = posted.filter((m) => (m as { type?: string }).type === 'params');
      const trigMsgs = posted.filter((m) => (m as { type?: string }).type === 'trigger');
      const statsMsgs = posted.filter((m) => (m as { type?: string }).type === 'stats');
      expect(paramMsgs).toHaveLength(1);
      expect(trigMsgs).toHaveLength(16);
      expect(statsMsgs).toHaveLength(1);

      throwOnNextPost = true;
      expect(() => handle.setParams({ gain: 0.5 })).not.toThrow();
      expect(() => handle.trigger('grass', 'step', 0.5, 0)).not.toThrow();
      await expect(handle.stats()).rejects.toThrow('stats postMessage failed');

      handle.stop();
      await expect(pendingStats).rejects.toThrow('audio stopped');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rejects queued stats on closed port during pre-boot flush without skipping connect (#2094)', async () => {
    let resolveAddModule!: () => void;
    const nodeRef: { current: { connect: ReturnType<typeof vi.fn> } | null } = { current: null };
    class ClosedFlushNode {
      port = {
        onmessage: null,
        postMessage: vi.fn(() => {
          throw new Error('port closed');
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
          gain: { value: 0.55, setTargetAtTime: vi.fn() },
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

      const handle = startFootstepAudio(ctx);
      const queuedStats = handle.stats();
      resolveAddModule();
      await handle.ready;
      await expect(queuedStats).rejects.toThrow('footstep audio port closed');
      expect(nodeRef.current?.connect).toHaveBeenCalledTimes(1);
      handle.stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('guards nullish opts, nullish port.onmessage data, click-free setVolume with negative time, and nullish cadence inputs', async () => {
    const nodeRef: {
      current: { port: { onmessage: ((ev: MessageEvent) => void) | null } } | null;
    } = { current: null };
    class SafeFootstepNode {
      port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: vi.fn(),
        close: vi.fn(),
      };
      onprocessorerror = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor() {
        nodeRef.current = this;
      }
    }
    vi.stubGlobal('AudioWorkletNode', SafeFootstepNode);
    try {
      const cancelAndHoldAtTime = vi.fn();
      const setTargetAtTime = vi.fn();
      const ctx = {
        sampleRate: RATE,
        currentTime: -3,
        destination: {},
        createGain: () => ({
          gain: { value: 0.55, cancelAndHoldAtTime, setTargetAtTime },
          connect: vi.fn(),
          disconnect: vi.fn(),
        }),
        audioWorklet: { addModule: () => Promise.resolve() },
      } as unknown as BaseAudioContext;

      const handle = startFootstepAudio(
        ctx,
        null as unknown as Parameters<typeof startFootstepAudio>[1],
      );
      await handle.ready;
      handle.setVolume(0.9);
      expect(cancelAndHoldAtTime).toHaveBeenCalledWith(0);
      expect(setTargetAtTime).toHaveBeenCalledWith(0.9, 0, 0.03);
      expect(() =>
        nodeRef.current?.port.onmessage?.({ data: null } as unknown as MessageEvent),
      ).not.toThrow();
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
      const protoOpts = Object.create({ volume: 1.7 });
      const hClosed = startFootstepAudio(closedCtx, protoOpts);
      expect(closedOutput.gain.value).toBe(DEFAULT_FOOTSTEP_VOLUME);
      await hClosed.ready;
      expect(addModuleClosed).not.toHaveBeenCalled();
      expect(closedOutput.disconnect).toHaveBeenCalledTimes(1);
      await expect(hClosed.stats()).rejects.toThrow('audio is not running');
    } finally {
      vi.unstubAllGlobals();
    }

    expect(
      advanceFootstepCadence(null as never, {
        dtS: 0.1,
        horizontalSpeedMps: 4,
        heightM: 0,
        grounded: true,
        material: 'grass',
      }),
    ).toBeNull();
    const cadence = createFootstepCadence();
    expect(advanceFootstepCadence(cadence, null as never)).toBeNull();
    (cadence as { nextFoot: number }).nextFoot = Number.NaN;
    const step = advanceFootstepCadence(cadence, {
      dtS: 0.5,
      horizontalSpeedMps: 5,
      heightM: 0,
      grounded: true,
      material: 'rock',
    });
    expect(step?.pan).toBe(-FOOTSTEP_STRIDE_PAN);
  });
});
