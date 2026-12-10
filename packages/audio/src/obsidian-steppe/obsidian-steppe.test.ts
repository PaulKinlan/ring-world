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
});
