// Unit, DSP safety, Option B skylight transmission, Rule-9 CPU & lifecycle tests for
// `packages/audio/src/aurora-choir/` (`arcward-aurora-choir`, 29th procedural AudioWorklet, M3/M6).
import { obs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { AuroraChoirEngine } from './engine.ts';
import { startAuroraChoir } from './start.ts';
import {
  AURORA_CHOIR_BUDGET_MS,
  AURORA_CHOIR_MODES,
  AURORA_CHOIR_PROCESSOR_NAME,
  computeAuroraChoirTargets,
  emptyAuroraChoirSample,
  isAuroraChoirMode,
  mergeAuroraChoirSample,
  normalizeAuroraChoirSeed,
} from './types.ts';

describe('packages/audio/src/aurora-choir (29th AudioWorklet, M3/M6 Polar Aurora & Eclipse Choir)', () => {
  it('computes distinct targets across all 4 modes, brightens O-Neill Option B glass skylight transmission, and enforces exact vacuum/wrecked/idle silence', () => {
    expect(AURORA_CHOIR_PROCESSOR_NAME).toBe('arcward-aurora-choir');
    expect(isAuroraChoirMode('polar-curtain')).toBe(true);
    expect(isAuroraChoirMode('unknown')).toBe(false);
    expect(normalizeAuroraChoirSeed(0x1122_3344_5566_7788n)).toBe(0x5566_7788);
    expect(normalizeAuroraChoirSeed('fjord-aurora')).toBeGreaterThan(0);

    const seenRoots = new Set<number>();
    for (const mode of AURORA_CHOIR_MODES) {
      const sample = mergeAuroraChoirSample(emptyAuroraChoirSample(), {
        mode,
        auroraIntensity: 0.82,
        eclipseDepth: 0.3,
        nightFactor: 0.9,
        altitudeM: 600,
        airDensity: 1,
        gain: 0.75,
      });
      const t = computeAuroraChoirTargets(sample);
      expect(t.active).toBe(true);
      expect(t.vacuumSilent).toBe(false);
      expect(t.choirLevel).toBeGreaterThan(0.1);
      expect(t.whisperLevel).toBeGreaterThan(0.05);
      expect(t.glintRateHz).toBeGreaterThan(0.2);
      seenRoots.add(t.rootHz);
    }
    expect(seenRoots.size).toBe(4);

    // O'Neill Option B glass skylight bay transmits brighter skyward aurora/eclipse resonance.
    const land = computeAuroraChoirTargets(
      mergeAuroraChoirSample(emptyAuroraChoirSample(), {
        auroraIntensity: 0.75,
        inOptionBWindow: false,
      }),
    );
    const glass = computeAuroraChoirTargets(
      mergeAuroraChoirSample(emptyAuroraChoirSample(), {
        auroraIntensity: 0.75,
        inOptionBWindow: true,
      }),
    );
    expect(glass.active).toBe(true);
    expect(glass.windowTransmission).toBeGreaterThan(land.windowTransmission);
    expect(glass.choirLevel).toBeGreaterThan(land.choirLevel);

    // Airless vacuum, wrecked hulk, and idle sky all yield exact silence.
    const vac = computeAuroraChoirTargets(
      mergeAuroraChoirSample(emptyAuroraChoirSample(), {
        auroraIntensity: 0.95,
        eclipseDepth: 0.9,
        airDensity: 0,
      }),
    );
    expect(vac.active).toBe(false);
    expect(vac.vacuumSilent).toBe(true);
    expect(vac.choirLevel).toBe(0);
    expect(vac.whisperLevel).toBe(0);

    const wrecked = computeAuroraChoirTargets(
      mergeAuroraChoirSample(emptyAuroraChoirSample(), {
        auroraIntensity: 0.95,
        wrecked: true,
      }),
    );
    expect(wrecked.active).toBe(false);
    expect(wrecked.vacuumSilent).toBe(true);

    const idle = computeAuroraChoirTargets(emptyAuroraChoirSample());
    expect(idle.active).toBe(false);
    expect(idle.choirLevel).toBe(0);
  });

  it('renders finite stereo/mono blocks, exact 0.0000 idle/vacuum fast-path silence, glint & eclipse chime voices & Rule-9 CPU budget', async () => {
    const engine = new AuroraChoirEngine(48_000, {
      mode: 'fjord-phosphor',
      auroraIntensity: 0.85,
      eclipseDepth: 0.4,
      nightFactor: 1,
      altitudeM: 1_200,
      airDensity: 1,
      gain: 0.85,
      seed: 0x9988_7766n,
    });
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);

    // Warm up past 45 ms de-zippering and fire glint + eclipse chime impulses.
    engine.triggerCoronaGlint(0.85, -0.5, 1.1);
    engine.triggerEclipseChime(0.9, 0.4);
    let maxStereoDiff = 0;
    let peak = 0;
    for (let b = 0; b < 40; b++) {
      engine.process(outL, outR);
      for (let i = 0; i < 128; i++) {
        const l = outL[i] ?? 0;
        const r = outR[i] ?? 0;
        expect(Number.isFinite(l)).toBe(true);
        expect(Number.isFinite(r)).toBe(true);
        peak = Math.max(peak, Math.abs(l), Math.abs(r));
        maxStereoDiff = Math.max(maxStereoDiff, Math.abs(l - r));
      }
    }
    expect(peak).toBeGreaterThan(0.02);
    expect(peak).toBeLessThanOrEqual(1);
    expect(maxStereoDiff).toBeGreaterThan(0.001);
    expect(engine.stats().glintCount).toBeGreaterThanOrEqual(1);
    expect(engine.stats().chimeCount).toBe(1);

    // Mono fold-down produces bit-identical L === R.
    engine.setSample({ monoAudio: true, reducedMotion: true });
    engine.process(outL, outR);
    for (let i = 0; i < 128; i++) {
      expect(outL[i]).toBe(outR[i]);
    }

    // Airless vacuum drains smoothly and reaches exact 0.0000 fast-path silence.
    engine.setSample({ airDensity: 0, monoAudio: false });
    engine.reset();
    engine.process(outL, outR);
    for (let i = 0; i < 128; i++) {
      expect(outL[i]).toBe(0);
      expect(outR[i]).toBe(0);
    }

    // Rule-9 CPU budget: real budget < 0.05 ms per 128-frame block, CI 10x cap < 0.50 ms.
    engine.setSample({
      airDensity: 1,
      auroraIntensity: 0.9,
      eclipseDepth: 0.7,
      reducedMotion: false,
    });
    engine.triggerCoronaGlint(0.8, 0.2, 1.0);
    engine.triggerEclipseChime(0.85, -0.3);
    const bench = await measureBudget(
      () => {
        for (let b = 0; b < 64; b++) engine.process(outL, outR);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const rawBlockMs = bench.ms / 64;
    const normBlockMs = bench.normalisedMs / 64;
    console.info(
      `[aurora-choir] CPU per 128-frame block: raw=${rawBlockMs.toFixed(4)} ms, normalised=${normBlockMs.toFixed(4)} ms (factor=${bench.runnerFactor.toFixed(2)}, real budget < ${AURORA_CHOIR_BUDGET_MS} ms)`,
    );
    expect(normBlockMs).toBeLessThan(AURORA_CHOIR_BUDGET_MS * 10);
  });

  it('hosts startAuroraChoir cleanly (evicts rejected addModule, resolves pending stats on idempotent stop, never closes ctx)', async () => {
    const messages: unknown[] = [];
    let closedCtx = 0;
    let disconnectCount = 0;
    let addModuleCalls = 0;

    class FakeWorkletNode {
      readonly port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage(data: unknown) {
          messages.push(data);
        },
      };
      onprocessorerror: (() => void) | null = null;
      connect() {}
      disconnect() {
        disconnectCount++;
      }
    }

    const g = globalThis as unknown as { AudioWorkletNode?: unknown };
    const prevNode = g.AudioWorkletNode;
    g.AudioWorkletNode = FakeWorkletNode;
    try {
      const fakeCtx = {
        destination: {},
        close: () => {
          closedCtx++;
        },
        audioWorklet: {
          addModule: vi.fn(async () => {
            addModuleCalls++;
            if (addModuleCalls === 1) throw new Error('transient worklet error');
          }),
        },
      } as unknown as BaseAudioContext;

      // 1st attempt rejects -> WeakMap entry evicted so 2nd attempt succeeds.
      const first = startAuroraChoir(fakeCtx, null, { workletUrl: 'mock://aurora-choir.js' });
      await expect(first.ready).rejects.toThrow('transient worklet error');

      const second = startAuroraChoir(fakeCtx, null, {
        workletUrl: 'mock://aurora-choir.js',
        initialSample: { mode: 'relay-harmonic', auroraIntensity: 0.7 },
      });
      await second.ready;
      expect(addModuleCalls).toBe(2);

      second.setSample({ eclipseDepth: 0.65 });
      second.triggerCoronaGlint(0.8, 0.2, 1.15);
      second.triggerEclipseChime(0.9, -0.2);
      second.reset();

      const pendingStats = second.stats();
      second.stop();
      second.stop();
      const resolvedStats = await pendingStats;
      expect(resolvedStats.blocks).toBe(0);
      expect(disconnectCount).toBe(1);
      expect(closedCtx).toBe(0);
      expect(messages.some((m) => (m as { type?: string })?.type === 'glint')).toBe(true);
      expect(messages.some((m) => (m as { type?: string })?.type === 'chime')).toBe(true);
      expect(messages.some((m) => (m as { type?: string })?.type === 'stop')).toBe(true);
    } finally {
      if (prevNode === undefined) delete g.AudioWorkletNode;
      else g.AudioWorkletNode = prevNode;
    }
  });

  it('hardens startAuroraChoir against closed AudioContext, per-URL cache, stats timeout, onprocessorerror, throwing obs.error, post-stop setSample, and non-finite impulses', async () => {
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
      const closedHandle = startAuroraChoir(closedCtx, null, null);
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

      const failed = startAuroraChoir(ctx, null, { workletUrl: 'mock://aurora-a.js' });
      await expect(failed.ready).rejects.toThrow('sync addModule failure');

      const hA = startAuroraChoir(ctx, null, { workletUrl: 'mock://aurora-a.js' });
      await hA.ready;
      const hB = startAuroraChoir(ctx, null, { workletUrl: 'mock://aurora-b.js' });
      await hB.ready;
      expect(seenUrls).toEqual(['mock://aurora-a.js', 'mock://aurora-a.js', 'mock://aurora-b.js']);

      // Non-finite impulse arguments are sanitized before posting.
      hA.triggerCoronaGlint(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY);
      hA.triggerEclipseChime(Number.POSITIVE_INFINITY, Number.NaN);
      const lastGlint = posted.findLast((m) => m.type === 'glint');
      const lastChime = posted.findLast((m) => m.type === 'chime');
      expect(lastGlint).toEqual({ type: 'glint', strength: 0.75, pan: 0, pitchScale: 1 });
      expect(lastChime).toEqual({ type: 'chime', strength: 0.85, pan: 0 });

      // stats() resolves via 500 ms timeout instead of hanging forever.
      const timedOutPromise = hA.stats();
      await vi.advanceTimersByTimeAsync(500);
      expect((await timedOutPromise).blocks).toBe(0);

      // onprocessorerror flushes pending stats, closes port, disconnects, and blocks post-stop setSample mutation.
      const pendingBeforeCrash = hA.stats();
      capturedNodes[0]?.onprocessorerror?.();
      expect((await pendingBeforeCrash).blocks).toBe(0);
      expect(closePortCalls).toBe(1);
      expect(disconnectCalls).toBe(1);

      const intensityBefore = hA.sample.auroraIntensity;
      hA.setSample({ auroraIntensity: 0.99 });
      expect(hA.sample.auroraIntensity).toBe(intensityBefore);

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

  it('hardens AuroraChoirProcessor for true zero-alloc mono downmix (preserving hard-left energy), short extra channels, and duplicate registerProcessor survival', async () => {
    vi.resetModules();
    const g = globalThis as Record<string, unknown>;
    const prevBase = g.AudioWorkletProcessor;
    const prevReg = g.registerProcessor;
    const prevSr = g.sampleRate;
    const OrigFloat32Array = globalThis.Float32Array;
    try {
      let regCalls = 0;
      g.sampleRate = 1_000; // invalid < 8000 -> fallback 48_000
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

      // Verify mono output downmix preserves hard-left panned impulse energy (instead of overwriting L with R).
      const proc = new mod.AuroraChoirProcessor({
        processorOptions: {
          initialSample: {
            mode: 'polar-curtain',
            auroraIntensity: 0.8,
            nightFactor: 0.9,
            airDensity: 1,
            gain: 0.9,
          },
        },
      });
      proc.port.onmessage?.({ data: ['bad-array'] });
      proc.port.onmessage?.({ data: { type: 'glint', strength: 1, pan: -1, pitchScale: 1 } });

      const mono128 = new OrigFloat32Array(128);
      expect(proc.process([], [[mono128]])).toBe(true);
      let monoEnergy = 0;
      for (let i = 0; i < mono128.length; i++) {
        monoEnergy += Math.abs(mono128[i] ?? 0);
      }
      expect(monoEnergy).toBeGreaterThan(0);

      let f32Allocs = 0;
      const mono256 = new OrigFloat32Array(256);
      const stereoL = new OrigFloat32Array(128);
      const stereoR = new OrigFloat32Array(128);
      const shortExtra = new OrigFloat32Array(24);
      const F32Proxy = new Proxy(OrigFloat32Array, {
        construct(target, argArray, newTarget) {
          f32Allocs += 1;
          return Reflect.construct(target, argArray, newTarget);
        },
      });
      globalThis.Float32Array = F32Proxy;
      try {
        expect(proc.process([], [[mono128]])).toBe(true);
        expect(proc.process([], [[mono256]])).toBe(true);
        expect(proc.process([], [[stereoL, stereoR, shortExtra]])).toBe(true);
        expect(proc.process([], null as unknown as Float32Array[][])).toBe(true);
      } finally {
        globalThis.Float32Array = OrigFloat32Array;
      }
      expect(f32Allocs).toBe(0);

      proc.port.onmessage?.({ data: { type: 'stop' } });
      expect(proc.process([], [[mono128]])).toBe(false);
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
