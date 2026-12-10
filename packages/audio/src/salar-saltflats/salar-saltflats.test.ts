// Comprehensive unit, DSP safety, Option B exclusion, Rule-9 CPU, host lifecycle & zero-alloc
// processor tests for `packages/audio/src/salar-saltflats/` (`arcward-salar-saltflats`, 34th worklet).
import { obs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { SalarSaltflatsEngine } from './engine.ts';
import { startSalarSaltflats } from './start.ts';
import {
  computeSalarSaltflatsTargets,
  emptySalarSaltflatsSample,
  isSalarSaltflatsMode,
  mergeSalarSaltflatsSample,
  normalizeSalarSaltflatsSeed,
  SALAR_SALTFLATS_BUDGET_MS,
  SALAR_SALTFLATS_MODES,
  SALAR_SALTFLATS_PROCESSOR_NAME,
} from './types.ts';

function rms(buf: Float32Array): number {
  let acc = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i] ?? 0;
    acc += v * v;
  }
  return Math.sqrt(acc / Math.max(1, buf.length));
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

describe('packages/audio/src/salar-saltflats (34th procedural AudioWorklet, M3/M6 Salar Salt Flats)', () => {
  it('validates modes, seeds, Option B & vacuum/wrecked exact silence, and distinct mode targets', () => {
    expect(SALAR_SALTFLATS_PROCESSOR_NAME).toBe('arcward-salar-saltflats');
    expect(SALAR_SALTFLATS_MODES).toHaveLength(4);
    expect(isSalarSaltflatsMode('mirror-basin')).toBe(true);
    expect(isSalarSaltflatsMode('invalid')).toBe(false);
    expect(normalizeSalarSaltflatsSeed(0x1122_3344_5566_7788n)).toBe(0x5566_7788);
    expect(normalizeSalarSaltflatsSeed('uyuni-ring-v1')).toBeGreaterThan(0);

    // Reject prototype-inherited fields on mergeSalarSaltflatsSample.
    const base = emptySalarSaltflatsSample();
    const protoPatch = Object.create({ salarPresence: 0.99, mode: 'halite-spire' });
    mergeSalarSaltflatsSample(base, protoPatch);
    expect(base.salarPresence).toBe(0);
    expect(base.mode).toBe('mirror-basin');

    const shimmerFreqs = new Set<number>();
    for (const mode of SALAR_SALTFLATS_MODES) {
      const s = mergeSalarSaltflatsSample(emptySalarSaltflatsSample(), {
        mode,
        salarPresence: 0.85,
        solarHeat: 0.8,
        windSpeedMps: 12,
        brineFilm: 0.5,
        airDensity: 1,
        gain: 0.75,
      });
      const t = computeSalarSaltflatsTargets(s);
      expect(t.active).toBe(true);
      expect(t.vacuumSilent).toBe(false);
      expect(t.optionBSilent).toBe(false);
      expect(t.shimmerLevel).toBeGreaterThan(0.1);
      expect(t.crackleRateHz).toBeGreaterThan(0);
      expect(t.chimeRateHz).toBeGreaterThan(0);
      shimmerFreqs.add(Math.round(t.shimmerHz));
    }
    expect(shimmerFreqs.size).toBe(4);

    // Vacuum, wrecked, Option B glass bay, and reducedMotion gates.
    const vac = computeSalarSaltflatsTargets(
      mergeSalarSaltflatsSample(emptySalarSaltflatsSample(), {
        salarPresence: 1,
        airDensity: 0.002,
      }),
    );
    expect(vac.active).toBe(false);
    expect(vac.vacuumSilent).toBe(true);

    const optB = computeSalarSaltflatsTargets(
      mergeSalarSaltflatsSample(emptySalarSaltflatsSample(), {
        salarPresence: 1,
        inOptionBWindow: true,
      }),
    );
    expect(optB.active).toBe(false);
    expect(optB.optionBSilent).toBe(true);

    const reduced = computeSalarSaltflatsTargets(
      mergeSalarSaltflatsSample(emptySalarSaltflatsSample(), {
        salarPresence: 0.9,
        reducedMotion: true,
      }),
    );
    expect(reduced.active).toBe(true);
    expect(reduced.mirageLfoDepth).toBe(0);
  });

  it('synthesizes deterministic stereo beds, exact 0.0000 vacuum/Option-B silence, mono fold-down, crackle/chime impulses, and meets Rule-9 CPU budget', async () => {
    const sampleCfg = {
      mode: 'polygon-crust' as const,
      salarPresence: 0.9,
      solarHeat: 0.85,
      windSpeedMps: 14,
      brineFilm: 0.4,
      airDensity: 1,
      gain: 0.85,
      seed: 'salar-deterministic',
    };
    const engA = new SalarSaltflatsEngine(48_000, sampleCfg);
    const engB = new SalarSaltflatsEngine(48_000, sampleCfg);
    const lA = new Float32Array(128);
    const rA = new Float32Array(128);
    const lB = new Float32Array(128);
    const rB = new Float32Array(128);

    engA.triggerCrustCrackle(0.85, -0.4, 1.1);
    engB.triggerCrustCrackle(0.85, -0.4, 1.1);
    engA.triggerBrineChime(0.8, 0.4, 0.95);
    engB.triggerBrineChime(0.8, 0.4, 0.95);

    for (let b = 0; b < 32; b++) {
      engA.process(lA, rA);
      engB.process(lB, rB);
    }
    expect(allFinite(lA) && allFinite(rA)).toBe(true);
    expect(rms(lA)).toBeGreaterThan(0.002);
    expect(maxAbs(lA)).toBeLessThanOrEqual(1);
    expect(Array.from(lA)).toEqual(Array.from(lB));
    expect(Array.from(rA)).toEqual(Array.from(rB));
    expect(engA.stats().crackleCount).toBeGreaterThanOrEqual(1);
    expect(engA.stats().chimeCount).toBeGreaterThanOrEqual(1);

    // Mono fold-down produces identical L/R channels.
    engA.setSample({ monoAudio: true });
    engA.process(lA, rA);
    expect(Array.from(lA)).toEqual(Array.from(rA));

    // Exact 0.0000 fast-path silence in vacuum and Option B glass bay.
    engA.setSample({ airDensity: 0 });
    engA.process(lA, rA);
    expect(maxAbs(lA)).toBe(0);
    expect(maxAbs(rA)).toBe(0);

    engA.setSample({ airDensity: 1, inOptionBWindow: true });
    engA.process(lA, rA);
    expect(maxAbs(lA)).toBe(0);
    expect(maxAbs(rA)).toBe(0);

    // Rule-9 CPU budget (< 0.05 ms real, 10x CI cap = 0.50 ms/block).
    engA.setSample({ inOptionBWindow: false, monoAudio: false });
    const BLOCKS = 200;
    const res = await measureBudget(
      () => {
        for (let i = 0; i < BLOCKS; i++) {
          engA.process(lA, rA);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const normPerBlockMs = res.normalisedMs / BLOCKS;
    console.log(
      `[salar-saltflats] 128-sample CPU: raw=${(res.ms / BLOCKS).toFixed(4)} ms, norm=${normPerBlockMs.toFixed(4)} ms (factor=${res.runnerFactor.toFixed(2)}, real budget < ${SALAR_SALTFLATS_BUDGET_MS} ms)`,
    );
    expect(normPerBlockMs).toBeLessThan(SALAR_SALTFLATS_BUDGET_MS * 10);
  });

  it('hardens startSalarSaltflats against closed AudioContext, per-URL cache, stats timeout, onprocessorerror, throwing obs.error, post-stop setSample, and non-finite impulses', async () => {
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
      const closedHandle = startSalarSaltflats(closedCtx, null, null);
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

      const failed = startSalarSaltflats(ctx, null, { workletUrl: 'mock://salar-a.js' });
      await expect(failed.ready).rejects.toThrow('sync addModule failure');

      const hA = startSalarSaltflats(ctx, null, { workletUrl: 'mock://salar-a.js' });
      await hA.ready;
      const hB = startSalarSaltflats(ctx, null, { workletUrl: 'mock://salar-b.js' });
      await hB.ready;
      expect(seenUrls).toEqual(['mock://salar-a.js', 'mock://salar-a.js', 'mock://salar-b.js']);

      hA.triggerCrustCrackle(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY);
      hA.triggerBrineChime(Number.POSITIVE_INFINITY, Number.NaN, Number.POSITIVE_INFINITY);
      expect(posted.findLast((m) => m.type === 'crackle')).toEqual({
        type: 'crackle',
        strength: 0.72,
        pan: 0,
        pitchScale: 1,
      });
      expect(posted.findLast((m) => m.type === 'chime')).toEqual({
        type: 'chime',
        strength: 0.68,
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

      const presenceBefore = hA.sample.salarPresence;
      hA.setSample({ salarPresence: 0.99 });
      expect(hA.sample.salarPresence).toBe(presenceBefore);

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

  it('hardens SalarSaltflatsProcessor for zero-alloc mono/extra-channel process(), malformed inputs, and duplicate registerProcessor survival', async () => {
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

      const proc = new mod.SalarSaltflatsProcessor({
        processorOptions: ['bad'] as unknown as Record<string, unknown>,
      });
      proc.port.onmessage?.({ data: ['bad-array'] });
      proc.port.onmessage?.({
        data: {
          type: 'sample',
          patch: { mode: 'halite-spire', salarPresence: 0.9, solarHeat: 0.8, gain: 0.8 },
        },
      });
      proc.port.onmessage?.({
        data: {
          type: 'crackle',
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
