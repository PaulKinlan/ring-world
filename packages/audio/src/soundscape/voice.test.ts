import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { DEFAULT_AIR_THICKNESS_M, emptySoundscapeParams, type SoundscapeParams } from './params.ts';
import { SoundscapeVoice } from './voice.ts';

const RATE = 48_000;
const BLOCK = 128;

function renderBlocks(
  voice: SoundscapeVoice,
  blocks: number,
  heightM: number,
  speedMps: number,
  params: Readonly<SoundscapeParams>,
  windOverride = -1,
): { left: Float32Array; right: Float32Array } {
  const total = blocks * BLOCK;
  const left = new Float32Array(total);
  const right = new Float32Array(total);
  const bl = new Float32Array(BLOCK);
  const br = new Float32Array(BLOCK);
  for (let b = 0; b < blocks; b++) {
    voice.render(bl, br, BLOCK, heightM, speedMps, params, windOverride);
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

/** Measures energy inside a Goertzel band (55–180 Hz shear check). */
function bandPower(buf: Float32Array, start: number, freqsHz: readonly number[]): number {
  const n = buf.length - start;
  let total = 0;
  for (const f of freqsHz) {
    const w = (2 * Math.PI * f) / RATE;
    const coeff = 2 * Math.cos(w);
    let q1 = 0;
    let q2 = 0;
    for (let i = start; i < buf.length; i++) {
      const q0 = (buf[i] ?? 0) + coeff * q1 - q2;
      q2 = q1;
      q1 = q0;
    }
    const power = q1 * q1 + q2 * q2 - q1 * q2 * coeff;
    total += Math.max(0, power) / (n * n);
  }
  return total;
}

describe('SoundscapeVoice', () => {
  it('adds low-frequency (55-180 Hz) rim-wall shear steered by rimPan and collapsed cleanly in mono', () => {
    const base = { ...emptySoundscapeParams(), windGain: 0, waterGain: 0 };
    const quiet = renderBlocks(new SoundscapeVoice(RATE, 77, base), 300, 0, 0, base, 0);

    const rightWallParams = { ...base, rimProximity: 1, rimPan: 1 };
    const rightWall = renderBlocks(
      new SoundscapeVoice(RATE, 77, rightWallParams),
      350,
      0,
      0,
      rightWallParams,
      0,
    );
    const tail = Math.floor(rightWall.left.length * 0.4);
    const shearFreqs = [65, 95, 130, 165];
    const quietLow = bandPower(quiet.right, tail, shearFreqs);
    const wallLow = bandPower(rightWall.right, tail, shearFreqs);

    expect(quietLow).toBe(0);
    expect(wallLow).toBeGreaterThan(1e-4);
    expect(rms(rightWall.right, tail)).toBeGreaterThan(rms(rightWall.left, tail) * 3);

    const monoParams = { ...rightWallParams, mono: true };
    const monoWall = renderBlocks(
      new SoundscapeVoice(RATE, 77, monoParams),
      350,
      0,
      0,
      monoParams,
      0,
    );
    for (let i = 0; i < monoWall.left.length; i++) {
      expect(monoWall.left[i]).toBe(monoWall.right[i]);
    }
    expect(rms(monoWall.left, tail)).toBeGreaterThan(0.01);
  });

  it('activates upper-slab high-altitude hiss at 0.65 * airThicknessM and drops to exact 0 at lid or vacuum', () => {
    const base = { ...emptySoundscapeParams(), windGain: 1, waterGain: 0 };
    const surface = renderBlocks(new SoundscapeVoice(RATE, 11, base), 320, 0, 0, base, 0);
    const highAlt = renderBlocks(
      new SoundscapeVoice(RATE, 11, base),
      320,
      0.65 * DEFAULT_AIR_THICKNESS_M,
      0,
      base,
      0,
    );
    const tail = Math.floor(highAlt.left.length * 0.4);
    expect(highAlt.left[tail]).not.toBeNaN();
    expect(bandPower(highAlt.left, tail, [2200, 2900, 3600])).toBeGreaterThan(
      bandPower(surface.left, tail, [2200, 2900, 3600]) * 4,
    );

    const lid = renderBlocks(
      new SoundscapeVoice(RATE, 11, base, DEFAULT_AIR_THICKNESS_M),
      200,
      DEFAULT_AIR_THICKNESS_M,
      20,
      base,
    );
    const climbVoice = new SoundscapeVoice(RATE, 11, base, 0, 20);
    const climbLid = renderBlocks(climbVoice, 950, DEFAULT_AIR_THICKNESS_M, 20, base);
    const vacParams = { ...base, airDensity: 0, rimProximity: 1, highAltitude: 1, enclosure: 1 };
    const vacuum = renderBlocks(new SoundscapeVoice(RATE, 11, vacParams), 200, 500, 20, vacParams);
    expect(rms(lid.left, 0)).toBe(0);
    expect(rms(lid.right, 0)).toBe(0);
    expect(rms(climbLid.left, BLOCK * 850)).toBe(0);
    expect(rms(vacuum.left, BLOCK * 40)).toBe(0);
    expect(rms(vacuum.right, BLOCK * 40)).toBe(0);
  });

  it('increases cave reverb tail energy and triggers deterministic bounded drips inside enclosed caves', () => {
    const base = { ...emptySoundscapeParams(), waterGain: 0 };
    const open = renderBlocks(new SoundscapeVoice(RATE, 99, base), 400, 10, 8, base, 0.3);

    const caveParams = {
      ...base,
      enclosure: 0.9,
      caveDepth: 0.85,
      dripActivity: 0.95,
    };
    const voiceA = new SoundscapeVoice(RATE, 99, caveParams);
    const voiceB = new SoundscapeVoice(RATE, 99, caveParams);
    const caveA = renderBlocks(voiceA, 1600, 10, 8, caveParams, 0.3);
    const caveB = renderBlocks(voiceB, 1600, 10, 8, caveParams, 0.3);

    expect(voiceA.totalDripsTriggered).toBeGreaterThan(0);
    expect(voiceA.caveLevel).toBeGreaterThan(0.1);
    // Deterministic across matching seeds.
    expect(caveA.left[50_000]).toBe(caveB.left[50_000]);
    expect(caveA.right[50_000]).toBe(caveB.right[50_000]);

    // Reverb raises steady-state enclosed richness and caps samples safely within [-1, 1].
    let peak = 0;
    for (let i = 0; i < caveA.left.length; i++) {
      const l = caveA.left[i] ?? 0;
      const r = caveA.right[i] ?? 0;
      expect(Number.isFinite(l) && Number.isFinite(r)).toBe(true);
      peak = Math.max(peak, Math.abs(l), Math.abs(r));
    }
    expect(peak).toBeLessThanOrEqual(1);
    expect(rms(caveA.left, Math.floor(caveA.left.length * 0.5))).toBeGreaterThan(
      rms(open.left, Math.floor(open.left.length * 0.5)),
    );
  });

  it('quiets daytime warmth cleanly on daylight 1 -> 0 shadow-edge transitions without roaring spikes', () => {
    const dayParams = { ...emptySoundscapeParams(), waterGain: 0, daylight: 1 };
    const voice = new SoundscapeVoice(RATE, 55, dayParams, 300, 25);
    const warm = renderBlocks(voice, 300, 300, 25, dayParams);
    const dayBaselineRms = rms(warm.left, Math.floor(warm.left.length * 0.5));

    const nightParams = { ...dayParams, daylight: 0 };
    const winBlocks = 32;
    for (let step = 0; step < 12; step++) {
      const seg = renderBlocks(voice, winBlocks, 300, 25, nightParams);
      const segRms = rms(seg.left);
      // Enforces 25-audio.md: shadow boundary never emits pressure gust louder than daytime baseline.
      expect(segRms).toBeLessThanOrEqual(dayBaselineRms * 1.05);
      if (step >= 10) {
        expect(segRms).toBeLessThan(dayBaselineRms * 0.78);
      }
    }
  });

  it('guards non-finite or out-of-range sampleRate and frame counts and meets < 0.25 ms quantum CPU budget', async () => {
    for (const badRate of [Number.NaN, Number.POSITIVE_INFINITY, 0, -48_000]) {
      const v = new SoundscapeVoice(badRate, 1);
      expect(v.sampleRate).toBe(48_000);
      const l = new Float32Array(BLOCK);
      const r = new Float32Array(BLOCK);
      v.render(l, r, Number.NaN, 0, 0, emptySoundscapeParams());
      v.render(l, r, -5, 0, 0, emptySoundscapeParams());
      v.render(l, r, 1e9, 0, 0, emptySoundscapeParams());
      expect(Number.isFinite(l[0] ?? 0)).toBe(true);
    }

    const active = {
      ...emptySoundscapeParams(),
      rimProximity: 0.8,
      rimPan: -0.4,
      highAltitude: 0.6,
      enclosure: 0.85,
      caveDepth: 0.7,
      dripActivity: 0.8,
      waterProximity: 0.7,
      waterFlow: 0.6,
    };
    const voice = new SoundscapeVoice(RATE, 123, active, 1200, 22);
    const left = new Float32Array(BLOCK);
    const right = new Float32Array(BLOCK);

    const N = 200;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          voice.render(left, right, BLOCK, 1200, 22, active);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 25 },
    );
    const rawMs = m.ms / N;
    const normMs = m.normalisedMs / N;
    console.info(
      `[soundscape bench] 128-frame stereo render: raw=${rawMs.toFixed(4)} ms, norm=${normMs.toFixed(4)} ms (runner ${m.runnerFactor.toFixed(2)}x, budget < 0.25 ms)`,
    );
    // Real budget: < 0.25 ms/quantum; CI test guard is 10x = 2.5 ms per AGENTS.md rule 9.
    expect(normMs).toBeLessThan(2.5);
  });

  it('preserves hard-right rim shear and waterfall layers when rendering to a single-channel (right === null) output', () => {
    const hardRightParams = {
      ...emptySoundscapeParams(),
      windGain: 0,
      waterGain: 1,
      rimGain: 1,
      rimProximity: 1,
      rimPan: 1,
      waterfallProximity: 1,
      waterfallPan: 1,
      mono: false,
    };
    const initSilent = { ...emptySoundscapeParams(), windGain: 0, waterGain: 0 };
    const vNull = new SoundscapeVoice(RATE, 77, initSilent, 0, 0);
    const vMono = new SoundscapeVoice(RATE, 77, initSilent, 0, 0);
    const lNull = new Float32Array(BLOCK);
    const lMono = new Float32Array(BLOCK);
    const rMono = new Float32Array(BLOCK);
    let maxDiff = 0;
    let sumSq = 0;
    for (let b = 0; b < 96; b++) {
      vNull.render(lNull, null, BLOCK, 0, 0, hardRightParams);
      vMono.render(lMono, rMono, BLOCK, 0, 0, { ...hardRightParams, mono: true });
      for (let i = 0; i < BLOCK; i++) {
        const a = lNull[i] ?? 0;
        const c = lMono[i] ?? 0;
        sumSq += a * a;
        maxDiff = Math.max(maxDiff, Math.abs(a - c));
      }
    }
    expect(Math.sqrt(sumSq / (96 * BLOCK))).toBeGreaterThan(0.02);
    expect(maxDiff).toBeLessThan(1e-6);
  });

  it('initializes cave enclosure shelter without a block-0 wind jump and guards nullish left/params', () => {
    const open = { ...emptySoundscapeParams(), waterGain: 0, enclosure: 0, caveGain: 0 };
    const cave = { ...open, enclosure: 1 };
    const vOpen = new SoundscapeVoice(RATE, 31, open, 400, 20);
    const vCave = new SoundscapeVoice(RATE, 31, cave, 400, 20);

    // Constructor should initialize AmbienceVoice with enclosure shelter so block 0 has no wind spike.
    expect(vCave.windLevel).toBeLessThan(vOpen.windLevel * 0.6);

    // Nullish left buffer and nullish params must not throw.
    expect(() =>
      vCave.render(null as unknown as Float32Array, null, BLOCK, 0, 0, cave),
    ).not.toThrow();
    const l = new Float32Array(BLOCK);
    expect(() =>
      vCave.render(l, null, BLOCK, 0, 0, null as unknown as SoundscapeParams),
    ).not.toThrow();
    expect(Number.isFinite(l[0] ?? Number.NaN)).toBe(true);
  });
});
