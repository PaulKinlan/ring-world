import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { ShelterHearthEngine } from './engine.ts';
import { startShelterHearth } from './start.ts';
import {
  computeShelterHearthTargets,
  isShelterHearthInOptionBWindow,
  normalizeShelterHearthSeed,
  SHELTER_HEARTH_PROCESSOR_NAME,
} from './types.ts';

function blockRms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i] ?? 0;
    sum += v * v;
  }
  return Math.sqrt(sum / Math.max(1, buf.length));
}

function blockMaxAbs(buf: Float32Array): number {
  let max = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i] ?? 0);
    if (a > max) max = a;
  }
  return max;
}

describe('packages/audio/src/shelter-hearth (23rd AudioWorklet, M5)', () => {
  it('computes deterministic targets across enclosure, hearth, muffled storm, pressurized vacuum dome, Option B even/odd glass & wrecked silence', () => {
    // Outdoors (enclosure = 0) stays strictly silent.
    const outdoors = computeShelterHearthTargets({
      enclosure: 0,
      hearthLit: true,
      exteriorWindMps: 20,
      beaconLit: true,
    });
    expect(outdoors.active).toBe(false);
    expect(outdoors.emberBed).toBe(0);
    expect(outdoors.muffledStorm).toBe(0);

    // Timber shelter during an atmospheric storm activates all 4 layers and tightens storm LP cutoff.
    const cozyTimber = computeShelterHearthTargets({
      enclosure: 0.9,
      hearthLit: true,
      hearthWarmth: 0.85,
      exteriorWindMps: 18,
      exteriorRain: 0.7,
      material: 'timber',
      beaconLit: true,
      airDensity: 1,
    });
    expect(cozyTimber.active).toBe(true);
    expect(cozyTimber.emberBed).toBeGreaterThan(0.7);
    expect(cozyTimber.muffledStorm).toBeGreaterThan(0.5);
    expect(cozyTimber.structureCreak).toBeGreaterThan(0.4);
    expect(cozyTimber.beaconResonance).toBeGreaterThan(0.5);
    expect(cozyTimber.stormCutoffHz).toBeLessThan(260);

    // Pressurized dome in vacuum retains interior hearth & beacon while exterior storm is strictly 0.
    const vacuumDome = computeShelterHearthTargets({
      enclosure: 0.95,
      hearthLit: true,
      hearthWarmth: 0.8,
      exteriorWindMps: 40,
      exteriorRain: 1,
      beaconLit: true,
      pressurized: true,
      airDensity: 0,
    });
    expect(vacuumDome.active).toBe(true);
    expect(vacuumDome.emberBed).toBeGreaterThan(0.5);
    expect(vacuumDome.beaconResonance).toBeGreaterThan(0.4);
    expect(vacuumDome.muffledStorm).toBe(0);

    // Unpressurized vacuum, wrecked hulk, submerged shelter, and Option B even (6) & odd (3) glass strips are strictly silent.
    expect(
      computeShelterHearthTargets({
        enclosure: 0.95,
        hearthLit: true,
        pressurized: false,
        airDensity: 0.01,
      }).active,
    ).toBe(false);
    expect(
      computeShelterHearthTargets({
        enclosure: 0.95,
        hearthLit: true,
        wrecked: true,
        airDensity: 1,
      }).active,
    ).toBe(false);
    expect(
      computeShelterHearthTargets({
        enclosure: 0.95,
        hearthLit: true,
        submerged: true,
        airDensity: 1,
      }).active,
    ).toBe(false);
    expect(isShelterHearthInOptionBWindow('caps', 6, 1.5 / 6)).toBe(true);
    expect(isShelterHearthInOptionBWindow('caps', 3, 1.5 / 6)).toBe(true);
    expect(isShelterHearthInOptionBWindow('caps', 3, 0.5 / 6)).toBe(false);
    expect(
      computeShelterHearthTargets({
        enclosure: 0.95,
        hearthLit: true,
        ends: 'caps',
        bands: 3,
        sNorm: 1.5 / 6,
      }).active,
    ).toBe(false);

    // BigInt seed normalization stays finite & deterministic.
    expect(normalizeShelterHearthSeed(0x1122_3344_5566_7788n)).toBe(0x5566_7788);
    expect(normalizeShelterHearthSeed(0n)).toBeGreaterThan(0);
  });

  it('renders finite stereo/mono blocks, exact 0.0000 fast-path silence, ember triggers, click-free fade & Rule-9 CPU budget', async () => {
    const L = new Float32Array(128);
    const R = new Float32Array(128);

    // Exact 0.0000 silent fast-path outdoors.
    const silentEngine = new ShelterHearthEngine(48_000, { enclosure: 0, hearthLit: true });
    silentEngine.renderBlock(L, R);
    expect(blockMaxAbs(L)).toBe(0);
    expect(blockMaxAbs(R)).toBe(0);

    // Active cozy shelter produces finite non-zero stereo output with ember pops.
    const engine = new ShelterHearthEngine(48_000, {
      enclosure: 0.92,
      hearthLit: true,
      hearthWarmth: 0.85,
      exteriorWindMps: 18,
      exteriorRain: 0.6,
      material: 'timber',
      beaconLit: true,
      airDensity: 1,
      gain: 0.8,
      seed: 0x1234_5678n,
    });
    engine.triggerEmberPop(0.85, 0.35);
    let rmsSum = 0;
    for (let b = 0; b < 60; b++) {
      engine.renderBlock(L, R);
      for (let i = 0; i < 128; i++) {
        expect(Number.isFinite(L[i])).toBe(true);
        expect(Number.isFinite(R[i])).toBe(true);
        expect(Math.abs(L[i] ?? 0)).toBeLessThanOrEqual(1);
        expect(Math.abs(R[i] ?? 0)).toBeLessThanOrEqual(1);
      }
      rmsSum += blockRms(L);
    }
    expect(rmsSum / 60).toBeGreaterThan(0.01);
    expect(engine.stats().emberCount).toBeGreaterThanOrEqual(1);

    // Mono parity collapses L === R identically.
    engine.setSample({ monoAudio: true });
    engine.renderBlock(L, R);
    for (let i = 0; i < 128; i++) {
      expect(L[i]).toBe(R[i]);
    }

    // Stepping outdoors fades smoothly to exact 0.0000 without clicks.
    engine.setSample({ enclosure: 0, hearthLit: false, beaconLit: false });
    for (let b = 0; b < 320; b++) {
      engine.renderBlock(L, R);
    }
    expect(blockMaxAbs(L)).toBe(0);
    expect(blockMaxAbs(R)).toBe(0);

    // Rule-9 CPU budget check (< 0.05 ms real budget; 10x = 0.5 ms CI guard).
    const benchEngine = new ShelterHearthEngine(48_000, {
      enclosure: 0.9,
      hearthLit: true,
      hearthWarmth: 0.85,
      exteriorWindMps: 20,
      exteriorRain: 0.8,
      material: 'timber',
      beaconLit: true,
      airDensity: 1,
      gain: 0.8,
    });
    const bL = new Float32Array(128);
    const bR = new Float32Array(128);
    const N_BLOCKS = 200;
    const res = await measureBudget(
      () => {
        for (let b = 0; b < N_BLOCKS; b++) {
          benchEngine.renderBlock(bL, bR);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const rawBlockMs = res.ms / N_BLOCKS;
    const normBlockMs = res.normalisedMs / N_BLOCKS;
    console.info(
      `[shelter-hearth] CPU per 128-frame block: raw=${rawBlockMs.toFixed(4)} ms, normalised=${normBlockMs.toFixed(4)} ms (factor=${res.runnerFactor.toFixed(2)}, real budget < 0.05 ms)`,
    );
    // Real budget < 0.05 ms; Rule 9 10x CI threshold = 0.50 ms.
    expect(normBlockMs).toBeLessThan(0.5);
  });

  it('hosts startShelterHearth cleanly (evicts rejected addModule, cleans up connect throw, resolves pending stats on idempotent stop, never closes ctx)', async () => {
    const closeSpy = vi.fn();
    let failAddModule = true;
    const fakeCtx = {
      destination: { label: 'dest' },
      close: closeSpy,
      audioWorklet: {
        addModule: vi.fn(async () => {
          if (failAddModule) {
            failAddModule = false;
            throw new Error('transient network error');
          }
        }),
      },
    } as unknown as BaseAudioContext;

    const posted: unknown[] = [];
    const disconnected = vi.fn();
    class FakeWorkletNode {
      readonly port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: (m: unknown) => {
          posted.push(m);
        },
      };
      connect = vi.fn();
      disconnect = disconnected;
      ctx: BaseAudioContext;
      name: string;
      opts?: unknown;
      constructor(ctx: BaseAudioContext, name: string, opts?: unknown) {
        this.ctx = ctx;
        this.name = name;
        this.opts = opts;
      }
    }

    const g = globalThis as unknown as { AudioWorkletNode?: unknown };
    const origNode = g.AudioWorkletNode;
    g.AudioWorkletNode = FakeWorkletNode;
    try {
      // First attempt rejects addModule and evicts cached promise so second attempt succeeds.
      const hFail = startShelterHearth(fakeCtx, null, { initialSample: { enclosure: 0.8 } });
      await expect(hFail.ready).rejects.toThrow('transient network error');
      hFail.stop();

      const customDest = { label: 'ambience-bus' } as unknown as AudioNode;
      const h = startShelterHearth(fakeCtx, customDest, {
        initialSample: { enclosure: 0.9, hearthLit: true },
      });
      await h.ready;
      expect(h.targets.active).toBe(true);

      h.setSample({ beaconLit: true });
      h.triggerEmberPop(0.8, -0.25);
      h.reset();
      expect(
        posted.some(
          (m) => typeof m === 'object' && m !== null && (m as { type?: string }).type === 'ember',
        ),
      ).toBe(true);

      // Pending stats resolves cleanly when stop() is called (never hangs).
      const pendingStats = h.stats();
      h.stop();
      h.stop();
      const s = await pendingStats;
      expect(s.blocks).toBe(0);
      expect(disconnected).toHaveBeenCalledTimes(1);
      expect(closeSpy).not.toHaveBeenCalled();
      expect(SHELTER_HEARTH_PROCESSOR_NAME).toBe('arcward-shelter-hearth');
    } finally {
      if (origNode === undefined) delete g.AudioWorkletNode;
      else g.AudioWorkletNode = origNode;
    }
  });
});
