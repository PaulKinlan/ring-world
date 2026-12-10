// Unit, acoustic regime, accessibility caption (`30-accessibility.md`), runtime guard,
// and Rule-9 budget tests for `packages/audio/src/hydro-skimmer/` (Refs #173 Mechanic #5).
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { HydroSkimmerSynth } from './synth.ts';
import {
  classifyHydroSkimmerRegime,
  computeEffectiveTakeoffSpeedMps,
  computeHydroSkimmerTargets,
  DEFAULT_HYDRO_SKIMMER_SAMPLE,
  describeHydroSkimmerCue,
  emptyHydroSkimmerSample,
  HYDRO_SKIMMER_CAVITATION_WARN_MARGIN,
  HYDRO_SKIMMER_FOIL_TAKEOFF_MPS,
  HYDRO_SKIMMER_VACUUM_DENSITY,
  type HydroSkimmerSample,
  mergeHydroSkimmerSample,
  sanitizeHydroSkimmerSample,
} from './types.ts';
import { resetHydroSkimmerWasmForTests } from './wasm/index.ts';

function rmsOf(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i] ?? 0;
    sum += v * v;
  }
  return Math.sqrt(sum / Math.max(1, buf.length));
}

function renderBlocks(
  synth: HydroSkimmerSynth,
  blocks: number,
  blockSize = 128,
): { left: Float32Array; right: Float32Array; peak: number } {
  const left = new Float32Array(blocks * blockSize);
  const right = new Float32Array(blocks * blockSize);
  const bL = new Float32Array(blockSize);
  const bR = new Float32Array(blockSize);
  let peak = 0;
  for (let b = 0; b < blocks; b++) {
    synth.processBlock(bL, bR);
    left.set(bL, b * blockSize);
    right.set(bR, b * blockSize);
    for (let i = 0; i < blockSize; i++) {
      const aL = Math.abs(bL[i] ?? 0);
      const aR = Math.abs(bR[i] ?? 0);
      if (aL > peak) peak = aL;
      if (aR > peak) peak = aR;
    }
  }
  return { left, right, peak };
}

describe('audio/hydro-skimmer — procedural hydrofoil water-skim, foil hum & rim-cascade spray (#173)', () => {
  afterEach(() => {
    resetHydroSkimmerWasmForTests();
  });

  it('sanitizes prototype-polluted, nullish, -0, NaN, and Infinity inputs cleanly', () => {
    const proto = {
      speedMps: 99,
      waterContact: 1,
      cascadeProximity: 1,
      bankPan: 0.9,
      seed: 1234,
    };
    const inherited = Object.create(proto) as Partial<HydroSkimmerSample>;
    const cleanInherited = sanitizeHydroSkimmerSample(inherited, emptyHydroSkimmerSample());
    expect(cleanInherited.speedMps).toBe(DEFAULT_HYDRO_SKIMMER_SAMPLE.speedMps);
    expect(cleanInherited.waterContact).toBe(DEFAULT_HYDRO_SKIMMER_SAMPLE.waterContact);
    expect(cleanInherited.cascadeProximity).toBe(DEFAULT_HYDRO_SKIMMER_SAMPLE.cascadeProximity);
    expect(cleanInherited.bankPan).toBe(DEFAULT_HYDRO_SKIMMER_SAMPLE.bankPan);
    expect(cleanInherited.seed).toBe(DEFAULT_HYDRO_SKIMMER_SAMPLE.seed);

    const dirty = sanitizeHydroSkimmerSample(
      {
        speedMps: Number.NaN,
        waterContact: -0,
        gRatio: Number.POSITIVE_INFINITY,
        cavitationMargin: -5,
        cascadeProximity: 42,
        bankPan: -0,
        airDensity: Number.NEGATIVE_INFINITY,
        gain: 99,
        seed: 0,
      },
      emptyHydroSkimmerSample(),
    );
    expect(dirty.speedMps).toBe(DEFAULT_HYDRO_SKIMMER_SAMPLE.speedMps);
    expect(Object.is(dirty.waterContact, 0)).toBe(true);
    expect(dirty.gRatio).toBe(DEFAULT_HYDRO_SKIMMER_SAMPLE.gRatio);
    expect(dirty.cavitationMargin).toBe(0);
    expect(dirty.cascadeProximity).toBe(1);
    expect(Object.is(dirty.bankPan, 0)).toBe(true);
    expect(dirty.airDensity).toBe(DEFAULT_HYDRO_SKIMMER_SAMPLE.airDensity);
    expect(dirty.gain).toBe(2);
    expect(dirty.seed).toBe(DEFAULT_HYDRO_SKIMMER_SAMPLE.seed);

    const nullSan = sanitizeHydroSkimmerSample(null, emptyHydroSkimmerSample());
    expect(nullSan).toEqual(DEFAULT_HYDRO_SKIMMER_SAMPLE);

    const arrSan = sanitizeHydroSkimmerSample(
      [] as unknown as Partial<HydroSkimmerSample>,
      emptyHydroSkimmerSample(),
    );
    expect(arrSan).toEqual(DEFAULT_HYDRO_SKIMMER_SAMPLE);

    const merged = mergeHydroSkimmerSample(emptyHydroSkimmerSample(), {
      speedMps: 22,
      waterContact: 1,
      bankPan: -0.5,
    });
    expect(merged.speedMps).toBe(22);
    expect(merged.waterContact).toBe(1);
    expect(merged.bankPan).toBe(-0.5);
  });

  it('transitions cleanly across idle, displacement wash, gRatio-modulated foil takeoff, laminar singing, cavitation, and rim-cascade spray', () => {
    // 1. Airless vacuum -> strict silence & inactive.
    const vac = computeHydroSkimmerTargets({
      speedMps: 30,
      waterContact: 1,
      cascadeProximity: 1,
      airDensity: HYDRO_SKIMMER_VACUUM_DENSITY,
      gain: 1,
    });
    expect(vac.active).toBe(false);
    expect(vac.hullWash).toBe(0);
    expect(vac.foilHum).toBe(0);
    expect(vac.cascadeSpray).toBe(0);
    expect(vac.windRush).toBe(0);

    // 2. Low-speed displacement: strong hull wash, zero laminar foil hum.
    const disp = computeHydroSkimmerTargets({
      speedMps: 4.2,
      waterContact: 1,
      gRatio: 1,
      cavitationMargin: 1,
    });
    expect(disp.active).toBe(true);
    expect(disp.regime).toBe('displacement');
    expect(disp.hullWash).toBeGreaterThan(0.4);
    expect(disp.foilHum).toBe(0);

    // 3. Lower rotating-frame gRatio lowers effective takeoff speed (sqrt(gRatio)) and raises pitch shimmer.
    const takeoff1g = computeEffectiveTakeoffSpeedMps(1.0);
    const takeoffLowG = computeEffectiveTakeoffSpeedMps(0.36);
    expect(takeoff1g).toBeCloseTo(HYDRO_SKIMMER_FOIL_TAKEOFF_MPS, 6);
    expect(takeoffLowG).toBeLessThan(takeoff1g * 0.7);
    expect(classifyHydroSkimmerRegime({ speedMps: 7.5, waterContact: 1, gRatio: 1.0 })).toBe(
      'foil-transition',
    );
    expect(classifyHydroSkimmerRegime({ speedMps: 7.5, waterContact: 1, gRatio: 0.36 })).toBe(
      'foil-laminar',
    );

    // 4. High-speed clean laminar cruise: hull wash recedes, foil hum & harmonics rise, pitch increases with speed.
    const cruiseSlow = computeHydroSkimmerTargets({
      speedMps: 14,
      waterContact: 1,
      gRatio: 1,
      cavitationMargin: 0.95,
    });
    const cruiseFast = computeHydroSkimmerTargets({
      speedMps: 30,
      waterContact: 1,
      gRatio: 1,
      cavitationMargin: 0.95,
    });
    const cruiseLowG = computeHydroSkimmerTargets({
      speedMps: 30,
      waterContact: 1,
      gRatio: 0.4,
      cavitationMargin: 0.95,
    });
    expect(cruiseFast.regime).toBe('foil-laminar');
    expect(cruiseFast.hullWash).toBeLessThan(disp.hullWash * 0.45);
    expect(cruiseFast.foilHum).toBeGreaterThan(cruiseSlow.foilHum);
    expect(cruiseFast.foilFundamentalHz).toBeGreaterThan(cruiseSlow.foilFundamentalHz);
    expect(cruiseLowG.foilFundamentalHz).toBeGreaterThan(cruiseFast.foilFundamentalHz);
    expect(cruiseFast.foilHarmonicMix).toBeGreaterThan(0.5);
    expect(cruiseFast.cavitationFlutter).toBe(0);

    // 5. Cavitation onset: flutter surges, harmonic cleanliness drops, hull chop returns slightly.
    const cav = computeHydroSkimmerTargets({
      speedMps: 30,
      waterContact: 1,
      gRatio: 1,
      cavitationMargin: HYDRO_SKIMMER_CAVITATION_WARN_MARGIN * 0.2,
    });
    expect(cav.regime).toBe('cavitating');
    expect(cav.cavitationFlutter).toBeGreaterThan(0.55);
    expect(cav.foilHarmonicMix).toBeLessThan(cruiseFast.foilHarmonicMix);
    expect(cav.hullWash).toBeGreaterThan(cruiseFast.hullWash);

    // 6. Rim-cascade mist spray & wind rush.
    const cascade = computeHydroSkimmerTargets({
      speedMps: 18,
      waterContact: 0.6,
      cascadeProximity: 0.9,
      airDensity: 1,
    });
    expect(cascade.cascadeSpray).toBeGreaterThan(0.7);
    expect(cascade.windRush).toBeGreaterThan(0.15);
  });

  it('produces exact 0.0000 silence in vacuum/idle, bounded finite [-1, 1] stereo audio, mono fold-down, and deterministic replay', () => {
    // Vacuum strict zero fast-path
    const vacSynth = new HydroSkimmerSynth(48_000, {
      speedMps: 32,
      waterContact: 1,
      cascadeProximity: 0.9,
      airDensity: 0,
      gain: 1,
    });
    const vacOut = renderBlocks(vacSynth, 8);
    expect(vacOut.peak).toBe(0);

    // Full laminar skim + rim cascade produces finite [-1, 1] stereo audio with stereo spread
    const activeSample: Partial<HydroSkimmerSample> = {
      speedMps: 26,
      waterContact: 1,
      gRatio: 0.72,
      cavitationMargin: 0.88,
      cascadeProximity: 0.65,
      bankPan: 0.55,
      airDensity: 1,
      gain: 1.5,
      seed: 0x1234_5678,
    };
    const synthA = new HydroSkimmerSynth(48_000, activeSample);
    const runA = renderBlocks(synthA, 40);
    expect(runA.peak).toBeGreaterThan(0.05);
    expect(runA.peak).toBeLessThanOrEqual(1);
    expect(rmsOf(runA.left)).toBeGreaterThan(0.01);
    expect(rmsOf(runA.right)).toBeGreaterThan(0.01);
    for (let i = 0; i < runA.left.length; i++) {
      expect(Number.isFinite(runA.left[i])).toBe(true);
      expect(Number.isFinite(runA.right[i])).toBe(true);
      expect(Math.abs(runA.left[i] ?? 0)).toBeLessThanOrEqual(1);
      expect(Math.abs(runA.right[i] ?? 0)).toBeLessThanOrEqual(1);
    }

    // Reset reproduces bit-identical waveform
    synthA.reset();
    const runReplay = renderBlocks(synthA, 40);
    expect(runReplay.left).toEqual(runA.left);
    expect(runReplay.right).toEqual(runA.right);

    // Mono accessibility fold-down produces bit-identical L/R channels
    const monoSynth = new HydroSkimmerSynth(48_000, { ...activeSample, monoAudio: true });
    const monoOut = renderBlocks(monoSynth, 24);
    expect(monoOut.peak).toBeGreaterThan(0.05);
    for (let i = 0; i < monoOut.left.length; i++) {
      expect(monoOut.left[i]).toBe(monoOut.right[i]);
    }

    // Runtime guards against nullish/invalid buffers & sample rates
    const guarded = new HydroSkimmerSynth(Number.NaN, null);
    expect(() =>
      guarded.processBlock(null as unknown as Float32Array, new Float32Array(128)),
    ).not.toThrow();
    expect(() =>
      guarded.processBlock(new Float32Array(128), {} as unknown as Float32Array),
    ).not.toThrow();
    expect(() => guarded.processBlock(new Float32Array(0), new Float32Array(0))).not.toThrow();
  });

  it('generates accurate WCAG accessible captions across all regimes, directions, and muted audio (30-accessibility.md)', () => {
    // Vacuum / idle -> null
    expect(describeHydroSkimmerCue({ speedMps: 28, waterContact: 1, airDensity: 0.01 })).toBeNull();
    expect(
      describeHydroSkimmerCue({ speedMps: 0, waterContact: 0, cascadeProximity: 0 }),
    ).toBeNull();

    // Muted player (`gain: 0`) still gets accessible caption!
    const mutedFoil = describeHydroSkimmerCue({
      speedMps: 24,
      waterContact: 1,
      gRatio: 0.85,
      cavitationMargin: 0.9,
      bankPan: -0.6,
      gain: 0,
    });
    expect(mutedFoil).not.toBeNull();
    expect(mutedFoil?.kind).toBe('foil-singing');
    expect(mutedFoil?.direction).toBe('left');
    expect(mutedFoil?.intensity).toBeGreaterThan(0.2);

    // Mono mode centers caption pan/direction
    const monoFoil = describeHydroSkimmerCue({
      speedMps: 24,
      waterContact: 1,
      bankPan: 0.8,
      monoAudio: true,
    });
    expect(monoFoil?.direction).toBe('center');
    expect(monoFoil?.pan).toBe(0);

    // Displacement wash
    const wash = describeHydroSkimmerCue({ speedMps: 4, waterContact: 1, bankPan: 0.5 });
    expect(wash?.kind).toBe('hull-wash');
    expect(wash?.direction).toBe('right');

    // Foil takeoff transition
    const takeoff = describeHydroSkimmerCue({ speedMps: 8.5, waterContact: 1 });
    expect(takeoff?.kind).toBe('foil-takeoff');

    // Cavitation alert
    const cav = describeHydroSkimmerCue({
      speedMps: 26,
      waterContact: 1,
      cavitationMargin: 0.08,
    });
    expect(cav?.kind).toBe('foil-cavitation');

    // Rim-cascade spray dominates when near a rim waterfall
    const cascade = describeHydroSkimmerCue({
      speedMps: 20,
      waterContact: 1,
      cascadeProximity: 0.8,
      bankPan: 0.35,
    });
    expect(cascade?.kind).toBe('rim-cascade-spray');
    expect(cascade?.direction).toBe('right');

    // Synth convenience helper delegates cleanly
    const synth = new HydroSkimmerSynth(48_000, { speedMps: 24, waterContact: 1 });
    expect(synth.getCaptionCue()?.kind).toBe('foil-singing');
  });

  it('meets Rule-9 0.05 ms/block real CPU budget (0.50 ms 10x CI cap)', async () => {
    const synth = new HydroSkimmerSynth(48_000, {
      speedMps: 22,
      waterContact: 1,
      gRatio: 0.8,
      cavitationMargin: 0.2,
      cascadeProximity: 0.85,
      bankPan: 0.3,
      airDensity: 1,
      gain: 1,
    });
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    for (let i = 0; i < 64; i++) synth.processBlock(outL, outR);

    const BLOCKS = 40;
    const budget = await measureBudget(
      () => {
        for (let b = 0; b < BLOCKS; b++) synth.processBlock(outL, outR);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    const perBlockRaw = budget.ms / BLOCKS;
    const perBlockNorm = budget.normalisedMs / BLOCKS;
    console.log(
      `[audio hydro-skimmer] block128 raw=${perBlockRaw.toFixed(4)}ms norm=${perBlockNorm.toFixed(4)}ms (runner ${budget.runnerFactor.toFixed(2)}x, real <= 0.05ms, 10x cap 0.50ms)`,
    );
    expect(perBlockNorm).toBeLessThan(0.5);
  });
});
