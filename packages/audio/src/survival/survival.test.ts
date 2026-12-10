import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startSurvivalAudio } from './start.ts';
import {
  BUDGET_SURVIVAL_AUDIO_BLOCK_MS,
  emptySurvivalAudioParams,
  formatSurvivalCue,
  mergeSurvivalAudioParams,
  sanitizeSurvivalAudioParams,
} from './types.ts';
import { SurvivalVoice } from './voice.ts';

function peakAbs(buf: Float32Array): number {
  let max = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i] ?? 0);
    if (a > max) max = a;
  }
  return max;
}

describe('@arcward/audio survival voice & handle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it('sanitizes/clamps parameters and formats WCAG directional cues cleanly', () => {
    const p = sanitizeSurvivalAudioParams({
      airDensity: Number.NaN,
      pressurized: true,
      shelterEnclosure: 2.5,
      warmth: -0.4,
      exertion: 1.5,
      oxygen: 0.3,
      mono: true,
    });
    expect(p.airDensity).toBe(1.2);
    expect(p.pressurized).toBe(true);
    expect(p.shelterEnclosure).toBe(1);
    expect(p.warmth).toBe(0);
    expect(p.exertion).toBe(1);
    expect(p.oxygen).toBe(0.3);
    expect(p.mono).toBe(true);

    mergeSurvivalAudioParams(p, { airDensity: 0, warmth: 0.9 });
    expect(p.airDensity).toBe(0);
    expect(p.warmth).toBe(0.9);

    expect(formatSurvivalCue('visor-seal', 0).text).toBe('Visor sealed');
    expect(formatSurvivalCue('hypothermia-chime', -0.8).text).toBe('Low temperature alert (left)');
    expect(formatSurvivalCue('pressurize', 0.7).direction).toBe('right');
  });

  it('enforces exact 0 unpressurized vacuum silence, preserves internal suit cues in vacuum, and collapses mono', () => {
    const voice = new SurvivalVoice(48_000, 1234);
    const L = new Float32Array(128);
    const R = new Float32Array(128);
    const vacParams = {
      ...emptySurvivalAudioParams(),
      airDensity: 0,
      pressurized: false,
      shelterEnclosure: 0.9,
      exertion: 0,
    };

    // Unpressurized vacuum external trigger must drain silently (exact 0).
    voice.trigger('depressurize', 0.6, 1);
    voice.render(L, R, 128, vacParams);
    expect(peakAbs(L)).toBe(0);
    expect(peakAbs(R)).toBe(0);

    // Pressurized suit in vacuum keeps bone-conducted visor cues & breathing audible while dropping external cues.
    const suitParams = { ...vacParams, pressurized: true, exertion: 0.85 };
    voice.trigger('visor-seal', 0, 1);
    voice.render(L, R, 128, suitParams);
    expect(peakAbs(L)).toBeGreaterThan(0.01);
    expect(peakAbs(R)).toBeGreaterThan(0.01);

    // Mono collapses L === R identically.
    const monoVoice = new SurvivalVoice(48_000, 5678);
    monoVoice.trigger('shelter-warmth', -0.9, 1, true);
    monoVoice.render(L, R, 128, {
      ...emptySurvivalAudioParams(),
      airDensity: 1.2,
      mono: true,
    });
    expect(peakAbs(L)).toBeGreaterThan(0.01);
    for (let i = 0; i < 128; i++) {
      expect(L[i]).toBe(R[i]);
    }

    // Overflow frame count clamps cleanly without throwing.
    monoVoice.render(L, R, 9999, emptySurvivalAudioParams());
  });

  it('stays dormant with 0 nodes when active=false and preserves targetVolume across smooth setActive toggles', () => {
    const addModule = vi.fn(async () => {});
    const setTargetAtTime = vi.fn();
    const createGain = vi.fn(() => ({
      gain: { value: 1, setTargetAtTime },
      connect: vi.fn(),
      disconnect: vi.fn(),
    }));
    const ctx = {
      sampleRate: 48_000,
      currentTime: 0,
      destination: {},
      createGain,
      audioWorklet: { addModule },
    } as unknown as BaseAudioContext;

    const handle = startSurvivalAudio(ctx, { active: false, volume: 0.72 });
    expect(handle.active).toBe(false);
    expect(handle.output).toBeNull();
    expect(createGain).not.toHaveBeenCalled();
    expect(addModule).not.toHaveBeenCalled();

    // Activate -> builds GainNode at configured volume 0.72 -> smooth mute -> smooth restore keeps 0.72!
    handle.setActive(true);
    expect(handle.active).toBe(true);
    expect(handle.output).not.toBeNull();
    expect(handle.output?.gain.value).toBeCloseTo(0.72, 5);
    handle.setActive(false);
    expect(setTargetAtTime).toHaveBeenLastCalledWith(0, 0, 0.02);
    handle.setActive(true);
    expect(setTargetAtTime).toHaveBeenLastCalledWith(0.72, 0, 0.02);
    handle.stop();
  });

  it('meets Rule-9 SurvivalVoice.render() 128-frame DSP budget via measureBudget', async () => {
    const voice = new SurvivalVoice(48_000, 999);
    const L = new Float32Array(128);
    const R = new Float32Array(128);
    const params = {
      ...emptySurvivalAudioParams(),
      airDensity: 1.2,
      pressurized: true,
      shelterEnclosure: 0.8,
      exertion: 0.75,
      warmth: 0.25,
    };
    voice.trigger('pressurize', 0.2, 0.9);
    voice.trigger('hypothermia-chime', -0.4, 0.8);

    const N = 200;
    const stats = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          voice.render(L, R, 128, params);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perBlockNormMs = stats.normalisedMs / N;
    console.info(
      `[audio-survival] block(128): norm=${perBlockNormMs.toFixed(4)} ms/block (factor ${stats.runnerFactor.toFixed(2)}, real budget ${BUDGET_SURVIVAL_AUDIO_BLOCK_MS} ms)`,
    );
    // Real budget: <= 0.25 ms; 10x CI ceiling per Rule 9.
    expect(perBlockNormMs).toBeLessThan(BUDGET_SURVIVAL_AUDIO_BLOCK_MS * 10);
  });

  it('syncs inactive setParams on setActive(true), guards prototype cue keys, coalesces pre-boot params, and isolates port/onCue throws (#2023)', async () => {
    // Prototype cue keys must not leak native function strings or allocate voice slots.
    const voice = new SurvivalVoice(48_000, 77);
    voice.trigger('toString' as never, 0, 1);
    expect(voice.totalTriggers).toBe(0);
    const safeCue = formatSurvivalCue('toString' as never, 0);
    expect(safeCue.kind).toBe('visor-seal');
    expect(safeCue.text).not.toContain('function');

    const g = globalThis as unknown as { AudioWorkletNode?: unknown };
    const origNode = g.AudioWorkletNode;
    const posted: unknown[] = [];
    let throwOnPost = false;
    g.AudioWorkletNode = class FakeWorkletNode {
      port = {
        onmessage: null as unknown,
        postMessage(msg: unknown) {
          if (throwOnPost) throw new Error('port closed');
          posted.push(msg);
        },
      };
      onprocessorerror = null;
      connect() {}
      disconnect() {}
    };

    let resolveAddModule!: () => void;
    const createGain = vi.fn(() => ({
      gain: { value: 1, setTargetAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    }));
    const ctx = {
      sampleRate: 48_000,
      currentTime: 0,
      destination: {},
      createGain,
      audioWorklet: {
        addModule: () =>
          new Promise<void>((r) => {
            resolveAddModule = r;
          }),
      },
    } as unknown as BaseAudioContext;

    try {
      const handle = startSurvivalAudio(ctx, {
        active: false,
        onCue() {
          throw new Error('caption boom');
        },
      });

      // Invalid/prototype cue kind must NOT wake dormant worklet.
      handle.triggerCue('toString' as never);
      expect(handle.active).toBe(false);
      expect(createGain).not.toHaveBeenCalled();

      // Activate, queue multiple pre-boot setParams (coalesced to 1), then resolve boot.
      handle.setActive(true);
      handle.setParams({ exertion: 0.25 });
      handle.setParams({ exertion: 0.9 });
      resolveAddModule();
      await handle.ready;

      const bootParams = posted.filter(
        (m): m is { type: string; params?: { exertion?: number } } =>
          typeof m === 'object' && m !== null && (m as { type?: string }).type === 'params',
      );
      expect(bootParams).toHaveLength(1);
      expect(bootParams[0]?.params?.exertion).toBeCloseTo(0.9, 6);

      // Update params while inactive, then re-activate -> node must receive synced params!
      posted.length = 0;
      handle.setActive(false);
      handle.setParams({ warmth: 0.15, pressurized: true });
      expect(posted).toHaveLength(0);
      handle.setActive(true);
      expect(posted).toHaveLength(1);
      expect(
        (posted[0] as { type?: string; params?: { warmth?: number; pressurized?: boolean } })
          .params,
      ).toMatchObject({ warmth: 0.15, pressurized: true });

      // Valid cue with throwing onCue callback does not throw.
      expect(() => handle.triggerCue('visor-seal', 0, 0.8)).not.toThrow();

      // Closed port rejects stats() cleanly instead of hanging forever.
      throwOnPost = true;
      await expect(handle.stats()).rejects.toThrow(/port closed/);
      handle.stop();
    } finally {
      g.AudioWorkletNode = origNode;
    }
  });

  it('routes startSurvivalAudio into a custom AudioDirector category bus when destination is supplied', async () => {
    const g = globalThis as { AudioWorkletNode?: unknown };
    const origNode = g.AudioWorkletNode;
    g.AudioWorkletNode = class {
      port = { postMessage: vi.fn(), close: vi.fn(), onmessage: null };
      onprocessorerror = null;
      connect = vi.fn();
      disconnect = vi.fn();
    };
    const gainConnect = vi.fn();
    const customBus = { label: 'ambience-bus' } as unknown as AudioNode;
    const ctx = {
      sampleRate: 48_000,
      currentTime: 0,
      destination: { label: 'ctx-dest' },
      createGain: vi.fn(() => ({
        gain: { value: 1, setTargetAtTime: vi.fn() },
        connect: gainConnect,
        disconnect: vi.fn(),
      })),
      audioWorklet: { addModule: vi.fn(async () => {}) },
    } as unknown as BaseAudioContext;

    try {
      const handle = startSurvivalAudio(ctx, { active: true, destination: customBus });
      await handle.ready;
      expect(gainConnect).toHaveBeenCalledWith(customBus);
      expect(gainConnect).not.toHaveBeenCalledWith(ctx.destination);
      handle.stop();
    } finally {
      g.AudioWorkletNode = origNode;
    }
  });

  it('guards nullish opts, closed contexts, malformed port replies, click-free cancelAndHoldAtTime & negative currentTime, and throwing obs', async () => {
    const { obs } = await import('@arcward/obs');
    const g = globalThis as { AudioWorkletNode?: unknown };
    const origNode = g.AudioWorkletNode;
    let lastNode: {
      port: {
        onmessage: ((ev: unknown) => void) | null;
        postMessage: ReturnType<typeof vi.fn>;
        close: ReturnType<typeof vi.fn>;
      };
    } | null = null;
    let nodesCreated = 0;
    g.AudioWorkletNode = class {
      port = {
        onmessage: null as ((ev: unknown) => void) | null,
        postMessage: vi.fn(),
        close: vi.fn(),
      };
      onprocessorerror = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor() {
        nodesCreated++;
        lastNode = this;
      }
    };

    try {
      // 1. Closed context short-circuits without allocating GainNode or AudioWorkletNode.
      const createGainClosed = vi.fn();
      const closedCtx = {
        state: 'closed',
        sampleRate: 48_000,
        currentTime: 0,
        destination: {},
        createGain: createGainClosed,
        audioWorklet: { addModule: vi.fn() },
      } as unknown as BaseAudioContext;
      const closedHandle = startSurvivalAudio(closedCtx, null);
      await closedHandle.ready;
      expect(createGainClosed).not.toHaveBeenCalled();
      expect(nodesCreated).toBe(0);
      expect(closedHandle.active).toBe(false);

      // 2. Active context with nullish opts, negative currentTime, cancelAndHoldAtTime,
      //    malformed port replies, and throwing obs callbacks stays completely crash-free.
      const cancelAndHoldAtTime = vi.fn();
      const setTargetAtTime = vi.fn();
      const ctx = {
        state: 'running',
        sampleRate: 48_000,
        currentTime: -6,
        destination: {},
        createGain: () => ({
          gain: { value: 0.55, cancelAndHoldAtTime, setTargetAtTime },
          connect: vi.fn(),
          disconnect: vi.fn(),
        }),
        audioWorklet: { addModule: vi.fn(async () => {}) },
      } as unknown as BaseAudioContext;

      vi.spyOn(obs, 'event').mockImplementation(() => {
        throw new Error('obs event down');
      });
      vi.spyOn(obs, 'error').mockImplementation(() => {
        throw new Error('obs error down');
      });

      const handle = startSurvivalAudio(ctx, null);
      await handle.ready;
      expect(nodesCreated).toBe(1);

      handle.setVolume(0.8);
      expect(cancelAndHoldAtTime).toHaveBeenCalledWith(0);
      expect(setTargetAtTime).toHaveBeenCalledWith(0.8, 0, 0.05);

      expect(() => lastNode?.port.onmessage?.(null)).not.toThrow();
      expect(() => lastNode?.port.onmessage?.({ data: null })).not.toThrow();
      expect(() => lastNode?.port.onmessage?.({ data: { id: 'bad' } })).not.toThrow();
      expect(() => handle.stop()).not.toThrow();
    } finally {
      g.AudioWorkletNode = origNode;
    }
  });
});
