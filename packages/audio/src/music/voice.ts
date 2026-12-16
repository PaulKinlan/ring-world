// Zero-allocation procedural ambient pad & sparse motif synthesizer for `packages/audio/src/music`
// (`docs/design/25-audio.md` Choice A1(b): sparse ring-seeded ambient layer blooming on earned
// exploration moments and dissolving cleanly back into wind).
import { clamp01, clampFinite, flushDenormal, safeSampleRate, TWO_PI } from '../soundscape/dsp.ts';
import {
  type AmbientMusicParams,
  emptyAmbientMusicParams,
  isMusicBloomKind,
  type MusicBloomKind,
  type MusicBloomOptions,
  type RingMusicProfile,
  sanitizeAmbientMusicParams,
  sanitizeMusicProfile,
} from './types.ts';
import {
  createMusicModalInstance,
  MODAL_ARR_ACTIVE,
  MODAL_ARR_ATTACK,
  MODAL_ARR_DECAY_MUL,
  MODAL_ARR_DELAY,
  MODAL_ARR_ELAPSED,
  MODAL_ARR_ENV,
  MODAL_ARR_OVERTONE_AMP,
  MODAL_ARR_OVERTONE_RATIO,
  MODAL_ARR_PAN_L,
  MODAL_ARR_PAN_R,
  MODAL_ARR_PHASE,
  MODAL_ARR_PHASE_INC,
  MODAL_ARR_SHIMMER_DEPTH,
  MODAL_ARR_SWEEP_MUL,
  MODAL_ARR_TARGET_AMP,
  MODAL_F32_CEIL,
  MODAL_F32_KNEE,
  MODAL_F32_MASTER_ALPHA,
  MODAL_F32_MASTER_ENV,
  MODAL_F32_MASTER_TGT,
  MODAL_F32_POST_LP_ALPHA,
  MODAL_F32_POST_LP_L,
  MODAL_F32_POST_LP_R,
  MODAL_I32_LIM_MODE,
  MODAL_I32_MONO,
  MODAL_I32_QUAD_COUNT,
  MODAL_I32_SVF_ENABLE,
  type ModalSimdInstance,
  MUSIC_MOTIF_SLOTS,
  MUSIC_PAD_VOICES,
} from './wasm/index.ts';

const PAD_VOICES = MUSIC_PAD_VOICES;
const MOTIF_SLOTS = MUSIC_MOTIF_SLOTS;
const PEAK_CEILING = 0.52;
const SOFT_KNEE = 0.36;
const SILENCE_THRESHOLD = 1e-5;
const MIN_MUSIC_SAMPLE_RATE = 8_000;
const MAX_MUSIC_SAMPLE_RATE = 192_000;
const SUBCHUNK_FRAMES = 128;

function clampMusicSampleRate(sr: number): number {
  const safe = safeSampleRate(sr);
  return Math.max(MIN_MUSIC_SAMPLE_RATE, Math.min(MAX_MUSIC_SAMPLE_RATE, safe));
}

function semiRatio(semis: number): number {
  return 2 ** (semis / 12);
}

/**
 * Deterministic, zero-allocation ambient pad & sparse motif synthesizer.
 * Remains silent (`isActive === false`) between earned moments, blooms smoothly on
 * `triggerBloom(kind)`, adapts brightness & harmonic voicing to `daylight`/`eclipse`/`enclosure`,
 * and dissolves gently back into wind as `windIntensity` or `duck` rises.
 */
export class AmbientMusicVoice {
  readonly #sr: number;
  readonly #invSr: number;
  readonly #params: AmbientMusicParams;
  #profile: RingMusicProfile;
  readonly #modal: ModalSimdInstance;

  readonly #padHz = new Float64Array(PAD_VOICES);
  readonly #padAmp = new Float64Array(PAD_VOICES);
  readonly #padPanL = new Float64Array(PAD_VOICES);
  readonly #padPanR = new Float64Array(PAD_VOICES);
  readonly #mHz = new Float64Array(MOTIF_SLOTS);

  readonly #slewAlpha: number;
  #envStage = 0;
  #envHoldSamples = 0;
  #envLevel = 0;
  #envPeak = 0;
  #envAttackStep = 0;
  #envDissolveMul = 0.9999;
  #breathPhase = 0;
  #driftPhase = 0;
  #gainSlew = 0;
  #windDuckSlew = 1.0;
  #daylightSlew = 1.0;
  #eclipseSlew = 0;
  #enclosureSlew = 0;

  #nextMotifSlot = 0;
  #lastBloomKind: MusicBloomKind = 'horizon';

  constructor(sampleRate: number, profile?: RingMusicProfile | null) {
    this.#sr = clampMusicSampleRate(sampleRate);
    this.#invSr = 1 / this.#sr;
    this.#params = emptyAmbientMusicParams();
    this.#profile = sanitizeMusicProfile(profile);
    this.#modal = createMusicModalInstance();

    const m = this.#modal;
    m.i32[MODAL_I32_QUAD_COUNT] = 4; // 6 pad + 8 motif = 14 slots <= 16 (4 quads)
    m.i32[MODAL_I32_MONO] = 0;
    m.i32[MODAL_I32_SVF_ENABLE] = 0;
    m.i32[MODAL_I32_LIM_MODE] = 1; // tanh soft-knee limiter
    m.f32[MODAL_F32_KNEE] = SOFT_KNEE;
    m.f32[MODAL_F32_CEIL] = PEAK_CEILING;
    m.f32[MODAL_F32_MASTER_ALPHA] = 1.0;

    // ~120 ms smooth control slew so wind gusts, ducking, and eclipse transitions never click.
    this.#slewAlpha = 1 - Math.exp(-1 / (0.12 * this.#sr));
    this.#gainSlew = this.#params.gain;
    this.#windDuckSlew = 1.0;
    this.#daylightSlew = this.#params.daylight;
    this.#configurePadVoicing('horizon', 0);
  }

  get sampleRate(): number {
    return this.#sr;
  }

  get profile(): RingMusicProfile {
    return this.#profile;
  }

  get isActive(): boolean {
    if (this.#envStage !== 0 && this.#envLevel > SILENCE_THRESHOLD) {
      return true;
    }
    const i32 = this.#modal.i32;
    for (let i = 0; i < MOTIF_SLOTS; i++) {
      if ((i32[MODAL_ARR_ACTIVE + PAD_VOICES + i] ?? 0) !== 0) return true;
    }
    return false;
  }

  setProfile(profile: RingMusicProfile | null | undefined): void {
    this.#profile = sanitizeMusicProfile(profile);
    this.#configurePadVoicing(this.#lastBloomKind, 0);
  }

  setParams(patch: Readonly<Partial<AmbientMusicParams>> | null | undefined): void {
    sanitizeAmbientMusicParams(patch, this.#params);
  }

  reset(): void {
    this.#envStage = 0;
    this.#envHoldSamples = 0;
    this.#envLevel = 0;
    this.#envPeak = 0;
    this.#breathPhase = 0;
    this.#driftPhase = 0;
    this.#modal.reset();
    this.#modal.i32[MODAL_I32_QUAD_COUNT] = 4;
    this.#modal.i32[MODAL_I32_LIM_MODE] = 1;
    this.#modal.f32[MODAL_F32_KNEE] = SOFT_KNEE;
    this.#modal.f32[MODAL_F32_CEIL] = PEAK_CEILING;
    this.#modal.f32[MODAL_F32_MASTER_ALPHA] = 1.0;
  }

  #configurePadVoicing(kind: MusicBloomKind, panBias: number): void {
    const p = this.#profile;
    const intervals = p.intervals;
    const iv = (idx: number, fb: number): number => intervals[idx % intervals.length] ?? fb;

    let s0 = -5;
    const s1 = 0;
    let s2 = iv(4, 7);
    let s3 = iv(2, 4);
    const s4 = 12;
    let s5 = 12 + iv(3, 7);

    if (kind === 'dawn') {
      s3 = iv(5, 11);
      s5 = 14;
    } else if (kind === 'arch-rise') {
      s0 = -12;
      s2 = 7;
      s3 = 14;
      s5 = 19;
    } else if (kind === 'eclipse') {
      s0 = -5;
      s2 = 5;
      s3 = 10;
      s5 = 12;
    } else if (kind === 'overlook') {
      s3 = iv(3, 7);
      s5 = 12 + iv(1, 2);
    }

    const semis = [s0, s1, s2, s3, s4, s5];
    const baseAmps =
      kind === 'eclipse'
        ? [0.22, 0.24, 0.16, 0.12, 0.08, 0.05]
        : kind === 'arch-rise'
          ? [0.26, 0.24, 0.19, 0.15, 0.13, 0.09]
          : [0.18, 0.24, 0.18, 0.15, 0.11, 0.08];
    const spreads = [-0.28, 0.0, 0.24, -0.42, 0.36, -0.18];

    const shimmerCents = p.shimmerDepth * 9.0;
    const f32 = this.#modal.f32;
    for (let i = 0; i < PAD_VOICES; i++) {
      const detune = i === 5 ? shimmerCents : i === 3 ? -shimmerCents * 0.5 : 0;
      const hz = clampFinite(
        p.rootHz * semiRatio((semis[i] as number) + detune / 100),
        35,
        this.#sr * 0.42,
        p.rootHz,
      );
      this.#padHz[i] = hz;
      this.#padAmp[i] = baseAmps[i] as number;
      const pan = clampFinite((spreads[i] as number) + panBias * 0.5, -1, 1, 0);
      const angle = (pan + 1) * 0.25 * Math.PI;
      const pL = Math.cos(angle);
      const pR = Math.sin(angle);
      this.#padPanL[i] = pL;
      this.#padPanR[i] = pR;
      f32[MODAL_ARR_PAN_L + i] = pL;
      f32[MODAL_ARR_PAN_R + i] = pR;
      f32[MODAL_ARR_SWEEP_MUL + i] = 1.0;
      f32[MODAL_ARR_SHIMMER_DEPTH + i] = 0.0;
      f32[MODAL_ARR_OVERTONE_RATIO + i] = 2.0;
      f32[MODAL_ARR_OVERTONE_AMP + i] = 0.08;
    }
  }

  #spawnMotifNote(
    freqHz: number,
    delayS: number,
    attackS: number,
    decayS: number,
    amp: number,
    pan: number,
  ): void {
    const slot = this.#nextMotifSlot;
    this.#nextMotifSlot = (slot + 1) % MOTIF_SLOTS;
    const s = PAD_VOICES + slot;

    const safeHz = clampFinite(freqHz, 60, this.#sr * 0.42, 220);
    const delaySamples = Math.max(0, Math.round(Math.max(0, delayS) * this.#sr));
    const attackSamples = Math.max(1, Math.round(Math.max(0.015, attackS) * this.#sr));
    const safeDecayS = Math.max(0.25, decayS);
    const safeAmp = clampFinite(amp, 0, 0.45, 0.14);
    const safePan = clampFinite(pan, -1, 1, 0);
    const angle = (safePan + 1) * 0.25 * Math.PI;

    this.#mHz[slot] = safeHz;
    this.#modal.setSlot(s, {
      active: true,
      delaySamples,
      elapsedSamples: 0,
      attackSamples,
      phaseTurns: 0,
      phaseIncTurns: safeHz * this.#invSr,
      sweepMul: 1.0,
      env: safeAmp,
      decayMul: Math.exp(-5.0 / (safeDecayS * this.#sr)),
      targetAmp: -1.0, // one-shot exponential decay
      panL: Math.cos(angle),
      panR: Math.sin(angle),
      overtoneRatio: 2.0,
      overtoneAmp: 0.14,
    });
  }

  /**
   * Triggers an earned ambient bloom (warm ring-seeded pad + sparse motif notes) that rises
   * smoothly and dissolves naturally back into silence/wind.
   */
  triggerBloom(kind: MusicBloomKind, opts?: MusicBloomOptions | null): void {
    if (!isMusicBloomKind(kind)) return;
    const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
    if (safeOpts.profile) {
      this.#profile = sanitizeMusicProfile(safeOpts.profile);
    }
    const intensity = clamp01(
      typeof safeOpts.intensity === 'number' && Number.isFinite(safeOpts.intensity)
        ? safeOpts.intensity
        : 0.78,
    );
    if (intensity <= 0.001) return;
    const panBias = clampFinite(safeOpts.pan, -1, 1, 0);

    const wasIdle = this.#envStage === 0;
    this.#lastBloomKind = kind;
    this.#configurePadVoicing(kind, panBias);

    const p = this.#profile;
    const attackS =
      kind === 'arch-rise' ? 2.6 : kind === 'dawn' ? 2.4 : kind === 'eclipse' ? 2.0 : 1.6;
    const holdS =
      kind === 'arch-rise' ? 3.8 : kind === 'dawn' ? 3.2 : kind === 'eclipse' ? 2.8 : 2.2;
    const dissolveS = p.dissolveTailS * (kind === 'horizon' ? 0.75 : 1.0);

    const envLevel = this.#envLevel;
    const envPeak = Math.max(envLevel, 0.25 + 0.75 * intensity);
    this.#envPeak = envPeak;
    this.#envStage = 1;
    this.#envAttackStep = Math.max(1e-7, (envPeak - envLevel) / (attackS * this.#sr));
    this.#envHoldSamples = Math.max(1, Math.round(holdS * this.#sr));
    this.#envDissolveMul = Math.exp(-6.2 / (Math.max(1.0, dissolveS) * this.#sr));

    const m = this.#modal;
    for (let v = 0; v < PAD_VOICES; v++) {
      m.i32[MODAL_ARR_ACTIVE + v] = -1;
      m.i32[MODAL_ARR_DELAY + v] = 0;
      m.i32[MODAL_ARR_ELAPSED + v] = 1;
      m.i32[MODAL_ARR_ATTACK + v] = 1;
      if (wasIdle) {
        m.f32[MODAL_ARR_PHASE + v] = 0;
        m.f32[MODAL_ARR_ENV + v] = 0;
      }
    }

    const degs = p.motifDegrees;
    const intervals = p.intervals;
    const noteCount = kind === 'horizon' ? 3 : 4;
    const octaveShift = kind === 'eclipse' ? 0 : 12;
    const stepS = p.motifStepS * (kind === 'overlook' ? 0.72 : kind === 'eclipse' ? 1.15 : 1.0);

    for (let i = 0; i < noteCount; i++) {
      const deg = degs[i % degs.length] ?? 0;
      const semi = (intervals[deg % intervals.length] ?? 0) + octaveShift;
      const hz = p.rootHz * semiRatio(semi);
      const delayS = 0.28 + i * stepS;
      const decayS = 2.6 + p.dissolveTailS * 0.35;
      const noteAmp = (0.14 - i * 0.015) * (0.45 + 0.55 * intensity);
      const notePan = clampFinite(panBias + (i % 2 === 0 ? -0.32 : 0.32), -1, 1, 0);
      this.#spawnMotifNote(hz, delayS, 0.065, decayS, noteAmp, notePan);
    }
  }

  #advanceEnvelopeBlock(chunk: number): void {
    let rem = chunk;
    while (rem > 0 && this.#envStage !== 0) {
      if (this.#envStage === 1) {
        const needed = Math.ceil((this.#envPeak - this.#envLevel) / this.#envAttackStep);
        if (needed <= rem) {
          this.#envLevel = this.#envPeak;
          this.#envStage = 2;
          rem -= Math.max(1, needed);
        } else {
          this.#envLevel += this.#envAttackStep * rem;
          rem = 0;
        }
      } else if (this.#envStage === 2) {
        if (this.#envHoldSamples <= rem) {
          rem -= this.#envHoldSamples;
          this.#envHoldSamples = 0;
          this.#envStage = 3;
        } else {
          this.#envHoldSamples -= rem;
          rem = 0;
        }
      } else {
        this.#envLevel = flushDenormal(this.#envLevel * this.#envDissolveMul ** rem);
        if (this.#envLevel <= SILENCE_THRESHOLD) {
          this.#envLevel = 0;
          this.#envStage = 0;
        }
        rem = 0;
      }
    }
  }

  /** Renders stereo samples into `left` and `right` (zero allocations, denormal/NaN-safe). */
  render(left: Float32Array, right: Float32Array): void {
    if (!(left instanceof Float32Array) || !(right instanceof Float32Array)) return;
    const frames = Math.min(left.length, right.length);
    if (frames <= 0) return;

    if (!this.isActive) {
      left.fill(0, 0, frames);
      right.fill(0, 0, frames);
      this.#modal.f32[MODAL_F32_POST_LP_L] = 0;
      this.#modal.f32[MODAL_F32_POST_LP_R] = 0;
      return;
    }

    const alpha = this.#slewAlpha;
    const targetGain = this.#params.gain;
    const targetWindDuck = (1 - 0.65 * this.#params.windIntensity) * (1 - 0.82 * this.#params.duck);
    const targetDaylight = this.#params.daylight;
    const targetEclipse = this.#params.eclipse;
    const targetEnclosure = this.#params.enclosure;
    const mono = this.#params.mono;

    const breathInc = TWO_PI * this.#profile.breathRateHz * this.#invSr;
    const driftInc = TWO_PI * 0.037 * this.#invSr;
    const driftRatioDepth = this.#profile.driftCents * 0.00057762265;
    const baseBrightnessHz = this.#profile.brightnessHz;
    const maxCutoff = this.#sr * 0.4;

    const modal = this.#modal;
    const i32 = modal.i32;
    const f32 = modal.f32;
    const outL = modal.outL;
    const outR = modal.outR;

    i32[MODAL_I32_MONO] = mono ? 1 : 0;
    let offset = 0;

    while (offset < frames) {
      const chunk = Math.min(SUBCHUNK_FRAMES, frames - offset);
      const decaySlew = 1 - (1 - alpha) ** chunk;

      this.#gainSlew += (targetGain - this.#gainSlew) * decaySlew;
      this.#windDuckSlew += (targetWindDuck - this.#windDuckSlew) * decaySlew;
      this.#daylightSlew += (targetDaylight - this.#daylightSlew) * decaySlew;
      this.#eclipseSlew += (targetEclipse - this.#eclipseSlew) * decaySlew;
      this.#enclosureSlew += (targetEnclosure - this.#enclosureSlew) * decaySlew;

      this.#advanceEnvelopeBlock(chunk);

      this.#breathPhase = (this.#breathPhase + breathInc * chunk) % TWO_PI;
      this.#driftPhase = (this.#driftPhase + driftInc * chunk) % TWO_PI;

      const breathMod = 0.84 + 0.16 * Math.sin(this.#breathPhase);
      const driftMul = 1 + driftRatioDepth * Math.sin(this.#driftPhase);
      const padGain = this.#envLevel > SILENCE_THRESHOLD ? this.#envLevel * breathMod : 0;
      const highWeight = 1 - 0.55 * this.#eclipseSlew;
      const rampAlpha = Math.min(0.25, 2 / (chunk + 1));

      for (let v = 0; v < PAD_VOICES; v++) {
        if (padGain > 0 || (f32[MODAL_ARR_ENV + v] ?? 0) > SILENCE_THRESHOLD) {
          i32[MODAL_ARR_ACTIVE + v] = -1;
          f32[MODAL_ARR_PHASE_INC + v] = (this.#padHz[v] ?? 0) * driftMul * this.#invSr;
          f32[MODAL_ARR_TARGET_AMP + v] =
            (this.#padAmp[v] ?? 0) * (v >= 4 ? highWeight : 1) * padGain;
          f32[MODAL_ARR_DECAY_MUL + v] = rampAlpha;
        } else {
          i32[MODAL_ARR_ACTIVE + v] = 0;
          f32[MODAL_ARR_ENV + v] = 0;
        }
      }

      const overtoneAmt = 0.14 * (0.45 + 0.55 * this.#daylightSlew) * (1 - 0.5 * this.#eclipseSlew);
      for (let m = 0; m < MOTIF_SLOTS; m++) {
        const s = PAD_VOICES + m;
        if ((i32[MODAL_ARR_ACTIVE + s] ?? 0) !== 0) {
          f32[MODAL_ARR_PHASE_INC + s] = (this.#mHz[m] ?? 0) * driftMul * this.#invSr;
          f32[MODAL_ARR_OVERTONE_AMP + s] = overtoneAmt;
        }
      }

      const cutoffHz = clampFinite(
        baseBrightnessHz *
          (0.45 + 0.55 * this.#daylightSlew) *
          (1 - 0.42 * this.#eclipseSlew) *
          (1 - 0.35 * this.#enclosureSlew),
        300,
        maxCutoff,
        1200,
      );
      const lpAlpha = 1 - Math.exp(-TWO_PI * cutoffHz * this.#invSr);
      const scale = this.#gainSlew * this.#windDuckSlew;
      f32[MODAL_F32_POST_LP_ALPHA] = lpAlpha;
      f32[MODAL_F32_MASTER_ENV] = scale;
      f32[MODAL_F32_MASTER_TGT] = scale;

      modal.renderBlock(chunk);

      if (offset === 0 && chunk === 128 && left.length === 128 && right.length === 128) {
        left.set(modal.outL128);
        right.set(modal.outR128);
      } else {
        left.set(outL.subarray(0, chunk), offset);
        right.set(outR.subarray(0, chunk), offset);
      }

      offset += chunk;
    }
  }
}

/**
 * Offline deterministic stereo render of a single earned ambient bloom (useful for unit tests
 * and graceful `AudioBufferSourceNode` fallback when `AudioWorklet` is unavailable).
 */
export function renderMusicBloomToBuffers(
  profile: RingMusicProfile | null | undefined,
  kind: MusicBloomKind,
  sampleRate = 48_000,
  durationS = 4.0,
  params?: Readonly<Partial<AmbientMusicParams>> | null,
  bloomOpts?: MusicBloomOptions | null,
): { readonly left: Float32Array; readonly right: Float32Array; readonly sampleRate: number } {
  const sr = clampMusicSampleRate(sampleRate);
  const dur = clampFinite(durationS, 0.05, 30, 4.0);
  const frames = Math.max(1, Math.round(sr * dur));
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  const voice = new AmbientMusicVoice(sr, profile);
  if (params) voice.setParams(params);
  voice.triggerBloom(kind, bloomOpts);
  voice.render(left, right);
  return { left, right, sampleRate: sr };
}
