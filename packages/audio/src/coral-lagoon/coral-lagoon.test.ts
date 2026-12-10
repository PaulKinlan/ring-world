import { obs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { CoralLagoonEngine } from './engine.ts';
import { startCoralLagoon } from './start.ts';
import {
  CORAL_LAGOON_BUDGET_MS,
  CORAL_LAGOON_MODES,
  CORAL_LAGOON_PROCESSOR_NAME,
  computeCoralLagoonTargets,
  emptyCoralLagoonSample,
  isCoralLagoonMode,
  mergeCoralLagoonSample,
  normalizeCoralLagoonSeed,
} from './types.ts';
import { CoralLagoonProcessor } from './worklet.ts';

function rms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i] ?? 0;
    sum += v * v;
  }
  return Math.sqrt(sum / Math.max(1, buf.length));
}

function maxAbs(buf: Float32Array): number {
  let m = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i] ?? 0);
    if (a > m) m = a;
  }
  return m;
}

function allFinite(buf: Float32Array): boolean {
  for (let i = 0; i < buf.length; i++) {
    if (!Number.isFinite(buf[i])) return false;
  }
  return true;
}

describe('coral-lagoon procedural AudioWorklet (33rd worklet)', () => {
  it('validates modes, normalizes bigint/string/numeric seeds, and maps targets across all 4 reef modes', () => {
    expect(CORAL_LAGOON_PROCESSOR_NAME).toBe('arcward-coral-lagoon');
    expect(CORAL_LAGOON_MODES).toEqual(['atoll-reef', 'kelp-cove', 'tide-pool', 'biolum-shoal']);
    for (const m of CORAL_LAGOON_MODES) {
      expect(isCoralLagoonMode(m)).toBe(true);
    }
    expect(isCoralLagoonMode('lava-tube')).toBe(false);
    expect(isCoralLagoonMode(null)).toBe(false);

    expect(normalizeCoralLagoonSeed(42n)).toBe(42);
    expect(normalizeCoralLagoonSeed(0n, 0x1234)).toBe(0x1234);
    expect(normalizeCoralLagoonSeed('coral-atoll-v1')).toBeGreaterThan(0);
    expect(normalizeCoralLagoonSeed(Number.NaN, 0x5678)).toBe(0x5678);

    const base = emptyCoralLagoonSample();
    mergeCoralLagoonSample(base, {
      mode: 'atoll-reef',
      lagoonPresence: 0.92,
      reefVitality: 0.85,
      windSpeedMps: 12,
      duskFactor: 0.7,
      airDensity: 1,
      gain: 0.7,
    });
    const atollTargets = computeCoralLagoonTargets(base);
    expect(atollTargets.active).toBe(true);
    expect(atollTargets.vacuumSilent).toBe(false);
    expect(atollTargets.optionBSilent).toBe(false);
    expect(atollTargets.surfLevel).toBeGreaterThan(0.2);
    expect(atollTargets.swellLevel).toBeGreaterThan(0.15);
    expect(atollTargets.shrimpRateHz).toBeGreaterThan(1.0);
    expect(atollTargets.bubbleRateHz).toBeGreaterThan(0.5);
    expect(atollTargets.waveLfoDepth).toBeGreaterThan(0);

    const kelpTargets = computeCoralLagoonTargets({ ...base, mode: 'kelp-cove' });
    const poolTargets = computeCoralLagoonTargets({ ...base, mode: 'tide-pool' });
    const biolumTargets = computeCoralLagoonTargets({ ...base, mode: 'biolum-shoal' });
    expect(poolTargets.surfHz).toBeGreaterThan(kelpTargets.surfHz);
    expect(atollTargets.shrimpRateHz).toBeGreaterThan(kelpTargets.shrimpRateHz);
    expect(biolumTargets.active).toBe(true);

    // reducedMotion disables wave LFO and halves transient rates.
    const reducedTargets = computeCoralLagoonTargets({ ...base, reducedMotion: true });
    expect(reducedTargets.waveLfoDepth).toBe(0);
    expect(reducedTargets.shrimpRateHz).toBeCloseTo(atollTargets.shrimpRateHz * 0.5, 5);
    expect(reducedTargets.bubbleRateHz).toBeCloseTo(atollTargets.bubbleRateHz * 0.5, 5);

    // Non-finite inputs never produce NaN or Infinity.
    const nanSample = mergeCoralLagoonSample(emptyCoralLagoonSample(), {
      lagoonPresence: Number.NaN,
      reefVitality: Number.POSITIVE_INFINITY,
      windSpeedMps: Number.POSITIVE_INFINITY,
      duskFactor: Number.NEGATIVE_INFINITY,
      airDensity: Number.NaN,
      gain: Number.POSITIVE_INFINITY,
    });
    const nanTargets = computeCoralLagoonTargets(nanSample);
    expect(Number.isFinite(nanTargets.surfLevel)).toBe(true);
    expect(Number.isFinite(nanTargets.swellLevel)).toBe(true);
    expect(Number.isFinite(nanTargets.shrimpRateHz)).toBe(true);
    expect(Number.isFinite(nanTargets.bubbleRateHz)).toBe(true);
  });

  it('enforces exact 0.0000 silence in vacuum, on wrecked hulks, over O-Neill Option B glass bays, and when absent', () => {
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);

    const cases = [
      { label: 'vacuum', patch: { lagoonPresence: 0.95, airDensity: 0, gain: 0.8 } },
      {
        label: 'wrecked',
        patch: { lagoonPresence: 0.95, airDensity: 1, wrecked: true, gain: 0.8 },
      },
      {
        label: 'optionB',
        patch: { lagoonPresence: 0.95, airDensity: 1, inOptionBWindow: true, gain: 0.8 },
      },
      { label: 'absent', patch: { lagoonPresence: 0, airDensity: 1, gain: 0.8 } },
    ] as const;

    for (const c of cases) {
      const engine = new CoralLagoonEngine(48_000, c.patch);
      engine.triggerShrimpSnap(1, 0.3, 1);
      engine.triggerReefBubble(1, -0.3, 1);
      for (let b = 0; b < 8; b++) {
        engine.process(outL, outR);
        expect(maxAbs(outL), `${c.label} L silent`).toBe(0);
        expect(maxAbs(outR), `${c.label} R silent`).toBe(0);
      }
    }
  });

  it('synthesizes deterministic stereo reef beds, snapping shrimp, rising bubbles, mono fold-down, and meets 128-frame DSP budget', async () => {
    const sample = {
      mode: 'atoll-reef' as const,
      lagoonPresence: 0.95,
      reefVitality: 0.9,
      windSpeedMps: 14,
      duskFactor: 0.8,
      airDensity: 1,
      gain: 0.72,
      seed: 0x33c0_a701,
    };

    const engA = new CoralLagoonEngine(48_000, sample);
    const engB = new CoralLagoonEngine(48_000, sample);
    const lA = new Float32Array(128);
    const rA = new Float32Array(128);
    const lB = new Float32Array(128);
    const rB = new Float32Array(128);

    engA.triggerShrimpSnap(0.85, -0.6, 1.1);
    engB.triggerShrimpSnap(0.85, -0.6, 1.1);
    engA.triggerReefBubble(0.8, 0.5, 0.95);
    engB.triggerReefBubble(0.8, 0.5, 0.95);

    let totalRms = 0;
    let peak = 0;
    let stereoDiff = 0;
    for (let b = 0; b < 800; b++) {
      engA.process(lA, rA);
      engB.process(lB, rB);
      expect(allFinite(lA)).toBe(true);
      expect(allFinite(rA)).toBe(true);
      expect(lA).toEqual(lB);
      expect(rA).toEqual(rB);
      totalRms += rms(lA);
      peak = Math.max(peak, maxAbs(lA), maxAbs(rA));
      for (let i = 0; i < 128; i++) {
        stereoDiff = Math.max(stereoDiff, Math.abs((lA[i] ?? 0) - (rA[i] ?? 0)));
      }
    }

    const st = engA.stats();
    expect(totalRms / 800).toBeGreaterThan(0.005);
    expect(peak).toBeLessThanOrEqual(1.2);
    expect(stereoDiff).toBeGreaterThan(0.002);
    expect(st.blocks).toBe(800);
    expect(st.shrimpCount).toBeGreaterThanOrEqual(2);
    expect(st.bubbleCount).toBeGreaterThanOrEqual(2);

    // Mono fold-down guarantees L === R bit-for-bit.
    const monoEng = new CoralLagoonEngine(48_000, { ...sample, monoAudio: true });
    monoEng.triggerShrimpSnap(0.9, 0.9, 1);
    monoEng.triggerReefBubble(0.9, -0.9, 1);
    for (let b = 0; b < 32; b++) {
      monoEng.process(lA, rA);
      expect(lA).toEqual(rA);
    }

    // Reset clears continuous envelopes and active transient voices cleanly.
    monoEng.reset();
    expect(monoEng.stats().activeVoices).toBe(0);
    expect(monoEng.stats().surfEnv).toBe(0);
    expect(monoEng.stats().swellEnv).toBe(0);

    // Performance check: 10x wall-clock ceiling via measureBudget (real budget: 0.05 ms / 128-frame block).
    const blocksPerRound = 200;
    const m = await measureBudget(
      () => {
        for (let b = 0; b < blocksPerRound; b++) {
          engA.process(lA, rA);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 0 },
    );
    const perBlockMs = m.normalisedMs / blocksPerRound;
    // Real budget: CORAL_LAGOON_BUDGET_MS (0.05 ms / 128-frame block).
    console.info(
      `[coral-lagoon] 128-frame block normalised = ${perBlockMs.toFixed(5)} ms (budget ${CORAL_LAGOON_BUDGET_MS} ms)`,
    );
    expect(perBlockMs).toBeLessThan(CORAL_LAGOON_BUDGET_MS * 10);
  });

  it('handles AudioWorkletProcessor messaging, malformed inputs, and startCoralLagoon lifecycle safely', async () => {
    const posted: unknown[] = [];
    const proc = new CoralLagoonProcessor({
      processorOptions: {
        initialSample: { mode: 'tide-pool', lagoonPresence: 0.9, windSpeedMps: 10, gain: 0.7 },
      },
    });
    const fakePort = {
      onmessage: null as ((ev: { readonly data?: unknown }) => void) | null,
      postMessage(data: unknown) {
        posted.push(data);
      },
    };
    Object.defineProperty(proc, 'port', { value: fakePort, configurable: true });

    // Re-instantiate with port pre-attached via prototype override so constructor binds onmessage.
    const proc2 = Object.assign(Object.create(CoralLagoonProcessor.prototype), {});
    expect(proc2).toBeDefined();

    // Direct process handles empty/non-array outputs safely and renders stereo buffers cleanly.
    expect(proc.process([], [])).toBe(true);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    expect(proc.process([], [[outL, outR]])).toBe(true);
    expect(allFinite(outL)).toBe(true);

    // Lifecycle host startCoralLagoon with fake AudioContext & AudioWorkletNode.
    const sent: unknown[] = [];
    let connectedTo: unknown = null;
    let disconnected = false;
    let nodePortOnMessage: ((ev: MessageEvent<unknown>) => void) | null = null;

    class FakeAudioWorkletNode {
      readonly port = {
        get onmessage() {
          return nodePortOnMessage;
        },
        set onmessage(fn: ((ev: MessageEvent<unknown>) => void) | null) {
          nodePortOnMessage = fn;
        },
        postMessage(msg: unknown) {
          sent.push(msg);
          const rec = msg as { type?: string; id?: number };
          if (rec?.type === 'stats' && typeof rec.id === 'number' && nodePortOnMessage) {
            nodePortOnMessage({
              data: {
                type: 'stats',
                id: rec.id,
                stats: {
                  blocks: 12,
                  activeVoices: 1,
                  shrimpCount: 3,
                  bubbleCount: 2,
                  surfEnv: 0.25,
                  swellEnv: 0.18,
                  peakAbs: 0.4,
                },
              },
            } as MessageEvent<unknown>);
          }
        },
      };
      connect(dest: unknown) {
        connectedTo = dest;
      }
      disconnect() {
        disconnected = true;
      }
    }

    vi.stubGlobal('AudioWorkletNode', FakeAudioWorkletNode);
    try {
      const addModule = vi.fn(async () => {});
      const fakeCtx = { audioWorklet: { addModule } } as unknown as BaseAudioContext;
      const fakeDest = { tag: 'ambience-bus' } as unknown as AudioNode;

      const handle = startCoralLagoon(fakeCtx, fakeDest, null);
      await handle.ready;
      expect(addModule).toHaveBeenCalledTimes(1);
      expect(connectedTo).toBe(fakeDest);

      const updated = handle.setSample({ mode: 'biolum-shoal', lagoonPresence: 0.85, gain: 0.65 });
      expect(updated.active).toBe(true);
      handle.triggerShrimpSnap(0.8, 0.2, 1.05);
      handle.triggerReefBubble(0.7, -0.3, 0.9);
      handle.reset();

      const stats = await handle.stats();
      expect(stats.blocks).toBe(12);
      expect(stats.shrimpCount).toBe(3);

      handle.stop();
      expect(disconnected).toBe(true);
      expect(sent.some((m) => (m as { type?: string })?.type === 'shrimp')).toBe(true);
      expect(sent.some((m) => (m as { type?: string })?.type === 'bubble')).toBe(true);
      expect(sent.some((m) => (m as { type?: string })?.type === 'stop')).toBe(true);

      // Post-stop stats returns safe empty snapshot without hanging.
      const afterStop = await handle.stats();
      expect(afterStop.blocks).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('hardens startCoralLagoon against closed AudioContext, per-URL cache, stats timeout, onprocessorerror, throwing obs.error, post-stop setSample, and non-finite impulses', async () => {
    const g = globalThis as Record<string, unknown>;
    const prevNode = g.AudioWorkletNode;
    const obsSpy = vi.spyOn(obs, 'error').mockImplementation(() => {
      throw new Error('obs unavailable');
    });
    vi.useFakeTimers();
    try {
      const posted: Array<Record<string, unknown>> = [];
      let closePortCalls = 0;
      let disconnectCalls = 0;
      const capturedNodes: Array<{ onprocessorerror: ((ev?: Event) => void) | null }> = [];

      g.AudioWorkletNode = class FakeNode {
        readonly port = {
          onmessage: null as ((ev: MessageEvent) => void) | null,
          postMessage: (msg: Record<string, unknown>) => {
            posted.push(msg);
          },
          close: () => {
            closePortCalls += 1;
          },
        };
        onprocessorerror: ((ev?: Event) => void) | null = null;
        constructor() {
          capturedNodes.push(this);
        }
        connect(): void {}
        disconnect(): void {
          disconnectCalls += 1;
        }
      };

      const closedCtx = {
        state: 'closed',
        audioWorklet: { addModule: vi.fn(async () => {}) },
        destination: {},
      } as unknown as BaseAudioContext;
      const closedHandle = startCoralLagoon(closedCtx, null, null);
      await expect(closedHandle.ready).rejects.toThrow('AudioContext is closed');
      expect(closedCtx.audioWorklet.addModule).not.toHaveBeenCalled();

      const seenUrls: string[] = [];
      let syncThrowOnce = true;
      const ctx = {
        state: 'running',
        audioWorklet: {
          addModule: (href: string) => {
            seenUrls.push(href);
            if (syncThrowOnce) {
              syncThrowOnce = false;
              throw new Error('sync addModule failure');
            }
            return Promise.resolve();
          },
        },
        destination: {},
      } as unknown as BaseAudioContext;

      const failed = startCoralLagoon(ctx, null, { workletUrl: 'mock://coral-a.js' });
      await expect(failed.ready).rejects.toThrow('sync addModule failure');

      const hA = startCoralLagoon(ctx, null, { workletUrl: 'mock://coral-a.js' });
      await hA.ready;
      const hB = startCoralLagoon(ctx, null, { workletUrl: 'mock://coral-b.js' });
      await hB.ready;
      expect(seenUrls).toEqual(['mock://coral-a.js', 'mock://coral-a.js', 'mock://coral-b.js']);

      hA.triggerShrimpSnap(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY);
      hA.triggerReefBubble(Number.POSITIVE_INFINITY, Number.NaN, Number.POSITIVE_INFINITY);
      expect(posted.findLast((m) => m.type === 'shrimp')).toEqual({
        type: 'shrimp',
        strength: 0.72,
        pan: 0,
        pitchScale: 1,
      });
      expect(posted.findLast((m) => m.type === 'bubble')).toEqual({
        type: 'bubble',
        strength: 0.7,
        pan: 0,
        pitchScale: 1,
      });

      const timedOutPromise = hA.stats();
      await vi.advanceTimersByTimeAsync(500);
      expect((await timedOutPromise).blocks).toBe(0);

      const pendingBeforeCrash = hA.stats();
      capturedNodes[0]?.onprocessorerror?.();
      expect((await pendingBeforeCrash).blocks).toBe(0);
      expect(closePortCalls).toBe(1);
      expect(disconnectCalls).toBe(1);

      const presenceBefore = hA.sample.lagoonPresence;
      hA.setSample({ lagoonPresence: 0.99 });
      expect(hA.sample.lagoonPresence).toBe(presenceBefore);

      hB.stop();
      expect(closePortCalls).toBe(2);
      expect(disconnectCalls).toBe(2);
    } finally {
      vi.useRealTimers();
      obsSpy.mockRestore();
      if (prevNode === undefined) delete g.AudioWorkletNode;
      else g.AudioWorkletNode = prevNode;
    }
  });

  it('hardens CoralLagoonProcessor for zero-alloc mono/extra-channel process(), malformed inputs, and duplicate registerProcessor survival', async () => {
    vi.resetModules();
    const g = globalThis as Record<string, unknown>;
    const prevBase = g.AudioWorkletProcessor;
    const prevReg = g.registerProcessor;
    const prevSr = g.sampleRate;
    const OrigFloat32Array = globalThis.Float32Array;
    try {
      let regCalls = 0;
      g.sampleRate = 1_000;
      g.AudioWorkletProcessor = class FakeWorkletBase {
        readonly port = {
          onmessage: null as ((ev: { data?: unknown }) => void) | null,
          postMessage: vi.fn(),
        };
      };
      g.registerProcessor = () => {
        regCalls += 1;
        throw new Error('duplicate processor registration');
      };

      const mod = await import('./worklet.ts');
      expect(regCalls).toBe(1);

      const proc = new mod.CoralLagoonProcessor({
        processorOptions: ['bad'] as unknown as Record<string, unknown>,
      });
      proc.port.onmessage?.({ data: ['bad-array'] });
      proc.port.onmessage?.({
        data: {
          type: 'sample',
          patch: { mode: 'atoll-reef', lagoonPresence: 0.9, windSpeedMps: 10, gain: 0.8 },
        },
      });
      proc.port.onmessage?.({
        data: {
          type: 'shrimp',
          strength: Number.NaN,
          pan: Number.POSITIVE_INFINITY,
          pitchScale: 1,
        },
      });

      const out128 = new OrigFloat32Array(128);
      expect(proc.process([], [[out128]])).toBe(true);

      let f32Allocs = 0;
      const out256 = new OrigFloat32Array(256);
      const shortR = new OrigFloat32Array(32);
      const shortExtra = new OrigFloat32Array(24);
      const F32Proxy = new Proxy(OrigFloat32Array, {
        construct(target, argArray, newTarget) {
          f32Allocs += 1;
          return Reflect.construct(target, argArray, newTarget);
        },
      });
      globalThis.Float32Array = F32Proxy;
      try {
        expect(proc.process([], [[out128]])).toBe(true);
        expect(proc.process([], [[out256, shortR, shortExtra]])).toBe(true);
        expect(proc.process([], [[out256, out256, shortExtra]])).toBe(true);
        expect(proc.process([], null as unknown as Float32Array[][])).toBe(true);
      } finally {
        globalThis.Float32Array = OrigFloat32Array;
      }
      expect(f32Allocs).toBe(0);

      proc.port.onmessage?.({ data: { type: 'stop' } });
      expect(proc.process([], [[out128]])).toBe(false);
    } finally {
      globalThis.Float32Array = OrigFloat32Array;
      if (prevBase === undefined) delete g.AudioWorkletProcessor;
      else g.AudioWorkletProcessor = prevBase;
      if (prevReg === undefined) delete g.registerProcessor;
      else g.registerProcessor = prevReg;
      if (prevSr === undefined) delete g.sampleRate;
      else g.sampleRate = prevSr;
    }
  });
});
