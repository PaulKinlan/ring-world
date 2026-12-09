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
import {
  createTraversalAudioWasmViews,
  F64_AERO_GAIN_L,
  F64_AERO_GAIN_R,
  F64_BLOCK_PEAK,
  F64_HP_COEFF,
  F64_LFO_INC,
  F64_LFO_PHASE,
  F64_LP_COEFF_L,
  F64_LP_COEFF_R,
  F64_OUT_SCALE,
  F64_WIND_HP_L,
  F64_WIND_HP_R,
  F64_WIND_LP_L1,
  F64_WIND_LP_L2,
  F64_WIND_LP_R1,
  F64_WIND_LP_R2,
  F64_WING_AMP,
  F64_WING_BAND_L,
  F64_WING_BAND_R,
  F64_WING_F,
  F64_WING_GAIN_L,
  F64_WING_GAIN_R,
  F64_WING_LOW_L,
  F64_WING_LOW_R,
  I32_AERO_ACTIVE,
  I32_ANY_VOICE,
  I32_MONO,
  I32_RNG,
  isTraversalAudioTsFallbackForced,
  TRAVERSAL_AUDIO_MAX_IMPULSE_VOICES,
  TRAVERSAL_AUDIO_WASM_MAX_FRAMES,
  type TraversalAudioKernelViews,
  VO_F64_BODY_DECAY,
  VO_F64_BODY_ENV,
  VO_F64_BODY_INC,
  VO_F64_BODY_INC_END,
  VO_F64_BODY_PHASE,
  VO_F64_GAIN_L,
  VO_F64_GAIN_R,
  VO_F64_NOISE_DECAY,
  VO_F64_NOISE_ENV,
  VO_F64_RING_DECAY,
  VO_F64_RING_ENV,
  VO_F64_RING_INC,
  VO_F64_RING_PHASE,
  VO_F64_SHIFT,
  VO_F64_SVF_BAND,
  VO_F64_SVF_F,
  VO_F64_SVF_LOW,
  VO_F64_SVF_Q,
  VO_I32_ACTIVE,
  VO_I32_AGE,
  VO_I32_SAMPLES_LEFT,
  VO_I32_SHIFT,
  VO_I32_TOTAL_SAMPLES,
} from './wasm/runtime.ts';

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
  readonly #v: TraversalAudioKernelViews;

  #triggerCounter = 0;
  #blocks = 0;

  // Smoothed continuous aero parameters (zero-click transitions)
  #aeroEnv = 0;
  #aeroCutoffL = 420;
  #aeroCutoffR = 420;
  #wingFreq = 380;
  #wingAmp = 0;
  #masterGain = 1;
  #densityGain = 1;

  constructor(sampleRate = 48_000, initialParams?: Readonly<Partial<TraversalAudioParams>> | null) {
    this.#sampleRate =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#invSampleRate = 1 / this.#sampleRate;
    this.#params = sanitizeTraversalAudioParams(initialParams, emptyTraversalAudioParams());
    this.#v = createTraversalAudioWasmViews();
    this.#v.rngU32[I32_RNG] = this.#params.seed >>> 0 || DEFAULT_TRAVERSAL_AUDIO_PARAMS.seed;
    this.#masterGain = this.#params.gain;
    this.#densityGain = this.#computeDensityGain();
  }

  get sampleRate(): number {
    return this.#sampleRate;
  }

  get params(): Readonly<TraversalAudioParams> {
    return this.#params;
  }

  get usesWasm(): boolean {
    return !isTraversalAudioTsFallbackForced() && this.#v.renderBlock !== null;
  }

  setParams(patch: Readonly<Partial<TraversalAudioParams>> | null | undefined): void {
    const prevSeed = this.#params.seed;
    mergeTraversalAudioParams(this.#params, patch);
    if (this.#params.seed !== prevSeed) {
      this.#v.rngU32[I32_RNG] = this.#params.seed >>> 0 || DEFAULT_TRAVERSAL_AUDIO_PARAMS.seed;
    }
  }

  reset(): void {
    const v = this.#v;
    v.scalI32.fill(0);
    v.scalF64.fill(0);
    v.voiceI32.fill(0);
    v.voiceF64.fill(0);
    v.rngU32[I32_RNG] = this.#params.seed >>> 0 || DEFAULT_TRAVERSAL_AUDIO_PARAMS.seed;
    this.#triggerCounter = 0;
    this.#blocks = 0;
    this.#aeroEnv = 0;
  }

  /** Triggers a zero-allocation procedural footstep, jump push-off, or landing impact impulse. */
  trigger(raw: Readonly<Partial<TraversalImpulseTrigger>> | null | undefined): void {
    if (this.#params.airDensity <= TRAVERSAL_VACUUM_DENSITY_CUTOFF) return;
    if (this.#params.gain <= 0 || this.#params.footstepGain <= 0) return;

    const ev = sanitizeTraversalTrigger(raw);
    const surfaceId = resolveTraversalSurfaceId(ev.surface);
    const kindId = ev.kind === 'jump' ? KIND_JUMP : ev.kind === 'land' ? KIND_LAND : KIND_STEP;

    const v = this.#v;
    // Pick first inactive slot or steal oldest active voice.
    let chosenSlot = 0;
    let oldestAge = v.voiceI32[VO_I32_AGE] ?? 0;
    for (let i = 0; i < TRAVERSAL_AUDIO_MAX_IMPULSE_VOICES; i++) {
      const b32 = i << VO_I32_SHIFT;
      if ((v.voiceI32[b32 + VO_I32_ACTIVE] ?? 0) === 0) {
        chosenSlot = i;
        break;
      }
      const age = v.voiceI32[b32 + VO_I32_AGE] ?? 0;
      if (age < oldestAge) {
        oldestAge = age;
        chosenSlot = i;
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

    const b32 = chosenSlot << VO_I32_SHIFT;
    const b64 = chosenSlot << VO_F64_SHIFT;
    v.voiceI32[b32 + VO_I32_ACTIVE] = 1;
    v.voiceI32[b32 + VO_I32_AGE] = ++this.#triggerCounter;
    v.voiceI32[b32 + VO_I32_SAMPLES_LEFT] = totalSamples;
    v.voiceI32[b32 + VO_I32_TOTAL_SAMPLES] = totalSamples;
    v.voiceF64[b64 + VO_F64_GAIN_L] = amp * Math.cos(angle);
    v.voiceF64[b64 + VO_F64_GAIN_R] = amp * Math.sin(angle);
    v.voiceF64[b64 + VO_F64_SVF_LOW] = 0;
    v.voiceF64[b64 + VO_F64_SVF_BAND] = 0;
    v.voiceF64[b64 + VO_F64_BODY_PHASE] = 0;
    v.voiceF64[b64 + VO_F64_RING_PHASE] = 0;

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
    v.voiceF64[b64 + VO_F64_SVF_F] = Math.min(
      0.85,
      2 * Math.sin(Math.PI * clampedBp * this.#invSampleRate),
    );
    v.voiceF64[b64 + VO_F64_SVF_Q] = bpQ;
    v.voiceF64[b64 + VO_F64_NOISE_ENV] = noiseLevel;
    v.voiceF64[b64 + VO_F64_NOISE_DECAY] = Math.exp(
      -this.#invSampleRate / Math.max(0.004, noiseTauS),
    );
    v.voiceF64[b64 + VO_F64_BODY_ENV] = bodyAmp;
    v.voiceF64[b64 + VO_F64_BODY_DECAY] = Math.exp(
      -this.#invSampleRate / Math.max(0.006, bodyTauS),
    );
    v.voiceF64[b64 + VO_F64_BODY_INC] = TWO_PI * bodyStartHz * this.#invSampleRate;
    v.voiceF64[b64 + VO_F64_BODY_INC_END] = TWO_PI * bodyEndHz * this.#invSampleRate;
    v.voiceF64[b64 + VO_F64_RING_ENV] = ringAmp;
    v.voiceF64[b64 + VO_F64_RING_DECAY] = Math.exp(
      -this.#invSampleRate / Math.max(0.006, ringTauS),
    );
    v.voiceF64[b64 + VO_F64_RING_INC] = TWO_PI * ringHz * this.#invSampleRate;
  }

  /** Renders one stereo audio quantum (typically 128 frames) into `outL`/`outR` with zero allocations. */
  processBlock(outL: Float32Array, outR: Float32Array): void {
    const frames = Math.min(outL.length, outR.length);
    if (frames <= 0) return;
    this.#blocks++;

    const v = this.#v;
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
    for (let i = 0; i < TRAVERSAL_AUDIO_MAX_IMPULSE_VOICES; i++) {
      if ((v.voiceI32[(i << VO_I32_SHIFT) + VO_I32_ACTIVE] ?? 0) === 1) {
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

    v.scalI32[I32_AERO_ACTIVE] = aeroActive ? 1 : 0;
    v.scalI32[I32_ANY_VOICE] = anyVoiceActive ? 1 : 0;
    v.scalI32[I32_MONO] = mono ? 1 : 0;
    v.scalF64[F64_LP_COEFF_L] = lpCoeffL;
    v.scalF64[F64_LP_COEFF_R] = lpCoeffR;
    v.scalF64[F64_HP_COEFF] = hpCoeff;
    v.scalF64[F64_WING_F] = wingF;
    v.scalF64[F64_AERO_GAIN_L] = aeroGainL;
    v.scalF64[F64_AERO_GAIN_R] = aeroGainR;
    v.scalF64[F64_WING_GAIN_L] = wingGainL;
    v.scalF64[F64_WING_GAIN_R] = wingGainR;
    v.scalF64[F64_WING_AMP] = this.#wingAmp;
    v.scalF64[F64_LFO_INC] = lfoInc;
    v.scalF64[F64_OUT_SCALE] = outScale;
    v.scalF64[F64_BLOCK_PEAK] = 0;

    if (!isTraversalAudioTsFallbackForced() && v.renderBlock) {
      for (let offset = 0; offset < frames; offset += TRAVERSAL_AUDIO_WASM_MAX_FRAMES) {
        const chunk = Math.min(TRAVERSAL_AUDIO_WASM_MAX_FRAMES, frames - offset);
        v.renderBlock(chunk);
        v.copyOutputs(outL, outR, offset, chunk);
      }
      return;
    }

    this.#processBlockTs(
      outL,
      outR,
      frames,
      aeroActive,
      anyVoiceActive,
      lpCoeffL,
      lpCoeffR,
      hpCoeff,
      wingF,
      aeroGainL,
      aeroGainR,
      wingGainL,
      wingGainR,
      lfoInc,
      outScale,
      mono,
    );
  }

  /** Pure-TypeScript per-sample fallback used when `WebAssembly` is missing or disallowed. */
  #processBlockTs(
    outL: Float32Array,
    outR: Float32Array,
    frames: number,
    aeroActive: boolean,
    anyVoiceActive: boolean,
    lpCoeffL: number,
    lpCoeffR: number,
    hpCoeff: number,
    wingF: number,
    aeroGainL: number,
    aeroGainR: number,
    wingGainL: number,
    wingGainR: number,
    lfoInc: number,
    outScale: number,
    mono: boolean,
  ): void {
    const v = this.#v;
    const wingAmp = this.#wingAmp;

    let windLpL1 = v.scalF64[F64_WIND_LP_L1] ?? 0;
    let windLpL2 = v.scalF64[F64_WIND_LP_L2] ?? 0;
    let windHpL = v.scalF64[F64_WIND_HP_L] ?? 0;
    let windLpR1 = v.scalF64[F64_WIND_LP_R1] ?? 0;
    let windLpR2 = v.scalF64[F64_WIND_LP_R2] ?? 0;
    let windHpR = v.scalF64[F64_WIND_HP_R] ?? 0;
    let wingBandL = v.scalF64[F64_WING_BAND_L] ?? 0;
    let wingLowL = v.scalF64[F64_WING_LOW_L] ?? 0;
    let wingBandR = v.scalF64[F64_WING_BAND_R] ?? 0;
    let wingLowR = v.scalF64[F64_WING_LOW_R] ?? 0;
    let lfoPhase = v.scalF64[F64_LFO_PHASE] ?? 0;

    let blockPeak = 0;

    for (let i = 0; i < frames; i++) {
      let sumL = 0;
      let sumR = 0;

      // 1. Laminar aero-slipstream + wingtip harmonic rush
      if (aeroActive) {
        const nL = this.#nextSigned();
        const nR = mono ? nL : this.#nextSigned();

        windLpL1 += (nL - windLpL1) * lpCoeffL;
        windLpL2 += (windLpL1 - windLpL2) * lpCoeffL;
        windHpL += (windLpL2 - windHpL) * hpCoeff;
        const rushL = windLpL2 - windHpL;

        windLpR1 += (nR - windLpR1) * lpCoeffR;
        windLpR2 += (windLpR1 - windLpR2) * lpCoeffR;
        windHpR += (windLpR2 - windHpR) * hpCoeff;
        const rushR = windLpR2 - windHpR;

        let lfoMod = 1;
        if (lfoInc > 0) {
          lfoPhase += lfoInc;
          if (lfoPhase >= TWO_PI) lfoPhase -= TWO_PI;
          lfoMod = 0.92 + 0.08 * Math.sin(lfoPhase);
        }

        sumL += rushL * aeroGainL * lfoMod;
        sumR += rushR * aeroGainR * lfoMod;

        if (wingAmp > 1e-5) {
          const hpWL = nL - wingLowL - 0.16 * wingBandL;
          wingBandL += wingF * hpWL;
          wingLowL += wingF * wingBandL;

          const hpWR = nR - wingLowR - 0.16 * wingBandR;
          wingBandR += wingF * hpWR;
          wingLowR += wingF * wingBandR;

          sumL += wingBandL * wingGainL;
          sumR += wingBandR * wingGainR;
        }
      }

      // 2. Active surface-material footstep / jump / landing impulses
      if (anyVoiceActive) {
        for (let vIdx = 0; vIdx < TRAVERSAL_AUDIO_MAX_IMPULSE_VOICES; vIdx++) {
          const b32 = vIdx << VO_I32_SHIFT;
          if ((v.voiceI32[b32 + VO_I32_ACTIVE] ?? 0) === 0) continue;

          const b64 = vIdx << VO_F64_SHIFT;
          const n = this.#nextSigned();
          let svfLow = v.voiceF64[b64 + VO_F64_SVF_LOW] ?? 0;
          let svfBand = v.voiceF64[b64 + VO_F64_SVF_BAND] ?? 0;
          const svfF = v.voiceF64[b64 + VO_F64_SVF_F] ?? 0.2;
          const hp = n - svfLow - (v.voiceF64[b64 + VO_F64_SVF_Q] ?? 0.5) * svfBand;
          svfBand += svfF * hp;
          svfLow += svfF * svfBand;
          v.voiceF64[b64 + VO_F64_SVF_LOW] = svfLow;
          v.voiceF64[b64 + VO_F64_SVF_BAND] = svfBand;

          const noiseEnv = v.voiceF64[b64 + VO_F64_NOISE_ENV] ?? 0;
          const noiseOut = svfBand * noiseEnv;
          v.voiceF64[b64 + VO_F64_NOISE_ENV] =
            noiseEnv * (v.voiceF64[b64 + VO_F64_NOISE_DECAY] ?? 0.99);

          const samplesLeft = v.voiceI32[b32 + VO_I32_SAMPLES_LEFT] ?? 0;
          const totalSamples = v.voiceI32[b32 + VO_I32_TOTAL_SAMPLES] ?? 1;
          const progress = 1 - samplesLeft / totalSamples;
          const bInc = v.voiceF64[b64 + VO_F64_BODY_INC] ?? 0;
          const bIncEnd = v.voiceF64[b64 + VO_F64_BODY_INC_END] ?? 0;
          const curInc = bInc + (bIncEnd - bInc) * progress;
          let bodyPhase = (v.voiceF64[b64 + VO_F64_BODY_PHASE] ?? 0) + curInc;
          if (bodyPhase >= TWO_PI) bodyPhase -= TWO_PI;
          v.voiceF64[b64 + VO_F64_BODY_PHASE] = bodyPhase;
          const bodyEnv = v.voiceF64[b64 + VO_F64_BODY_ENV] ?? 0;
          const bodyOut = Math.sin(bodyPhase) * bodyEnv;
          v.voiceF64[b64 + VO_F64_BODY_ENV] =
            bodyEnv * (v.voiceF64[b64 + VO_F64_BODY_DECAY] ?? 0.99);

          let ringOut = 0;
          const ringEnv = v.voiceF64[b64 + VO_F64_RING_ENV] ?? 0;
          if (ringEnv > 1e-5) {
            let ringPhase =
              (v.voiceF64[b64 + VO_F64_RING_PHASE] ?? 0) + (v.voiceF64[b64 + VO_F64_RING_INC] ?? 0);
            if (ringPhase >= TWO_PI) ringPhase -= TWO_PI;
            v.voiceF64[b64 + VO_F64_RING_PHASE] = ringPhase;
            ringOut = Math.sin(ringPhase) * ringEnv;
            v.voiceF64[b64 + VO_F64_RING_ENV] =
              ringEnv * (v.voiceF64[b64 + VO_F64_RING_DECAY] ?? 0.99);
          }

          const sample = noiseOut + bodyOut + ringOut;
          sumL += sample * (v.voiceF64[b64 + VO_F64_GAIN_L] ?? 0);
          sumR += sample * (v.voiceF64[b64 + VO_F64_GAIN_R] ?? 0);

          const rem = samplesLeft - 1;
          v.voiceI32[b32 + VO_I32_SAMPLES_LEFT] = rem;
          if (rem <= 0) {
            v.voiceI32[b32 + VO_I32_ACTIVE] = 0;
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
    v.scalF64[F64_WIND_LP_L1] = flushDenormal(windLpL1);
    v.scalF64[F64_WIND_LP_L2] = flushDenormal(windLpL2);
    v.scalF64[F64_WIND_HP_L] = flushDenormal(windHpL);
    v.scalF64[F64_WIND_LP_R1] = flushDenormal(windLpR1);
    v.scalF64[F64_WIND_LP_R2] = flushDenormal(windLpR2);
    v.scalF64[F64_WIND_HP_R] = flushDenormal(windHpR);
    v.scalF64[F64_WING_BAND_L] = flushDenormal(wingBandL);
    v.scalF64[F64_WING_LOW_L] = flushDenormal(wingLowL);
    v.scalF64[F64_WING_BAND_R] = flushDenormal(wingBandR);
    v.scalF64[F64_WING_LOW_R] = flushDenormal(wingLowR);
    v.scalF64[F64_LFO_PHASE] = lfoPhase;
    v.scalF64[F64_BLOCK_PEAK] = blockPeak;
  }

  getStats(): TraversalAudioStats {
    const v = this.#v;
    let activeVoices = 0;
    for (let i = 0; i < TRAVERSAL_AUDIO_MAX_IMPULSE_VOICES; i++) {
      if ((v.voiceI32[(i << VO_I32_SHIFT) + VO_I32_ACTIVE] ?? 0) === 1) activeVoices++;
    }
    return {
      blocks: this.#blocks,
      activeVoices,
      aeroEnvelope: this.#aeroEnv,
      peakAbs: v.scalF64[F64_BLOCK_PEAK] ?? 0,
    };
  }

  #computeDensityGain(): number {
    const d = this.#params.airDensity;
    if (d <= TRAVERSAL_VACUUM_DENSITY_CUTOFF) return 0;
    // Square-root pressure coupling capped cleanly for dense atmospheres.
    return Math.min(1.4, Math.sqrt(d));
  }

  #nextUint32(): number {
    let x = (this.#v.rngU32[I32_RNG] ?? 0) >>> 0;
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    const next = x >>> 0 || 1;
    this.#v.rngU32[I32_RNG] = next;
    return next;
  }

  #nextUnit(): number {
    return this.#nextUint32() * 2.3283064365386963e-10;
  }

  #nextSigned(): number {
    return this.#nextUnit() * 2 - 1;
  }
}
