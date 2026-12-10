// Zero-allocation procedural ambient pad & sparse motif synthesizer for `packages/audio/src/music`
// (`docs/design/25-audio.md` Choice A1(b): sparse ring-seeded ambient layer blooming on earned
// exploration moments and dissolving cleanly back into wind).
import {
  clamp01,
  clampFinite,
  DENORMAL_FLOOR,
  flushDenormal,
  safeSampleRate,
  TWO_PI,
} from '../soundscape/dsp.ts';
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
  createMusicFallbackStateViews,
  createMusicWasmInstance,
  MUSIC_MOTIF_SLOTS,
  MUSIC_PAD_VOICES,
  MUSIC_WASM_CHUNK_FRAMES,
  type MusicWasmInstance,
  STATE_F64_BREATH_PHASE,
  STATE_F64_DAYLIGHT_SLEW,
  STATE_F64_DRIFT_PHASE,
  STATE_F64_ECLIPSE_SLEW,
  STATE_F64_ENCLOSURE_SLEW,
  STATE_F64_ENV_ATTACK_STEP,
  STATE_F64_ENV_DISSOLVE_MUL,
  STATE_F64_ENV_LEVEL,
  STATE_F64_ENV_PEAK,
  STATE_F64_GAIN_SLEW,
  STATE_F64_LP_L,
  STATE_F64_LP_R,
  STATE_F64_WIND_DUCK_SLEW,
  STATE_I32_ENV_HOLD_SAMPLES,
  STATE_I32_ENV_STAGE,
} from './wasm/index.ts';

const PAD_VOICES = MUSIC_PAD_VOICES;
const MOTIF_SLOTS = MUSIC_MOTIF_SLOTS;
const PEAK_CEILING = 0.52;
const SOFT_KNEE = 0.36;
const SILENCE_THRESHOLD = 1e-5;
const MIN_MUSIC_SAMPLE_RATE = 8_000;
const MAX_MUSIC_SAMPLE_RATE = 192_000;

function clampMusicSampleRate(sr: number): number {
  const safe = safeSampleRate(sr);
  return Math.max(MIN_MUSIC_SAMPLE_RATE, Math.min(MAX_MUSIC_SAMPLE_RATE, safe));
}

function softLimit(x: number): number {
  const ax = Math.abs(x);
  if (ax <= SOFT_KNEE) return x;
  const headroom = PEAK_CEILING - SOFT_KNEE;
  return Math.sign(x) * (SOFT_KNEE + headroom * Math.tanh((ax - SOFT_KNEE) / headroom));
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
  readonly #wasm: MusicWasmInstance | null;

  readonly #stateI32: Int32Array;
  readonly #stateF64: Float64Array;

  // Pad harmonic partials (sub-fifth, root, fifth, mode tone, octave, shimmer).
  readonly #padPhase: Float64Array;
  readonly #padPhaseInc: Float64Array;
  readonly #padAmp: Float64Array;
  readonly #padPanL: Float64Array;
  readonly #padPanR: Float64Array;

  // Sparse motif bell/felt-harp voices.
  readonly #mActive: Int32Array;
  readonly #mDelay: Int32Array;
  readonly #mElapsed: Int32Array;
  readonly #mAttack: Int32Array;
  readonly #mReleaseRate: Float64Array;
  readonly #mPhase: Float64Array;
  readonly #mPhaseInc: Float64Array;
  readonly #mOvertonePhase: Float64Array;
  readonly #mOvertoneInc: Float64Array;
  readonly #mAmp: Float64Array;
  readonly #mPanL: Float64Array;
  readonly #mPanR: Float64Array;

  readonly #slewAlpha: number;

  #nextMotifSlot = 0;
  #lastBloomKind: MusicBloomKind = 'horizon';

  constructor(sampleRate: number, profile?: RingMusicProfile | null) {
    this.#sr = clampMusicSampleRate(sampleRate);
    this.#invSr = 1 / this.#sr;
    this.#params = emptyAmbientMusicParams();
    this.#profile = sanitizeMusicProfile(profile);
    const wasm = createMusicWasmInstance();
    this.#wasm = wasm;
    const views = wasm ?? createMusicFallbackStateViews();

    this.#stateI32 = views.stateI32;
    this.#stateF64 = views.stateF64;
    this.#padPhase = views.padPhase;
    this.#padPhaseInc = views.padPhaseInc;
    this.#padAmp = views.padAmp;
    this.#padPanL = views.padPanL;
    this.#padPanR = views.padPanR;
    this.#mActive = views.mActive;
    this.#mDelay = views.mDelay;
    this.#mElapsed = views.mElapsed;
    this.#mAttack = views.mAttack;
    this.#mReleaseRate = views.mReleaseRate;
    this.#mPhase = views.mPhase;
    this.#mPhaseInc = views.mPhaseInc;
    this.#mOvertonePhase = views.mOvertonePhase;
    this.#mOvertoneInc = views.mOvertoneInc;
    this.#mAmp = views.mAmp;
    this.#mPanL = views.mPanL;
    this.#mPanR = views.mPanR;

    // ~120 ms smooth control slew so wind gusts, ducking, and eclipse transitions never click.
    this.#slewAlpha = 1 - Math.exp(-1 / (0.12 * this.#sr));
    this.#stateF64[STATE_F64_ENV_DISSOLVE_MUL] = 0.9999;
    this.#stateF64[STATE_F64_GAIN_SLEW] = this.#params.gain;
    this.#stateF64[STATE_F64_WIND_DUCK_SLEW] = 1.0;
    this.#stateF64[STATE_F64_DAYLIGHT_SLEW] = this.#params.daylight;
    this.#configurePadVoicing('horizon', 0);
  }

  get sampleRate(): number {
    return this.#sr;
  }

  get profile(): RingMusicProfile {
    return this.#profile;
  }

  get isActive(): boolean {
    if (
      this.#stateI32[STATE_I32_ENV_STAGE] !== 0 &&
      (this.#stateF64[STATE_F64_ENV_LEVEL] as number) > SILENCE_THRESHOLD
    ) {
      return true;
    }
    for (let i = 0; i < MOTIF_SLOTS; i++) {
      if (this.#mActive[i] !== 0) return true;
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
    this.#stateI32[STATE_I32_ENV_STAGE] = 0;
    this.#stateI32[STATE_I32_ENV_HOLD_SAMPLES] = 0;
    this.#stateF64[STATE_F64_ENV_LEVEL] = 0;
    this.#stateF64[STATE_F64_ENV_PEAK] = 0;
    this.#stateF64[STATE_F64_LP_L] = 0;
    this.#stateF64[STATE_F64_LP_R] = 0;
    this.#stateF64[STATE_F64_BREATH_PHASE] = 0;
    this.#stateF64[STATE_F64_DRIFT_PHASE] = 0;
    this.#mActive.fill(0);
    this.#padPhase.fill(0);
  }

  #configurePadVoicing(kind: MusicBloomKind, panBias: number): void {
    const p = this.#profile;
    const intervals = p.intervals;
    const iv = (idx: number, fb: number): number => intervals[idx % intervals.length] ?? fb;

    // 6-partial contemplative harmonic stack tailored to the earned moment.
    let s0 = -5; // warm sub-fifth pedal
    const s1 = 0; // root
    let s2 = iv(4, 7); // fifth
    let s3 = iv(2, 4); // modal third / color
    const s4 = 12; // octave
    let s5 = 12 + iv(3, 7); // high shimmer overtone

    if (kind === 'dawn') {
      s3 = iv(5, 11); // radiant major-7 / 9 lift
      s5 = 14; // open ninth
    } else if (kind === 'arch-rise') {
      s0 = -12; // deep ring-scale sub-octave
      s2 = 7;
      s3 = 14;
      s5 = 19; // vaulted twelfth
    } else if (kind === 'eclipse') {
      s0 = -5;
      s2 = 5; // hushed suspended fourth
      s3 = 10; // veiled seventh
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
    for (let i = 0; i < PAD_VOICES; i++) {
      const detune = i === 5 ? shimmerCents : i === 3 ? -shimmerCents * 0.5 : 0;
      const hz = clampFinite(
        p.rootHz * semiRatio((semis[i] as number) + detune / 100),
        35,
        this.#sr * 0.42,
        p.rootHz,
      );
      this.#padPhaseInc[i] = TWO_PI * hz * this.#invSr;
      this.#padAmp[i] = baseAmps[i] as number;
      const pan = clampFinite((spreads[i] as number) + panBias * 0.5, -1, 1, 0);
      const angle = (pan + 1) * 0.25 * Math.PI;
      this.#padPanL[i] = Math.cos(angle);
      this.#padPanR[i] = Math.sin(angle);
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

    const safeHz = clampFinite(freqHz, 60, this.#sr * 0.42, 220);
    const delaySamples = Math.max(0, Math.round(Math.max(0, delayS) * this.#sr));
    const attackSamples = Math.max(1, Math.round(Math.max(0.015, attackS) * this.#sr));
    const safeDecayS = Math.max(0.25, decayS);

    this.#mActive[slot] = 1;
    this.#mDelay[slot] = delaySamples;
    this.#mElapsed[slot] = 0;
    this.#mAttack[slot] = attackSamples;
    this.#mReleaseRate[slot] = Math.exp(-5.0 / (safeDecayS * this.#sr));
    this.#mPhase[slot] = 0;
    this.#mPhaseInc[slot] = TWO_PI * safeHz * this.#invSr;
    this.#mOvertonePhase[slot] = 0;
    this.#mOvertoneInc[slot] = TWO_PI * Math.min(safeHz * 2.0, this.#sr * 0.44) * this.#invSr;
    this.#mAmp[slot] = clampFinite(amp, 0, 0.45, 0.14);

    const safePan = clampFinite(pan, -1, 1, 0);
    const angle = (safePan + 1) * 0.25 * Math.PI;
    this.#mPanL[slot] = Math.cos(angle);
    this.#mPanR[slot] = Math.sin(angle);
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

    this.#lastBloomKind = kind;
    this.#configurePadVoicing(kind, panBias);

    const p = this.#profile;
    const attackS =
      kind === 'arch-rise' ? 2.6 : kind === 'dawn' ? 2.4 : kind === 'eclipse' ? 2.0 : 1.6;
    const holdS =
      kind === 'arch-rise' ? 3.8 : kind === 'dawn' ? 3.2 : kind === 'eclipse' ? 2.8 : 2.2;
    const dissolveS = p.dissolveTailS * (kind === 'horizon' ? 0.75 : 1.0);

    const envLevel = this.#stateF64[STATE_F64_ENV_LEVEL] as number;
    const envPeak = Math.max(envLevel, 0.25 + 0.75 * intensity);
    this.#stateF64[STATE_F64_ENV_PEAK] = envPeak;
    this.#stateI32[STATE_I32_ENV_STAGE] = 1;
    this.#stateF64[STATE_F64_ENV_ATTACK_STEP] = Math.max(
      1e-7,
      (envPeak - envLevel) / (attackS * this.#sr),
    );
    this.#stateI32[STATE_I32_ENV_HOLD_SAMPLES] = Math.max(1, Math.round(holdS * this.#sr));
    this.#stateF64[STATE_F64_ENV_DISSOLVE_MUL] = Math.exp(
      -6.2 / (Math.max(1.0, dissolveS) * this.#sr),
    );

    // Schedule 3–4 sparse motif notes derived from the ring's signature degrees.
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

  /** Renders stereo samples into `left` and `right` (zero allocations, denormal/NaN-safe). */
  render(left: Float32Array, right: Float32Array): void {
    if (!(left instanceof Float32Array) || !(right instanceof Float32Array)) return;
    const frames = Math.min(left.length, right.length);
    if (frames <= 0) return;

    if (!this.isActive) {
      left.fill(0, 0, frames);
      right.fill(0, 0, frames);
      this.#stateF64[STATE_F64_LP_L] = 0;
      this.#stateF64[STATE_F64_LP_R] = 0;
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
    const driftRatioDepth = this.#profile.driftCents * 0.00057762265; // ln(2)/1200 per cent
    const baseBrightnessHz = this.#profile.brightnessHz;
    const maxCutoff = this.#sr * 0.4;

    const wasm = this.#wasm;
    if (wasm !== null) {
      const monoFlag = mono ? 1 : 0;
      if (frames === 128) {
        wasm.renderBlock(
          128,
          monoFlag,
          maxCutoff,
          this.#invSr,
          alpha,
          targetGain,
          targetWindDuck,
          targetDaylight,
          targetEclipse,
          targetEnclosure,
          breathInc,
          driftInc,
          driftRatioDepth,
          baseBrightnessHz,
        );
        left.set(wasm.outL128);
        right.set(wasm.outR128);
        return;
      }
      let offset = 0;
      while (offset < frames) {
        const chunk = Math.min(MUSIC_WASM_CHUNK_FRAMES, frames - offset);
        wasm.renderBlock(
          chunk,
          monoFlag,
          maxCutoff,
          this.#invSr,
          alpha,
          targetGain,
          targetWindDuck,
          targetDaylight,
          targetEclipse,
          targetEnclosure,
          breathInc,
          driftInc,
          driftRatioDepth,
          baseBrightnessHz,
        );
        const outL = wasm.outL;
        const outR = wasm.outR;
        for (let i = 0; i < chunk; i++) {
          left[offset + i] = outL[i] as number;
          right[offset + i] = outR[i] as number;
        }
        offset += chunk;
      }
      return;
    }

    const stI = this.#stateI32;
    const stF = this.#stateF64;
    let envStage = stI[STATE_I32_ENV_STAGE] as number;
    let envHoldSamples = stI[STATE_I32_ENV_HOLD_SAMPLES] as number;
    let envLevel = stF[STATE_F64_ENV_LEVEL] as number;
    const envPeak = stF[STATE_F64_ENV_PEAK] as number;
    const envAttackStep = stF[STATE_F64_ENV_ATTACK_STEP] as number;
    const envDissolveMul = stF[STATE_F64_ENV_DISSOLVE_MUL] as number;
    let breathPhase = stF[STATE_F64_BREATH_PHASE] as number;
    let driftPhase = stF[STATE_F64_DRIFT_PHASE] as number;
    let gainSlew = stF[STATE_F64_GAIN_SLEW] as number;
    let windDuckSlew = stF[STATE_F64_WIND_DUCK_SLEW] as number;
    let daylightSlew = stF[STATE_F64_DAYLIGHT_SLEW] as number;
    let eclipseSlew = stF[STATE_F64_ECLIPSE_SLEW] as number;
    let enclosureSlew = stF[STATE_F64_ENCLOSURE_SLEW] as number;
    let lpL = stF[STATE_F64_LP_L] as number;
    let lpR = stF[STATE_F64_LP_R] as number;

    for (let i = 0; i < frames; i++) {
      gainSlew += (targetGain - gainSlew) * alpha;
      windDuckSlew += (targetWindDuck - windDuckSlew) * alpha;
      daylightSlew += (targetDaylight - daylightSlew) * alpha;
      eclipseSlew += (targetEclipse - eclipseSlew) * alpha;
      enclosureSlew += (targetEnclosure - enclosureSlew) * alpha;

      // Advance bloom envelope (attack -> hold -> dissolve -> idle).
      if (envStage === 1) {
        envLevel += envAttackStep;
        if (envLevel >= envPeak) {
          envLevel = envPeak;
          envStage = 2;
        }
      } else if (envStage === 2) {
        envHoldSamples--;
        if (envHoldSamples <= 0) {
          envStage = 3;
        }
      } else if (envStage === 3) {
        envLevel = flushDenormal(envLevel * envDissolveMul);
        if (envLevel <= SILENCE_THRESHOLD) {
          envLevel = 0;
          envStage = 0;
        }
      }

      // Breath & gentle analog ring-age pitch drift.
      breathPhase += breathInc;
      if (breathPhase >= TWO_PI) breathPhase -= TWO_PI;
      driftPhase += driftInc;
      if (driftPhase >= TWO_PI) driftPhase -= TWO_PI;

      const breathMod = 0.84 + 0.16 * Math.sin(breathPhase);
      const driftMul = 1 + driftRatioDepth * Math.sin(driftPhase);

      let sumL = 0;
      let sumR = 0;

      // 1. Warm harmonic pad layer.
      if (envLevel > SILENCE_THRESHOLD) {
        const padGain = envLevel * breathMod;
        // Eclipse hushes top shimmer partials for an eerie stillness.
        const highWeight = 1 - 0.55 * eclipseSlew;
        for (let v = 0; v < PAD_VOICES; v++) {
          let ph = (this.#padPhase[v] as number) + (this.#padPhaseInc[v] as number) * driftMul;
          if (ph >= TWO_PI) ph -= TWO_PI;
          this.#padPhase[v] = ph;

          const base = Math.sin(ph);
          // Tiny warm 2nd-harmonic saturation for felt-organ body without harshness.
          const warm = base + 0.08 * Math.sin(ph * 2);
          const partialScale = v >= 4 ? highWeight : 1;
          const s = warm * (this.#padAmp[v] as number) * partialScale * padGain;
          sumL += s * (this.#padPanL[v] as number);
          sumR += s * (this.#padPanR[v] as number);
        }
      }

      // 2. Sparse ring-seeded motif notes.
      for (let m = 0; m < MOTIF_SLOTS; m++) {
        if (this.#mActive[m] === 0) continue;
        const delay = this.#mDelay[m] as number;
        if (delay > 0) {
          this.#mDelay[m] = delay - 1;
          continue;
        }
        const elapsed = this.#mElapsed[m] as number;
        const attack = this.#mAttack[m] as number;
        let amp = this.#mAmp[m] as number;
        let env: number;
        if (elapsed < attack) {
          env = (elapsed + 1) / attack;
        } else {
          amp = flushDenormal(amp * (this.#mReleaseRate[m] as number));
          this.#mAmp[m] = amp;
          env = 1;
          if (amp <= SILENCE_THRESHOLD) {
            this.#mActive[m] = 0;
            continue;
          }
        }
        this.#mElapsed[m] = elapsed + 1;

        let ph = (this.#mPhase[m] as number) + (this.#mPhaseInc[m] as number) * driftMul;
        if (ph >= TWO_PI) ph -= TWO_PI;
        this.#mPhase[m] = ph;

        let oph = (this.#mOvertonePhase[m] as number) + (this.#mOvertoneInc[m] as number);
        if (oph >= TWO_PI) oph -= TWO_PI;
        this.#mOvertonePhase[m] = oph;

        // Warm bell/felt tone with soft octave shimmer that fades faster in dark/eclipse.
        const overtoneAmt = 0.14 * (0.45 + 0.55 * daylightSlew) * (1 - 0.5 * eclipseSlew);
        const s = (Math.sin(ph) + overtoneAmt * Math.sin(oph)) * amp * env;
        sumL += s * (this.#mPanL[m] as number);
        sumR += s * (this.#mPanR[m] as number);
      }

      // 3. One-pole warm stereo lowpass modulated by daylight, eclipse, and enclosure.
      const cutoffHz = clampFinite(
        baseBrightnessHz *
          (0.45 + 0.55 * daylightSlew) *
          (1 - 0.42 * eclipseSlew) *
          (1 - 0.35 * enclosureSlew),
        300,
        maxCutoff,
        1200,
      );
      const lpAlpha = 1 - Math.exp(-TWO_PI * cutoffHz * this.#invSr);
      lpL = flushDenormal(lpL + (sumL - lpL) * lpAlpha);
      lpR = flushDenormal(lpR + (sumR - lpR) * lpAlpha);

      const scale = gainSlew * windDuckSlew;
      let outL = softLimit(lpL * scale);
      let outR = softLimit(lpR * scale);
      if (mono) {
        const m = 0.5 * (outL + outR);
        outL = m;
        outR = m;
      }
      left[i] = flushDenormal(Math.abs(outL) > DENORMAL_FLOOR ? outL : 0);
      right[i] = flushDenormal(Math.abs(outR) > DENORMAL_FLOOR ? outR : 0);
    }

    stI[STATE_I32_ENV_STAGE] = envStage;
    stI[STATE_I32_ENV_HOLD_SAMPLES] = envHoldSamples;
    stF[STATE_F64_ENV_LEVEL] = envLevel;
    stF[STATE_F64_BREATH_PHASE] = breathPhase;
    stF[STATE_F64_DRIFT_PHASE] = driftPhase;
    stF[STATE_F64_GAIN_SLEW] = gainSlew;
    stF[STATE_F64_WIND_DUCK_SLEW] = windDuckSlew;
    stF[STATE_F64_DAYLIGHT_SLEW] = daylightSlew;
    stF[STATE_F64_ECLIPSE_SLEW] = eclipseSlew;
    stF[STATE_F64_ENCLOSURE_SLEW] = enclosureSlew;
    stF[STATE_F64_LP_L] = lpL;
    stF[STATE_F64_LP_R] = lpR;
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
