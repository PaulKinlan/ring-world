// Zero-allocation macro-space & living-world procedural soundscape synthesizer: composes
// `AmbienceVoice` with stereo rim-wall atmospheric shear (55-180 Hz), upper-slab thin-air hiss
// (1.8-4.8 kHz), 4-channel Hadamard FDN cave reverb / canyon slapback + 4-slot procedural
// water-drip pool, living-world foliage rustle & micro-grain biome chorus, spatial waterfall
// cascade roar, high-speed craft aerodynamic slipstream, and shadow-edge nocturnal stillness
// (`docs/design/25-audio.md` - zero shadow-wall wind roar).
import { AMBIENCE_SMOOTH_S, AmbienceVoice } from '../ambience/voice.ts';
import {
  clamp01,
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
import {
  getSoundscapeVoiceWasmRuntime,
  SOUNDSCAPE_VOICE_WASM_MAX_CHUNK,
  type SoundscapeVoiceWasmRuntime,
} from './voice-wasm/index.ts';

const DRIP_SLOTS = 4;
const CHORUS_SLOTS = 4;

function pushSvf(dst: Float64Array, slot: number, filter: TptSvf): void {
  const o = slot * 5;
  dst[o] = filter.ic1;
  dst[o + 1] = filter.ic2;
  dst[o + 2] = filter.a1;
  dst[o + 3] = filter.a2;
  dst[o + 4] = filter.a3;
}

function pullSvf(src: Float64Array, slot: number, filter: TptSvf): void {
  const o = slot * 5;
  filter.ic1 = src[o] ?? 0;
  filter.ic2 = src[o + 1] ?? 0;
}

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
  readonly #foliageNoiseL: XorShift32;
  readonly #foliageNoiseR: XorShift32;
  readonly #chorusRng: XorShift32;
  readonly #wfNoiseL: XorShift32;
  readonly #wfNoiseR: XorShift32;
  readonly #craftNoiseL: XorShift32;
  readonly #craftNoiseR: XorShift32;

  readonly #shearBandA = new TptSvf();
  readonly #shearBandB = new TptSvf();
  readonly #shearWidthBand = new TptSvf();
  readonly #hissL = new TptSvf();
  readonly #hissR = new TptSvf();
  readonly #foliageBandL = new TptSvf();
  readonly #foliageBandR = new TptSvf();
  readonly #wfLowBand = new TptSvf();
  readonly #wfHighL = new TptSvf();
  readonly #wfHighR = new TptSvf();
  readonly #craftBandL = new TptSvf();
  readonly #craftBandR = new TptSvf();
  readonly #craftSubBand = new TptSvf();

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

  // Fixed pre-allocated 4-slot procedural living-world biome chorus pool (zero allocations).
  readonly #chActive = new Uint8Array(CHORUS_SLOTS);
  readonly #chPhase = new Float64Array(CHORUS_SLOTS);
  readonly #chModPhase = new Float64Array(CHORUS_SLOTS);
  readonly #chFreqHz = new Float64Array(CHORUS_SLOTS);
  readonly #chEndHz = new Float64Array(CHORUS_SLOTS);
  readonly #chModRatio = new Float32Array(CHORUS_SLOTS);
  readonly #chAge = new Int32Array(CHORUS_SLOTS);
  readonly #chAttackSamples = new Int32Array(CHORUS_SLOTS);
  readonly #chEnv = new Float64Array(CHORUS_SLOTS);
  readonly #chDecay = new Float64Array(CHORUS_SLOTS);
  readonly #chGainL = new Float32Array(CHORUS_SLOTS);
  readonly #chGainR = new Float32Array(CHORUS_SLOTS);
  readonly #chPanScratch = new Float32Array(2);
  #nextChorusSamples = -1;
  #activeChorus = 0;
  #totalChorusTriggered = 0;

  readonly #sampleSmooth: number;
  #rimGainL: number;
  #rimGainR: number;
  #rimShearTotal: number;
  #rimHz: number;
  #hissGain: number;
  #hissHz: number;
  #caveWet: number;
  #caveDepth: number;
  #cliffSlapback: number;
  #hallMetallic: number;
  #dripTrim: number;
  #foliageGain: number;
  #foliageHz: number;
  #chorusGain: number;
  #wfGainL: number;
  #wfGainR: number;
  #wfTotal: number;
  #craftGain: number;
  #craftHz: number;
  #dayGain: number;
  #dayCutoffHz: number;
  #dayLpL = 0;
  #dayLpR = 0;

  #rimWasActive = false;
  #hissWasActive = false;
  #foliageWasActive = false;
  #wfWasActive = false;
  #craftWasActive = false;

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
    this.#ambienceScratch.shelter = Math.max(
      this.#ambienceScratch.shelter,
      this.#ambienceScratch.enclosure * 0.72,
    );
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
    this.#foliageNoiseL = new XorShift32(s ^ 0x4cf5_ad43);
    this.#foliageNoiseR = new XorShift32(s ^ 0x7f4a_7c15);
    this.#chorusRng = new XorShift32(s ^ 0x517c_c1b7);
    this.#wfNoiseL = new XorShift32(s ^ 0x94d0_49bb);
    this.#wfNoiseR = new XorShift32(s ^ 0xbf58_476d);
    this.#craftNoiseL = new XorShift32(s ^ 0x2545_f491);
    this.#craftNoiseR = new XorShift32(s ^ 0x6c8e_9cf5);
    this.#sampleSmooth = 1 - Math.exp(-1 / (AMBIENCE_SMOOTH_S * sr));

    this.#wfLowBand.set(135, 1.1, sr);
    this.#wfHighL.set(1180, 0.85, sr);
    this.#wfHighR.set(1360, 0.85, sr);
    this.#craftSubBand.set(115, 1.6, sr);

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
    this.#cliffSlapback = t.cliffSlapback;
    this.#hallMetallic = t.hallMetallic;
    this.#dripTrim = t.dripTrim;
    this.#foliageGain = t.foliageGain;
    this.#foliageHz = t.foliageCutoffHz;
    this.#chorusGain = t.chorusGain;
    this.#wfGainL = t.waterfallGainL;
    this.#wfGainR = t.waterfallGainR;
    this.#wfTotal = t.waterfallGain;
    this.#craftGain = t.craftSlipstreamGain;
    this.#craftHz = t.craftSlipstreamCutoffHz;
    this.#dayGain = t.daylightGain;
    this.#dayCutoffHz = t.daylightCutoffHz;
  }

  get reverbMemoryBytes(): number {
    return this.#reverb.memoryBytes;
  }

  get reverbActive(): boolean {
    return this.#reverb.isActive;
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

  get waterfallLevel(): number {
    return this.#wfTotal;
  }

  get foliageLevel(): number {
    return this.#foliageGain;
  }

  get craftLevel(): number {
    return this.#craftGain;
  }

  get activeDrips(): number {
    return this.#activeDrips;
  }

  get totalDripsTriggered(): number {
    return this.#totalDripsTriggered;
  }

  get activeChorusGrains(): number {
    return this.#activeChorus;
  }

  get totalChorusTriggered(): number {
    return this.#totalChorusTriggered;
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

  #scheduleNextChorus(rateFactor: number): void {
    const rate = clamp01(rateFactor);
    if (rate <= 0) {
      this.#nextChorusSamples = -1;
      return;
    }
    const minS = 0.09 + 0.45 * (1 - rate);
    const maxS = 0.38 + 1.65 * (1 - rate);
    const intervalS = minS + (maxS - minS) * this.#chorusRng.nextUnit();
    this.#nextChorusSamples = Math.max(128, Math.round(intervalS * this.sampleRate));
  }

  #spawnChorusGrain(mono: boolean): void {
    let slot = -1;
    let quietest = 0;
    let quietVal = 2;
    for (let i = 0; i < CHORUS_SLOTS; i++) {
      if (this.#chActive[i] === 0) {
        slot = i;
        break;
      }
      const e = this.#chEnv[i] ?? 0;
      if (e < quietVal) {
        quietVal = e;
        quietest = i;
      }
    }
    if (slot < 0) slot = quietest;

    const baseHz = 2150 + 2450 * this.#chorusRng.nextUnit();
    const sweepRatio = 0.86 + 0.32 * this.#chorusRng.nextUnit();
    const durS = 0.042 + 0.055 * this.#chorusRng.nextUnit();
    const attackS = 0.008 + 0.008 * this.#chorusRng.nextUnit();
    const pan = (this.#chorusRng.nextUnit() * 2 - 1) * 0.88;
    writeConstantPowerPan(pan, mono, this.#chPanScratch, 0);

    this.#chActive[slot] = 1;
    this.#chPhase[slot] = 0;
    this.#chModPhase[slot] = 0;
    this.#chFreqHz[slot] = baseHz;
    this.#chEndHz[slot] = Math.min(this.sampleRate * 0.4, Math.max(1200, baseHz * sweepRatio));
    this.#chModRatio[slot] = this.#chorusRng.nextUnit() < 0.5 ? 1.5 : 2.0;
    this.#chAge[slot] = 0;
    this.#chAttackSamples[slot] = Math.max(16, Math.round(attackS * this.sampleRate));
    this.#chEnv[slot] = 0.16 + 0.16 * this.#chorusRng.nextUnit();
    this.#chDecay[slot] = Math.exp(-4.2 / (durS * this.sampleRate));
    this.#chGainL[slot] = this.#chPanScratch[0] ?? Math.SQRT1_2;
    this.#chGainR[slot] = this.#chPanScratch[1] ?? Math.SQRT1_2;
    this.#totalChorusTriggered++;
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
    if (!left || !Number.isFinite(n) || n <= 0) return;
    const count = Math.min(Math.floor(n), left.length, right ? right.length : left.length);
    if (count <= 0) return;

    const hasRight = right !== null;
    const p = sanitizeSoundscapeParams(params, this.#sanitizedScratch);
    if (!hasRight) p.mono = true;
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

    this.#rimHz += (t.rimShearCutoffHz - this.#rimHz) * blockAlpha;
    this.#hissHz += (t.highAltitudeCutoffHz - this.#hissHz) * blockAlpha;
    this.#caveDepth += (t.caveDepth - this.#caveDepth) * blockAlpha;
    this.#cliffSlapback += (t.cliffSlapback - this.#cliffSlapback) * blockAlpha;
    this.#hallMetallic += (t.hallMetallic - this.#hallMetallic) * blockAlpha;
    this.#foliageHz += (t.foliageCutoffHz - this.#foliageHz) * blockAlpha;
    this.#craftHz += (t.craftSlipstreamCutoffHz - this.#craftHz) * blockAlpha;
    this.#dayCutoffHz += (t.daylightCutoffHz - this.#dayCutoffHz) * blockAlpha;

    let rimGL = this.#rimGainL;
    let rimGR = this.#rimGainR;
    let rimTot = this.#rimShearTotal;
    let hissG = this.#hissGain;
    let caveW = this.#caveWet;
    let dripT = this.#dripTrim;
    let folG = this.#foliageGain;
    let chG = this.#chorusGain;
    let wfGL = this.#wfGainL;
    let wfGR = this.#wfGainR;
    let wfTot = this.#wfTotal;
    let craftG = this.#craftGain;
    let dayG = this.#dayGain;
    let lpL = this.#dayLpL;
    let lpR = this.#dayLpR;

    const tRimGL = t.rimShearGainL;
    const tRimGR = t.rimShearGainR;
    const tRimTot = t.rimShearGain;
    const tHissG = t.highAltitudeGain;
    const tCaveW = t.caveWetGain;
    const tDripT = t.dripTrim;
    const tFolG = t.foliageGain;
    const tChG = t.chorusGain;
    const tWfGL = t.waterfallGainL;
    const tWfGR = t.waterfallGainR;
    const tWfTot = t.waterfallGain;
    const tCraftG = t.craftSlipstreamGain;
    const tDayG = t.daylightGain;

    const rimActive = rimTot > 1e-6 || tRimTot > 1e-6;
    const hissActive = hissG > 1e-6 || tHissG > 1e-6;
    const foliageActive = folG > 1e-6 || tFolG > 1e-6;
    const wfActive = wfTot > 1e-6 || tWfTot > 1e-6;
    const craftActive = craftG > 1e-6 || tCraftG > 1e-6;

    const timeS = this.frames / sr;
    const rimLobe = rimActive ? 0.78 + 0.22 * Math.sin(TWO_PI * 0.14 * timeS) : 1;
    const hissLfo = hissActive ? 0.72 + 0.28 * Math.sin(TWO_PI * 0.31 * timeS + 0.9) : 1;
    const hissLfoB = hissActive ? 0.76 + 0.24 * Math.sin(TWO_PI * 0.23 * timeS + 2.4) : 1;
    const folLfoL = foliageActive
      ? 0.72 + 0.18 * Math.sin(TWO_PI * 0.43 * timeS) + 0.1 * Math.sin(TWO_PI * 0.71 * timeS + 1.1)
      : 1;
    const folLfoR = foliageActive
      ? 0.72 +
        0.18 * Math.sin(TWO_PI * 0.39 * timeS + 2.2) +
        0.1 * Math.sin(TWO_PI * 0.67 * timeS + 0.5)
      : 1;
    const wfChurn = wfActive
      ? 0.84 + 0.1 * Math.sin(TWO_PI * 0.19 * timeS) + 0.06 * Math.sin(TWO_PI * 0.33 * timeS + 1.7)
      : 1;

    if (rimActive) {
      // Dual-SVF resonant wall shear band strictly inside 55–180 Hz.
      const fcA = Math.min(180, Math.max(55, this.#rimHz));
      const fcB = Math.min(180, Math.max(60, fcA * 1.45 * (0.94 + 0.06 * rimLobe)));
      this.#shearBandA.set(fcA, 2.2, sr);
      this.#shearBandB.set(fcB, 1.8, sr);
      this.#shearWidthBand.set(fcA * 1.25, 1.4, sr);
    } else if (this.#rimWasActive) {
      this.#shearBandA.reset();
      this.#shearBandB.reset();
      this.#shearWidthBand.reset();
    }
    this.#rimWasActive = rimActive;

    if (hissActive) {
      this.#hissL.set(this.#hissHz, 2.8, sr);
      this.#hissR.set(this.#hissHz * 1.07, 2.8, sr);
    } else if (this.#hissWasActive) {
      this.#hissL.reset();
      this.#hissR.reset();
    }
    this.#hissWasActive = hissActive;

    if (foliageActive) {
      this.#foliageBandL.set(this.#foliageHz, 1.6, sr);
      this.#foliageBandR.set(this.#foliageHz * 1.08, 1.6, sr);
    } else if (this.#foliageWasActive) {
      this.#foliageBandL.reset();
      this.#foliageBandR.reset();
    }
    this.#foliageWasActive = foliageActive;

    if (!wfActive && this.#wfWasActive) {
      this.#wfLowBand.reset();
      this.#wfHighL.reset();
      this.#wfHighR.reset();
    }
    this.#wfWasActive = wfActive;

    if (craftActive) {
      this.#craftBandL.set(this.#craftHz, 1.9, sr);
      this.#craftBandR.set(this.#craftHz * 1.06, 1.9, sr);
    } else if (this.#craftWasActive) {
      this.#craftBandL.reset();
      this.#craftBandR.reset();
      this.#craftSubBand.reset();
    }
    this.#craftWasActive = craftActive;

    const dayAlpha = clamp01(1 - Math.exp((-TWO_PI * this.#dayCutoffHz) / sr));
    const dripRate = t.dripRateFactor;
    if (dripRate > 0 && this.#nextDripSamples < 0) {
      this.#scheduleNextDrip(dripRate);
    } else if (dripRate <= 0) {
      this.#nextDripSamples = -1;
    }

    const chorusRate = t.chorusRateFactor;
    if (chorusRate > 0 && this.#nextChorusSamples < 0) {
      this.#scheduleNextChorus(chorusRate);
    } else if (chorusRate <= 0) {
      this.#nextChorusSamples = -1;
    }

    const chorusNeedsLoop = chorusRate > 0 || this.#activeChorus > 0 || chG > 1e-6 || tChG > 1e-6;
    const dripNeedsLoop = dripRate > 0 || this.#activeDrips > 0;
    const reverbActive = caveW > 1e-6 || tCaveW > 1e-6 || this.#reverb.isActive;
    if (reverbActive) {
      this.#reverb.prepareBlock(this.#caveDepth, this.#cliffSlapback, this.#hallMetallic);
    }

    const decorrAmt = mono ? 0 : 0.14 * (1 - Math.abs(p.rimPan));
    const twoPiOverSr = TWO_PI / sr;

    const rt = getSoundscapeVoiceWasmRuntime();
    if (rt !== null) {
      this.#renderWasm(
        rt,
        left,
        right,
        count,
        hasRight,
        mono,
        k,
        dayAlpha,
        twoPiOverSr,
        sr,
        rimLobe,
        hissLfo,
        hissLfoB,
        folLfoL,
        folLfoR,
        wfChurn,
        decorrAmt,
        dripRate,
        chorusRate,
        lpL,
        lpR,
        rimActive,
        hissActive,
        foliageActive,
        wfActive,
        craftActive,
        chorusNeedsLoop,
        dripNeedsLoop,
        reverbActive,
        rimGL,
        rimGR,
        rimTot,
        hissG,
        caveW,
        dripT,
        folG,
        chG,
        wfGL,
        wfGR,
        wfTot,
        craftG,
        dayG,
        tRimGL,
        tRimGR,
        tRimTot,
        tHissG,
        tCaveW,
        tDripT,
        tFolG,
        tChG,
        tWfGL,
        tWfGR,
        tWfTot,
        tCraftG,
        tDayG,
      );
      return;
    }

    for (let i = 0; i < count; i++) {
      rimGL += (tRimGL - rimGL) * k;
      rimGR += (tRimGR - rimGR) * k;
      rimTot += (tRimTot - rimTot) * k;
      hissG += (tHissG - hissG) * k;
      caveW += (tCaveW - caveW) * k;
      dripT += (tDripT - dripT) * k;
      folG += (tFolG - folG) * k;
      chG += (tChG - chG) * k;
      wfGL += (tWfGL - wfGL) * k;
      wfGR += (tWfGR - wfGR) * k;
      wfTot += (tWfTot - wfTot) * k;
      craftG += (tCraftG - craftG) * k;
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

      // 3. Living-world canopy/grass foliage rustle bed.
      if (foliageActive) {
        const fl = this.#foliageBandL.stepBand(this.#foliageNoiseL.next()) * folLfoL;
        const fr = this.#foliageBandR.stepBand(this.#foliageNoiseR.next()) * folLfoR;
        if (mono) {
          const fm = (fl + fr) * Math.SQRT1_2 * folG * 1.65;
          dryL += fm;
          dryR += fm;
        } else {
          dryL += fl * folG * 1.65;
          dryR += fr * folG * 1.65;
        }
      }

      // 4. Spatial waterfall / rim-cascade roar.
      if (wfActive) {
        const wnL = this.#wfNoiseL.next();
        const wnR = this.#wfNoiseR.next();
        const rumble = this.#wfLowBand.stepBand((wnL + wnR) * 0.5) * 1.45;
        const sprayL = this.#wfHighL.stepBand(wnL) * 0.95;
        const sprayR = this.#wfHighR.stepBand(wnR) * 0.95;
        if (mono) {
          const wm = (rumble + (sprayL + sprayR) * Math.SQRT1_2 * 0.5) * wfChurn;
          dryL += wm * wfGL;
          dryR += wm * wfGR;
        } else {
          dryL += (rumble + sprayL) * wfChurn * wfGL;
          dryR += (rumble + sprayR) * wfChurn * wfGR;
        }
      }

      // 5. High-speed glider / flycycle / personal-ship aerodynamic slipstream.
      if (craftActive) {
        const cnL = this.#craftNoiseL.next();
        const cnR = this.#craftNoiseR.next();
        const airL = this.#craftBandL.stepBand(cnL);
        const airR = this.#craftBandR.stepBand(cnR);
        const subAir = this.#craftSubBand.stepBand((cnL + cnR) * 0.5) * 0.55;
        if (mono) {
          const cm = ((airL + airR) * Math.SQRT1_2 + subAir) * craftG * 1.7;
          dryL += cm;
          dryR += cm;
        } else {
          dryL += (airL + subAir) * craftG * 1.7;
          dryR += (airR + subAir) * craftG * 1.7;
        }
      }

      // 6. Living-world procedural biome chorus grain pool.
      if (chorusNeedsLoop) {
        if (this.#nextChorusSamples >= 0) {
          this.#nextChorusSamples--;
          if (this.#nextChorusSamples <= 0) {
            this.#spawnChorusGrain(mono);
            this.#scheduleNextChorus(chorusRate);
          }
        }

        let chSumL = 0;
        let chSumR = 0;
        let chAlive = 0;
        for (let c = 0; c < CHORUS_SLOTS; c++) {
          if (this.#chActive[c] === 0) continue;
          const env = this.#chEnv[c] ?? 0;
          if (env < 1e-5) {
            this.#chActive[c] = 0;
            continue;
          }
          chAlive++;
          const age = this.#chAge[c] ?? 0;
          const atkLen = this.#chAttackSamples[c] ?? 64;
          const atk = age < atkLen ? 0.5 - 0.5 * Math.cos((Math.PI * age) / atkLen) : 1;
          this.#chAge[c] = age + 1;

          const freq = this.#chFreqHz[c] ?? 2600;
          const endFreq = this.#chEndHz[c] ?? 3000;
          const nextFreq = freq + (endFreq - freq) * 0.0016;
          const modRatio = this.#chModRatio[c] ?? 1.5;

          let phase = (this.#chPhase[c] ?? 0) + nextFreq * twoPiOverSr;
          if (phase >= TWO_PI) phase -= TWO_PI;
          let modPhase = (this.#chModPhase[c] ?? 0) + nextFreq * modRatio * twoPiOverSr;
          if (modPhase >= TWO_PI) modPhase -= TWO_PI;

          const sig = Math.sin(phase + 0.35 * Math.sin(modPhase)) * env * atk;
          this.#chPhase[c] = phase;
          this.#chModPhase[c] = modPhase;
          this.#chFreqHz[c] = nextFreq;
          this.#chEnv[c] = env * (this.#chDecay[c] ?? 0.995);
          chSumL += sig * (this.#chGainL[c] ?? Math.SQRT1_2);
          chSumR += sig * (this.#chGainR[c] ?? Math.SQRT1_2);
        }
        this.#activeChorus = chAlive;
        if (chG > 1e-7) {
          dryL += chSumL * chG;
          dryR += chSumR * chG;
        }
      }

      // 7. Cave procedural water-drip grain pool (with click-free smoothed dripTrim).
      if (dripNeedsLoop) {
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
        if (dripT > 1e-7) {
          dryL += dripSumL * dripT;
          dryR += dripSumR * dripT;
        }
      }

      // 8. Cave Hadamard FDN reverb, canyon slapback, and Builders' Hall metallic resonance.
      if (reverbActive) {
        this.#reverb.processSample(
          dryL,
          dryR,
          caveW,
          this.#caveDepth,
          mono,
          this.#cliffSlapback,
          this.#hallMetallic,
        );
        left[i] = this.#reverb.outL;
        if (right) right[i] = this.#reverb.outR;
      } else if (mono) {
        const m = flushDenormal(Math.tanh((dryL + dryR) * 0.5));
        left[i] = m;
        if (right) right[i] = m;
      } else {
        left[i] = flushDenormal(Math.tanh(dryL));
        if (right) right[i] = flushDenormal(Math.tanh(dryR));
      }
    }

    if (rimActive) {
      this.#shearBandA.flush();
      this.#shearBandB.flush();
      this.#shearWidthBand.flush();
    }
    if (hissActive) {
      this.#hissL.flush();
      this.#hissR.flush();
    }
    if (foliageActive) {
      this.#foliageBandL.flush();
      this.#foliageBandR.flush();
    }
    if (wfActive) {
      this.#wfLowBand.flush();
      this.#wfHighL.flush();
      this.#wfHighR.flush();
    }
    if (craftActive) {
      this.#craftBandL.flush();
      this.#craftBandR.flush();
      this.#craftSubBand.flush();
    }

    this.#finishBlock(
      count,
      lpL,
      lpR,
      rimGL,
      rimGR,
      rimTot,
      hissG,
      caveW,
      dripT,
      folG,
      chG,
      wfGL,
      wfGR,
      wfTot,
      craftG,
      dayG,
      tRimGL,
      tRimGR,
      tRimTot,
      tHissG,
      tCaveW,
      tDripT,
      tFolG,
      tChG,
      tWfGL,
      tWfGR,
      tWfTot,
      tCraftG,
    );
  }

  #finishBlock(
    count: number,
    lpL: number,
    lpR: number,
    rimGL: number,
    rimGR: number,
    rimTot: number,
    hissG: number,
    caveW: number,
    dripT: number,
    folG: number,
    chG: number,
    wfGL: number,
    wfGR: number,
    wfTot: number,
    craftG: number,
    dayG: number,
    tRimGL: number,
    tRimGR: number,
    tRimTot: number,
    tHissG: number,
    tCaveW: number,
    tDripT: number,
    tFolG: number,
    tChG: number,
    tWfGL: number,
    tWfGR: number,
    tWfTot: number,
    tCraftG: number,
  ): void {
    this.#rimGainL = tRimGL === 0 && rimGL < 1e-7 ? 0 : flushDenormal(rimGL);
    this.#rimGainR = tRimGR === 0 && rimGR < 1e-7 ? 0 : flushDenormal(rimGR);
    this.#rimShearTotal = tRimTot === 0 && rimTot < 1e-7 ? 0 : flushDenormal(rimTot);
    this.#hissGain = tHissG === 0 && hissG < 1e-7 ? 0 : flushDenormal(hissG);
    this.#caveWet = tCaveW === 0 && caveW < 1e-7 ? 0 : flushDenormal(caveW);
    this.#dripTrim = tDripT === 0 && dripT < 1e-7 ? 0 : flushDenormal(dripT);
    this.#foliageGain = tFolG === 0 && folG < 1e-7 ? 0 : flushDenormal(folG);
    this.#chorusGain = tChG === 0 && chG < 1e-7 ? 0 : flushDenormal(chG);
    this.#wfGainL = tWfGL === 0 && wfGL < 1e-7 ? 0 : flushDenormal(wfGL);
    this.#wfGainR = tWfGR === 0 && wfGR < 1e-7 ? 0 : flushDenormal(wfGR);
    this.#wfTotal = tWfTot === 0 && wfTot < 1e-7 ? 0 : flushDenormal(wfTot);
    this.#craftGain = tCraftG === 0 && craftG < 1e-7 ? 0 : flushDenormal(craftG);
    this.#dayGain = flushDenormal(dayG);
    this.#dayLpL = flushDenormal(lpL);
    this.#dayLpR = flushDenormal(lpR);
    this.frames += count;
  }

  #renderWasm(
    rt: SoundscapeVoiceWasmRuntime,
    left: Float32Array,
    right: Float32Array | null,
    count: number,
    hasRight: boolean,
    mono: boolean,
    k: number,
    dayAlpha: number,
    twoPiOverSr: number,
    sr: number,
    rimLobe: number,
    hissLfo: number,
    hissLfoB: number,
    folLfoL: number,
    folLfoR: number,
    wfChurn: number,
    decorrAmt: number,
    dripRate: number,
    chorusRate: number,
    lpL: number,
    lpR: number,
    rimActive: boolean,
    hissActive: boolean,
    foliageActive: boolean,
    wfActive: boolean,
    craftActive: boolean,
    chorusNeedsLoop: boolean,
    dripNeedsLoop: boolean,
    reverbActive: boolean,
    rimGL: number,
    rimGR: number,
    rimTot: number,
    hissG: number,
    caveW: number,
    dripT: number,
    folG: number,
    chG: number,
    wfGL: number,
    wfGR: number,
    wfTot: number,
    craftG: number,
    dayG: number,
    tRimGL: number,
    tRimGR: number,
    tRimTot: number,
    tHissG: number,
    tCaveW: number,
    tDripT: number,
    tFolG: number,
    tChG: number,
    tWfGL: number,
    tWfGR: number,
    tWfTot: number,
    tCraftG: number,
    tDayG: number,
  ): void {
    const rng = rt.rng;
    if (rimActive) {
      rng[0] = this.#shearNoise.rng;
      if (decorrAmt > 0) rng[1] = this.#shearWidthNoise.rng;
      pushSvf(rt.svf, 0, this.#shearBandA);
      pushSvf(rt.svf, 1, this.#shearBandB);
      pushSvf(rt.svf, 2, this.#shearWidthBand);
    }
    if (hissActive) {
      rng[2] = this.#hissNoiseL.rng;
      rng[3] = this.#hissNoiseR.rng;
      pushSvf(rt.svf, 3, this.#hissL);
      pushSvf(rt.svf, 4, this.#hissR);
    }
    if (foliageActive) {
      rng[4] = this.#foliageNoiseL.rng;
      rng[5] = this.#foliageNoiseR.rng;
      pushSvf(rt.svf, 5, this.#foliageBandL);
      pushSvf(rt.svf, 6, this.#foliageBandR);
    }
    if (wfActive) {
      rng[6] = this.#wfNoiseL.rng;
      rng[7] = this.#wfNoiseR.rng;
      pushSvf(rt.svf, 7, this.#wfLowBand);
      pushSvf(rt.svf, 8, this.#wfHighL);
      pushSvf(rt.svf, 9, this.#wfHighR);
    }
    if (craftActive) {
      rng[8] = this.#craftNoiseL.rng;
      rng[9] = this.#craftNoiseR.rng;
      pushSvf(rt.svf, 10, this.#craftBandL);
      pushSvf(rt.svf, 11, this.#craftBandR);
      pushSvf(rt.svf, 12, this.#craftSubBand);
    }

    const i32 = rt.i32;
    i32[0] = this.#nextDripSamples;
    i32[1] = this.#nextChorusSamples;
    i32[2] = this.#activeDrips;
    i32[3] = this.#activeChorus;
    i32[4] = this.#totalDripsTriggered;
    i32[5] = this.#totalChorusTriggered;
    i32[6] = rimActive ? 1 : 0;
    i32[7] = hissActive ? 1 : 0;
    i32[8] = foliageActive ? 1 : 0;
    i32[9] = wfActive ? 1 : 0;
    i32[10] = craftActive ? 1 : 0;
    i32[11] = chorusNeedsLoop ? 1 : 0;
    i32[12] = dripNeedsLoop ? 1 : 0;
    i32[13] = reverbActive ? 1 : 0;
    i32[14] = mono ? 1 : 0;
    i32[15] = hasRight ? 1 : 0;

    if (dripNeedsLoop) {
      rng[10] = this.#dripRng.rng;
      const dI32 = rt.dripI32;
      const dF64 = rt.dripF64;
      const dF32 = rt.dripF32;
      for (let d = 0; d < DRIP_SLOTS; d++) {
        const active = this.#dripActive[d] ?? 0;
        dI32[d * 16] = active;
        if (active !== 0) {
          dF64[d * 8 + 1] = this.#dripPhase[d] ?? 0;
          dF64[d * 8 + 2] = this.#dripFreqHz[d] ?? 800;
          dF64[d * 8 + 3] = this.#dripEndHz[d] ?? 1200;
          dF64[d * 8 + 4] = this.#dripEnv[d] ?? 0;
          dF64[d * 8 + 5] = this.#dripDecay[d] ?? 0.99;
          dF32[d * 16 + 12] = this.#dripGainL[d] ?? Math.SQRT1_2;
          dF32[d * 16 + 13] = this.#dripGainR[d] ?? Math.SQRT1_2;
        }
      }
    }

    if (chorusNeedsLoop) {
      rng[11] = this.#chorusRng.rng;
      const cI32 = rt.chorusI32;
      const cF32 = rt.chorusF32;
      const cF64 = rt.chorusF64;
      for (let c = 0; c < CHORUS_SLOTS; c++) {
        const active = this.#chActive[c] ?? 0;
        cI32[c * 20] = active;
        if (active !== 0) {
          cI32[c * 20 + 1] = this.#chAge[c] ?? 0;
          cI32[c * 20 + 2] = this.#chAttackSamples[c] ?? 64;
          cF32[c * 20 + 3] = this.#chModRatio[c] ?? 1.5;
          cF64[c * 10 + 2] = this.#chPhase[c] ?? 0;
          cF64[c * 10 + 3] = this.#chModPhase[c] ?? 0;
          cF64[c * 10 + 4] = this.#chFreqHz[c] ?? 2600;
          cF64[c * 10 + 5] = this.#chEndHz[c] ?? 3000;
          cF64[c * 10 + 6] = this.#chEnv[c] ?? 0;
          cF64[c * 10 + 7] = this.#chDecay[c] ?? 0.995;
          cF32[c * 20 + 16] = this.#chGainL[c] ?? Math.SQRT1_2;
          cF32[c * 20 + 17] = this.#chGainR[c] ?? Math.SQRT1_2;
        }
      }
    }

    const f64 = rt.f64;
    f64[0] = k;
    f64[1] = dayAlpha;
    f64[2] = twoPiOverSr;
    f64[3] = sr;
    f64[4] = rimLobe;
    f64[5] = hissLfo;
    f64[6] = hissLfoB;
    f64[7] = folLfoL;
    f64[8] = folLfoR;
    f64[9] = wfChurn;
    f64[10] = decorrAmt;
    f64[11] = dripRate;
    f64[12] = chorusRate;
    f64[13] = rimGL;
    f64[14] = rimGR;
    f64[15] = rimTot;
    f64[16] = hissG;
    f64[17] = caveW;
    f64[18] = dripT;
    f64[19] = folG;
    f64[20] = chG;
    f64[21] = wfGL;
    f64[22] = wfGR;
    f64[23] = wfTot;
    f64[24] = craftG;
    f64[25] = dayG;
    f64[26] = tRimGL;
    f64[27] = tRimGR;
    f64[28] = tRimTot;
    f64[29] = tHissG;
    f64[30] = tCaveW;
    f64[31] = tDripT;
    f64[32] = tFolG;
    f64[33] = tChG;
    f64[34] = tWfGL;
    f64[35] = tWfGR;
    f64[36] = tWfTot;
    f64[37] = tCraftG;
    f64[38] = tDayG;
    f64[39] = lpL;
    f64[40] = lpR;

    const inOutL = rt.inOutL;
    const inOutR = rt.inOutR;
    const rtDryL = rt.dryL;
    const rtDryR = rt.dryR;
    const rtCaveW = rt.caveWOut;
    const depth = this.#caveDepth;
    const slap = this.#cliffSlapback;
    const hall = this.#hallMetallic;
    const reverb = this.#reverb;

    let offset = 0;
    while (offset < count) {
      const rem = count - offset;
      const chunk = Math.min(rem, SOUNDSCAPE_VOICE_WASM_MAX_CHUNK);
      if (
        chunk === 128 &&
        offset === 0 &&
        left.length === 128 &&
        (!right || right.length === 128)
      ) {
        rt.inOutL128.set(left);
        if (right) rt.inOutR128.set(right);
      } else {
        for (let i = 0; i < chunk; i++) {
          inOutL[i] = left[offset + i] ?? 0;
          if (right) inOutR[i] = right[offset + i] ?? 0;
        }
      }

      rt.exports.renderBlock(chunk);

      if (reverbActive) {
        for (let i = 0; i < chunk; i++) {
          reverb.processSample(
            rtDryL[i] ?? 0,
            rtDryR[i] ?? 0,
            rtCaveW[i] ?? 0,
            depth,
            mono,
            slap,
            hall,
          );
          left[offset + i] = reverb.outL;
          if (right) right[offset + i] = reverb.outR;
        }
      } else if (chunk === 128 && offset === 0) {
        left.set(rt.inOutL128);
        if (right) right.set(rt.inOutR128);
      } else {
        for (let i = 0; i < chunk; i++) {
          left[offset + i] = inOutL[i] ?? 0;
          if (right) right[offset + i] = inOutR[i] ?? 0;
        }
      }
      offset += chunk;
    }

    if (rimActive) {
      this.#shearNoise.rng = rng[0] ?? 1;
      if (decorrAmt > 0) this.#shearWidthNoise.rng = rng[1] ?? 1;
      pullSvf(rt.svf, 0, this.#shearBandA);
      pullSvf(rt.svf, 1, this.#shearBandB);
      pullSvf(rt.svf, 2, this.#shearWidthBand);
    }
    if (hissActive) {
      this.#hissNoiseL.rng = rng[2] ?? 1;
      this.#hissNoiseR.rng = rng[3] ?? 1;
      pullSvf(rt.svf, 3, this.#hissL);
      pullSvf(rt.svf, 4, this.#hissR);
    }
    if (foliageActive) {
      this.#foliageNoiseL.rng = rng[4] ?? 1;
      this.#foliageNoiseR.rng = rng[5] ?? 1;
      pullSvf(rt.svf, 5, this.#foliageBandL);
      pullSvf(rt.svf, 6, this.#foliageBandR);
    }
    if (wfActive) {
      this.#wfNoiseL.rng = rng[6] ?? 1;
      this.#wfNoiseR.rng = rng[7] ?? 1;
      pullSvf(rt.svf, 7, this.#wfLowBand);
      pullSvf(rt.svf, 8, this.#wfHighL);
      pullSvf(rt.svf, 9, this.#wfHighR);
    }
    if (craftActive) {
      this.#craftNoiseL.rng = rng[8] ?? 1;
      this.#craftNoiseR.rng = rng[9] ?? 1;
      pullSvf(rt.svf, 10, this.#craftBandL);
      pullSvf(rt.svf, 11, this.#craftBandR);
      pullSvf(rt.svf, 12, this.#craftSubBand);
    }

    if (dripNeedsLoop) {
      this.#dripRng.rng = rng[10] ?? 1;
      this.#nextDripSamples = i32[0] ?? -1;
      this.#activeDrips = i32[2] ?? 0;
      this.#totalDripsTriggered = i32[4] ?? 0;
      const dI32 = rt.dripI32;
      const dF64 = rt.dripF64;
      const dF32 = rt.dripF32;
      for (let d = 0; d < DRIP_SLOTS; d++) {
        const active = dI32[d * 16] ?? 0;
        this.#dripActive[d] = active;
        if (active !== 0) {
          this.#dripPhase[d] = dF64[d * 8 + 1] ?? 0;
          this.#dripFreqHz[d] = dF64[d * 8 + 2] ?? 800;
          this.#dripEndHz[d] = dF64[d * 8 + 3] ?? 1200;
          this.#dripEnv[d] = dF64[d * 8 + 4] ?? 0;
          this.#dripDecay[d] = dF64[d * 8 + 5] ?? 0.99;
          this.#dripGainL[d] = dF32[d * 16 + 12] ?? Math.SQRT1_2;
          this.#dripGainR[d] = dF32[d * 16 + 13] ?? Math.SQRT1_2;
        }
      }
    }

    if (chorusNeedsLoop) {
      this.#chorusRng.rng = rng[11] ?? 1;
      this.#nextChorusSamples = i32[1] ?? -1;
      this.#activeChorus = i32[3] ?? 0;
      this.#totalChorusTriggered = i32[5] ?? 0;
      const cI32 = rt.chorusI32;
      const cF32 = rt.chorusF32;
      const cF64 = rt.chorusF64;
      for (let c = 0; c < CHORUS_SLOTS; c++) {
        const active = cI32[c * 20] ?? 0;
        this.#chActive[c] = active;
        if (active !== 0) {
          this.#chAge[c] = cI32[c * 20 + 1] ?? 0;
          this.#chAttackSamples[c] = cI32[c * 20 + 2] ?? 64;
          this.#chModRatio[c] = cF32[c * 20 + 3] ?? 1.5;
          this.#chPhase[c] = cF64[c * 10 + 2] ?? 0;
          this.#chModPhase[c] = cF64[c * 10 + 3] ?? 0;
          this.#chFreqHz[c] = cF64[c * 10 + 4] ?? 2600;
          this.#chEndHz[c] = cF64[c * 10 + 5] ?? 3000;
          this.#chEnv[c] = cF64[c * 10 + 6] ?? 0;
          this.#chDecay[c] = cF64[c * 10 + 7] ?? 0.995;
          this.#chGainL[c] = cF32[c * 20 + 16] ?? Math.SQRT1_2;
          this.#chGainR[c] = cF32[c * 20 + 17] ?? Math.SQRT1_2;
        }
      }
    }

    this.#finishBlock(
      count,
      f64[39] ?? 0,
      f64[40] ?? 0,
      f64[13] ?? 0,
      f64[14] ?? 0,
      f64[15] ?? 0,
      f64[16] ?? 0,
      f64[17] ?? 0,
      f64[18] ?? 0,
      f64[19] ?? 0,
      f64[20] ?? 0,
      f64[21] ?? 0,
      f64[22] ?? 0,
      f64[23] ?? 0,
      f64[24] ?? 0,
      f64[25] ?? 0,
      tRimGL,
      tRimGR,
      tRimTot,
      tHissG,
      tCaveW,
      tDripT,
      tFolG,
      tChG,
      tWfGL,
      tWfGR,
      tWfTot,
      tCraftG,
    );
  }
}
