// Pure-JS/TS-first and WASM-vs-TS AudioWorklet DSP benchmark suite for core continuous voices,
// spatial mixing, parameter smoothing, and cue scheduling in `@arcward/audio` (#5639, Design 70).
//
// Run with: `pnpm --filter @arcward/audio bench` (runs cleanly in Node, zero WebAudio required).
// Hard real-time deadline: 128 stereo frames @ 48 kHz = 2,666.67 us (375 quanta/s);
// combined AudioWorklet CPU headroom target: < 500 us/quantum (< 18.75% of deadline).
import { expect, test } from 'vitest';
import { type AmbienceParams, emptyAmbienceParams } from './ambience/params.ts';
import { AmbienceVoice } from './ambience/voice.ts';
import { setForceAmbienceTsFallback } from './ambience/wasm/index.ts';
import { BiomeAmbienceEngine } from './biome-ambience/engine.ts';
import type { BiomeAmbienceSample } from './biome-ambience/types.ts';
import { setForceBiomeAmbienceTsFallback } from './biome-ambience/wasm/runtime.ts';
import { createAcousticCueBus } from './bus/cues.ts';
import { type ChimeParams, emptyChimeParams } from './chimes/params.ts';
import { ChimeVoice } from './chimes/voice.ts';
import { setChimeWasmDisabledForTest } from './chimes/wasm/index.ts';
import { type EchoStonePlaybackParams, emptyEchoStoneParams } from './echo-stones/types.ts';
import { EchoStoneVoice } from './echo-stones/voice.ts';
import { setForceEchoStonesTsFallback } from './echo-stones/wasm/index.ts';
import { emptyFaunaAudioParams, type FaunaAudioParams } from './fauna/types.ts';
import { FaunaVoice } from './fauna/voice.ts';
import { setForceFaunaTsFallback } from './fauna/wasm/index.ts';
import { emptyFootstepParams, type FootstepParams } from './footsteps/types.ts';
import { FootstepVoice } from './footsteps/voice.ts';
import { setFootstepsWasmDisabledForTest } from './footsteps/wasm/index.ts';
import { musicProfileFromRing } from './music/types.ts';
import { AmbientMusicVoice } from './music/voice.ts';
import { setMusicWasmDisabledForTest } from './music/wasm/index.ts';
import { SoaringWindEngine } from './soaring-wind/engine.ts';
import type { SoaringWindSample } from './soaring-wind/types.ts';
import { setSoaringWindWasmFallbackForTest } from './soaring-wind/wasm/index.ts';
import { createSoundscapeCueTracker, evaluateSoundscapeCues } from './soundscape/cues.ts';
import { flushDenormal, TptSvf, writeConstantPowerPan, XorShift32 } from './soundscape/dsp.ts';
import {
  computeSoundscapeTargets,
  emptySoundscapeParams,
  emptySoundscapeTargets,
  type SoundscapeParams,
  sanitizeSoundscapeParams,
} from './soundscape/params.ts';
import { CaveReverb } from './soundscape/reverb.ts';
import { SoundscapeVoice } from './soundscape/voice.ts';
import { setForceSoundscapeVoiceTsFallback } from './soundscape/voice-wasm/index.ts';
import { setCaveReverbWasmDisabledForTest } from './soundscape/wasm/index.ts';
import type { StingParams } from './stings/types.ts';
import { StingVoice } from './stings/voice.ts';
import { setStingWasmDisabledForTest } from './stings/wasm/index.ts';
import { UnifiedMixerDSP } from './unified-worklet/voice.ts';
import { setUnifiedWorkletWasmFallbackForTest } from './unified-worklet/wasm/index.ts';
import { WaterAcousticsEngine } from './water-acoustics/engine.ts';
import type { WaterAcousticsSample } from './water-acoustics/types.ts';
import { setForceWaterAcousticsTsFallback } from './water-acoustics/wasm/index.ts';
import { emptyWeatherParams, type WeatherParams } from './weather/types.ts';
import { WeatherVoice } from './weather/voice.ts';
import { setWeatherWasmDisabled } from './weather/wasm/runtime.ts';
import { speedFrom, windCutoffHz, windGain, windStrength } from './wind-params.ts';

const SAMPLE_RATE = 48_000;
const QUANTUM_FRAMES = 128;
const BLOCK_FRAMES = 4096;
const QUANTUM_BUDGET_US = (QUANTUM_FRAMES / SAMPLE_RATE) * 1e6; // 2666.67 us
const SUBNORMAL_THRESHOLD = 1e-30;
const BENCH_OPTS = { time: 70, warmupTime: 25 } as const;

let checksumSink = 0;

function assertCleanAudioBuffer(
  left: Float32Array,
  right: Float32Array,
  frames: number,
  label: string,
): { readonly checksum: number; readonly peak: number } {
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < frames; i++) {
    const l = left[i] ?? Number.NaN;
    const r = right[i] ?? Number.NaN;
    if (!Number.isFinite(l) || !Number.isFinite(r)) {
      throw new Error(`${label}: non-finite sample at index ${i} (L=${l}, R=${r})`);
    }
    const al = Math.abs(l);
    const ar = Math.abs(r);
    if ((al > 0 && al < SUBNORMAL_THRESHOLD) || (ar > 0 && ar < SUBNORMAL_THRESHOLD)) {
      throw new Error(`${label}: subnormal/denormal sample at index ${i} (L=${l}, R=${r})`);
    }
    if (al > peak) peak = al;
    if (ar > peak) peak = ar;
    sum += l + r;
  }
  return { checksum: sum, peak };
}

function makeReverbExcitation(frames: number): {
  readonly left: Float32Array;
  readonly right: Float32Array;
} {
  const rng = new XorShift32(0x1357_9bdf);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    left[i] = rng.next() * 0.25;
    right[i] = rng.next() * 0.25;
  }
  return { left, right };
}

const REVERB_EXCITE_128 = makeReverbExcitation(QUANTUM_FRAMES);
const REVERB_EXCITE_4096 = makeReverbExcitation(BLOCK_FRAMES);

// ---------------------------------------------------------------------------
// Section A: Pure-JS/TS-first Mixing, Panning, Parameter & Cue Scheduling
// ---------------------------------------------------------------------------

test('pure-ts: control-rate wind-params & soundscape target computation (128 updates)', async ({
  bench,
}) => {
  const rawSoundscape: SoundscapeParams = {
    ...emptySoundscapeParams(),
    shelter: 0.35,
    waterProximity: 0.72,
    waterFlow: 0.64,
    waterPan: 0.25,
    airDensity: 1.0,
    airThicknessM: 10_000,
    rimProximity: 0.65,
    rimPan: -0.4,
    highAltitude: 0.3,
    enclosure: 0.55,
    caveDepth: 0.6,
    dripActivity: 0.6,
    foliageRustle: 0.7,
    biomeChorus: 0.5,
    waterfallProximity: 0.4,
    craftAirspeed: 0.45,
    daylight: 0.7,
    windGain: 0.85,
    waterGain: 0.8,
    rimGain: 0.75,
    caveGain: 0.65,
    biomeGain: 0.8,
  };
  const sanitized = emptySoundscapeParams();
  const targets = emptySoundscapeTargets();

  const r = await bench.compare(
    bench('wind-params (128 control steps)', () => {
      let acc = 0;
      for (let i = 0; i < QUANTUM_FRAMES; i++) {
        const sp = speedFrom(0, 0.4 + i * 0.002, 0.15, 0.02);
        const st = windStrength(180 + i * 4, sp);
        acc += windGain(st) + windCutoffHz(st) * 1e-4;
      }
      checksumSink += acc;
    }),
    bench('soundscape-targets (128 control steps)', () => {
      let acc = 0;
      for (let i = 0; i < QUANTUM_FRAMES; i++) {
        sanitizeSoundscapeParams(rawSoundscape, sanitized);
        computeSoundscapeTargets(240 + i, 28, sanitized, targets);
        acc += targets.rimShearGainL + targets.caveWetGain + targets.foliageGain;
      }
      checksumSink += acc;
    }),
    BENCH_OPTS,
  );

  const windUs = r.get('wind-params (128 control steps)').latency.mean * 1000;
  const targetsUs = r.get('soundscape-targets (128 control steps)').latency.mean * 1000;
  console.log(
    `pure-ts\twind-params(128)\t${windUs.toFixed(2)} us\tsoundscape-targets(128)\t${targetsUs.toFixed(2)} us`,
  );
  expect(Number.isFinite(checksumSink)).toBe(true);
});

test('pure-ts: stereo panning + TptSvf + XorShift32 reference DSP block (128 & 4096 frames)', async ({
  bench,
}) => {
  const outL128 = new Float32Array(QUANTUM_FRAMES);
  const outR128 = new Float32Array(QUANTUM_FRAMES);
  const outL4096 = new Float32Array(BLOCK_FRAMES);
  const outR4096 = new Float32Array(BLOCK_FRAMES);
  const rng = new XorShift32(0x2468_ace1);
  const svfL = new TptSvf();
  const svfR = new TptSvf();
  svfL.set(920, 1.4, SAMPLE_RATE);
  svfR.set(960, 1.4, SAMPLE_RATE);
  const panScratch = new Float32Array(2);

  const runStereoBlock = (outL: Float32Array, outR: Float32Array, n: number): void => {
    writeConstantPowerPan(0.32, false, panScratch, 0);
    const gL = panScratch[0] ?? 0.7;
    const gR = panScratch[1] ?? 0.7;
    for (let i = 0; i < n; i++) {
      const sL = flushDenormal(svfL.stepBand(rng.next() * 0.4) * gL);
      const sR = flushDenormal(svfR.stepBand(rng.next() * 0.4) * gR);
      outL[i] = sL;
      outR[i] = sR;
    }
    checksumSink += (outL[0] ?? 0) + (outR[n - 1] ?? 0);
  };

  const r = await bench.compare(
    bench('pure-ts-svf-pan-128', () => {
      runStereoBlock(outL128, outR128, QUANTUM_FRAMES);
    }),
    bench('pure-ts-svf-pan-4096', () => {
      runStereoBlock(outL4096, outR4096, BLOCK_FRAMES);
    }),
    BENCH_OPTS,
  );

  const c128 = assertCleanAudioBuffer(outL128, outR128, QUANTUM_FRAMES, 'pure-ts-svf-pan-128');
  const c4096 = assertCleanAudioBuffer(outL4096, outR4096, BLOCK_FRAMES, 'pure-ts-svf-pan-4096');
  expect(c128.peak).toBeGreaterThan(0);
  expect(c4096.peak).toBeGreaterThan(0);

  const us128 = r.get('pure-ts-svf-pan-128').latency.mean * 1000;
  const us4096 = r.get('pure-ts-svf-pan-4096').latency.mean * 1000;
  console.log(
    `pure-ts\tsvf-pan\t128f ${us128.toFixed(2)} us (${((us128 / QUANTUM_BUDGET_US) * 100).toFixed(2)}%)\t4096f ${us4096.toFixed(2)} us`,
  );
});

test('pure-ts: soundscape cue evaluation & AcousticCueBus spatial scheduling (64 ticks)', async ({
  bench,
}) => {
  const tracker = createSoundscapeCueTracker();
  const paramsA: SoundscapeParams = {
    ...emptySoundscapeParams(),
    airDensity: 1,
    rimProximity: 0.72,
    rimPan: -0.5,
    enclosure: 0.65,
    dripActivity: 0.55,
    waterProximity: 0.7,
    waterfallProximity: 0.6,
    biomeChorus: 0.6,
    craftAirspeed: 0.5,
  };
  const paramsB: SoundscapeParams = {
    ...emptySoundscapeParams(),
    airDensity: 1,
    rimProximity: 0.05,
    enclosure: 0.05,
    dripActivity: 0.02,
    waterProximity: 0.05,
    waterfallProximity: 0.05,
    biomeChorus: 0.05,
    craftAirspeed: 0.05,
  };
  let fakeNowMs = 10_000;
  const cueBus = createAcousticCueBus({ maxHistory: 128, nowMs: () => fakeNowMs });
  let listenerHits = 0;
  cueBus.subscribe((cue) => {
    listenerHits += cue.intensity;
  });

  const r = await bench.compare(
    bench('evaluateSoundscapeCues (64 transitions)', () => {
      let emitted = 0;
      for (let i = 0; i < 64; i++) {
        fakeNowMs += 3000;
        const events = evaluateSoundscapeCues(
          tracker,
          (i & 1) === 0 ? paramsA : paramsB,
          fakeNowMs,
        );
        emitted += events.length;
      }
      checksumSink += emitted;
    }),
    bench('AcousticCueBus emit+query (64 cues)', () => {
      let count = 0;
      for (let i = 0; i < 64; i++) {
        fakeNowMs += 50;
        cueBus.emit({
          kind: 'waterfall',
          caption: 'Shore surf lapping',
          intensity: 0.65,
          bearingDeg: (i * 17) % 360,
          distM: 18 + i,
          pos: { ts0: 0, s: 120 + i, u: 14, h: 2 },
        });
        count += cueBus.activeCues(fakeNowMs, { maxCount: 8 }).length;
      }
      checksumSink += count + listenerHits * 1e-6;
    }),
    BENCH_OPTS,
  );

  const evalUs = r.get('evaluateSoundscapeCues (64 transitions)').latency.mean * 1000;
  const busUs = r.get('AcousticCueBus emit+query (64 cues)').latency.mean * 1000;
  console.log(
    `pure-ts\tsoundscape-cues(64)\t${evalUs.toFixed(2)} us\tacoustic-cue-bus(64)\t${busUs.toFixed(2)} us`,
  );
  expect(Number.isFinite(checksumSink)).toBe(true);
});

// ---------------------------------------------------------------------------
// Section B: Core Continuous & Triggered Voices (Pure-TS FIRST, then WASM)
// at 128-frame AudioWorklet quantum AND 4096-frame block
// ---------------------------------------------------------------------------

interface CoreVoiceSpec {
  readonly id: string;
  readonly setTsFallback: (forceTs: boolean) => void;
  readonly createRunner: (
    frames: number,
    forceTs: boolean,
  ) => {
    readonly step: (outL: Float32Array, outR: Float32Array, iter: number) => void;
    readonly cleanup?: () => void;
  };
}

const CORE_VOICES: readonly CoreVoiceSpec[] = [
  {
    id: 'ambience',
    setTsFallback: (forceTs) => setForceAmbienceTsFallback(forceTs),
    createRunner: () => {
      const params: AmbienceParams = {
        ...emptyAmbienceParams(),
        shelter: 0.25,
        waterProximity: 0.85,
        waterFlow: 0.72,
        waterPan: 0.35,
        airDensity: 1.0,
        airThicknessM: 10_000,
        windGain: 0.9,
        waterGain: 0.85,
        mono: false,
      };
      const voice = new AmbienceVoice(SAMPLE_RATE, 0x1001, params, 260, 22);
      return {
        step: (outL, outR) => {
          voice.render(outL, outR, outL.length, 260, 22, params);
        },
      };
    },
  },
  {
    id: 'music',
    setTsFallback: (forceTs) => setMusicWasmDisabledForTest(forceTs),
    createRunner: () => {
      const profile = musicProfileFromRing({ seed: 0x2002, starClass: 'G', ringClass: 'standard' });
      const voice = new AmbientMusicVoice(SAMPLE_RATE, profile);
      voice.setParams({
        gain: 0.9,
        daylight: 0.8,
        eclipse: 0.1,
        enclosure: 0.2,
        windIntensity: 0.15,
        duck: 0,
        mono: false,
      });
      voice.triggerBloom('horizon', { intensity: 0.95 });
      return {
        step: (outL, outR, iter) => {
          if ((iter & 63) === 0) voice.triggerBloom('horizon', { intensity: 0.95 });
          voice.render(outL, outR);
        },
      };
    },
  },
  {
    id: 'soundscape',
    setTsFallback: (forceTs) => {
      setForceSoundscapeVoiceTsFallback(forceTs);
      setForceAmbienceTsFallback(forceTs);
      setCaveReverbWasmDisabledForTest(forceTs);
    },
    createRunner: () => {
      const params: SoundscapeParams = {
        ...emptySoundscapeParams(),
        shelter: 0.3,
        waterProximity: 0.75,
        waterFlow: 0.65,
        waterPan: -0.25,
        airDensity: 1.0,
        airThicknessM: 10_000,
        rimProximity: 0.72,
        rimPan: 0.35,
        highAltitude: 0.45,
        enclosure: 0.65,
        caveDepth: 0.7,
        dripActivity: 0.7,
        foliageRustle: 0.8,
        biomeChorus: 0.7,
        waterfallProximity: 0.65,
        waterfallPan: -0.35,
        craftAirspeed: 0.55,
        windGain: 0.85,
        waterGain: 0.8,
        rimGain: 0.8,
        caveGain: 0.7,
        biomeGain: 0.75,
      };
      const voice = new SoundscapeVoice(SAMPLE_RATE, 0x3003, params, 320, 34);
      return {
        step: (outL, outR) => {
          voice.render(outL, outR, outL.length, 320, 34, params);
        },
      };
    },
  },
  {
    id: 'soundscape/reverb',
    setTsFallback: (forceTs) => setCaveReverbWasmDisabledForTest(forceTs),
    createRunner: (frames) => {
      const reverb = new CaveReverb(SAMPLE_RATE);
      const excite = frames === QUANTUM_FRAMES ? REVERB_EXCITE_128 : REVERB_EXCITE_4096;
      return {
        step: (outL, outR) => {
          outL.set(excite.left);
          outR.set(excite.right);
          reverb.processBlock(outL, outR, outL.length, 0.72, 0.8, false, 0.35, 0.25);
        },
      };
    },
  },
  {
    id: 'biome-ambience',
    setTsFallback: (forceTs) => setForceBiomeAmbienceTsFallback(forceTs),
    createRunner: () => {
      const sample: Partial<BiomeAmbienceSample> = {
        seed: 0x4004,
        altitudeM: 18,
        groundH: 6,
        windSpeedMps: 16,
        forestDensity: 0.9,
        oceanFraction: 0.75,
        daylight: 0.22,
        airDensity: 1.0,
        ends: 'caps',
        radiusM: 3_200,
        inOptionBWindow: false,
        gain: 0.9,
      };
      const engine = new BiomeAmbienceEngine(SAMPLE_RATE, sample);
      return {
        step: (outL, outR) => {
          engine.processBlock(outL, outR);
        },
      };
    },
  },
  {
    id: 'footsteps',
    setTsFallback: (forceTs) => setFootstepsWasmDisabledForTest(forceTs),
    createRunner: () => {
      const params: FootstepParams = {
        ...emptyFootstepParams(),
        airDensity: 1.0,
        airThicknessM: 10_000,
        gain: 0.95,
        mono: false,
      };
      const voice = new FootstepVoice(SAMPLE_RATE, 0x5005, params);
      voice.trigger('rock', 'step', 0.85, -0.2);
      voice.trigger('grass', 'land', 0.9, 0.2);
      return {
        step: (outL, outR, iter) => {
          if ((iter & 7) === 0) {
            voice.trigger((iter & 8) === 0 ? 'rock' : 'water', 'step', 0.85, -0.25);
            voice.trigger('grass', 'land', 0.8, 0.25);
          }
          voice.render(outL, outR, outL.length, params);
        },
        cleanup: () => {
          // Footsteps is the repo's only disposable WASM owner; reset triggers explicit owner release.
          voice.reset();
        },
      };
    },
  },
  {
    id: 'chimes',
    setTsFallback: (forceTs) => setChimeWasmDisabledForTest(forceTs),
    createRunner: () => {
      const params: ChimeParams = {
        ...emptyChimeParams(),
        scaleId: 2,
        materialId: 0,
        gain: 1.0,
        pan: 0.2,
        windStrength: 0.92,
        gustStrength: 0.8,
        seed: 98_765,
        mono: false,
      };
      const voice = new ChimeVoice(SAMPLE_RATE, params);
      return {
        step: (outL, outR) => {
          voice.render(outL, outR, outL.length, params);
        },
      };
    },
  },
  {
    id: 'stings',
    setTsFallback: (forceTs) => setStingWasmDisabledForTest(forceTs),
    createRunner: () => {
      const params: Partial<StingParams> = { musicGain: 1.0, uiGain: 1.0, mono: false };
      const voice = new StingVoice(SAMPLE_RATE, 0x6006);
      voice.trigger('discovery', { intensity: 0.9, pan: 0.15 });
      return {
        step: (outL, outR, iter) => {
          if ((iter & 31) === 0) {
            voice.trigger((iter & 32) === 0 ? 'discovery' : 'dawn', { intensity: 0.9, pan: 0.15 });
          }
          voice.render(outL, outR, outL.length, params);
        },
      };
    },
  },
  {
    id: 'echo-stones',
    setTsFallback: (forceTs) => setForceEchoStonesTsFallback(forceTs),
    createRunner: () => {
      const params: EchoStonePlaybackParams = {
        ...emptyEchoStoneParams(),
        active: true,
        timbre: 'crystal',
        cadence: 'wonder',
        seed: 0x7007,
        patina: 0.55,
        distanceM: 6,
        pan: -0.25,
        airDensity: 1.0,
        mono: false,
        gain: 0.9,
      };
      const voice = new EchoStoneVoice(SAMPLE_RATE, params);
      voice.trigger('crystal', 'wonder', 0x7007, 0.55);
      return {
        step: (outL, outR, iter) => {
          if ((iter & 31) === 0) voice.trigger('crystal', 'wonder', 0x7007 + iter, 0.55);
          voice.render(outL, outR, outL.length, params);
        },
      };
    },
  },
  {
    id: 'weather',
    setTsFallback: (forceTs) => setWeatherWasmDisabled(forceTs),
    createRunner: () => {
      const params: WeatherParams = {
        ...emptyWeatherParams(),
        rainIntensity: 0.92,
        shelter: 0.18,
        airDensity: 1.0,
        airThicknessM: 10_000,
        rainGain: 0.9,
        thunderGain: 0.9,
        mono: false,
      };
      const voice = new WeatherVoice(SAMPLE_RATE, 0x8008, params);
      voice.scheduleStrike(0, 0.3, 0.9);
      return {
        step: (outL, outR, iter) => {
          if ((iter & 63) === 0) voice.scheduleStrike(0, 0.3, 0.9);
          voice.render(outL, outR, outL.length, params);
        },
      };
    },
  },
  {
    id: 'soaring-wind',
    setTsFallback: (forceTs) => setSoaringWindWasmFallbackForTest(forceTs),
    createRunner: (_frames, forceTs) => {
      const sample: Partial<SoaringWindSample> = {
        airspeedMps: 145,
        altitudeM: 1_800,
        airDensity: 1.0,
        thermalLift: 0.85,
        cloudMoisture: 0.65,
        bankRad: 0.45,
        gain: 0.9,
        reducedMotion: false,
        monoAudio: false,
      };
      const engine = new SoaringWindEngine(SAMPLE_RATE, sample, { forceTs });
      return {
        step: (outL, outR) => {
          engine.render(outL, outR);
        },
      };
    },
  },
  {
    id: 'water-acoustics',
    setTsFallback: (forceTs) => setForceWaterAcousticsTsFallback(forceTs),
    createRunner: () => {
      const sample: Partial<WaterAcousticsSample> = {
        altitudeM: -12,
        oceanFraction: 0.9,
        waveEnergy: 0.78,
        airDensity: 1.0,
        gain: 0.9,
        seed: 0x9009,
      };
      const engine = new WaterAcousticsEngine(SAMPLE_RATE, sample);
      return {
        step: (outL, outR) => {
          engine.processBlock(outL, outR);
        },
      };
    },
  },
  {
    id: 'fauna',
    setTsFallback: (forceTs) => setForceFaunaTsFallback(forceTs),
    createRunner: () => {
      const params: FaunaAudioParams = {
        ...emptyFaunaAudioParams(),
        faunaDensity: 0.9,
        ecologyHealth: 0.88,
        birdActivity: 0.85,
        insectActivity: 0.8,
        gliderActivity: 0.75,
        gliderPan: 0.3,
        herdProximity: 0.7,
        herdPan: -0.3,
        airDensity: 1.0,
        airThicknessM: 10_000,
      };
      const voice = new FaunaVoice(SAMPLE_RATE, 0xa00a, params);
      return {
        step: (outL, outR) => {
          voice.render(outL, outR, outL.length, params);
        },
      };
    },
  },
  {
    id: 'unified-worklet',
    setTsFallback: (forceTs) => setUnifiedWorkletWasmFallbackForTest(forceTs),
    createRunner: (_frames, forceTs) => {
      const mixer = new UnifiedMixerDSP({
        sampleRate: SAMPLE_RATE,
        seed: 0xb00b,
        tier: 'high',
        forceTs,
        initialParams: {
          masterGain: 0.9,
          windStrength: 0.75,
          windGain: 0.8,
          ambientGain: 0.65,
          waterProximity: 0.8,
          waterFlow: 0.6,
          waterPan: 0.25,
          waterGain: 0.8,
          airDensity: 1.0,
          airThicknessM: 10_000,
          shelter: 0.2,
          submerged: 0,
        },
      });
      mixer.triggerVoice({ kind: 'chime', gain: 0.7, pan: -0.3, freqHz: 440, priority: 0.8 });
      mixer.triggerVoice({ kind: 'footstep', gain: 0.65, pan: 0.2, freqHz: 180, priority: 0.6 });
      return {
        step: (outL, outR, iter) => {
          if ((iter & 15) === 0) {
            mixer.triggerVoice({
              kind: 'chime',
              gain: 0.7,
              pan: -0.3,
              freqHz: 440 + (iter & 3) * 55,
              priority: 0.8,
            });
          }
          mixer.processBlock(outL, outR, outL.length);
        },
      };
    },
  },
];

for (const spec of CORE_VOICES) {
  test(`core-dsp [128f @ 48kHz]: ${spec.id} (pure-ts FIRST vs wasm)`, async ({ bench }) => {
    const outL = new Float32Array(QUANTUM_FRAMES);
    const outR = new Float32Array(QUANTUM_FRAMES);

    let tsRunner: ReturnType<CoreVoiceSpec['createRunner']> | null = null;
    let wasmRunner: ReturnType<CoreVoiceSpec['createRunner']> | null = null;

    try {
      // 1. Construct & validate Pure-TS FIRST.
      spec.setTsFallback(true);
      tsRunner = spec.createRunner(QUANTUM_FRAMES, true);
      let tsPeak = 0;
      for (let w = 0; w < 8; w++) {
        tsRunner.step(outL, outR, w);
        const check = assertCleanAudioBuffer(outL, outR, QUANTUM_FRAMES, `${spec.id}[ts-128]`);
        if (check.peak > tsPeak) tsPeak = check.peak;
      }

      // 2. Construct & validate WASM.
      spec.setTsFallback(false);
      wasmRunner = spec.createRunner(QUANTUM_FRAMES, false);
      let wasmPeak = 0;
      for (let w = 0; w < 8; w++) {
        wasmRunner.step(outL, outR, w);
        const check = assertCleanAudioBuffer(outL, outR, QUANTUM_FRAMES, `${spec.id}[wasm-128]`);
        if (check.peak > wasmPeak) wasmPeak = check.peak;
      }

      expect(tsPeak, `${spec.id} pure-ts must produce non-silent audio`).toBeGreaterThan(0);
      expect(wasmPeak, `${spec.id} wasm must produce non-silent audio`).toBeGreaterThan(0);

      let tsIter = 8;
      let wasmIter = 8;
      const r = await bench.compare(
        bench('pure-ts', () => {
          spec.setTsFallback(true);
          tsRunner?.step(outL, outR, tsIter++);
          checksumSink += (outL[0] ?? 0) + (outR[QUANTUM_FRAMES - 1] ?? 0);
        }),
        bench('wasm', () => {
          spec.setTsFallback(false);
          wasmRunner?.step(outL, outR, wasmIter++);
          checksumSink += (outL[0] ?? 0) + (outR[QUANTUM_FRAMES - 1] ?? 0);
        }),
        BENCH_OPTS,
      );

      // Post-benchmark hygiene check.
      spec.setTsFallback(true);
      tsRunner.step(outL, outR, tsIter++);
      assertCleanAudioBuffer(outL, outR, QUANTUM_FRAMES, `${spec.id}[ts-128-post]`);
      spec.setTsFallback(false);
      wasmRunner.step(outL, outR, wasmIter++);
      assertCleanAudioBuffer(outL, outR, QUANTUM_FRAMES, `${spec.id}[wasm-128-post]`);

      const tsUs = r.get('pure-ts').latency.mean * 1000;
      const wasmUs = r.get('wasm').latency.mean * 1000;
      const speedup = wasmUs > 0 ? tsUs / wasmUs : 0;
      console.log(
        `core-128\t${spec.id.padEnd(18)}\tts ${tsUs.toFixed(2).padStart(7)} us (${((tsUs / QUANTUM_BUDGET_US) * 100).toFixed(2)}%)\twasm ${wasmUs.toFixed(2).padStart(7)} us (${((wasmUs / QUANTUM_BUDGET_US) * 100).toFixed(2)}%)\tspeedup ${speedup.toFixed(2)}x`,
      );
      expect(Number.isFinite(checksumSink)).toBe(true);
    } finally {
      tsRunner?.cleanup?.();
      wasmRunner?.cleanup?.();
      spec.setTsFallback(false);
    }
  });

  test(`core-dsp [4096f block]: ${spec.id} (pure-ts FIRST vs wasm)`, async ({ bench }) => {
    const outL = new Float32Array(BLOCK_FRAMES);
    const outR = new Float32Array(BLOCK_FRAMES);

    let tsRunner: ReturnType<CoreVoiceSpec['createRunner']> | null = null;
    let wasmRunner: ReturnType<CoreVoiceSpec['createRunner']> | null = null;

    try {
      spec.setTsFallback(true);
      tsRunner = spec.createRunner(BLOCK_FRAMES, true);
      tsRunner.step(outL, outR, 0);
      const tsCheck = assertCleanAudioBuffer(outL, outR, BLOCK_FRAMES, `${spec.id}[ts-4096]`);

      spec.setTsFallback(false);
      wasmRunner = spec.createRunner(BLOCK_FRAMES, false);
      wasmRunner.step(outL, outR, 0);
      const wasmCheck = assertCleanAudioBuffer(outL, outR, BLOCK_FRAMES, `${spec.id}[wasm-4096]`);

      expect(tsCheck.peak, `${spec.id} pure-ts 4096f must be active`).toBeGreaterThan(0);
      expect(wasmCheck.peak, `${spec.id} wasm 4096f must be active`).toBeGreaterThan(0);

      let tsIter = 1;
      let wasmIter = 1;
      const r = await bench.compare(
        bench('pure-ts', () => {
          spec.setTsFallback(true);
          tsRunner?.step(outL, outR, tsIter++);
          checksumSink += (outL[0] ?? 0) + (outR[BLOCK_FRAMES - 1] ?? 0);
        }),
        bench('wasm', () => {
          spec.setTsFallback(false);
          wasmRunner?.step(outL, outR, wasmIter++);
          checksumSink += (outL[0] ?? 0) + (outR[BLOCK_FRAMES - 1] ?? 0);
        }),
        BENCH_OPTS,
      );

      const tsUs = r.get('pure-ts').latency.mean * 1000;
      const wasmUs = r.get('wasm').latency.mean * 1000;
      const speedup = wasmUs > 0 ? tsUs / wasmUs : 0;
      console.log(
        `core-4096\t${spec.id.padEnd(18)}\tts ${tsUs.toFixed(1).padStart(8)} us\twasm ${wasmUs.toFixed(1).padStart(8)} us\tspeedup ${speedup.toFixed(2)}x`,
      );
      expect(Number.isFinite(checksumSink)).toBe(true);
    } finally {
      tsRunner?.cleanup?.();
      wasmRunner?.cleanup?.();
      spec.setTsFallback(false);
    }
  });
}
