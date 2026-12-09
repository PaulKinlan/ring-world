// Zero-allocation procedural voice for modular building part placement & enclosed-shelter
// wind muffling (`packages/audio/src/building/voice.ts`, #1453).
import {
  clamp01,
  clampFinite,
  flushDenormal,
  safeSampleRate,
  TptSvf,
  TWO_PI,
  writeConstantPowerPan,
  XorShift32,
} from '../soundscape/dsp.ts';
import type {
  BuildingAudioParams,
  BuildingAudioTriggerAction,
  BuildingPartAudioKind,
} from './types.ts';

const POOL_SIZE = 8;

const KIND_CODE: Record<BuildingPartAudioKind, number> = {
  'timber-beam': 0,
  'stone-wall': 1,
  'roof-slate': 2,
  'alloy-strut': 3,
  'shelter-beacon': 4,
};

interface TriggerProfile {
  readonly baseFreqHz: number;
  readonly endFreqHz: number;
  readonly harmonicRatio: number;
  readonly harmonicMix: number;
  readonly noiseMix: number;
  readonly decayS: number;
  readonly bodyGain: number;
}

const PROFILES: readonly TriggerProfile[] = [
  // 0: timber-beam — deep resonant woody thud
  {
    baseFreqHz: 148,
    endFreqHz: 84,
    harmonicRatio: 1.92,
    harmonicMix: 0.18,
    noiseMix: 0.22,
    decayS: 0.145,
    bodyGain: 0.56,
  },
  // 1: stone-wall — mineral chisel crunch + solid low block settle
  {
    baseFreqHz: 112,
    endFreqHz: 78,
    harmonicRatio: 2.38,
    harmonicMix: 0.16,
    noiseMix: 0.44,
    decayS: 0.125,
    bodyGain: 0.54,
  },
  // 2: roof-slate — crisp brittle mineral clack
  {
    baseFreqHz: 880,
    endFreqHz: 410,
    harmonicRatio: 1.54,
    harmonicMix: 0.34,
    noiseMix: 0.28,
    decayS: 0.095,
    bodyGain: 0.48,
  },
  // 3: alloy-strut — metallic Builders' alloy modal ping
  {
    baseFreqHz: 640,
    endFreqHz: 632,
    harmonicRatio: 1.515,
    harmonicMix: 0.48,
    noiseMix: 0.05,
    decayS: 0.24,
    bodyGain: 0.46,
  },
  // 4: shelter-beacon — warm harmonic beacon chime
  {
    baseFreqHz: 440,
    endFreqHz: 440,
    harmonicRatio: 1.5,
    harmonicMix: 0.52,
    noiseMix: 0.02,
    decayS: 0.36,
    bodyGain: 0.5,
  },
];

/** Pre-allocated polyphonic procedural DSP engine safe for AudioWorklet `process()`. */
export class BuildingVoice {
  readonly #sr: number;
  readonly #rng: XorShift32;
  readonly #windLp = new TptSvf();
  readonly #noiseBp = new TptSvf();
  readonly #panOut = new Float32Array(2);

  // Preallocated SoA slot arrays (0 allocations during trigger or render).
  readonly #slotKind = new Uint8Array(POOL_SIZE);
  readonly #slotAction = new Uint8Array(POOL_SIZE); // 0=place, 1=remove
  readonly #slotAgeS = new Float32Array(POOL_SIZE);
  readonly #slotDecayS = new Float32Array(POOL_SIZE);
  readonly #slotAmp = new Float32Array(POOL_SIZE);
  readonly #slotPhaseA = new Float64Array(POOL_SIZE);
  readonly #slotPhaseB = new Float64Array(POOL_SIZE);
  readonly #slotLeftGain = new Float32Array(POOL_SIZE);
  readonly #slotRightGain = new Float32Array(POOL_SIZE);

  #smoothedEnclosure = 0;
  #smoothedWind = 0;
  #smoothedBeacon = 0;
  #hearthPhaseA = 0;
  #hearthPhaseB = 0;
  #nextStealSlot = 0;
  #totalTriggers = 0;

  constructor(sampleRate: number, seed = 0x517c_c1b7, initialParams?: BuildingAudioParams) {
    this.#sr = safeSampleRate(sampleRate);
    this.#rng = new XorShift32(seed);
    if (initialParams) {
      this.#smoothedEnclosure = clamp01(initialParams.shelterEnclosure);
      this.#smoothedWind = clamp01(initialParams.windStrength);
      this.#smoothedBeacon = clamp01(initialParams.beaconWarmth);
    }
    this.#noiseBp.set(950, 1.4, this.#sr);
    this.#windLp.set(400, Math.SQRT1_2, this.#sr);
  }

  get activeTriggers(): number {
    let count = 0;
    for (let i = 0; i < POOL_SIZE; i++) {
      if ((this.#slotAmp[i] ?? 0) > 1e-4) count++;
    }
    return count;
  }

  get totalTriggers(): number {
    return this.#totalTriggers;
  }

  trigger(
    kind: BuildingPartAudioKind,
    action: BuildingAudioTriggerAction = 'place',
    pan = 0,
    gain = 0.85,
  ): void {
    const code =
      typeof kind === 'string' && Object.hasOwn(KIND_CODE, kind)
        ? KIND_CODE[kind as BuildingPartAudioKind]
        : 0;
    const profile = PROFILES[code] ?? PROFILES[0];
    if (!profile) return;

    let slot = -1;
    for (let i = 0; i < POOL_SIZE; i++) {
      if ((this.#slotAmp[i] ?? 0) <= 1e-4) {
        slot = i;
        break;
      }
    }
    if (slot < 0) {
      slot = this.#nextStealSlot;
      this.#nextStealSlot = (this.#nextStealSlot + 1) % POOL_SIZE;
    }

    const safeGain = clampFinite(gain, 0.05, 1.25, 0.85) * (action === 'remove' ? 0.65 : 1);
    writeConstantPowerPan(pan, false, this.#panOut, 0);

    this.#slotKind[slot] = code;
    this.#slotAction[slot] = action === 'remove' ? 1 : 0;
    this.#slotAgeS[slot] = 0;
    this.#slotDecayS[slot] = action === 'remove' ? profile.decayS * 0.72 : profile.decayS;
    this.#slotAmp[slot] = profile.bodyGain * safeGain;
    this.#slotPhaseA[slot] = 0;
    this.#slotPhaseB[slot] = 0;
    this.#slotLeftGain[slot] = this.#panOut[0] ?? Math.SQRT1_2;
    this.#slotRightGain[slot] = this.#panOut[1] ?? Math.SQRT1_2;
    this.#totalTriggers++;
  }

  render(
    left: Float32Array,
    right: Float32Array | null,
    frames: number,
    params: Readonly<BuildingAudioParams>,
  ): void {
    if (!Number.isFinite(frames) || frames <= 0) return;
    const n = Math.min(Math.floor(frames), left.length, right ? right.length : left.length);
    if (n <= 0) return;
    if (!params || typeof params !== 'object') {
      left.fill(0, 0, n);
      if (right) right.fill(0, 0, n);
      return;
    }

    const air = clampFinite(params.airDensity, 0, 1.5, 1);
    if (air <= 0.005) {
      this.#slotAmp.fill(0);
      this.#windLp.reset();
      this.#noiseBp.reset();
      left.fill(0, 0, n);
      if (right) right.fill(0, 0, n);
      return;
    }

    const dt = 1 / this.#sr;
    const targetEnc = clamp01(params.shelterEnclosure);
    const targetWind = clamp01(params.windStrength);
    const targetBeacon = clamp01(params.beaconWarmth);
    const downmixMono = Boolean(params.mono) || right === null;

    const smoothStep = 1 - Math.exp(-n * dt * 12);
    this.#smoothedEnclosure += (targetEnc - this.#smoothedEnclosure) * smoothStep;
    this.#smoothedWind += (targetWind - this.#smoothedWind) * smoothStep;
    this.#smoothedBeacon += (targetBeacon - this.#smoothedBeacon) * smoothStep;

    // Update shelter wind muffling filter cutoff once per audio quantum (`1,400 Hz -> 210 Hz`).
    const cutoffHz = 1_400 - 1_190 * this.#smoothedEnclosure;
    this.#windLp.set(cutoffHz, 0.75, this.#sr);

    const windGain = this.#smoothedWind * (0.045 - 0.028 * this.#smoothedEnclosure) * air;
    const hearthGain = this.#smoothedBeacon * this.#smoothedEnclosure * 0.025 * air;

    for (let f = 0; f < n; f++) {
      let lSum = 0;
      let rSum = 0;

      // 1. Muffled exterior wind + interior shelter hearth bed (only computed when non-negligible).
      if (windGain > 1e-6) {
        const w = this.#windLp.stepLow(this.#rng.next()) * windGain;
        lSum += w;
        rSum += w * 0.96;
      }
      if (hearthGain > 1e-6) {
        this.#hearthPhaseA = (this.#hearthPhaseA + 110 * dt) % 1;
        this.#hearthPhaseB = (this.#hearthPhaseB + 165 * dt) % 1;
        const h =
          (Math.sin(TWO_PI * this.#hearthPhaseA) * 0.7 +
            Math.sin(TWO_PI * this.#hearthPhaseB) * 0.3) *
          hearthGain;
        lSum += h;
        rSum += h;
      }

      // 2. Active structural part placement / deconstruction transients.
      for (let s = 0; s < POOL_SIZE; s++) {
        const baseAmp = this.#slotAmp[s] ?? 0;
        if (baseAmp <= 1e-4) continue;
        const kindIdx = this.#slotKind[s] ?? 0;
        const profile = PROFILES[kindIdx] ?? PROFILES[0];
        if (!profile) continue;

        const ageS = this.#slotAgeS[s] ?? 0;
        const decayS = this.#slotDecayS[s] ?? 0.1;
        const env = Math.exp(-ageS / decayS);
        const curAmp = baseAmp * env;
        if (curAmp <= 1e-4) {
          this.#slotAmp[s] = 0;
          continue;
        }

        const isRemove = (this.#slotAction[s] ?? 0) === 1;
        const sweepT = Math.min(1, ageS / 0.045);
        const startF = isRemove ? profile.baseFreqHz * 0.85 : profile.baseFreqHz;
        const endF = isRemove ? profile.endFreqHz * 0.72 : profile.endFreqHz;
        const freq = startF + (endF - startF) * sweepT;

        const pA = ((this.#slotPhaseA[s] ?? 0) + freq * dt) % 1;
        const pB = ((this.#slotPhaseB[s] ?? 0) + freq * profile.harmonicRatio * dt) % 1;
        this.#slotPhaseA[s] = pA;
        this.#slotPhaseB[s] = pB;
        this.#slotAgeS[s] = ageS + dt;

        const body = Math.sin(TWO_PI * pA) + Math.sin(TWO_PI * pB) * profile.harmonicMix;
        const gritEnv = Math.exp(-ageS / 0.018);
        const grit = this.#noiseBp.stepBand(this.#rng.next()) * profile.noiseMix * gritEnv;
        const sample = (body * 0.55 + grit) * curAmp * air;

        if (downmixMono) {
          lSum += sample;
          rSum += sample;
        } else {
          lSum += sample * (this.#slotLeftGain[s] ?? Math.SQRT1_2);
          rSum += sample * (this.#slotRightGain[s] ?? Math.SQRT1_2);
        }
      }

      const outL = flushDenormal(Math.max(-0.98, Math.min(0.98, lSum)));
      const outR = flushDenormal(Math.max(-0.98, Math.min(0.98, downmixMono ? outL : rSum)));
      left[f] = outL;
      if (right) right[f] = outR;
    }

    this.#windLp.flush();
    this.#noiseBp.flush();
  }
}
