// Unit, acoustic regime, barometric vacuum attenuation, reentry aero-brake, WCAG caption
// (`30-accessibility.md`), runtime guard, and Rule-9 budget tests for
// `packages/audio/src/rim-ascender/` (Refs #173 Mechanic #3).
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { RimAscenderSynth } from './synth.ts';
import {
  classifyRimAscenderRegime,
  computeRimAscenderTargets,
  DEFAULT_RIM_ASCENDER_SAMPLE,
  describeRimAscenderCue,
  emptyRimAscenderSample,
  mergeRimAscenderSample,
  RIM_ASCENDER_AUDIO_PRESSURIZE_DENSITY,
  RIM_ASCENDER_AUDIO_VACUUM_DENSITY,
  type RimAscenderSample,
  sanitizeRimAscenderSample,
} from './types.ts';
import { resetRimAscenderWasmForTests } from './wasm/index.ts';

function rmsOf(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i] ?? 0;
    sum += v * v;
  }
  return Math.sqrt(sum / Math.max(1, buf.length));
}

function renderBlocks(
  synth: RimAscenderSynth,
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

describe('audio/rim-ascender — procedural rim-wall vacuum sky-track & spill-mountain ascender (#173)', () => {
  afterEach(() => {
    resetRimAscenderWasmForTests();
  });

  it('sanitizes prototype-polluted, nullish, -0, NaN, and Infinity inputs cleanly', () => {
    const proto = {
      speedMps: 900,
      airDensity: 0.2,
      railEngagement: 1,
      reentryDecelG: 3.5,
      machNumber: 6,
      trackPan: 0.85,
      seed: 1234,
    };
    const inherited = Object.create(proto) as Partial<RimAscenderSample>;
    const cleanInherited = sanitizeRimAscenderSample(inherited, emptyRimAscenderSample());
    expect(cleanInherited.speedMps).toBe(DEFAULT_RIM_ASCENDER_SAMPLE.speedMps);
    expect(cleanInherited.airDensity).toBe(DEFAULT_RIM_ASCENDER_SAMPLE.airDensity);
    expect(cleanInherited.railEngagement).toBe(DEFAULT_RIM_ASCENDER_SAMPLE.railEngagement);
    expect(cleanInherited.reentryDecelG).toBe(DEFAULT_RIM_ASCENDER_SAMPLE.reentryDecelG);
    expect(cleanInherited.machNumber).toBe(DEFAULT_RIM_ASCENDER_SAMPLE.machNumber);
    expect(cleanInherited.trackPan).toBe(DEFAULT_RIM_ASCENDER_SAMPLE.trackPan);
    expect(cleanInherited.seed).toBe(DEFAULT_RIM_ASCENDER_SAMPLE.seed);

    const dirty = sanitizeRimAscenderSample(
      {
        speedMps: Number.NaN,
        airDensity: -0,
        railEngagement: 42,
        reentryDecelG: Number.POSITIVE_INFINITY,
        machNumber: -5,
        trackPan: -0,
        gain: 99,
        seed: 0,
      },
      emptyRimAscenderSample(),
    );
    expect(dirty.speedMps).toBe(DEFAULT_RIM_ASCENDER_SAMPLE.speedMps);
    expect(Object.is(dirty.airDensity, 0)).toBe(true);
    expect(dirty.railEngagement).toBe(1);
    expect(dirty.reentryDecelG).toBe(DEFAULT_RIM_ASCENDER_SAMPLE.reentryDecelG);
    expect(dirty.machNumber).toBe(0);
    expect(Object.is(dirty.trackPan, 0)).toBe(true);
    expect(dirty.gain).toBe(2);
    expect(dirty.seed).toBe(DEFAULT_RIM_ASCENDER_SAMPLE.seed);

    expect(sanitizeRimAscenderSample(null, emptyRimAscenderSample())).toEqual(
      DEFAULT_RIM_ASCENDER_SAMPLE,
    );
    expect(
      sanitizeRimAscenderSample(
        [] as unknown as Partial<RimAscenderSample>,
        emptyRimAscenderSample(),
      ),
    ).toEqual(DEFAULT_RIM_ASCENDER_SAMPLE);

    const merged = mergeRimAscenderSample(emptyRimAscenderSample(), {
      speedMps: 240,
      railEngagement: 1,
      airDensity: 0.4,
      trackPan: -0.5,
    });
    expect(merged.speedMps).toBe(240);
    expect(merged.railEngagement).toBe(1);
    expect(merged.airDensity).toBe(0.4);
    expect(merged.trackPan).toBe(-0.5);
  });

  it('transitions smoothly across maglev rail climb, barometric thinning air, vacuum sky-track, and spill-mountain reentry', () => {
    // 1. Idle / uncoupled in vacuum -> strict silence & inactive.
    const idleVac = computeRimAscenderTargets({
      speedMps: 800,
      railEngagement: 0,
      airDensity: RIM_ASCENDER_AUDIO_VACUUM_DENSITY,
      reentryDecelG: 2.5,
      machNumber: 6,
    });
    expect(idleVac.active).toBe(false);
    expect(idleVac.regime).toBe('idle');
    expect(idleVac.maglevHum).toBe(0);
    expect(idleVac.thinAirWhisper).toBe(0);
    expect(idleVac.reentryRush).toBe(0);

    // 2. Dense lower-atmosphere climb on rim-wall maglev rail.
    const climbSlow = computeRimAscenderTargets({
      speedMps: 45,
      railEngagement: 1,
      airDensity: 1.0,
    });
    const climbFast = computeRimAscenderTargets({
      speedMps: 260,
      railEngagement: 1,
      airDensity: 1.0,
    });
    expect(climbFast.active).toBe(true);
    expect(climbFast.regime).toBe('climb-rail');
    expect(climbFast.maglevHum).toBeGreaterThan(climbSlow.maglevHum);
    expect(climbFast.maglevFundamentalHz).toBeGreaterThan(climbSlow.maglevFundamentalHz);
    expect(climbFast.sleeperPulseHz).toBeGreaterThan(climbSlow.sleeperPulseHz);
    expect(climbFast.thinAirWhisper).toBeGreaterThan(0.5);
    expect(climbFast.cabinPressurizeMix).toBe(0);
    expect(climbFast.reentryRush).toBe(0);

    // 3. Thinning upper-atmosphere ascent: external airflow gain & center Hz drop smoothly while cabin pressurizes.
    const thinAir = computeRimAscenderTargets({
      speedMps: 260,
      railEngagement: 1,
      airDensity: 0.25,
    });
    expect(thinAir.regime).toBe('thin-air-ascent');
    expect(thinAir.cabinPressurizeMix).toBeGreaterThan(0.5);
    expect(thinAir.thinAirWhisper).toBeGreaterThan(0);
    expect(thinAir.thinAirWhisper).toBeLessThan(climbFast.thinAirWhisper * 0.4);
    expect(thinAir.thinAirCenterHz).toBeLessThan(climbFast.thinAirCenterHz * 0.7);

    // 4. Vacuum sky-track: external airflow & reentry rush drop to exact 0, while pressurized cabin & maglev rail hum persist!
    const vacSkytrack = computeRimAscenderTargets({
      speedMps: 1_200,
      railEngagement: 1,
      airDensity: 0.0,
    });
    expect(vacSkytrack.active).toBe(true);
    expect(vacSkytrack.regime).toBe('vacuum-skytrack');
    expect(vacSkytrack.thinAirWhisper).toBe(0);
    expect(vacSkytrack.reentryRush).toBe(0);
    expect(vacSkytrack.maglevHum).toBeGreaterThan(0.7);
    expect(vacSkytrack.cabinPressurizeMix).toBe(1);
    expect(classifyRimAscenderRegime({ speedMps: 600, railEngagement: 1, airDensity: 0.005 })).toBe(
      'vacuum-skytrack',
    );
    expect(
      classifyRimAscenderRegime({
        speedMps: 200,
        railEngagement: 1,
        airDensity: RIM_ASCENDER_AUDIO_PRESSURIZE_DENSITY * 0.5,
      }),
    ).toBe('thin-air-ascent');

    // 5. Spill-mountain atmospheric reentry aero-brake rush: high-Mach turbulence & dynamic-pressure roar.
    const reentryMild = computeRimAscenderTargets({
      speedMps: 420,
      railEngagement: 0,
      airDensity: 0.35,
      reentryDecelG: 0.9,
      machNumber: 2.2,
    });
    const reentryHeavy = computeRimAscenderTargets({
      speedMps: 1_100,
      railEngagement: 0,
      airDensity: 0.75,
      reentryDecelG: 2.8,
      machNumber: 6.5,
    });
    expect(reentryHeavy.active).toBe(true);
    expect(reentryHeavy.regime).toBe('reentry-aerobrake');
    expect(reentryHeavy.reentryRush).toBeGreaterThan(reentryMild.reentryRush);
    expect(reentryHeavy.reentryTurbulence).toBeGreaterThan(reentryMild.reentryTurbulence);
    expect(reentryHeavy.reentryCutoffHz).toBeGreaterThan(reentryMild.reentryCutoffHz);
    expect(reentryHeavy.maglevHum).toBe(0);

    // 6. Reduced-motion calms sleeper pulse cadence and reentry buffeting rate.
    const calmClimb = computeRimAscenderTargets({
      speedMps: 400,
      railEngagement: 1,
      airDensity: 0.5,
      reducedMotion: true,
    });
    const normalClimb = computeRimAscenderTargets({
      speedMps: 400,
      railEngagement: 1,
      airDensity: 0.5,
      reducedMotion: false,
    });
    expect(calmClimb.sleeperPulseHz).toBeLessThan(normalClimb.sleeperPulseHz);
    expect(calmClimb.sleeperPulseMix).toBeLessThan(normalClimb.sleeperPulseMix);
  });

  it('produces exact 0.0000 silence when idle/uncoupled in vacuum, audible pressurized rail hum in vacuum, bounded [-1, 1] stereo, mono fold-down, and deterministic replay', () => {
    // Uncoupled in vacuum -> strict 0.0000 fast-path
    const vacIdle = new RimAscenderSynth(48_000, {
      speedMps: 1_500,
      railEngagement: 0,
      airDensity: 0,
      reentryDecelG: 3,
      machNumber: 8,
    });
    expect(renderBlocks(vacIdle, 8).peak).toBe(0);

    // Muted audio (`gain: 0`) -> strict 0.0000 fast-path
    const muted = new RimAscenderSynth(48_000, {
      speedMps: 250,
      railEngagement: 1,
      airDensity: 1,
      gain: 0,
    });
    expect(renderBlocks(muted, 8).peak).toBe(0);

    // Coupled on vacuum sky-track -> pressurized cabin & maglev rail hum remain cleanly audible
    const vacSky = new RimAscenderSynth(48_000, {
      speedMps: 900,
      railEngagement: 1,
      airDensity: 0,
      trackPan: 0.5,
      gain: 1,
    });
    const vacOut = renderBlocks(vacSky, 32);
    expect(vacOut.peak).toBeGreaterThan(0.05);
    expect(vacOut.peak).toBeLessThanOrEqual(1);
    expect(rmsOf(vacOut.right)).toBeGreaterThan(rmsOf(vacOut.left));

    // Heavy atmospheric reentry + rail transition produces bounded finite [-1, 1] stereo audio
    const activeSample: Partial<RimAscenderSample> = {
      speedMps: 680,
      airDensity: 0.72,
      railEngagement: 0.6,
      reentryDecelG: 2.6,
      machNumber: 5.2,
      trackPan: -0.45,
      gain: 1.6,
      seed: 0x2468_ace0,
    };
    const synthA = new RimAscenderSynth(48_000, activeSample);
    const runA = renderBlocks(synthA, 40);
    expect(runA.peak).toBeGreaterThan(0.1);
    expect(runA.peak).toBeLessThanOrEqual(1);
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
    const monoSynth = new RimAscenderSynth(48_000, { ...activeSample, monoAudio: true });
    const monoOut = renderBlocks(monoSynth, 24);
    expect(monoOut.peak).toBeGreaterThan(0.05);
    for (let i = 0; i < monoOut.left.length; i++) {
      expect(monoOut.left[i]).toBe(monoOut.right[i]);
    }

    // Runtime guards against invalid buffers & sample rates
    const guarded = new RimAscenderSynth(Number.NaN, null);
    expect(() =>
      guarded.processBlock(null as unknown as Float32Array, new Float32Array(128)),
    ).not.toThrow();
    expect(() =>
      guarded.processBlock(new Float32Array(128), {} as unknown as Float32Array),
    ).not.toThrow();
    expect(() => guarded.processBlock(new Float32Array(0), new Float32Array(0))).not.toThrow();
  });

  it('generates accurate WCAG accessible captions across all regimes, directions, and muted audio (30-accessibility.md)', () => {
    // Idle or uncoupled in vacuum -> null
    expect(describeRimAscenderCue({ speedMps: 0, railEngagement: 0, airDensity: 1 })).toBeNull();
    expect(describeRimAscenderCue({ speedMps: 900, railEngagement: 0, airDensity: 0 })).toBeNull();

    // Muted player (`gain: 0`) still gets accessible caption!
    const mutedClimb = describeRimAscenderCue({
      speedMps: 180,
      railEngagement: 1,
      airDensity: 1.0,
      trackPan: -0.6,
      gain: 0,
    });
    expect(mutedClimb).not.toBeNull();
    expect(mutedClimb?.kind).toBe('maglev-rail-climb');
    expect(mutedClimb?.direction).toBe('left');
    expect(mutedClimb?.intensity).toBeGreaterThan(0.2);

    // Mono mode centers caption pan/direction
    const monoCue = describeRimAscenderCue({
      speedMps: 180,
      railEngagement: 1,
      airDensity: 1.0,
      trackPan: 0.8,
      monoAudio: true,
    });
    expect(monoCue?.direction).toBe('center');
    expect(monoCue?.pan).toBe(0);

    // Thinning upper-air ascent
    const thin = describeRimAscenderCue({
      speedMps: 240,
      railEngagement: 1,
      airDensity: 0.2,
      trackPan: 0.4,
    });
    expect(thin?.kind).toBe('thinning-air-ascent');
    expect(thin?.direction).toBe('right');

    // Vacuum sky-track hum
    const vac = describeRimAscenderCue({
      speedMps: 1_200,
      railEngagement: 1,
      airDensity: 0.0,
      gain: 0,
    });
    expect(vac?.kind).toBe('vacuum-skytrack-hum');
    expect(vac?.intensity).toBeGreaterThan(0.5);

    // Spill-mountain reentry aero-brake rush
    const reentry = describeRimAscenderCue({
      speedMps: 980,
      railEngagement: 0,
      airDensity: 0.55,
      reentryDecelG: 2.5,
      machNumber: 5.5,
      trackPan: 0.5,
    });
    expect(reentry?.kind).toBe('reentry-aerobrake-rush');
    expect(reentry?.direction).toBe('right');

    // Synth convenience helper delegates cleanly
    const synth = new RimAscenderSynth(48_000, {
      speedMps: 1_000,
      railEngagement: 1,
      airDensity: 0,
    });
    expect(synth.getCaptionCue()?.kind).toBe('vacuum-skytrack-hum');
  });

  it('meets Rule-9 0.05 ms/block real CPU budget (0.50 ms 10x CI cap)', async () => {
    const synth = new RimAscenderSynth(48_000, {
      speedMps: 480,
      airDensity: 0.65,
      railEngagement: 1,
      reentryDecelG: 2.2,
      machNumber: 4.5,
      trackPan: 0.3,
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
      `[audio rim-ascender] block128 raw=${perBlockRaw.toFixed(4)}ms norm=${perBlockNorm.toFixed(4)}ms (runner ${budget.runnerFactor.toFixed(2)}x, real <= 0.05ms, 10x cap 0.50ms)`,
    );
    expect(perBlockNorm).toBeLessThan(0.5);
  });
});
