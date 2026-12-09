// Zero-allocation procedural DSP engine for Surface-Material Footsteps, Jump/Landing Impacts,
// and Glider/Flight Aero-Slipstream (`packages/audio/src/traversal-audio/`).
// Guarantees: 0 per-block allocations, deterministic xorshift32 noise, strict vacuum silence
// (`airDensity <= 0.01`), WCAG `reducedMotion` & mono fold-down, denormal flush, C1 soft-knee
// limiter (`0.68..0.90`), and < 0.25 ms Rule-9 normalized CPU budget per 128-sample quantum.
import { clamp01 } from '../soundscape/dsp.ts';
import {
  DEFAULT_TRAVERSAL_AUDIO_PARAMS,
  emptyTraversalAudioParams,
  mergeTraversalAudioParams,
  resolveTraversalSurfaceId,
  sanitizeTraversalAudioParams,
  sanitizeTraversalTrigger,
  TRAVERSAL_VACUUM_DENSITY_CUTOFF,
  type TraversalAudioParams,
  type TraversalAudioStats,
  type TraversalImpulseTrigger,
} from './types.ts';

const MAX_IMPULSE_VOICES = 6;
const TWO_PI = Math.PI * 2;
const LIMITER_KNEE = 0.68;
const LIMITER_CEIL = 0.9;
const LIMITER_HEADROOM = LIMITER_CEIL - LIMITER_KNEE;

// Surface IDs matching TRAVERSAL_SURFACES order:
// 0=grass, 1=sand, 2=rock, 3=snow, 4=shallow_water, 5=metal
const SURFACE_GRASS = 0;
const SURFACE_SAND = 1;
const SURFACE_ROCK = 2;
const SURFACE_SNOW = 3;
const SURFACE_WATER = 4;
const SURFACE_METAL = 5;

const KIND_STEP = 0;
const KIND_JUMP = 1;
const KIND_LAND = 2;

interface ImpulseVoiceSlot {
  active: boolean;
  age: number;
  surfaceId: number;
  kindId: number;
  samplesLeft: number;
  totalSamples: number;
  gainL: number;
  gainR: number;
  // Noise envelope & SVF state
  noiseEnv: number;
  noiseDecay: number;
  svfLow: number;
  svfBand: number;
  svfF: number;
  svfQ: number;
  // Secondary modal / droplet / body oscillator
  bodyEnv: number;
  bodyDecay: number;
  bodyPhase: number;
  bodyInc: number;
  bodyIncEnd: number;
  bodyAmp: number;
  // Third partial (metal clang / snow squeak / rock transient)
  ringEnv: number;
  ringDecay: number;
  ringPhase: number;
  ringInc: number;
  ringAmp: number;
}

function makeVoiceSlot(): ImpulseVoiceSlot {
  return {
    active: false,
    age: 0,
    surfaceId: 0,
    kindId: 0,
    samplesLeft: 0,
    totalSamples: 1,
    gainL: 0,
    gainR: 0,
    noiseEnv: 0,
    noiseDecay: 0.99,
    svfLow: 0,
    svfBand: 0,
    svfF: 0.2,
    svfQ: 0.5,
    bodyEnv: 0,
    bodyDecay: 0.99,
    bodyPhase: 0,
    bodyInc: 0,
    bodyIncEnd: 0,
    bodyAmp: 0,
    ringEnv: 0,
    ringDecay: 0.99,
    ringPhase: 0,
    ringInc: 0,
    ringAmp: 0,
  };
}

function softLimit(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const ax = Math.abs(x);
  if (ax <= LIMITER_KNEE) return x;
  const excess = (ax - LIMITER_KNEE) / LIMITER_HEADROOM;
  const limited = LIMITER_KNEE + (LIMITER_HEADROOM * excess) / (1 + excess);
  return x < 0 ? -limited : limited;
}

function flushDenormal(x: number): number {
  return x > -1e-24 && x < 1e-24 ? 0 : x;
}

/**
 * Deterministic, zero-allocation procedural DSP engine combining:
 * 1. Six-material footsteps (`grass`, `sand`, `rock`, `snow`, `shallow_water`, `metal`) plus
 *    jump push-off and velocity-scaled landing impact thuds.
 * 2. Speed-, dive/climb-, and bank-responsive glider & flight aerodynamic slipstream.
 */
export class TraversalAudioEngine {
  readonly #sampleRate: number;
  readonly #invSampleRate: number;
  readonly #params: TraversalAudioParams;
  readonly #voices: ImpulseVoiceSlot[];

  #rngState: number;
  #triggerCounter = 0;
  #blocks = 0;
  #peakAbs = 0;

  // Smoothed continuous aero parameters (zero-click transitions)
  #aeroEnv = 0;
  #aeroCutoffL = 420;
  #aeroCutoffR = 420;
  #wingFreq = 380;
  #wingAmp = 0;
  #masterGain = 1;
  #densityGain = 1;

  // Dual decorrelated stereo laminar-wind filters + wingtip harmonic resonator
  #windLpL1 = 0;
  #windLpL2 = 0;
  #windHpL = 0;
  #windLpR1 = 0;
  #windLpR2 = 0;
  #windHpR = 0;
  #wingBandL = 0;
  #wingLowL = 0;
  #wingBandR = 0;
  #wingLowR = 0;
  #lfoPhase = 0;

  constructor(sampleRate = 48_000, initialParams?: Readonly<Partial<TraversalAudioParams>> | null) {
    this.#sampleRate =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#invSampleRate = 1 / this.#sampleRate;
    this.#params = sanitizeTraversalAudioParams(initialParams, emptyTraversalAudioParams());
    this.#rngState = this.#params.seed >>> 0 || DEFAULT_TRAVERSAL_AUDIO_PARAMS.seed;
    this.#masterGain = this.#params.gain;
    this.#densityGain = this.#computeDensityGain();
    this.#voices = [];
    for (let i = 0; i < MAX_IMPULSE_VOICES; i++) {
      this.#voices.push(makeVoiceSlot());
    }
  }

  get sampleRate(): number {
    return this.#sampleRate;
  }

  get params(): Readonly<TraversalAudioParams> {
    return this.#params;
  }

  setParams(patch: Readonly<Partial<TraversalAudioParams>> | null | undefined): void {
    const prevSeed = this.#params.seed;
    mergeTraversalAudioParams(this.#params, patch);
    if (this.#params.seed !== prevSeed) {
      this.#rngState = this.#params.seed >>> 0 || DEFAULT_TRAVERSAL_AUDIO_PARAMS.seed;
    }
  }

  reset(): void {
    this.#rngState = this.#params.seed >>> 0 || DEFAULT_TRAVERSAL_AUDIO_PARAMS.seed;
    this.#triggerCounter = 0;
    this.#blocks = 0;
    this.#peakAbs = 0;
    this.#aeroEnv = 0;
    this.#windLpL1 = 0;
    this.#windLpL2 = 0;
    this.#windHpL = 0;
    this.#windLpR1 = 0;
    this.#windLpR2 = 0;
    this.#windHpR = 0;
    this.#wingBandL = 0;
    this.#wingLowL = 0;
    this.#wingBandR = 0;
    this.#wingLowR = 0;
    this.#lfoPhase = 0;
    for (let i = 0; i < MAX_IMPULSE_VOICES; i++) {
      const v = this.#voices[i];
      if (v) v.active = false;
    }
  }

  /** Triggers a zero-allocation procedural footstep, jump push-off, or landing impact impulse. */
  trigger(raw: Readonly<Partial<TraversalImpulseTrigger>> | null | undefined): void {
    if (this.#params.airDensity <= TRAVERSAL_VACUUM_DENSITY_CUTOFF) return;
    if (this.#params.gain <= 0 || this.#params.footstepGain <= 0) return;

    const ev = sanitizeTraversalTrigger(raw);
    const surfaceId = resolveTraversalSurfaceId(ev.surface);
    const kindId = ev.kind === 'jump' ? KIND_JUMP : ev.kind === 'land' ? KIND_LAND : KIND_STEP;

    // Pick first inactive slot or steal oldest active voice.
    let chosen = this.#voices[0] as ImpulseVoiceSlot;
    for (let i = 0; i < MAX_IMPULSE_VOICES; i++) {
      const candidate = this.#voices[i] as ImpulseVoiceSlot;
      if (!candidate.active) {
        chosen = candidate;
        break;
      }
      if (candidate.age < chosen.age) {
        chosen = candidate;
      }
    }

    const jitter = 0.93 + this.#nextUnit() * 0.14;
    const durS =
      kindId === KIND_LAND
        ? surfaceId === SURFACE_METAL || surfaceId === SURFACE_WATER
          ? 0.24
          : 0.19
        : kindId === KIND_JUMP
          ? 0.13
          : surfaceId === SURFACE_METAL
            ? 0.21
            : surfaceId === SURFACE_WATER
              ? 0.17
              : 0.12;
    const totalSamples = Math.max(64, Math.floor(durS * this.#sampleRate));

    const pan = this.#params.mono || this.#params.reducedMotion ? 0 : ev.pan;
    const angle = (pan + 1) * 0.25 * Math.PI;
    const amp = ev.intensity * this.#params.footstepGain * (kindId === KIND_LAND ? 0.68 : 0.46);

    chosen.active = true;
    chosen.age = ++this.#triggerCounter;
    chosen.surfaceId = surfaceId;
    chosen.kindId = kindId;
    chosen.samplesLeft = totalSamples;
    chosen.totalSamples = totalSamples;
    chosen.gainL = amp * Math.cos(angle);
    chosen.gainR = amp * Math.sin(angle);
    chosen.svfLow = 0;
    chosen.svfBand = 0;
    chosen.bodyPhase = 0;
    chosen.ringPhase = 0;

    // Surface-specific acoustic recipes (zero external samples).
    let bpHz = 1600;
    let bpQ = 0.7;
    let noiseTauS = 0.032;
    let noiseLevel = 0.8;
    let bodyStartHz = 95;
    let bodyEndHz = 62;
    let bodyTauS = 0.04;
    let bodyAmp = 0.35;
    let ringHz = 0;
    let ringTauS = 0.025;
    let ringAmp = 0;

    switch (surfaceId) {
      case SURFACE_GRASS:
        bpHz = 1750 * jitter;
        bpQ = 0.85;
        noiseTauS = 0.038;
        noiseLevel = 0.92;
        bodyStartHz = 102 * jitter;
        bodyEndHz = 68 * jitter;
        bodyTauS = 0.036;
        bodyAmp = 0.32;
        break;
      case SURFACE_SAND:
        bpHz = 3250 * jitter;
        bpQ = 0.55;
        noiseTauS = 0.044;
        noiseLevel = 1.05;
        bodyStartHz = 158 * jitter;
        bodyEndHz = 112 * jitter;
        bodyTauS = 0.028;
        bodyAmp = 0.22;
        ringHz = 4400 * jitter;
        ringTauS = 0.024;
        ringAmp = 0.16;
        break;
      case SURFACE_ROCK:
        bpHz = 2400 * jitter;
        bpQ = 0.42;
        noiseTauS = 0.016;
        noiseLevel = 0.85;
        bodyStartHz = 185 * jitter;
        bodyEndHz = 96 * jitter;
        bodyTauS = 0.022;
        bodyAmp = 0.46;
        ringHz = 2780 * jitter;
        ringTauS = 0.018;
        ringAmp = 0.36;
        break;
      case SURFACE_SNOW:
        bpHz = 1150 * jitter;
        bpQ = 0.95;
        noiseTauS = 0.046;
        noiseLevel = 0.72;
        bodyStartHz = 132 * jitter;
        bodyEndHz = 86 * jitter;
        bodyTauS = 0.042;
        bodyAmp = 0.34;
        // Distinct cold-snow crystalline squeak overtone (~4.1 kHz)
        ringHz = 4150 * jitter;
        ringTauS = 0.038;
        ringAmp = 0.24;
        break;
      case SURFACE_WATER:
        bpHz = 1500 * jitter;
        bpQ = 0.65;
        noiseTauS = 0.056;
        noiseLevel = 1.02;
        // Rising water-droplet bubble chirp (520 -> 1060 Hz)
        bodyStartHz = 520 * jitter;
        bodyEndHz = 1060 * jitter;
        bodyTauS = 0.048;
        bodyAmp = 0.38;
        ringHz = 2650 * jitter;
        ringTauS = 0.032;
        ringAmp = 0.14;
        break;
      case SURFACE_METAL:
        bpHz = 2900 * jitter;
        bpQ = 0.35;
        noiseTauS = 0.014;
        noiseLevel = 0.68;
        // O'Neill cylinder mullion / steel deck inharmonic ring
        bodyStartHz = 430 * jitter;
        bodyEndHz = 424 * jitter;
        bodyTauS = 0.075;
        bodyAmp = 0.48;
        ringHz = 1190 * jitter;
        ringTauS = 0.068;
        ringAmp = 0.42;
        break;
    }

    if (kindId === KIND_JUMP) {
      bpHz *= 1.18;
      noiseTauS *= 0.85;
      bodyStartHz *= 1.2;
      bodyEndHz *= 1.38;
      bodyAmp *= 0.85;
    } else if (kindId === KIND_LAND) {
      // Heavy low-end touchdown body layered beneath surface scatter.
      bodyStartHz = Math.min(bodyStartHz, 86) * jitter;
      bodyEndHz = 38 * jitter;
      bodyTauS = Math.max(bodyTauS, 0.072);
      bodyAmp = Math.max(bodyAmp, 0.68) * (0.75 + 0.4 * ev.intensity);
      noiseTauS *= 1.3;
      noiseLevel *= 1.15;
    }

    const clampedBp = Math.min(this.#sampleRate * 0.42, Math.max(120, bpHz));
    chosen.svfF = Math.min(0.85, 2 * Math.sin(Math.PI * clampedBp * this.#invSampleRate));
    chosen.svfQ = bpQ;
    chosen.noiseEnv = noiseLevel;
    chosen.noiseDecay = Math.exp(-this.#invSampleRate / Math.max(0.004, noiseTauS));
    chosen.bodyEnv = bodyAmp;
    chosen.bodyDecay = Math.exp(-this.#invSampleRate / Math.max(0.006, bodyTauS));
    chosen.bodyInc = TWO_PI * bodyStartHz * this.#invSampleRate;
    chosen.bodyIncEnd = TWO_PI * bodyEndHz * this.#invSampleRate;
    chosen.bodyAmp = bodyAmp;
    chosen.ringEnv = ringAmp;
    chosen.ringDecay = Math.exp(-this.#invSampleRate / Math.max(0.006, ringTauS));
    chosen.ringInc = TWO_PI * ringHz * this.#invSampleRate;
    chosen.ringAmp = ringAmp;
  }

  /** Renders one stereo audio quantum (typically 128 frames) into `outL`/`outR` with zero allocations. */
  processBlock(outL: Float32Array, outR: Float32Array): void {
    const frames = Math.min(outL.length, outR.length);
    if (frames <= 0) return;
    this.#blocks++;

    const p = this.#params;
    const isVacuum = p.airDensity <= TRAVERSAL_VACUUM_DENSITY_CUTOFF;
    const targetDensityGain = isVacuum ? 0 : this.#computeDensityGain();
    const targetMasterGain = p.gain;

    // Target aerodynamic slipstream level & timbre.
    const airborneAero =
      p.mode === 'glider' || p.mode === 'fly' || p.mode === 'airborne' || !p.grounded;
    let targetAeroEnv = 0;
    let targetCutL = 360;
    let targetCutR = 360;
    let targetWingFreq = 380;
    let targetWingAmp = 0;

    if (!isVacuum && p.aeroGain > 0 && p.speedMps > 1.5) {
      if (airborneAero) {
        // Smooth logarithmic rush curve across Glider (8..45 m/s) and Fly (45..500+ m/s).
        const speedNorm = clamp01(Math.log1p(Math.max(0, p.speedMps - 3) * 0.085) / 3.4);
        const diveBoost = clamp01(-p.verticalSpeedMps / 45);
        const climbEase = clamp01(p.verticalSpeedMps / 35);
        const modeScale = p.mode === 'glider' ? 1.0 : p.mode === 'fly' ? 0.92 : 0.72;
        const diveScale = p.reducedMotion ? 1 : 1 + 0.34 * diveBoost - 0.14 * climbEase;
        targetAeroEnv = clamp01(speedNorm * modeScale * diveScale) * 0.42 * p.aeroGain;

        const baseCut =
          280 + speedNorm * 1950 + (p.reducedMotion ? 0 : diveBoost * 620 - climbEase * 180);
        const bankSkew = p.mono || p.reducedMotion ? 0 : (p.bankRad / (Math.PI * 0.5)) * 280;
        targetCutL = Math.max(180, Math.min(4200, baseCut - bankSkew));
        targetCutR = Math.max(180, Math.min(4200, baseCut + bankSkew));

        // Gentle wingtip/bank laminar harmonic rush (strongest during glider dives/banks).
        const wingIntensity =
          p.mode === 'glider'
            ? clamp01((p.speedMps - 7) / 28) *
              (0.22 + 0.35 * Math.abs(p.bankRad) + 0.35 * diveBoost)
            : p.mode === 'fly'
              ? clamp01((p.speedMps - 18) / 80) * 0.22
              : 0;
        targetWingFreq = Math.max(
          260,
          Math.min(
            1150,
            340 + speedNorm * 380 + (p.reducedMotion ? 0 : diveBoost * 240 - climbEase * 75),
          ),
        );
        targetWingAmp = wingIntensity * 0.22 * p.aeroGain;
      } else if (p.speedMps >= 8.0) {
        // Subtle brisk sprint/dash air-rush near ears (`9.5..15.0 m/s`), muted when grounded & idle.
        const dashNorm = clamp01((p.speedMps - 8.0) / 14.0);
        targetAeroEnv = dashNorm * 0.08 * p.aeroGain;
        targetCutL = 340 + dashNorm * 420;
        targetCutR = targetCutL;
      }
    }

    // Count active impulse voices before fast-skip check.
    let anyVoiceActive = false;
    for (let i = 0; i < MAX_IMPULSE_VOICES; i++) {
      if ((this.#voices[i] as ImpulseVoiceSlot).active) {
        anyVoiceActive = true;
        break;
      }
    }

    // Fast-path exact silence when vacuum/muted/idle and all envelopes settled.
    if (
      !anyVoiceActive &&
      targetAeroEnv === 0 &&
      this.#aeroEnv < 1e-6 &&
      (isVacuum || targetMasterGain <= 0 || this.#densityGain < 1e-6)
    ) {
      this.#aeroEnv = 0;
      this.#wingAmp = 0;
      this.#densityGain = targetDensityGain;
      this.#masterGain = targetMasterGain;
      outL.fill(0, 0, frames);
      outR.fill(0, 0, frames);
      return;
    }

    // Smooth per-block control parameters (~18 ms time constant).
    const blockAlpha = 1 - Math.exp((-frames * this.#invSampleRate) / 0.018);
    this.#densityGain += (targetDensityGain - this.#densityGain) * blockAlpha;
    if (isVacuum && this.#densityGain < 1e-5) this.#densityGain = 0;
    this.#masterGain += (targetMasterGain - this.#masterGain) * blockAlpha;
    this.#aeroEnv += (targetAeroEnv - this.#aeroEnv) * blockAlpha;
    if (targetAeroEnv === 0 && this.#aeroEnv < 1e-5) this.#aeroEnv = 0;
    this.#aeroCutoffL += (targetCutL - this.#aeroCutoffL) * blockAlpha;
    this.#aeroCutoffR += (targetCutR - this.#aeroCutoffR) * blockAlpha;
    this.#wingFreq += (targetWingFreq - this.#wingFreq) * blockAlpha;
    this.#wingAmp += (targetWingAmp - this.#wingAmp) * blockAlpha;

    const aeroActive = this.#aeroEnv > 1e-6 && this.#densityGain > 1e-6;
    const lpCoeffL = aeroActive
      ? 1 - Math.exp(-TWO_PI * this.#aeroCutoffL * this.#invSampleRate)
      : 0;
    const lpCoeffR = aeroActive
      ? 1 - Math.exp(-TWO_PI * this.#aeroCutoffR * this.#invSampleRate)
      : 0;
    const hpCoeff = aeroActive ? 1 - Math.exp(-TWO_PI * 75 * this.#invSampleRate) : 0;
    const wingF = aeroActive
      ? Math.min(0.65, 2 * Math.sin(Math.PI * this.#wingFreq * this.#invSampleRate))
      : 0;
    const bankPan = p.mono || p.reducedMotion ? 0 : (p.bankRad / (Math.PI * 0.5)) * 0.28;
    const aeroGainL = this.#aeroEnv * (1 - bankPan);
    const aeroGainR = this.#aeroEnv * (1 + bankPan);
    const wingGainL = this.#wingAmp * (1 - bankPan * 1.4);
    const wingGainR = this.#wingAmp * (1 + bankPan * 1.4);
    const lfoInc = p.reducedMotion ? 0 : TWO_PI * 0.42 * this.#invSampleRate;
    const outScale = this.#masterGain * this.#densityGain;
    const mono = p.mono;

    let blockPeak = 0;

    for (let i = 0; i < frames; i++) {
      let sumL = 0;
      let sumR = 0;

      // 1. Laminar aero-slipstream + wingtip harmonic rush
      if (aeroActive) {
        const nL = this.#nextSigned();
        const nR = mono ? nL : this.#nextSigned();

        this.#windLpL1 += (nL - this.#windLpL1) * lpCoeffL;
        this.#windLpL2 += (this.#windLpL1 - this.#windLpL2) * lpCoeffL;
        this.#windHpL += (this.#windLpL2 - this.#windHpL) * hpCoeff;
        const rushL = this.#windLpL2 - this.#windHpL;

        this.#windLpR1 += (nR - this.#windLpR1) * lpCoeffR;
        this.#windLpR2 += (this.#windLpR1 - this.#windLpR2) * lpCoeffR;
        this.#windHpR += (this.#windLpR2 - this.#windHpR) * hpCoeff;
        const rushR = this.#windLpR2 - this.#windHpR;

        let lfoMod = 1;
        if (lfoInc > 0) {
          this.#lfoPhase += lfoInc;
          if (this.#lfoPhase >= TWO_PI) this.#lfoPhase -= TWO_PI;
          lfoMod = 0.92 + 0.08 * Math.sin(this.#lfoPhase);
        }

        sumL += rushL * aeroGainL * lfoMod;
        sumR += rushR * aeroGainR * lfoMod;

        if (this.#wingAmp > 1e-5) {
          // Gentle narrowband wingtip whistle resonator (Q ~ 0.16 damping)
          const hpWL = nL - this.#wingLowL - 0.16 * this.#wingBandL;
          this.#wingBandL += wingF * hpWL;
          this.#wingLowL += wingF * this.#wingBandL;

          const hpWR = nR - this.#wingLowR - 0.16 * this.#wingBandR;
          this.#wingBandR += wingF * hpWR;
          this.#wingLowR += wingF * this.#wingBandR;

          sumL += this.#wingBandL * wingGainL;
          sumR += this.#wingBandR * wingGainR;
        }
      }

      // 2. Active surface-material footstep / jump / landing impulses
      if (anyVoiceActive) {
        for (let vIdx = 0; vIdx < MAX_IMPULSE_VOICES; vIdx++) {
          const v = this.#voices[vIdx] as ImpulseVoiceSlot;
          if (!v.active) continue;

          const n = this.#nextSigned();
          const hp = n - v.svfLow - v.svfQ * v.svfBand;
          v.svfBand += v.svfF * hp;
          v.svfLow += v.svfF * v.svfBand;
          const noiseOut = v.svfBand * v.noiseEnv;
          v.noiseEnv *= v.noiseDecay;

          const progress = 1 - v.samplesLeft / v.totalSamples;
          const curInc = v.bodyInc + (v.bodyIncEnd - v.bodyInc) * progress;
          v.bodyPhase += curInc;
          if (v.bodyPhase >= TWO_PI) v.bodyPhase -= TWO_PI;
          const bodyOut = Math.sin(v.bodyPhase) * v.bodyEnv;
          v.bodyEnv *= v.bodyDecay;

          let ringOut = 0;
          if (v.ringEnv > 1e-5) {
            v.ringPhase += v.ringInc;
            if (v.ringPhase >= TWO_PI) v.ringPhase -= TWO_PI;
            ringOut = Math.sin(v.ringPhase) * v.ringEnv;
            v.ringEnv *= v.ringDecay;
          }

          const sample = noiseOut + bodyOut + ringOut;
          sumL += sample * v.gainL;
          sumR += sample * v.gainR;

          v.samplesLeft--;
          if (v.samplesLeft <= 0) {
            v.active = false;
          }
        }
      }

      let finalL = softLimit(sumL * outScale);
      let finalR = softLimit(sumR * outScale);
      if (mono) {
        const m = 0.5 * (finalL + finalR);
        finalL = m;
        finalR = m;
      }

      outL[i] = finalL;
      outR[i] = finalR;
      const aL = Math.abs(finalL);
      const aR = Math.abs(finalR);
      if (aL > blockPeak) blockPeak = aL;
      if (aR > blockPeak) blockPeak = aR;
    }

    // Flush denormals once per block to prevent subnormal CPU spikes.
    this.#windLpL1 = flushDenormal(this.#windLpL1);
    this.#windLpL2 = flushDenormal(this.#windLpL2);
    this.#windHpL = flushDenormal(this.#windHpL);
    this.#windLpR1 = flushDenormal(this.#windLpR1);
    this.#windLpR2 = flushDenormal(this.#windLpR2);
    this.#windHpR = flushDenormal(this.#windHpR);
    this.#wingBandL = flushDenormal(this.#wingBandL);
    this.#wingLowL = flushDenormal(this.#wingLowL);
    this.#wingBandR = flushDenormal(this.#wingBandR);
    this.#wingLowR = flushDenormal(this.#wingLowR);

    this.#peakAbs = blockPeak;
  }

  getStats(): TraversalAudioStats {
    let activeVoices = 0;
    for (let i = 0; i < MAX_IMPULSE_VOICES; i++) {
      if ((this.#voices[i] as ImpulseVoiceSlot).active) activeVoices++;
    }
    return {
      blocks: this.#blocks,
      activeVoices,
      aeroEnvelope: this.#aeroEnv,
      peakAbs: this.#peakAbs,
    };
  }

  #computeDensityGain(): number {
    const d = this.#params.airDensity;
    if (d <= TRAVERSAL_VACUUM_DENSITY_CUTOFF) return 0;
    // Square-root pressure coupling capped cleanly for dense atmospheres.
    return Math.min(1.4, Math.sqrt(d));
  }

  #nextUint32(): number {
    let x = this.#rngState >>> 0;
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    this.#rngState = x >>> 0 || 1;
    return this.#rngState;
  }

  #nextUnit(): number {
    return this.#nextUint32() * 2.3283064365386963e-10;
  }

  #nextSigned(): number {
    return this.#nextUnit() * 2 - 1;
  }
}
