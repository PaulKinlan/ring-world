// Zero-allocation macro-space procedural soundscape synthesizer: composes `AmbienceVoice` with
// stereo rim-wall atmospheric shear (55-180 Hz), upper-slab thin-air hiss (1.8-4.8 kHz),
// 4-channel Hadamard FDN cave reverb + 4-slot procedural water-drip grain pool, and
// shadow-edge nocturnal stillness (`docs/design/25-audio.md` - zero shadow-wall wind roar).
import { AMBIENCE_SMOOTH_S, AmbienceVoice } from '../ambience/voice.ts';
import {
  clamp01,
  clampFinite,
  flushDenormal,
  safeSampleRate,
  TptSvf,
  TWO_PI,
  writeConstantPowerPan,
  XorShift32,
} from './dsp.ts';
import {
  computeSoundscapeTargets,
  DEFAULT_SOUNDSCAPE_PARAMS,
  emptySoundscapeParams,
  emptySoundscapeTargets,
  ringSeedToAudioSeed,
  type SoundscapeParams,
  sanitizeSoundscapeParams,
} from './params.ts';
import { CaveReverb } from './reverb.ts';

const DRIP_SLOTS = 4;

export class SoundscapeVoice {
  readonly sampleRate: number;
  readonly seed: number;
  frames = 0;

  readonly #ambience: AmbienceVoice;
  readonly #reverb: CaveReverb;
  readonly #ambienceScratch: SoundscapeParams = emptySoundscapeParams();
  readonly #sanitizedScratch: SoundscapeParams = emptySoundscapeParams();
  readonly #targets = emptySoundscapeTargets();

  readonly #shearNoise: XorShift32;
  readonly #shearWidthNoise: XorShift32;
  readonly #hissNoiseL: XorShift32;
  readonly #hissNoiseR: XorShift32;
  readonly #dripRng: XorShift32;

  readonly #shearBandA = new TptSvf();
  readonly #shearBandB = new TptSvf();
  readonly #shearWidthBand = new TptSvf();
  readonly #hissL = new TptSvf();
  readonly #hissR = new TptSvf();

  // Fixed pre-allocated 4-slot procedural water-drip pool (zero runtime heap allocations).
  readonly #dripActive = new Uint8Array(DRIP_SLOTS);
  readonly #dripPhase = new Float64Array(DRIP_SLOTS);
  readonly #dripFreqHz = new Float64Array(DRIP_SLOTS);
  readonly #dripEndHz = new Float64Array(DRIP_SLOTS);
  readonly #dripEnv = new Float64Array(DRIP_SLOTS);
  readonly #dripDecay = new Float64Array(DRIP_SLOTS);
  readonly #dripGainL = new Float32Array(DRIP_SLOTS);
  readonly #dripGainR = new Float32Array(DRIP_SLOTS);
  readonly #dripPanScratch = new Float32Array(2);
  #nextDripSamples = -1;
  #activeDrips = 0;
  #totalDripsTriggered = 0;

  readonly #sampleSmooth: number;
  #rimGainL: number;
  #rimGainR: number;
  #rimShearTotal: number;
  #rimHz: number;
  #hissGain: number;
  #hissHz: number;
  #caveWet: number;
  #caveDepth: number;
  #dayGain: number;
  #dayCutoffHz: number;
  #dayLpL = 0;
  #dayLpR = 0;

  constructor(
    sampleRate: number,
    seed: bigint | number = 0x9e37_79b9,
    initialParams: Readonly<SoundscapeParams> = DEFAULT_SOUNDSCAPE_PARAMS,
    initialHeightM = 0,
    initialSpeedMps = 0,
    initialWindOverride = -1,
  ) {
    const sr = safeSampleRate(sampleRate);
    this.sampleRate = sr;
    const s = ringSeedToAudioSeed(seed);
    this.seed = s;

    sanitizeSoundscapeParams(initialParams, this.#ambienceScratch);
    this.#ambience = new AmbienceVoice(
      sr,
      s,
      this.#ambienceScratch,
      initialHeightM,
      initialSpeedMps,
      initialWindOverride,
    );
    this.#reverb = new CaveReverb(sr);

    this.#shearNoise = new XorShift32(s ^ 0x1b87_3593);
    this.#shearWidthNoise = new XorShift32(s ^ 0x85eb_ca6b);
    this.#hissNoiseL = new XorShift32(s ^ 0xc2b2_ae35);
    this.#hissNoiseR = new XorShift32(s ^ 0x27d4_eb2f);
    this.#dripRng = new XorShift32(s ^ 0x1656_67b1);
    this.#sampleSmooth = 1 - Math.exp(-1 / (AMBIENCE_SMOOTH_S * sr));

    computeSoundscapeTargets(
      initialHeightM,
      initialSpeedMps,
      this.#ambienceScratch,
      this.#targets,
      initialWindOverride,
    );
    const t = this.#targets;
    this.#rimGainL = t.rimShearGainL;
    this.#rimGainR = t.rimShearGainR;
    this.#rimShearTotal = t.rimShearGain;
    this.#rimHz = t.rimShearCutoffHz;
    this.#hissGain = t.highAltitudeGain;
    this.#hissHz = t.highAltitudeCutoffHz;
    this.#caveWet = t.caveWetGain;
    this.#caveDepth = t.caveDepth;
    this.#dayGain = t.daylightGain;
    this.#dayCutoffHz = t.daylightCutoffHz;
  }

  get reverbMemoryBytes(): number {
    return this.#reverb.memoryBytes;
  }

  get windLevel(): number {
    return this.#ambience.windLevel * this.#dayGain;
  }

  get waterLevel(): number {
    return this.#ambience.waterLevel;
  }

  get rimLevel(): number {
    return this.#rimShearTotal;
  }

  get highAltitudeLevel(): number {
    return this.#hissGain;
  }

  get caveLevel(): number {
    return this.#caveWet;
  }

  get activeDrips(): number {
    return this.#activeDrips;
  }

  get totalDripsTriggered(): number {
    return this.#totalDripsTriggered;
  }

  #scheduleNextDrip(rateFactor: number): void {
    const rate = clamp01(rateFactor);
    if (rate <= 0) {
      this.#nextDripSamples = -1;
      return;
    }
    const minS = 0.1 + 0.55 * (1 - rate);
    const maxS = 0.55 + 2.4 * (1 - rate);
    const intervalS = minS + (maxS - minS) * this.#dripRng.nextUnit();
    this.#nextDripSamples = Math.max(128, Math.round(intervalS * this.sampleRate));
  }

  #spawnDrip(mono: boolean): void {
    let slot = -1;
    let quietest = 0;
    let quietVal = 2;
    for (let i = 0; i < DRIP_SLOTS; i++) {
      if (this.#dripActive[i] === 0) {
        slot = i;
        break;
      }
      const e = this.#dripEnv[i] ?? 0;
      if (e < quietVal) {
        quietVal = e;
        quietest = i;
      }
    }
    if (slot < 0) slot = quietest;

    const baseHz = 650 + 1350 * this.#dripRng.nextUnit();
    const durS = 0.028 + 0.032 * this.#dripRng.nextUnit();
    const pan = (this.#dripRng.nextUnit() * 2 - 1) * 0.85;
    writeConstantPowerPan(pan, mono, this.#dripPanScratch, 0);

    this.#dripActive[slot] = 1;
    this.#dripPhase[slot] = 0;
    this.#dripFreqHz[slot] = baseHz;
    this.#dripEndHz[slot] = Math.min(2600, baseHz * (1.35 + 0.35 * this.#dripRng.nextUnit()));
    this.#dripEnv[slot] = 0.24 + 0.22 * this.#dripRng.nextUnit();
    this.#dripDecay[slot] = Math.exp(-4.6 / (durS * this.sampleRate));
    this.#dripGainL[slot] = this.#dripPanScratch[0] ?? Math.SQRT1_2;
    this.#dripGainR[slot] = this.#dripPanScratch[1] ?? Math.SQRT1_2;
    this.#totalDripsTriggered++;
  }

  /**
   * Renders `n` stereo/mono frames into `left` (and `right` when provided). Zero heap allocations
   * occur in this path; all outputs are finite and soft-limited to `[-1, 1]`.
   */
  render(
    left: Float32Array,
    right: Float32Array | null,
    n: number,
    heightM: number,
    speedMps: number,
    params: Readonly<SoundscapeParams>,
    windStrengthOverride = -1,
  ): void {
    if (!Number.isFinite(n) || n <= 0) return;
    const count = Math.min(Math.floor(n), left.length, right ? right.length : left.length);
    if (count <= 0) return;

    const p = sanitizeSoundscapeParams(params, this.#sanitizedScratch);
    const t = this.#targets;
    computeSoundscapeTargets(heightM, speedMps, p, t, windStrengthOverride);

    // Base ambience uses enclosure-derived shelter while soundscape manages daylight hush cleanly.
    this.#ambienceScratch.shelter = Math.max(p.shelter, p.enclosure * 0.72);
    this.#ambienceScratch.waterProximity = p.waterProximity;
    this.#ambienceScratch.waterFlow = p.waterFlow;
    this.#ambienceScratch.waterPan = p.waterPan;
    this.#ambienceScratch.airDensity = p.airDensity;
    this.#ambienceScratch.airThicknessM = p.airThicknessM;
    this.#ambienceScratch.submerged = p.submerged;
    this.#ambienceScratch.windGain = p.windGain;
    this.#ambienceScratch.waterGain = p.waterGain;
    this.#ambienceScratch.mono = p.mono;

    this.#ambience.render(
      left,
      right,
      count,
      Number.isFinite(heightM) ? heightM : 0,
      Number.isFinite(speedMps) ? speedMps : 0,
      this.#ambienceScratch,
      windStrengthOverride,
    );

    const k = this.#sampleSmooth;
    const blockAlpha = 1 - (1 - k) ** count;
    const sr = this.sampleRate;
    const mono = t.mono;
    const hasRight = right !== null;

    this.#rimHz += (t.rimShearCutoffHz - this.#rimHz) * blockAlpha;
    this.#hissHz += (t.highAltitudeCutoffHz - this.#hissHz) * blockAlpha;
    this.#caveDepth += (t.caveDepth - this.#caveDepth) * blockAlpha;
    this.#dayCutoffHz += (t.daylightCutoffHz - this.#dayCutoffHz) * blockAlpha;

    const timeS = this.frames / sr;
    const rimLobe = 0.78 + 0.22 * Math.sin(TWO_PI * 0.14 * timeS);
    const hissLfo = 0.72 + 0.28 * Math.sin(TWO_PI * 0.31 * timeS + 0.9);
    const hissLfoB = 0.76 + 0.24 * Math.sin(TWO_PI * 0.23 * timeS + 2.4);

    // Dual-SVF resonant wall shear band strictly inside 55–180 Hz.
    const fcA = Math.min(180, Math.max(55, this.#rimHz));
    const fcB = Math.min(180, Math.max(60, fcA * 1.45 * (0.94 + 0.06 * rimLobe)));
    this.#shearBandA.set(fcA, 2.2, sr);
    this.#shearBandB.set(fcB, 1.8, sr);
    this.#shearWidthBand.set(fcA * 1.25, 1.4, sr);
    this.#hissL.set(this.#hissHz, 2.8, sr);
    this.#hissR.set(this.#hissHz * 1.07, 2.8, sr);

    const dayAlpha = clamp01(1 - Math.exp((-TWO_PI * this.#dayCutoffHz) / sr));
    const dripRate = t.dripRateFactor;
    if (dripRate > 0 && this.#nextDripSamples < 0) {
      this.#scheduleNextDrip(dripRate);
    } else if (dripRate <= 0) {
      this.#nextDripSamples = -1;
    }

    let rimGL = this.#rimGainL;
    let rimGR = this.#rimGainR;
    let rimTot = this.#rimShearTotal;
    let hissG = this.#hissGain;
    let caveW = this.#caveWet;
    let dayG = this.#dayGain;
    let lpL = this.#dayLpL;
    let lpR = this.#dayLpR;

    const tRimGL = t.rimShearGainL;
    const tRimGR = t.rimShearGainR;
    const tRimTot = t.rimShearGain;
    const tHissG = t.highAltitudeGain;
    const tCaveW = t.caveWetGain;
    const tDayG = t.daylightGain;

    const rimActive = rimTot > 1e-6 || tRimTot > 1e-6;
    const hissActive = hissG > 1e-6 || tHissG > 1e-6;
    const decorrAmt = mono ? 0 : 0.14 * (1 - Math.abs(p.rimPan));
    const twoPiOverSr = TWO_PI / sr;

    for (let i = 0; i < count; i++) {
      rimGL += (tRimGL - rimGL) * k;
      rimGR += (tRimGR - rimGR) * k;
      rimTot += (tRimTot - rimTot) * k;
      hissG += (tHissG - hissG) * k;
      caveW += (tCaveW - caveW) * k;
      dayG += (tDayG - dayG) * k;

      // Passive shadow-edge hush LP + gain scaling on daytime ambience base.
      const baseL = left[i] ?? 0;
      const baseR = hasRight ? (right[i] ?? 0) : baseL;
      lpL = lpL + dayAlpha * (baseL - lpL);
      lpR = lpR + dayAlpha * (baseR - lpR);
      let dryL = lpL * dayG;
      let dryR = lpR * dayG;

      // 1. Rim-wall atmospheric containment shear (55–180 Hz).
      if (rimActive) {
        const sn = this.#shearNoise.next();
        const core =
          (this.#shearBandA.stepBand(sn) * 1.7 + this.#shearBandB.stepBand(sn) * 1.1) * rimLobe;
        const w =
          decorrAmt > 0
            ? this.#shearWidthBand.stepBand(this.#shearWidthNoise.next()) * decorrAmt
            : 0;
        dryL += (core + w) * rimGL * 1.85;
        dryR += (core - w) * rimGR * 1.85;
      }

      // 2. Upper-slab high-altitude thin-air hiss.
      if (hissActive) {
        const hl = this.#hissL.stepBand(this.#hissNoiseL.next()) * hissLfo;
        const hr = this.#hissR.stepBand(this.#hissNoiseR.next()) * hissLfoB;
        if (mono) {
          const hm = (hl + hr) * Math.SQRT1_2 * hissG * 2.2;
          dryL += hm;
          dryR += hm;
        } else {
          dryL += hl * hissG * 2.2;
          dryR += hr * hissG * 2.2;
        }
      }

      // 3. Cave procedural water-drip grain pool.
      if (this.#nextDripSamples >= 0) {
        this.#nextDripSamples--;
        if (this.#nextDripSamples <= 0) {
          this.#spawnDrip(mono);
          this.#scheduleNextDrip(dripRate);
        }
      }

      let dripSumL = 0;
      let dripSumR = 0;
      let alive = 0;
      for (let d = 0; d < DRIP_SLOTS; d++) {
        if (this.#dripActive[d] === 0) continue;
        const env = this.#dripEnv[d] ?? 0;
        if (env < 1e-5) {
          this.#dripActive[d] = 0;
          continue;
        }
        alive++;
        const freq = this.#dripFreqHz[d] ?? 800;
        const endFreq = this.#dripEndHz[d] ?? 1200;
        const nextFreq = freq + (endFreq - freq) * 0.0028;
        let phase = (this.#dripPhase[d] ?? 0) + nextFreq * twoPiOverSr;
        if (phase >= TWO_PI) phase -= TWO_PI;
        const sig = Math.sin(phase) * env;
        this.#dripPhase[d] = phase;
        this.#dripFreqHz[d] = nextFreq;
        this.#dripEnv[d] = env * (this.#dripDecay[d] ?? 0.99);
        dripSumL += sig * (this.#dripGainL[d] ?? Math.SQRT1_2);
        dripSumR += sig * (this.#dripGainR[d] ?? Math.SQRT1_2);
      }
      this.#activeDrips = alive;
      const dripTrim =
        clampFinite(p.caveGain, 0, 2, 1) * (1 - p.submerged) * (t.airEnvelope > 0 ? 1 : 0);
      dryL += dripSumL * dripTrim;
      dryR += dripSumR * dripTrim;

      // 4. Cave Hadamard FDN reverb.
      if (caveW > 1e-6 || this.#reverb.outL !== 0 || this.#reverb.outR !== 0) {
        this.#reverb.processSample(dryL, dryR, caveW, this.#caveDepth, mono);
        left[i] = this.#reverb.outL;
        if (right) right[i] = this.#reverb.outR;
      } else if (mono) {
        const m = Math.tanh((dryL + dryR) * 0.5);
        left[i] = m;
        if (right) right[i] = m;
      } else {
        left[i] = Math.tanh(dryL);
        if (right) right[i] = Math.tanh(dryR);
      }
    }

    this.#shearBandA.flush();
    this.#shearBandB.flush();
    this.#shearWidthBand.flush();
    this.#hissL.flush();
    this.#hissR.flush();
    this.#rimGainL = rimGL;
    this.#rimGainR = rimGR;
    this.#rimShearTotal = rimTot;
    this.#hissGain = hissG;
    this.#caveWet = caveW;
    this.#dayGain = dayG;
    this.#dayLpL = flushDenormal(lpL);
    this.#dayLpR = flushDenormal(lpR);
    this.frames += count;
  }
}
