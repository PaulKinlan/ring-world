// Unit, DSP safety, Option B skylight transmission, Rule-9 CPU & lifecycle tests for
// `packages/audio/src/aurora-choir/` (`arcward-aurora-choir`, 29th procedural AudioWorklet, M3/M6).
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
});
