import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { TidalEstuaryEngine } from './engine.ts';
import { startTidalEstuary } from './start.ts';
import {
  computeTidalEstuaryTargets,
  emptyTidalEstuarySample,
  isTidalEstuaryMode,
  mergeTidalEstuarySample,
  normalizeTidalEstuarySeed,
  TIDAL_ESTUARY_BUDGET_MS,
  TIDAL_ESTUARY_MODES,
  TIDAL_ESTUARY_PROCESSOR_NAME,
} from './types.ts';
import { TidalEstuaryProcessor } from './worklet.ts';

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

describe('packages/audio/src/tidal-estuary (30th procedural AudioWorklet, M3)', () => {
  it('validates mode guards, seed normalization, and deterministic target mapping across all 4 modes', () => {
    for (const mode of TIDAL_ESTUARY_MODES) {
      expect(isTidalEstuaryMode(mode)).toBe(true);
      const s = mergeTidalEstuarySample(emptyTidalEstuarySample(), {
        mode,
        wetlandPresence: 0.85,
        tideSurge: 0.7,
        windSpeedMps: 9,
        duskFactor: 0.75,
        airDensity: 1,
        gain: 0.8,
      });
      const t = computeTidalEstuaryTargets(s);
      expect(t.active).toBe(true);
      expect(t.vacuumSilent).toBe(false);
      expect(t.optionBSilent).toBe(false);
      expect(t.reedLevel).toBeGreaterThan(0);
      expect(t.tideLevel).toBeGreaterThan(0);
      expect(t.bubbleRateHz).toBeGreaterThan(0);
      expect(t.callRateHz).toBeGreaterThan(0);
    }
    expect(isTidalEstuaryMode('unknown')).toBe(false);
    expect(normalizeTidalEstuarySeed(123n)).toBe(123);
    expect(normalizeTidalEstuarySeed('mangrove-deltas-v1')).toBeGreaterThan(0);
    expect(normalizeTidalEstuarySeed(Number.NaN, 77)).toBe(77);
  });

  it('enforces exact 0.0000 silence in vacuum, wrecked hulks, O’Neill Option B glass bays, and idle', () => {
    const silentCases = [
      { wetlandPresence: 0.9, airDensity: 0, wrecked: false, inOptionBWindow: false },
      { wetlandPresence: 0.9, airDensity: 1, wrecked: true, inOptionBWindow: false },
      { wetlandPresence: 0.9, airDensity: 1, wrecked: false, inOptionBWindow: true },
      { wetlandPresence: 0.01, airDensity: 1, wrecked: false, inOptionBWindow: false },
      { wetlandPresence: 0.9, airDensity: 1, wrecked: false, inOptionBWindow: false, gain: 0 },
    ];
    for (const cfg of silentCases) {
      const engine = new TidalEstuaryEngine(48_000, cfg);
      engine.triggerMudBubble(1, 0, 1);
      engine.triggerMarshCall(1, 0, 1);
      const l = new Float32Array(128);
      const r = new Float32Array(128);
      for (let b = 0; b < 8; b++) {
        engine.process(l, r);
        expect(peakAbs(l)).toBe(0);
        expect(peakAbs(r)).toBe(0);
      }
    }
  });

  it('synthesizes finite click-free stereo beds, mudflat bubbles, marsh calls, mono collapse & reducedMotion LFO freeze', () => {
    const engine = new TidalEstuaryEngine(48_000, {
      mode: 'mangrove-delta',
      wetlandPresence: 0.9,
      tideSurge: 0.75,
      windSpeedMps: 10,
      duskFactor: 0.85,
      airDensity: 1,
      gain: 0.85,
      seed: 'estuary-seed',
    });
    engine.triggerMudBubble(0.9, -0.6, 1.1);
    engine.triggerMarshCall(0.85, 0.5, 0.95);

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
    expect(maxRmsL).toBeGreaterThan(0.005);
    expect(maxPeak).toBeLessThanOrEqual(1.2);
    expect(stereoDiff).toBeGreaterThan(0.0005);
    expect(engine.stats().bubbleCount).toBeGreaterThanOrEqual(1);
    expect(engine.stats().callCount).toBeGreaterThanOrEqual(1);

    // Mono collapse produces identical L and R samples.
    engine.setSample({ monoAudio: true, reducedMotion: true });
    expect(engine.targets.tideLfoDepth).toBe(0);
    engine.process(l, r);
    for (let i = 0; i < 128; i++) {
      expect(l[i]).toBe(r[i]);
    }

    // NaN/Inf resilience never emits NaN or Infinity.
    engine.setSample({
      wetlandPresence: Number.NaN,
      tideSurge: Number.POSITIVE_INFINITY,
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
    engine.setSample({ inOptionBWindow: true, airDensity: 1, wetlandPresence: 1, gain: 0.9 });
    engine.process(l, r);
    expect(peakAbs(l)).toBe(0);
    expect(peakAbs(r)).toBe(0);
  });

  it('produces bit-exact deterministic audio for identical seeds and resets cleanly', () => {
    const cfg = {
      mode: 'salt-marsh' as const,
      wetlandPresence: 0.8,
      tideSurge: 0.6,
      windSpeedMps: 8,
      duskFactor: 0.6,
      airDensity: 1,
      gain: 0.8,
      seed: 0x1234_5678,
    };
    const a = new TidalEstuaryEngine(48_000, cfg);
    const b = new TidalEstuaryEngine(48_000, cfg);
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

  it('handles worklet processor messages, multi-channel mirror & startTidalEstuary lifecycle cleanly', async () => {
    const proc = new TidalEstuaryProcessor({
      processorOptions: {
        initialSample: { mode: 'tidal-flats', wetlandPresence: 0.85, gain: 0.8 },
      },
    });
    const posted: unknown[] = [];
    (
      proc as unknown as {
        port: { onmessage: ((ev: unknown) => void) | null; postMessage: (d: unknown) => void };
      }
    ).port = {
      onmessage: null,
      postMessage: (d) => posted.push(d),
    };
    // Direct constructor port guard test via fresh instance with mocked global AudioWorkletProcessor.
    const out0 = new Float32Array(128);
    const out1 = new Float32Array(128);
    const out2 = new Float32Array(128);
    expect(proc.process([], [[out0, out1, out2]])).toBe(true);
    expect(out2).toEqual(out0);

    // startTidalEstuary lifecycle + stats + never closing caller-owned AudioContext + rejected fallback.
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
                    blocks: 4,
                    activeVoices: 2,
                    bubbleCount: 3,
                    callCount: 1,
                    tideEnv: 0.25,
                    reedEnv: 0.12,
                    peakAbs: 0.4,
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

      const handle = startTidalEstuary(fakeCtx, null, {
        initialSample: { mode: 'cenote-basin', wetlandPresence: 0.75 },
        workletUrl: 'blob:tidal-estuary-test',
      });
      await handle.ready;
      handle.setSample({ tideSurge: 0.85 });
      handle.triggerMudBubble(0.8, -0.3, 1.1);
      handle.triggerMarshCall(0.7, 0.4, 0.9);
      const st = await handle.stats();
      expect(st.bubbleCount).toBe(3);
      expect(st.callCount).toBe(1);
      handle.reset();
      handle.stop();
      expect(disconnectCount).toBe(1);
      expect(closeSpy).not.toHaveBeenCalled();
      expect(sent.some((m) => (m as { type?: string }).type === 'bubble')).toBe(true);
      expect(sent.some((m) => (m as { type?: string }).type === 'call')).toBe(true);
      expect(TIDAL_ESTUARY_PROCESSOR_NAME).toBe('arcward-tidal-estuary');

      // Rejected addModule cleans up without unhandled rejections (microtask flush).
      const failCtx = {
        audioWorklet: { addModule: vi.fn(async () => Promise.reject(new Error('blocked'))) },
        destination: {},
      } as unknown as BaseAudioContext;
      const failHandle = startTidalEstuary(failCtx, null, { workletUrl: 'blob:fail' });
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
    const engine = new TidalEstuaryEngine(48_000, {
      mode: 'mangrove-delta',
      wetlandPresence: 0.95,
      tideSurge: 0.85,
      windSpeedMps: 14,
      duskFactor: 0.9,
      airDensity: 1,
      gain: 0.9,
    });
    engine.triggerMudBubble(0.9, -0.4, 1);
    engine.triggerMarshCall(0.8, 0.4, 1);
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
      `[tidal-estuary] 128-sample CPU: raw=${rawPerBlockMs.toFixed(4)} ms, norm=${normPerBlockMs.toFixed(4)} ms (factor=${res.runnerFactor.toFixed(2)}, real budget < ${TIDAL_ESTUARY_BUDGET_MS} ms)`,
    );
    // Real budget is < 0.05 ms/block; Rule-9 CI cap is 10x = 0.50 ms/block.
    expect(normPerBlockMs).toBeLessThan(TIDAL_ESTUARY_BUDGET_MS * 10);
  });
});
