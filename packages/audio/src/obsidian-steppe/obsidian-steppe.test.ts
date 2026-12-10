import { obs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { ObsidianSteppeEngine } from './engine.ts';
import { startObsidianSteppe } from './start.ts';
import {
  computeObsidianSteppeTargets,
  emptyObsidianSteppeSample,
  isObsidianSteppeMode,
  mergeObsidianSteppeSample,
  normalizeObsidianSteppeSeed,
  OBSIDIAN_STEPPE_BUDGET_MS,
  OBSIDIAN_STEPPE_MODES,
  OBSIDIAN_STEPPE_PROCESSOR_NAME,
} from './types.ts';
import { ObsidianSteppeProcessor } from './worklet.ts';

function rms(buf: Float32Array): number {
  let acc = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i] ?? 0;
    acc += v * v;
  }
  return Math.sqrt(acc / Math.max(1, buf.length));
}

function peakAbs(buf: Float32Array): number {
  let max = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i] ?? 0);
    if (a > max) max = a;
  }
  return max;
}

describe('packages/audio/src/obsidian-steppe (32nd procedural AudioWorklet, M3/M6)', () => {
  it('validates mode guards, seed normalization, and deterministic target mapping across all 4 modes', () => {
    for (const mode of OBSIDIAN_STEPPE_MODES) {
      expect(isObsidianSteppeMode(mode)).toBe(true);
      const s = mergeObsidianSteppeSample(emptyObsidianSteppeSample(), {
        mode,
        steppePresence: 0.88,
        mineralDryness: 0.78,
        windSpeedMps: 12,
        thermalShift: 0.6,
        airDensity: 1,
        gain: 0.8,
      });
      const t = computeObsidianSteppeTargets(s);
      expect(t.active).toBe(true);
      expect(t.vacuumSilent).toBe(false);
      expect(t.optionBSilent).toBe(false);
      expect(t.harpLevel).toBeGreaterThan(0);
      expect(t.humLevel).toBeGreaterThan(0);
      expect(t.shardRateHz).toBeGreaterThan(0);
      expect(t.columnRateHz).toBeGreaterThan(0);
    }
    expect(isObsidianSteppeMode('unknown')).toBe(false);
    expect(normalizeObsidianSteppeSeed(789n)).toBe(789);
    expect(normalizeObsidianSteppeSeed('basalt-columns-v1')).toBeGreaterThan(0);
    expect(normalizeObsidianSteppeSeed(Number.NaN, 77)).toBe(77);
  });

  it('enforces exact 0.0000 silence in vacuum, wrecked hulks, O’Neill Option B glass bays, and idle', () => {
    const silentCases = [
      { steppePresence: 0.9, airDensity: 0, wrecked: false, inOptionBWindow: false },
      { steppePresence: 0.9, airDensity: 1, wrecked: true, inOptionBWindow: false },
      { steppePresence: 0.9, airDensity: 1, wrecked: false, inOptionBWindow: true },
      { steppePresence: 0.01, airDensity: 1, wrecked: false, inOptionBWindow: false },
      { steppePresence: 0.9, airDensity: 1, wrecked: false, inOptionBWindow: false, gain: 0 },
    ];
    for (const cfg of silentCases) {
      const engine = new ObsidianSteppeEngine(48_000, cfg);
      engine.triggerShardClink(1, 0, 1);
      engine.triggerColumnResonance(1, 0, 1);
      const l = new Float32Array(128);
      const r = new Float32Array(128);
      for (let b = 0; b < 8; b++) {
        engine.process(l, r);
        expect(peakAbs(l)).toBe(0);
        expect(peakAbs(r)).toBe(0);
      }
    }
  });

  it('synthesizes finite click-free stereo basalt wind-harp beds, shard clinks, column resonance, mono collapse & reducedMotion LFO freeze', () => {
    const engine = new ObsidianSteppeEngine(48_000, {
      mode: 'basalt-harp',
      steppePresence: 0.92,
      mineralDryness: 0.82,
      windSpeedMps: 14,
      thermalShift: 0.7,
      airDensity: 1,
      gain: 0.85,
      seed: 'obsidian-seed',
    });
    engine.triggerShardClink(0.9, -0.5, 1.1);
    engine.triggerColumnResonance(0.85, 0.5, 0.95);

    const l = new Float32Array(128);
    const r = new Float32Array(128);
    let maxRmsL = 0;
    let maxPeak = 0;
    let stereoDiff = 0;
    for (let b = 0; b < 60; b++) {
      engine.process(l, r);
      for (let i = 0; i < 128; i++) {
        expect(Number.isFinite(l[i])).toBe(true);
        expect(Number.isFinite(r[i])).toBe(true);
        stereoDiff = Math.max(stereoDiff, Math.abs((l[i] ?? 0) - (r[i] ?? 0)));
      }
      maxRmsL = Math.max(maxRmsL, rms(l));
      maxPeak = Math.max(maxPeak, peakAbs(l));
    }
    expect(maxRmsL).toBeGreaterThan(0.004);
    expect(maxPeak).toBeLessThanOrEqual(1.2);
    expect(stereoDiff).toBeGreaterThan(0.0005);
    expect(engine.stats().shardCount).toBeGreaterThanOrEqual(1);
    expect(engine.stats().columnCount).toBeGreaterThanOrEqual(1);

    // Mono collapse + reducedMotion LFO freeze.
    engine.setSample({ monoAudio: true, reducedMotion: true });
    expect(engine.targets.gustLfoDepth).toBe(0);
    engine.process(l, r);
    for (let i = 0; i < 128; i++) {
      expect(l[i]).toBe(r[i]);
    }

    // NaN/Inf resilience.
    engine.setSample({
      steppePresence: Number.NaN,
      mineralDryness: Number.POSITIVE_INFINITY,
      windSpeedMps: Number.NaN,
      airDensity: Number.NaN,
      gain: Number.NaN,
    });
    engine.process(l, r);
    for (let i = 0; i < 128; i++) {
      expect(Number.isFinite(l[i])).toBe(true);
      expect(Number.isFinite(r[i])).toBe(true);
    }

    // Instant silence on entering an O'Neill Option B glass skylight bay.
    engine.setSample({ inOptionBWindow: true, airDensity: 1, steppePresence: 1, gain: 0.9 });
    engine.process(l, r);
    expect(peakAbs(l)).toBe(0);
    expect(peakAbs(r)).toBe(0);
  });

  it('produces bit-exact deterministic audio for identical seeds and resets cleanly', () => {
    const cfg = {
      mode: 'obsidian-plain' as const,
      steppePresence: 0.85,
      mineralDryness: 0.75,
      windSpeedMps: 10,
      thermalShift: 0.5,
      airDensity: 1,
      gain: 0.8,
      seed: 0x3579_bdf1,
    };
    const a = new ObsidianSteppeEngine(48_000, cfg);
    const b = new ObsidianSteppeEngine(48_000, cfg);
    const lA = new Float32Array(128);
    const rA = new Float32Array(128);
    const lB = new Float32Array(128);
    const rB = new Float32Array(128);
    for (let i = 0; i < 16; i++) {
      a.process(lA, rA);
      b.process(lB, rB);
      expect(lA).toEqual(lB);
      expect(rA).toEqual(rB);
    }
    a.reset();
    expect(a.stats().activeVoices).toBe(0);
  });

  it('handles worklet processor messages, multi-channel mirror & startObsidianSteppe lifecycle cleanly', async () => {
    const proc = new ObsidianSteppeProcessor({
      processorOptions: {
        initialSample: { mode: 'sea-stack', steppePresence: 0.85, gain: 0.8 },
      },
    });
    const out0 = new Float32Array(128);
    const out1 = new Float32Array(128);
    const out2 = new Float32Array(128);
    expect(proc.process([], [[out0, out1, out2]])).toBe(true);
    expect(out2).toEqual(out0);

    const sent: unknown[] = [];
    const closeSpy = vi.fn();
    let disconnectCount = 0;
    const OrigNode = (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode;
    try {
      (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = class FakeNode {
        readonly port = {
          onmessage: null as ((ev: MessageEvent) => void) | null,
          postMessage: (msg: Record<string, unknown>) => {
            sent.push(msg);
            if (msg.type === 'stats' && this.port.onmessage) {
              this.port.onmessage({
                data: {
                  type: 'stats',
                  id: msg.id,
                  stats: {
                    blocks: 6,
                    activeVoices: 2,
                    shardCount: 5,
                    columnCount: 2,
                    harpEnv: 0.21,
                    humEnv: 0.15,
                    peakAbs: 0.36,
                  },
                },
              } as MessageEvent);
            }
          },
        };
        onprocessorerror: (() => void) | null = null;
        connect(): void {}
        disconnect(): void {
          disconnectCount += 1;
        }
      };

      const fakeCtx = {
        audioWorklet: { addModule: vi.fn(async () => {}) },
        destination: {},
        close: closeSpy,
      } as unknown as BaseAudioContext;

      const handle = startObsidianSteppe(fakeCtx, null, {
        initialSample: { mode: 'mesa-rim', steppePresence: 0.8 },
        workletUrl: 'blob:obsidian-steppe-test',
      });
      await handle.ready;
      handle.setSample({ mineralDryness: 0.85 });
      handle.triggerShardClink(0.8, -0.25, 1.05);
      handle.triggerColumnResonance(0.7, 0.35, 0.9);
      const st = await handle.stats();
      expect(st.shardCount).toBe(5);
      expect(st.columnCount).toBe(2);
      handle.reset();
      handle.stop();
      expect(disconnectCount).toBe(1);
      expect(closeSpy).not.toHaveBeenCalled();
      expect(sent.some((m) => (m as { type?: string }).type === 'shard')).toBe(true);
      expect(sent.some((m) => (m as { type?: string }).type === 'column')).toBe(true);
      expect(OBSIDIAN_STEPPE_PROCESSOR_NAME).toBe('arcward-obsidian-steppe');

      // Rejected addModule cleans up without unhandled rejections.
      const failCtx = {
        audioWorklet: { addModule: vi.fn(async () => Promise.reject(new Error('blocked'))) },
        destination: {},
      } as unknown as BaseAudioContext;
      const failHandle = startObsidianSteppe(failCtx, null, { workletUrl: 'blob:fail' });
      await expect(failHandle.ready).rejects.toThrow('blocked');
      const emptySt = await failHandle.stats();
      expect(emptySt.blocks).toBe(0);
    } finally {
      if (OrigNode === undefined) {
        delete (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode;
      } else {
        (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = OrigNode;
      }
    }
  });

  it('stays well inside the Rule-9 128-sample block CPU budget (< 0.05 ms real, 10x CI cap)', async () => {
    const engine = new ObsidianSteppeEngine(48_000, {
      mode: 'basalt-harp',
      steppePresence: 0.95,
      mineralDryness: 0.85,
      windSpeedMps: 16,
      thermalShift: 0.8,
      airDensity: 1,
      gain: 0.9,
    });
    engine.triggerShardClink(0.85, -0.3, 1);
    engine.triggerColumnResonance(0.8, 0.3, 1);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    const BLOCKS = 200;
    const res = await measureBudget(
      () => {
        for (let i = 0; i < BLOCKS; i++) {
          engine.process(outL, outR);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const rawPerBlockMs = res.ms / BLOCKS;
    const normPerBlockMs = res.normalisedMs / BLOCKS;
    console.log(
      `[obsidian-steppe] 128-sample CPU: raw=${rawPerBlockMs.toFixed(4)} ms, norm=${normPerBlockMs.toFixed(4)} ms (factor=${res.runnerFactor.toFixed(2)}, real budget < ${OBSIDIAN_STEPPE_BUDGET_MS} ms)`,
    );
    // Real budget is < 0.05 ms/block; Rule-9 CI cap is 10x = 0.50 ms/block.
    expect(normPerBlockMs).toBeLessThan(OBSIDIAN_STEPPE_BUDGET_MS * 10);
  });

  it('hardens startObsidianSteppe against closed AudioContext, per-URL cache, stats timeout, onprocessorerror, throwing obs.error, post-stop setSample, and non-finite impulses', async () => {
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
      const closedHandle = startObsidianSteppe(closedCtx, null, null);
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

      const failed = startObsidianSteppe(ctx, null, { workletUrl: 'mock://obsidian-a.js' });
      await expect(failed.ready).rejects.toThrow('sync addModule failure');

      const hA = startObsidianSteppe(ctx, null, { workletUrl: 'mock://obsidian-a.js' });
      await hA.ready;
      const hB = startObsidianSteppe(ctx, null, { workletUrl: 'mock://obsidian-b.js' });
      await hB.ready;
      expect(seenUrls).toEqual([
        'mock://obsidian-a.js',
        'mock://obsidian-a.js',
        'mock://obsidian-b.js',
      ]);

      hA.triggerShardClink(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY);
      hA.triggerColumnResonance(Number.POSITIVE_INFINITY, Number.NaN, Number.POSITIVE_INFINITY);
      expect(posted.findLast((m) => m.type === 'shard')).toEqual({
        type: 'shard',
        strength: 0.72,
        pan: 0,
        pitchScale: 1,
      });
      expect(posted.findLast((m) => m.type === 'column')).toEqual({
        type: 'column',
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

      const presenceBefore = hA.sample.steppePresence;
      hA.setSample({ steppePresence: 0.99 });
      expect(hA.sample.steppePresence).toBe(presenceBefore);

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

  it('hardens ObsidianSteppeProcessor for zero-alloc mono/extra-channel process(), malformed inputs, and duplicate registerProcessor survival', async () => {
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

      const proc = new mod.ObsidianSteppeProcessor({
        processorOptions: ['bad'] as unknown as Record<string, unknown>,
      });
      proc.port.onmessage?.({ data: ['bad-array'] });
      proc.port.onmessage?.({
        data: {
          type: 'sample',
          patch: { mode: 'basalt-harp', steppePresence: 0.9, windSpeedMps: 14, gain: 0.8 },
        },
      });
      proc.port.onmessage?.({
        data: {
          type: 'shard',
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
