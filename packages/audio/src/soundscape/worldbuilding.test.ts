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

function maxStepDelta(buf: Float32Array): number {
  let maxD = 0;
  for (let i = 1; i < buf.length; i++) {
    const d = Math.abs((buf[i] ?? 0) - (buf[i - 1] ?? 0));
    if (d > maxD) maxD = d;
  }
  return maxD;
}

describe('SoundscapeVoice M2 living-world acoustics & DSP hardening (#1131, #1132)', () => {
  it('drains cave reverb cleanly to inactive after exiting a cave and avoids click discontinuities on dripTrim/submersion steps', () => {
    const caveParams: SoundscapeParams = {
      ...emptySoundscapeParams(),
      enclosure: 0.9,
      caveDepth: 0.85,
      dripActivity: 1,
    };
    const voice = new SoundscapeVoice(RATE, 313, caveParams);
    expect(voice.reverbActive).toBe(false);

    // Run inside cave long enough for drips and reverb tail to build up.
    renderBlocks(voice, 600, 10, 4, caveParams, 0.35);
    expect(voice.reverbActive).toBe(true);
    expect(voice.totalDripsTriggered).toBeGreaterThan(0);

    // Step abruptly out of cave + mute caveGain + submerge mid-render: output must stay click-free.
    const exitParams: SoundscapeParams = {
      ...emptySoundscapeParams(),
      enclosure: 0,
      caveDepth: 0,
      dripActivity: 0,
      caveGain: 0,
    };
    const exitSeg = renderBlocks(voice, 1200, 10, 4, exitParams, 0.35);
    expect(maxStepDelta(exitSeg.left)).toBeLessThan(0.28);
    expect(maxStepDelta(exitSeg.right)).toBeLessThan(0.28);
    // Reverb must release its active state once wet mix finishes fading out (no permanent leak).
    expect(voice.reverbActive).toBe(false);
    expect(voice.caveLevel).toBe(0);
  });

  it('synthesizes spatial waterfall roar steered by waterfallPan and collapsed identically in mono', () => {
    const base: SoundscapeParams = { ...emptySoundscapeParams(), windGain: 0, waterGain: 1 };
    const quiet = renderBlocks(new SoundscapeVoice(RATE, 42, base), 220, 10, 0, base, 0);
    const wfRight: SoundscapeParams = { ...base, waterfallProximity: 1, waterfallPan: 1 };
    const rightOut = renderBlocks(new SoundscapeVoice(RATE, 42, wfRight), 320, 10, 0, wfRight, 0);
    const tail = Math.floor(rightOut.left.length * 0.45);

    expect(rms(quiet.left, tail)).toBe(0);
    expect(rms(rightOut.right, tail)).toBeGreaterThan(0.02);
    expect(rms(rightOut.right, tail)).toBeGreaterThan(rms(rightOut.left, tail) * 3);

    const monoOut = renderBlocks(
      new SoundscapeVoice(RATE, 42, { ...wfRight, mono: true }),
      320,
      10,
      0,
      { ...wfRight, mono: true },
      0,
    );
    for (let i = 0; i < monoOut.left.length; i++) {
      expect(monoOut.left[i]).toBe(monoOut.right[i]);
    }
    expect(rms(monoOut.left, tail)).toBeGreaterThan(0.01);

    // Vacuum + dry waterfall stays completely silent.
    const vacOut = renderBlocks(
      new SoundscapeVoice(RATE, 42, { ...wfRight, airDensity: 0 }),
      160,
      10,
      0,
      { ...wfRight, airDensity: 0 },
      0,
    );
    expect(rms(vacOut.left)).toBe(0);
    expect(rms(vacOut.right)).toBe(0);
  });

  it('adds living-world foliage rustle and deterministic biome chorus that hush cleanly across shadow edges', () => {
    const bare: SoundscapeParams = {
      ...emptySoundscapeParams(),
      windGain: 1,
      waterGain: 0,
      daylight: 1,
    };
    const lush: SoundscapeParams = {
      ...bare,
      foliageRustle: 0.9,
      biomeChorus: 0.95,
      biomeGain: 1,
    };
    const bareOut = renderBlocks(new SoundscapeVoice(RATE, 88, bare), 600, 10, 4, bare, 0.4);
    const voiceA = new SoundscapeVoice(RATE, 88, lush);
    const voiceB = new SoundscapeVoice(RATE, 88, lush);
    const lushA = renderBlocks(voiceA, 900, 10, 4, lush, 0.4);
    const lushB = renderBlocks(voiceB, 900, 10, 4, lush, 0.4);

    expect(voiceA.totalChorusTriggered).toBeGreaterThan(0);
    expect(voiceA.foliageLevel).toBeGreaterThan(0.01);
    expect(lushA.left[40_000]).toBe(lushB.left[40_000]);
    expect(lushA.right[40_000]).toBe(lushB.right[40_000]);

    const dayRms = rms(lushA.left, Math.floor(lushA.left.length * 0.4));
    expect(dayRms).toBeGreaterThan(rms(bareOut.left, Math.floor(bareOut.left.length * 0.4)));

    // Shadow-edge crossing (daylight 1 -> 0) must strictly quiet living biome layers without spiking.
    const shadowParams: SoundscapeParams = { ...lush, daylight: 0 };
    for (let step = 0; step < 10; step++) {
      const seg = renderBlocks(voiceA, 48, 10, 4, shadowParams, 0.4);
      expect(rms(seg.left)).toBeLessThanOrEqual(dayRms * 1.1);
      if (step >= 8) {
        expect(rms(seg.left)).toBeLessThan(dayRms * 0.82);
      }
    }

    // Muting biomeGain removes foliage & chorus layers cleanly.
    const mutedLush = new SoundscapeVoice(RATE, 88, { ...lush, windGain: 0, biomeGain: 0 });
    const mutedOut = renderBlocks(mutedLush, 240, 10, 4, { ...lush, windGain: 0, biomeGain: 0 }, 0);
    expect(rms(mutedOut.left)).toBe(0);
    expect(mutedLush.totalChorusTriggered).toBe(0);
  });

  it('engages canyon cliff slapback and high-speed craft slipstream while staying silent above the air lid', () => {
    const base: SoundscapeParams = { ...emptySoundscapeParams(), windGain: 1, waterGain: 0 };
    const canyonVoice = new SoundscapeVoice(RATE, 55, { ...base, cliffEcho: 0.85 });
    renderBlocks(canyonVoice, 300, 15, 6, { ...base, cliffEcho: 0.85 }, 0.35);
    expect(canyonVoice.caveLevel).toBeGreaterThan(0.15);
    expect(canyonVoice.reverbActive).toBe(true);

    // High-speed personal ship flight activates aerodynamic slipstream cleanly inside the air slab.
    const slow = renderBlocks(new SoundscapeVoice(RATE, 55, base, 500, 10), 300, 500, 10, base);
    const fastVoice = new SoundscapeVoice(RATE, 55, base, 500, 320);
    const fast = renderBlocks(fastVoice, 300, 500, 320, base);
    const tail = Math.floor(fast.left.length * 0.45);
    expect(fastVoice.craftLevel).toBeGreaterThan(0.05);
    expect(rms(fast.left, tail)).toBeGreaterThan(rms(slow.left, tail) * 1.35);

    // Above the air lid (space flight), slipstream and all airborne layers drop to exact 0.
    const spaceVoice = new SoundscapeVoice(
      RATE,
      55,
      { ...base, craftAirspeed: 1 },
      DEFAULT_AIR_THICKNESS_M,
      600,
    );
    const space = renderBlocks(spaceVoice, 200, DEFAULT_AIR_THICKNESS_M, 600, {
      ...base,
      craftAirspeed: 1,
    });
    expect(rms(space.left)).toBe(0);
    expect(rms(space.right)).toBe(0);
  });

  it("synthesizes Builders' Hall metallic resonance without triggering wet cave drips (#1555)", () => {
    const hallParams: SoundscapeParams = {
      ...emptySoundscapeParams(),
      hallResonance: 0.9,
      caveDepth: 0.8,
      dripActivity: 0.9,
      enclosure: 0,
      windGain: 1,
      caveGain: 1,
    };
    const voice = new SoundscapeVoice(RATE, 88, hallParams, 20, 4);
    const out = renderBlocks(voice, 240, 20, 4, hallParams);
    expect(rms(out.left)).toBeGreaterThan(0.01);
    expect(voice.totalDripsTriggered).toBe(0);
    for (let i = 0; i < out.left.length; i++) {
      expect(Number.isFinite(out.left[i]) && Number.isFinite(out.right[i])).toBe(true);
    }
  });

  it('meets < 0.25 ms 128-frame stereo quantum CPU budget with all M2 worldbuilding layers active', async () => {
    const fullLoad: SoundscapeParams = {
      ...emptySoundscapeParams(),
      rimProximity: 0.8,
      rimPan: -0.4,
      highAltitude: 0.6,
      enclosure: 0.8,
      caveDepth: 0.7,
      dripActivity: 0.85,
      waterProximity: 0.7,
      waterFlow: 0.65,
      foliageRustle: 0.85,
      biomeChorus: 0.9,
      waterfallProximity: 0.75,
      waterfallPan: 0.5,
      cliffEcho: 0.5,
      craftAirspeed: 0.7,
      hallResonance: 0.7,
    };
    const voice = new SoundscapeVoice(RATE, 777, fullLoad, 900, 180);
    const left = new Float32Array(BLOCK);
    const right = new Float32Array(BLOCK);
    const QUANTA_PER_ROUND = 200;

    const m = await measureBudget(
      () => {
        for (let i = 0; i < QUANTA_PER_ROUND; i++) {
          voice.render(left, right, BLOCK, 900, 180, fullLoad);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    const perQuantumNormMs = m.normalisedMs / QUANTA_PER_ROUND;
    const perQuantumRawMs = m.ms / QUANTA_PER_ROUND;
    console.info(
      `[soundscape worldbuilding bench] 128-frame full-load stereo raw=${perQuantumRawMs.toFixed(4)} ms normalised=${perQuantumNormMs.toFixed(4)} ms factor=${m.runnerFactor.toFixed(2)} (budget < 0.25 ms)`,
    );
    // Real budget: < 0.25 ms/quantum; CI test guard is 10x = 2.5 ms per AGENTS.md rule 9.
    expect(perQuantumNormMs).toBeLessThan(2.5);
  });
});
