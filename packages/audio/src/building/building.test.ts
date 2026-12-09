// Deterministic acoustic contrast, lazy gate, vacuum silence & CPU budget tests (#1453).
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startBuildingAudio } from './start.ts';
import {
  BUDGET_BUILDING_AUDIO_BLOCK_MS,
  type BuildingAudioCueEvent,
  emptyBuildingAudioParams,
  formatBuildingCue,
} from './types.ts';
import { BuildingVoice } from './voice.ts';

const RATE = 48_000;
const BLOCK = 128;

function renderBlocks(
  voice: BuildingVoice,
  blocks: number,
  params = emptyBuildingAudioParams(),
): { left: Float32Array; right: Float32Array } {
  const total = blocks * BLOCK;
  const left = new Float32Array(total);
  const right = new Float32Array(total);
  const bl = new Float32Array(BLOCK);
  const br = new Float32Array(BLOCK);
  for (let b = 0; b < blocks; b++) {
    voice.render(bl, br, BLOCK, params);
    left.set(bl, b * BLOCK);
    right.set(br, b * BLOCK);
  }
  return { left, right };
}

function rms(buf: Float32Array, start = 0, end = buf.length): number {
  let sum = 0;
  const count = Math.max(1, end - start);
  for (let i = start; i < end; i++) {
    const v = buf[i] ?? 0;
    sum += v * v;
  }
  return Math.sqrt(sum / count);
}

function highFreqRatio(buf: Float32Array): number {
  let diffSum = 0;
  let totalSum = 0;
  for (let i = 1; i < buf.length; i++) {
    const v = buf[i] ?? 0;
    const prev = buf[i - 1] ?? 0;
    const d = v - prev;
    diffSum += d * d;
    totalSum += v * v;
  }
  return totalSum > 1e-12 ? Math.sqrt(diffSum / totalSum) : 0;
}

describe('BuildingVoice modular placement & shelter wind muffling (#1453)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('produces spectrally distinct transients per structural part and silences in vacuum', () => {
    const base = emptyBuildingAudioParams();
    const timber = new BuildingVoice(RATE, 11, base);
    const alloy = new BuildingVoice(RATE, 11, base);
    timber.trigger('timber-beam', 'place', 0, 1);
    alloy.trigger('alloy-strut', 'place', 0, 1);

    const outTimber = renderBlocks(timber, 90, base);
    const outAlloy = renderBlocks(alloy, 90, base);
    expect(rms(outTimber.left)).toBeGreaterThan(0.05);
    expect(rms(outAlloy.left)).toBeGreaterThan(0.05);
    expect(highFreqRatio(outAlloy.left)).toBeGreaterThan(highFreqRatio(outTimber.left) * 2.0);

    // Mono collapses left & right identically.
    const monoParams = { ...base, mono: true };
    const monoVoice = new BuildingVoice(RATE, 11, monoParams);
    monoVoice.trigger('shelter-beacon', 'place', 0.85, 0.9);
    const outMono = renderBlocks(monoVoice, 60, monoParams);
    for (let i = 0; i < outMono.left.length; i++) {
      expect(outMono.left[i]).toBe(outMono.right[i]);
    }

    // Vacuum yields exact zero silence.
    const vacParams = { ...base, windStrength: 0.9, airDensity: 0 };
    const vacVoice = new BuildingVoice(RATE, 11, vacParams);
    vacVoice.trigger('stone-wall', 'place', 0, 1);
    const outVac = renderBlocks(vacVoice, 40, vacParams);
    expect(rms(outVac.left)).toBe(0);
    expect(rms(outVac.right)).toBe(0);
  });

  it('muffles exterior wind inside enclosed shelters and emits directional cues lazily', async () => {
    const windyOpen = { ...emptyBuildingAudioParams(), windStrength: 0.9, shelterEnclosure: 0 };
    const windyShelter = {
      ...emptyBuildingAudioParams(),
      windStrength: 0.9,
      shelterEnclosure: 1,
    };
    const vOpen = new BuildingVoice(RATE, 77, windyOpen);
    const vShelter = new BuildingVoice(RATE, 77, windyShelter);
    const outOpen = renderBlocks(vOpen, 120, windyOpen);
    const outShelter = renderBlocks(vShelter, 120, windyShelter);
    expect(rms(outOpen.left)).toBeGreaterThan(rms(outShelter.left) * 1.8);
    expect(highFreqRatio(outOpen.left)).toBeGreaterThan(highFreqRatio(outShelter.left) * 1.4);

    // Inactive handle creates zero AudioWorkletNodes until explicitly triggered.
    const original = globalThis.AudioWorkletNode;
    let nodesCreated = 0;
    class FakeNode {
      port = { onmessage: null, postMessage: vi.fn(), close: vi.fn() };
      onprocessorerror = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor() {
        nodesCreated++;
      }
    }
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = FakeNode;
    const cues: BuildingAudioCueEvent[] = [];

    try {
      const ctx = {
        sampleRate: RATE,
        currentTime: 0,
        destination: {},
        createGain: () => ({
          gain: { value: 0.55, setTargetAtTime: vi.fn() },
          connect: vi.fn(),
          disconnect: vi.fn(),
        }),
        audioWorklet: { addModule: vi.fn().mockResolvedValue(undefined) },
      } as unknown as BaseAudioContext;

      const idle = startBuildingAudio(ctx, { active: false, onCue: (c) => cues.push(c) });
      await idle.ready;
      expect(nodesCreated).toBe(0);
      expect(idle.active).toBe(false);

      idle.triggerPlacement('roof-slate', -0.7, true, 0.9);
      await idle.ready;
      expect(nodesCreated).toBe(1);
      expect(idle.active).toBe(true);
      expect(cues).toEqual([formatBuildingCue('roof-slate', 'place', -0.7, true)]);
      idle.stop();
      expect(idle.active).toBe(false);
    } finally {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    }
  });

  it('meets <= 0.25 ms 128-frame stereo block CPU budget via measureBudget', async () => {
    const params = {
      ...emptyBuildingAudioParams(),
      windStrength: 0.8,
      shelterEnclosure: 0.65,
      beaconWarmth: 0.5,
    };
    const voice = new BuildingVoice(RATE, 901, params);
    voice.trigger('timber-beam', 'place', -0.5, 0.9);
    voice.trigger('alloy-strut', 'place', 0.4, 0.85);
    const left = new Float32Array(BLOCK);
    const right = new Float32Array(BLOCK);
    const QUANTA = 200;

    // Real budget: <= 0.25 ms/block; CI guard 10x = 2.5 ms per AGENTS.md rule 9.
    const m = await measureBudget(
      () => {
        for (let i = 0; i < QUANTA; i++) {
          if (i % 60 === 0) voice.trigger('stone-wall', 'place', 0.2, 0.9);
          voice.render(left, right, BLOCK, params);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    const perBlockNormMs = m.normalisedMs / QUANTA;
    console.info(
      `[building audio bench] 128-frame stereo parts+shelter raw=${(m.ms / QUANTA).toFixed(4)} ms normalised=${perBlockNormMs.toFixed(4)} ms factor=${m.runnerFactor.toFixed(2)} (budget <= ${BUDGET_BUILDING_AUDIO_BLOCK_MS} ms)`,
    );
    expect(perBlockNormMs).toBeLessThanOrEqual(BUDGET_BUILDING_AUDIO_BLOCK_MS * 10);
  });
});
