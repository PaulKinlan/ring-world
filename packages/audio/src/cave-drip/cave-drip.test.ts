import { obs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CaveDripEngine } from './engine.ts';
import { startCaveDrip } from './start.ts';
import {
  CAVE_ACOUSTIC_THEMES,
  computeCaveDripTargets,
  emptyCaveDripSample,
  isCaveAcousticTheme,
  mergeCaveDripSample,
  normalizeCaveDripSeed,
} from './types.ts';

describe('packages/audio/src/cave-drip (28th AudioWorklet, M3 Karst & Undercroft)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('maps cavern themes, depth darkening, Option B glass honesty & vacuum silence cleanly', () => {
    expect(CAVE_ACOUSTIC_THEMES).toHaveLength(5);
    expect(isCaveAcousticTheme('karst-cenote')).toBe(true);
    expect(isCaveAcousticTheme('metal-vault')).toBe(true);
    expect(isCaveAcousticTheme('unknown')).toBe(false);
    expect(normalizeCaveDripSeed(0x1234_5678_9abc_def0n)).toBe(0x9abc_def0);
    expect(normalizeCaveDripSeed('limestone-cenotes-v1')).toBeGreaterThan(0);

    // Outdoors (`enclosure = 0`) stays inactive.
    const outdoor = computeCaveDripTargets(emptyCaveDripSample());
    expect(outdoor.active).toBe(false);
    expect(outdoor.cavernDraft).toBe(0);
    expect(outdoor.dripRateHz).toBe(0);
    expect(outdoor.undercroftHum).toBe(0);

    // Karst cenote cavern produces draft + fast drip rate; deeper vault produces stronger undercroft hum & darker draft.
    const cenote = computeCaveDripTargets(
      mergeCaveDripSample(emptyCaveDripSample(), {
        theme: 'karst-cenote',
        enclosure: 0.85,
        wetness: 0.9,
        depthM: 30,
        airDensity: 1,
      }),
    );
    const vault = computeCaveDripTargets(
      mergeCaveDripSample(emptyCaveDripSample(), {
        theme: 'metal-vault',
        enclosure: 0.9,
        wetness: 0.3,
        depthM: 180,
        undercroft: 0.95,
        airDensity: 1,
      }),
    );
    expect(cenote.active).toBe(true);
    expect(cenote.dripRateHz).toBeGreaterThan(vault.dripRateHz);
    expect(vault.undercroftHum).toBeGreaterThan(cenote.undercroftHum);
    expect(vault.draftHz).toBeLessThan(cenote.draftHz);

    // O'Neill Option B glass bays and hard vacuum enforce strict 0.0000 silence.
    const optB = computeCaveDripTargets(
      mergeCaveDripSample(emptyCaveDripSample(), {
        enclosure: 0.95,
        wetness: 0.9,
        airDensity: 1,
        inOptionBWindow: true,
      }),
    );
    expect(optB.active).toBe(false);
    expect(optB.cavernDraft).toBe(0);

    const vac = computeCaveDripTargets(
      mergeCaveDripSample(emptyCaveDripSample(), {
        enclosure: 0.95,
        wetness: 0.9,
        undercroft: 0.9,
        airDensity: 0,
      }),
    );
    expect(vac.active).toBe(false);
    expect(vac.vacuumSilent).toBe(true);
  });

  it('renders finite stereo/mono blocks, exact 0.0000 outdoor/vacuum fast-path silence, drip & rumble voices & Rule-9 CPU budget', async () => {
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);

    // 1. Exact 0.0000 silent fast-path outdoors and in vacuum.
    const idleEng = new CaveDripEngine(48_000, { enclosure: 0, airDensity: 1 });
    idleEng.renderBlock(outL, outR);
    for (let i = 0; i < 128; i++) {
      expect(outL[i]).toBe(0);
      expect(outR[i]).toBe(0);
    }

    const vacEng = new CaveDripEngine(48_000, {
      enclosure: 0.9,
      wetness: 0.9,
      undercroft: 0.9,
      airDensity: 0,
    });
    vacEng.triggerCaveDrip(1, 0, 1);
    vacEng.triggerRockfallRumble(1, 0);
    vacEng.renderBlock(outL, outR);
    for (let i = 0; i < 128; i++) {
      expect(outL[i]).toBe(0);
      expect(outR[i]).toBe(0);
    }

    // 2. Active cavern synthesis with explicit drip + rockfall rumble produces bounded finite stereo & mono parity.
    const eng = new CaveDripEngine(48_000, {
      theme: 'karst-cenote',
      enclosure: 0.85,
      wetness: 0.85,
      depthM: 45,
      undercroft: 0.65,
      airDensity: 1,
      seed: 0x6c4a_2e91,
    });
    eng.triggerCaveDrip(0.9, -0.5, 1.15);
    eng.triggerRockfallRumble(0.8, 0.35);

    let peak = 0;
    for (let b = 0; b < 32; b++) {
      eng.renderBlock(outL, outR);
      for (let i = 0; i < 128; i++) {
        const l = outL[i] ?? 0;
        const r = outR[i] ?? 0;
        expect(Number.isFinite(l)).toBe(true);
        expect(Number.isFinite(r)).toBe(true);
        expect(Math.abs(l)).toBeLessThanOrEqual(0.99);
        expect(Math.abs(r)).toBeLessThanOrEqual(0.99);
        peak = Math.max(peak, Math.abs(l), Math.abs(r));
      }
    }
    expect(peak).toBeGreaterThan(0.01);
    expect(eng.stats().dripCount).toBeGreaterThanOrEqual(1);
    expect(eng.stats().rumbleCount).toBe(1);

    eng.setSample({ monoAudio: true });
    eng.renderBlock(outL, outR);
    for (let i = 0; i < 128; i++) {
      expect(outL[i]).toBe(outR[i]);
    }

    // 3. Rule-9 CPU budget (< 0.05 ms real / 0.5 ms 10x CI cap).
    eng.setSample({ monoAudio: false });
    for (let i = 0; i < 4; i++) eng.triggerCaveDrip(0.8, (i - 1.5) * 0.4, 1);
    eng.triggerRockfallRumble(0.75, 0);
    const res = await measureBudget(
      () => {
        for (let b = 0; b < 64; b++) eng.renderBlock(outL, outR);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const rawBlockMs = res.ms / 64;
    const normBlockMs = res.normalisedMs / 64;
    console.info(
      `[cave-drip] CPU per 128-frame block: raw=${rawBlockMs.toFixed(4)} ms, normalised=${normBlockMs.toFixed(4)} ms (factor=${res.runnerFactor.toFixed(2)}, real budget < 0.05 ms)`,
    );
    expect(normBlockMs).toBeLessThan(0.5);
  });

  it('hosts startCaveDrip cleanly (evicts rejected addModule, resolves pending stats on idempotent stop, never closes ctx)', async () => {
    let failAdd = true;
    let closeCount = 0;
    const posted: unknown[] = [];

    class FakeWorkletNode {
      readonly port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage(msg: unknown) {
          posted.push(msg);
        },
      };
      connect = vi.fn();
      disconnect = vi.fn();
    }
    vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);

    const ctx = {
      destination: {},
      audioWorklet: {
        addModule: vi.fn(async () => {
          if (failAdd) {
            failAdd = false;
            throw new Error('transient worklet error');
          }
        }),
      },
      close: () => {
        closeCount++;
      },
    } as unknown as BaseAudioContext;

    const failed = startCaveDrip(ctx, null, { workletUrl: 'fake://cave-drip.js' });
    await expect(failed.ready).rejects.toThrow('transient worklet error');

    const handle = startCaveDrip(ctx, null, {
      workletUrl: 'fake://cave-drip.js',
      initialSample: { enclosure: 0.8, wetness: 0.7 },
    });
    await handle.ready;
    handle.triggerCaveDrip(0.85, -0.3, 1.1);
    handle.triggerRockfallRumble(0.7, 0.2);
    handle.reset();
    const pendingStats = handle.stats();
    handle.stop();
    handle.stop();
    const resolved = await pendingStats;
    expect(resolved.blocks).toBe(0);
    expect(closeCount).toBe(0);
    expect(posted.some((m) => (m as { type?: string }).type === 'drip')).toBe(true);
    expect(posted.some((m) => (m as { type?: string }).type === 'rumble')).toBe(true);
    expect(posted.some((m) => (m as { type?: string }).type === 'stop')).toBe(true);
  });

  it('hardens startCaveDrip against closed AudioContext, per-URL cache, stats timeout, onprocessorerror, throwing obs.error, post-stop setSample, and non-finite impulses', async () => {
    const prevNode = (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode;
    const obsSpy = vi.spyOn(obs, 'error').mockImplementation(() => {
      throw new Error('obs unavailable');
    });
    vi.useFakeTimers();
    try {
      const posted: Array<Record<string, unknown>> = [];
      let closePortCalls = 0;
      let disconnectCalls = 0;
      const capturedNodes: Array<{ onprocessorerror: ((ev?: Event) => void) | null }> = [];

      (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = class FakeNode {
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
      const closedHandle = startCaveDrip(closedCtx, null, null);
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

      const failed = startCaveDrip(ctx, null, { workletUrl: 'mock://cave-a.js' });
      await expect(failed.ready).rejects.toThrow('sync addModule failure');

      const hA = startCaveDrip(ctx, null, { workletUrl: 'mock://cave-a.js' });
      await hA.ready;
      const hB = startCaveDrip(ctx, null, { workletUrl: 'mock://cave-b.js' });
      await hB.ready;
      expect(seenUrls).toEqual(['mock://cave-a.js', 'mock://cave-a.js', 'mock://cave-b.js']);

      // Non-finite impulse arguments are clamped before posting.
      hA.triggerCaveDrip(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY);
      hA.triggerRockfallRumble(Number.POSITIVE_INFINITY, Number.NaN);
      const lastDrip = posted.findLast((m) => m.type === 'drip');
      const lastRumble = posted.findLast((m) => m.type === 'rumble');
      expect(lastDrip).toEqual({ type: 'drip', strength: 0.72, pan: 0, pitchScale: 1 });
      expect(lastRumble).toEqual({ type: 'rumble', strength: 0.68, pan: 0 });

      // stats() resolves via 500 ms timeout instead of hanging forever.
      const timedOutPromise = hA.stats();
      await vi.advanceTimersByTimeAsync(500);
      expect((await timedOutPromise).blocks).toBe(0);

      // onprocessorerror flushes pending stats, closes port, disconnects, and prevents post-stop setSample mutation.
      const pendingBeforeCrash = hA.stats();
      const firstNode = capturedNodes[0];
      expect(typeof firstNode?.onprocessorerror).toBe('function');
      firstNode?.onprocessorerror?.();
      expect((await pendingBeforeCrash).blocks).toBe(0);
      expect(closePortCalls).toBe(1);
      expect(disconnectCalls).toBe(1);

      const enclosureBefore = hA.sample.enclosure;
      hA.setSample({ enclosure: 0.99 });
      expect(hA.sample.enclosure).toBe(enclosureBefore);

      hB.stop();
      expect(closePortCalls).toBe(2);
      expect(disconnectCalls).toBe(2);
    } finally {
      vi.useRealTimers();
      obsSpy.mockRestore();
      if (prevNode === undefined) {
        delete (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode;
      } else {
        (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = prevNode;
      }
    }
  });

  it('hardens CaveDripProcessor for zero-alloc mono/extra-channel process(), malformed inputs, and duplicate registerProcessor survival', async () => {
    vi.resetModules();
    const g = globalThis as Record<string, unknown>;
    const prevBase = g.AudioWorkletProcessor;
    const prevReg = g.registerProcessor;
    const prevSr = g.sampleRate;
    const OrigFloat32Array = globalThis.Float32Array;
    try {
      let regCalls = 0;
      g.sampleRate = 400; // invalid < 8000 -> fallback 48_000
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

      const proc = new mod.CaveDripProcessor({
        processorOptions: ['not-an-object'] as unknown as Record<string, unknown>,
      });
      proc.port.onmessage?.({ data: ['bad-array'] });
      proc.port.onmessage?.({
        data: { type: 'sample', patch: { enclosure: 0.9, wetness: 0.8, gain: 0.8 } },
      });
      proc.port.onmessage?.({
        data: { type: 'drip', strength: Number.NaN, pan: Number.POSITIVE_INFINITY, pitchScale: 1 },
      });

      // Warm up one block before measuring steady-state Float32Array allocations.
      const out128 = new OrigFloat32Array(128);
      expect(proc.process([], [[out128]])).toBe(true);

      let f32Allocs = 0;
      const out256 = new OrigFloat32Array(256);
      const shortExtra = new OrigFloat32Array(32);
      const F32Proxy = new Proxy(OrigFloat32Array, {
        construct(target, argArray, newTarget) {
          f32Allocs += 1;
          return Reflect.construct(target, argArray, newTarget);
        },
      });
      globalThis.Float32Array = F32Proxy;
      try {
        expect(proc.process([], [[out128]])).toBe(true);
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
