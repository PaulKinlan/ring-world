import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { ExcavationBedEngine } from './engine.ts';
import { startExcavationBed } from './start.ts';
import {
  computeExcavationBedTargets,
  EXCAVATION_BED_PROCESSOR_NAME,
  EXCAVATION_STRATA,
  emptyExcavationBedSample,
  normalizeExcavationBedSeed,
  sanitizeExcavationBedSample,
} from './types.ts';

function rms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i] ?? 0;
    sum += x * x;
  }
  return Math.sqrt(sum / Math.max(1, buf.length));
}

describe('packages/audio/src/excavation-bed (M5 Excavation, Stratum Fracture & Option B Glass Guard DSP)', () => {
  it('computes distinct stratum targets, idle silence & vacuum airborne-dust muting with solid tool conduction', () => {
    // Idle stays strictly silent.
    const idle = computeExcavationBedTargets(
      sanitizeExcavationBedSample({ digIntensity: 0, airDensity: 1 }, emptyExcavationBedSample()),
    );
    expect(idle.active).toBe(false);
    expect(idle.surfaceCrunch).toBe(0);
    expect(idle.airborneDust).toBe(0);
    expect(idle.solidConduct).toBe(0);

    // Distinct acoustic profiles across all 4 strata (`soil`, `basalt`, `calcite`, `builderAlloy`).
    const soil = computeExcavationBedTargets(
      sanitizeExcavationBedSample(
        { stratum: 'soil', digIntensity: 0.85, airDensity: 1 },
        emptyExcavationBedSample(),
      ),
    );
    const alloy = computeExcavationBedTargets(
      sanitizeExcavationBedSample(
        { stratum: 'builderAlloy', digIntensity: 0.85, airDensity: 1 },
        emptyExcavationBedSample(),
      ),
    );
    expect(soil.airborneDust).toBeGreaterThan(alloy.airborneDust);
    expect(alloy.alloyShimmer).toBeGreaterThan(0.5);
    expect(soil.alloyShimmer).toBe(0);
    expect(alloy.crunchHz).toBeGreaterThan(soil.crunchHz);

    // Hard vacuum strictly mutes airborne dust scatter while keeping attenuated solid tool conduction.
    const vacuumDig = computeExcavationBedTargets(
      sanitizeExcavationBedSample(
        { stratum: 'basalt', digIntensity: 0.9, airDensity: 0 },
        emptyExcavationBedSample(),
      ),
    );
    expect(vacuumDig.inVacuum).toBe(true);
    expect(vacuumDig.active).toBe(true);
    expect(vacuumDig.airborneDust).toBe(0);
    expect(vacuumDig.solidConduct).toBeGreaterThan(0.1);
    expect(vacuumDig.solidConduct).toBeLessThan(soil.solidConduct + 0.3);

    expect(EXCAVATION_STRATA.length).toBe(4);
    expect(normalizeExcavationBedSeed(9876543210987654321n)).toBeGreaterThan(0);
    expect(normalizeExcavationBedSeed('redwood-calderas')).toBeGreaterThan(0);
  });

  it('renders finite stereo/mono blocks, exact 0.0000 idle silence, fracture bursts, glass-guard pings & Rule-9 < 0.04 ms CPU budget', async () => {
    const engine = new ExcavationBedEngine(48_000, {
      stratum: 'builderAlloy',
      digIntensity: 0.85,
      depthM: 12,
      airDensity: 1,
      pan: 0.45,
      gain: 0.85,
      seed: 0x4242_1337,
    });
    const L = new Float32Array(128);
    const R = new Float32Array(128);

    for (let b = 0; b < 35; b++) engine.render(L, R);
    expect(rms(L)).toBeGreaterThan(0.01);
    expect(rms(R)).toBeGreaterThan(0.01);
    let stereoDiff = 0;
    for (let i = 0; i < 128; i++) {
      expect(Number.isFinite(L[i])).toBe(true);
      expect(Number.isFinite(R[i])).toBe(true);
      expect(Math.abs(L[i] ?? 0)).toBeLessThanOrEqual(1.0);
      expect(Math.abs(R[i] ?? 0)).toBeLessThanOrEqual(1.0);
      stereoDiff += Math.abs((L[i] ?? 0) - (R[i] ?? 0));
    }
    expect(stereoDiff).toBeGreaterThan(0.05);

    // Fracture bursts across all 4 strata + O'Neill Option B Glass-Bay Protection ping.
    expect(engine.triggerFractureBurst('calcite', 0.9, -0.35)).toBe(true);
    expect(engine.triggerGlassGuardPing(0.9, 0.25)).toBe(true);
    engine.render(L, R);
    const s = engine.stats();
    expect(s.burstCount).toBe(1);
    expect(s.glassGuardCount).toBe(1);
    expect(s.activeVoices).toBeGreaterThanOrEqual(2);

    // Mono fold-down yields identical L === R samples.
    engine.setSample({ monoAudio: true });
    for (let b = 0; b < 10; b++) engine.render(L, R);
    for (let i = 0; i < 128; i++) {
      expect(L[i]).toBe(R[i]);
    }

    // Idle reset renders exact 0.0000 fast-path.
    engine.setSample({ digIntensity: 0, monoAudio: false });
    engine.reset();
    engine.render(L, R);
    for (let i = 0; i < 128; i++) {
      expect(L[i]).toBe(0);
      expect(R[i]).toBe(0);
    }

    // Rule-9 CPU budget (< 0.04 ms real / 0.40 ms 10x CI guard per 128-frame block).
    engine.setSample({
      stratum: 'builderAlloy',
      digIntensity: 0.9,
      depthM: 25,
      airDensity: 1,
      pan: -0.3,
    });
    engine.triggerFractureBurst('basalt', 0.9, -0.2);
    engine.triggerGlassGuardPing(0.85, 0.2);
    const N_BLOCKS = 200;
    const budget = await measureBudget(
      () => {
        for (let b = 0; b < N_BLOCKS; b++) {
          engine.render(L, R);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const rawBlockMs = budget.ms / N_BLOCKS;
    const normBlockMs = budget.normalisedMs / N_BLOCKS;
    console.info(
      `[excavation-bed] CPU per 128-frame block: raw=${rawBlockMs.toFixed(4)} ms, normalised=${normBlockMs.toFixed(4)} ms (factor=${budget.runnerFactor.toFixed(2)}, real budget < 0.04 ms)`,
    );
    // Real budget < 0.04 ms/block; CI test guard at 10x (0.40 ms).
    expect(normBlockMs).toBeLessThan(0.4);
  });

  it('hosts startExcavationBed cleanly (evicts rejected addModule, posts burst & glass-guard, resolves pending stats on idempotent stop, never closes ctx)', async () => {
    const posted: unknown[] = [];
    const disconnect = vi.fn();
    const connect = vi.fn();
    let workletPortOnMessage: ((ev: MessageEvent) => void) | null = null;
    const origNode = (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode;

    (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = class FakeWorkletNode {
      readonly port = {
        get onmessage() {
          return workletPortOnMessage;
        },
        set onmessage(fn: ((ev: MessageEvent) => void) | null) {
          workletPortOnMessage = fn;
        },
        postMessage: (m: unknown) => {
          posted.push(m);
        },
      };
      constructor(_ctx: unknown, name: string) {
        expect(name).toBe(EXCAVATION_BED_PROCESSOR_NAME);
      }
      connect = connect;
      disconnect = disconnect;
    };

    try {
      let attempt = 0;
      const closeSpy = vi.fn();
      const fakeCtx = {
        destination: {},
        close: closeSpy,
        audioWorklet: {
          addModule: vi.fn(async () => {
            attempt++;
            if (attempt === 1) throw new Error('worklet unavailable');
          }),
        },
      } as unknown as BaseAudioContext;

      const failed = startExcavationBed(fakeCtx);
      await expect(failed.ready).rejects.toThrow('worklet unavailable');
      failed.stop();

      const handle = startExcavationBed(fakeCtx, undefined, {
        initialSample: { stratum: 'basalt', digIntensity: 0.7 },
      });
      await handle.ready;
      expect(connect).toHaveBeenCalledTimes(1);

      handle.setSample({ stratum: 'builderAlloy', digIntensity: 0.9 });
      handle.triggerFractureBurst('builderAlloy', 0.85, 0.2);
      handle.triggerGlassGuardPing(0.9, -0.1);
      expect(posted.some((m) => (m as { type?: string }).type === 'burst')).toBe(true);
      expect(posted.some((m) => (m as { type?: string }).type === 'glass-guard')).toBe(true);

      const pendingStats = handle.stats();
      handle.stop();
      handle.stop();
      const resolved = await pendingStats;
      expect(resolved.blocks).toBe(0);
      expect(disconnect).toHaveBeenCalledTimes(1);
      expect(closeSpy).not.toHaveBeenCalled();
    } finally {
      if (origNode === undefined) {
        delete (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode;
      } else {
        (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = origNode;
      }
    }
  });
});
